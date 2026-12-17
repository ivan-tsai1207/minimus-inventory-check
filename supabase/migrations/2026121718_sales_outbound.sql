begin;

create table minimus_private.sale_orders (
  id uuid primary key default gen_random_uuid(),
  number bigint generated always as identity unique,
  reference text not null default '' check (length(reference)<=120),
  status text not null default 'open' check (status in ('open','sold','cancelled')),
  created_by text not null,
  created_at timestamptz not null default clock_timestamp(),
  closed_at timestamptz
);

create table minimus_private.sale_lines (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references minimus_private.sale_orders(id),
  box_id uuid not null references public.warehouse_boxes(id),
  row_id uuid not null references public.inventory_rows(id),
  box_label text not null,
  location text not null,
  sku text not null,
  qty integer not null check (qty>0),
  picked integer not null default 0 check (picked between 0 and qty),
  returned integer not null default 0 check (returned between 0 and picked),
  unique(order_id,box_id,sku)
);
create index sale_lines_reserved on minimus_private.sale_lines(box_id,sku) where picked<qty;

create table minimus_private.sale_log (
  id bigint generated always as identity primary key,
  order_id uuid not null references minimus_private.sale_orders(id),
  line_id uuid references minimus_private.sale_lines(id),
  action text not null check (action in ('create','pick','deliver','cancel','return')),
  box_id uuid references public.warehouse_boxes(id),
  box_label text,
  qty integer not null check (qty>0),
  operator text not null,
  created_at timestamptz not null default clock_timestamp()
);
create index sale_log_order on minimus_private.sale_log(order_id,id);

create function minimus_private.box_reserved(p_box uuid,p_sku text) returns integer
language sql stable set search_path='' as $$
  select coalesce(sum(l.qty-l.picked),0)::integer
  from minimus_private.sale_lines l join minimus_private.sale_orders o on o.id=l.order_id
  where l.box_id=p_box and l.sku=p_sku and l.picked<l.qty and o.status='open'
$$;

-- Counts replace their entire box contents in one transaction. Check the final quantities.
create function minimus_private.guard_box_reservations() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if minimus_private.box_reserved(old.box_id,old.sku)>coalesce((
    select qty from public.warehouse_box_contents where box_id=old.box_id and sku=old.sku
  ),0) then raise exception 'BOX_RESERVED'; end if;
  return null;
end $$;
create constraint trigger guard_box_reservations after update or delete on public.warehouse_box_contents
  deferrable initially deferred for each row execute function minimus_private.guard_box_reservations();

create function minimus_private.guard_sale_source_box() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if exists(select 1 from minimus_private.sale_lines l join minimus_private.sale_orders o on o.id=l.order_id
    where l.box_id=old.id and o.status='open') then raise exception 'BOX_RESERVED'; end if;
  return new;
end $$;
create trigger guard_sale_source_box before update of deleted_at on public.warehouse_boxes
  for each row when (old.deleted_at is null and new.deleted_at is not null)
  execute function minimus_private.guard_sale_source_box();

-- Callers hold the active round (if any) and box locks, in that order.
create function minimus_private.change_box_stock(p_box uuid,p_row uuid,p_delta integer,p_session uuid,
  p_who text,p_request uuid,p_action text) returns void
language plpgsql set search_path='' as $$
declare
  item_sku text;
  existing_qty integer;
  active_item public.inventory_rows;
  previous jsonb;
  counted_qty integer;
  change integer;
  latest uuid;
begin
  if exists(select 1 from public.warehouse_box_counts where box_id=p_box and session_id=p_session and status='draft')
    then raise exception 'BOX_DRAFT_OPEN'; end if;
  select product_id into strict item_sku from public.inventory_rows where id=p_row;
  if p_delta<0 then
    select qty into existing_qty from public.warehouse_box_contents where box_id=p_box and warehouse_box_contents.sku=item_sku;
    if existing_qty is null or existing_qty+p_delta<minimus_private.box_reserved(p_box,item_sku)
      then raise exception 'BOX_INSUFFICIENT'; end if;
    if existing_qty=-p_delta then
      delete from public.warehouse_box_contents c where c.box_id=p_box and c.sku=item_sku;
    else
      update public.warehouse_box_contents c set qty=c.qty+p_delta where c.box_id=p_box and c.sku=item_sku;
    end if;
  else
    insert into public.warehouse_box_contents as c(box_id,sku,row_id,qty) values(p_box,item_sku,p_row,p_delta)
      on conflict (box_id,sku) do update set qty=c.qty+excluded.qty;
  end if;
  update public.warehouse_boxes set revision=revision+1,confirmed_at=clock_timestamp() where id=p_box;

  select id into latest from public.warehouse_box_counts
    where box_id=p_box and session_id=p_session and status='confirmed' order by confirmed_at desc,id desc limit 1;
  if latest is null and p_delta<0 then return; end if;
  select * into active_item from public.inventory_rows r
    where r.session_id=p_session and r.product_id=item_sku for update;
  if not found then return; end if;
  select qty into counted_qty from public.warehouse_box_items where count_id=latest and row_id=active_item.id;
  change:=case when p_delta<0 then greatest(p_delta,-coalesce(counted_qty,0)) else p_delta end;
  if change=0 then return; end if;
  perform minimus_private.transfer_box_count(p_box,p_session,active_item.id,change);
  previous:=to_jsonb(active_item);
  update public.inventory_rows set qty=qty+change,box_qty=box_qty+change,counted=true,version=version+1,
    status=case when expected_qty is not null and qty+change<>expected_qty then 'warn' else 'done' end,
    last_edited_by=p_who,last_edited_at=clock_timestamp() where id=active_item.id returning * into active_item;
  update public.inventory_sessions set revision=revision+1 where id=p_session;
  insert into public.audit_log(row_id,action,from_value,to_value,operator,request_id)
    values(active_item.id,p_action,previous::text,to_jsonb(active_item)::text,p_who,p_request);
end $$;

create function public.sales_write(p_request uuid,p_action text,p_data jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  who text;
  receipt jsonb;
  sale minimus_private.sale_orders;
  line minimus_private.sale_lines;
  entry jsonb;
  picked_box public.warehouse_boxes;
  supply public.warehouse_box_contents;
  sid uuid;
  target uuid;
  units integer;
  log_qty integer;
  tag text;
begin
  who:=minimus_private.require_writer();
  receipt:=minimus_private.claim(p_request,'sales/'||p_action,p_data);
  if receipt is not null then return receipt; end if;
  select id into sid from public.inventory_sessions where status='active' for update;

  if p_action='create' then
    if jsonb_typeof(p_data->'items') is distinct from 'array'
      or jsonb_array_length(p_data->'items') not between 1 and 50
      or length(coalesce(p_data->>'reference',''))>120 then raise exception 'INVALID_INPUT'; end if;
    perform 1 from public.warehouse_boxes where id in (
      select (item->>'box')::uuid from jsonb_array_elements(p_data->'items') item
    ) order by id for update;
    insert into minimus_private.sale_orders(reference,created_by)
      values(btrim(coalesce(p_data->>'reference','')),who) returning * into sale;
    for entry in select value from jsonb_array_elements(p_data->'items') loop
      units:=minimus_private.quantity(entry->'qty');
      select * into picked_box from public.warehouse_boxes where id=(entry->>'box')::uuid and deleted_at is null;
      if not found then raise exception 'BOX_REMOVED'; end if;
      if exists(select 1 from public.warehouse_box_counts where box_id=picked_box.id and status='draft' and session_id=sid)
        then raise exception 'BOX_DRAFT_OPEN'; end if;
      select * into supply from public.warehouse_box_contents where box_id=picked_box.id and sku=entry->>'sku';
      if not found or units=0 or units>supply.qty-minimus_private.box_reserved(picked_box.id,supply.sku)
        then raise exception 'BOX_INSUFFICIENT'; end if;
      if exists(select 1 from minimus_private.sale_lines where order_id=sale.id and box_id=picked_box.id and sku=supply.sku)
        then raise exception 'INVALID_INPUT'; end if;
      insert into minimus_private.sale_lines(order_id,box_id,row_id,box_label,location,sku,qty)
        values(sale.id,picked_box.id,supply.row_id,picked_box.label,picked_box.location,supply.sku,units);
    end loop;
  else
    select * into sale from minimus_private.sale_orders where id=(p_data->>'order')::uuid for update;
    if not found then raise exception 'SALE_MISSING'; end if;
    if p_action in ('pick','return') then
      select * into line from minimus_private.sale_lines where id=(p_data->>'line')::uuid and order_id=sale.id;
      if not found then raise exception 'ROW_MISSING'; end if;
      target:=(p_data->>'box')::uuid;
      select * into picked_box from public.warehouse_boxes where id=target and deleted_at is null for update;
      if not found then raise exception 'BOX_REMOVED'; end if;
      if p_action='pick' then
        if sale.status<>'open' or line.picked>=line.qty then raise exception 'SALE_STATE'; end if;
        if target<>line.box_id then raise exception 'SALE_WRONG_BOX'; end if;
        tag:=btrim(p_data->>'code');
        if tag is distinct from line.sku and not exists(select 1 from public.product_codes where code=tag and product_id=line.sku)
          and not exists(select 1 from public.inventory_rows where id=line.row_id and provisional_code=tag)
          then raise exception 'INVALID_CODE'; end if;
        units:=1;
        update minimus_private.sale_lines set picked=picked+units where id=line.id;
        perform minimus_private.change_box_stock(target,line.row_id,-units,sid,who,p_request,'sale_pick');
      else
        units:=minimus_private.quantity(p_data->'qty');
        if sale.status not in ('sold','open') or units=0 or units>line.picked-line.returned then raise exception 'SALE_STATE'; end if;
        if sale.status='open' and target<>line.box_id and exists(
          select 1 from public.warehouse_boxes where id=line.box_id and deleted_at is null
        ) then raise exception 'SALE_WRONG_BOX'; end if;
        update minimus_private.sale_lines set returned=case when sale.status='sold' then returned+units else returned end,
          picked=case when sale.status='open' then picked-units else picked end,
          box_id=case when sale.status='open' then target else box_id end,
          box_label=case when sale.status='open' then picked_box.label else box_label end,
          location=case when sale.status='open' then picked_box.location else location end
        where id=line.id;
        perform minimus_private.change_box_stock(target,line.row_id,units,sid,who,p_request,'sale_return');
      end if;
    elsif p_action='deliver' then
      if sale.status<>'open' or exists(select 1 from minimus_private.sale_lines where order_id=sale.id and picked<>qty)
        then raise exception 'SALE_STATE'; end if;
      update minimus_private.sale_orders set status='sold',closed_at=clock_timestamp() where id=sale.id;
    elsif p_action='cancel' then
      if sale.status<>'open' or exists(select 1 from minimus_private.sale_lines where order_id=sale.id and picked>0)
        then raise exception 'SALE_STATE'; end if;
      update minimus_private.sale_orders set status='cancelled',closed_at=clock_timestamp() where id=sale.id;
    else raise exception 'INVALID_INPUT';
    end if;
  end if;
  select sum(qty)::integer into log_qty from minimus_private.sale_lines where order_id=sale.id;
  insert into minimus_private.sale_log(order_id,line_id,action,box_id,box_label,qty,operator)
    values(sale.id,line.id,p_action,target,case when target is not null then picked_box.label end,
      case when line.id is null then log_qty else units end,who);
  receipt:=jsonb_build_object('order',sale.id);
  update public.operation_receipts set result=receipt where actor=auth.uid() and request_id=p_request;
  return receipt;
end $$;

create function public.sales_snapshot(p_order uuid default null,p_query text default '') returns jsonb
language sql stable security definer set search_path='' as $$
  with orders as (
    select o.*,coalesce((select jsonb_agg(to_jsonb(l)||jsonb_build_object('product_id',l.sku,
      'product_name',r.product_name,'color',r.color,'size',r.size,'photo_version',p.photo_version,
      'codes',jsonb_build_array(l.sku) || coalesce((select jsonb_agg(c.code)
        from public.product_codes c where c.product_id=l.sku),'[]'::jsonb)
        || case when r.provisional_code is null then '[]'::jsonb else jsonb_build_array(r.provisional_code) end,
      'current_box_label',b.label) order by l.location,l.box_label,r.product_name,l.sku)
      from minimus_private.sale_lines l join public.inventory_rows r on r.id=l.row_id
      join public.warehouse_boxes b on b.id=l.box_id
      left join public.product_photos p on p.product_id=l.sku where l.order_id=o.id),'[]'::jsonb) lines,
      case when p_order is not null then coalesce((select jsonb_agg(to_jsonb(l) order by l.id)
        from minimus_private.sale_log l where l.order_id=o.id),'[]'::jsonb) end as logs
    from minimus_private.sale_orders o
    where (p_order is not null and o.id=p_order) or (p_order is null and (
      btrim(p_query)='' or strpos(lower(o.reference||' SO-'||o.number),lower(btrim(p_query)))>0
    ))
    order by (o.status='open') desc,o.number desc limit 100
  ), boxes as (
    select b.id,b.label,b.location,exists(select 1 from public.warehouse_box_counts d
      join public.inventory_sessions s on s.id=d.session_id and s.status='active'
      where d.box_id=b.id and d.status='draft') as counting
    from public.warehouse_boxes b where b.deleted_at is null
  ), stock as (
    select b.id box_id,b.label box_label,b.location,c.sku product_id,r.product_name,r.color,r.size,p.photo_version,
      c.qty,c.qty-minimus_private.box_reserved(c.box_id,c.sku) available
    from public.warehouse_box_contents c join boxes b on b.id=c.box_id and not b.counting
    join public.inventory_rows r on r.id=c.row_id left join public.product_photos p on p.product_id=c.sku
    where p_order is null and btrim(p_query)=''
  )
  select jsonb_build_object('orders',coalesce((select jsonb_agg(to_jsonb(o) order by (o.status='open') desc,o.number desc) from orders o),'[]'::jsonb),
    'boxes',coalesce((select jsonb_agg(to_jsonb(b) order by b.location,b.label) from boxes b where not b.counting),'[]'::jsonb),
    'stock',coalesce((select jsonb_agg(to_jsonb(s) order by s.product_name,s.location,s.box_label) from stock s),'[]'::jsonb))
  where public.warehouse_role() is not null
$$;

revoke all on function public.sales_write(uuid,text,jsonb),public.sales_snapshot(uuid,text) from public,anon;
grant execute on function public.sales_write(uuid,text,jsonb),public.sales_snapshot(uuid,text) to authenticated;

commit;
