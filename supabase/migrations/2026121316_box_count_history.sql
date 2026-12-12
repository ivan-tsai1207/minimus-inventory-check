begin;

-- Past receipts do not identify the scanned product. Record only actual operations saved from this migration onward.
alter table public.warehouse_box_counts
  add column history_root uuid references public.warehouse_box_counts(id);
alter table public.popup_pack_boxes add column confirmed_count_id uuid;

create table minimus_private.box_count_operations (
  id bigint generated always as identity primary key,
  box_id uuid not null,
  event_id integer,
  count_id uuid not null,
  product_id text not null,
  delta smallint not null check (delta in (-1,1)),
  recorded_at timestamptz not null default clock_timestamp()
);
create index box_count_operations_lookup
  on minimus_private.box_count_operations(box_id,product_id,id desc);

create or replace function public.warehouse_box_write(p_request uuid, p_action text, p_data jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  who text;
  receipt jsonb;
  box public.warehouse_boxes;
  draft public.warehouse_box_counts;
  item public.inventory_rows;
  sid uuid;
  previous_count uuid;
  previous_history_root uuid;
  tag text;
  delta record;
  old_item jsonb;
begin
  who:=minimus_private.require_writer();
  receipt:=minimus_private.claim(p_request,'box/'||p_action,p_data);
  if receipt is not null then return receipt; end if;

  if p_action='create' then
    insert into public.warehouse_boxes(location,label)
    values(p_data->>'location', btrim(p_data->>'label')) returning * into box;
  else
    sid:=(p_data->>'session')::uuid;
    -- Share the warehouse count lock with regular scans, edits and closing.
    perform 1 from public.inventory_sessions where id=sid and status='active' for update;
    if not found then raise exception 'SESSION_CLOSED'; end if;
    select * into box from public.warehouse_boxes where id=(p_data->>'box')::uuid for update;
    if not found then raise exception 'ROW_MISSING'; end if;

    if p_action in ('begin','resume') then
      if p_action='resume' then
        if box.deleted_at is not null then raise exception 'BOX_REMOVED'; end if;
        if box.revision is distinct from minimus_private.quantity(p_data->'version')
        then raise exception 'STALE'; end if;
        -- Only a box already counted this round may carry its counts forward.
        if not exists (select 1 from public.warehouse_box_counts
            where box_id=box.id and session_id=sid and status='confirmed' and not transfer)
        then raise exception 'STALE'; end if;
        select coalesce(history_root,id) into strict previous_history_root
        from public.warehouse_box_counts
        where box_id=box.id and session_id=sid and status='confirmed' and not transfer
        order by confirmed_at desc,id desc limit 1;
        select id into strict previous_count from public.warehouse_box_counts
        where box_id=box.id and session_id=sid and status='confirmed'
        order by confirmed_at desc,id desc limit 1;
      end if;

      insert into public.warehouse_box_counts(box_id,session_id,history_root)
      values(box.id,sid,previous_history_root)
      on conflict do nothing returning * into draft;
      if found then
        if p_action='resume' then
          insert into public.warehouse_box_items(count_id,row_id,qty)
          select draft.id,row_id,qty from public.warehouse_box_items where count_id=previous_count;
        end if;
      else
        select * into strict draft from public.warehouse_box_counts
        where box_id=box.id and session_id=sid and status='draft';
      end if;
    else
      select * into draft from public.warehouse_box_counts
      where id=(p_data->>'count')::uuid and box_id=box.id and session_id=sid and status='draft';
      if not found then raise exception 'BOX_COUNT_CLOSED'; end if;
      if p_action in ('subtract','finish','discard')
         and draft.revision is distinct from minimus_private.quantity(p_data->'version')
      then raise exception 'STALE'; end if;

      if p_action in ('scan','subtract') then
        select * into item from public.inventory_rows
        where id=(p_data->>'row')::uuid and session_id=sid;
        if not found then raise exception 'ROW_MISSING'; end if;
        if p_action='scan' then
          tag:=btrim(p_data->>'code');
          if tag is null or (tag<>item.product_id and tag is distinct from item.provisional_code
            and not exists (select 1 from public.product_codes where code=tag and product_id=item.product_id))
          then raise exception 'INVALID_CODE'; end if;
          insert into public.warehouse_box_items as stored(count_id,row_id,qty)
          values(draft.id,item.id,1)
          on conflict (count_id,row_id) do update set qty=stored.qty+1;
        else
          delete from public.warehouse_box_items where count_id=draft.id and row_id=item.id and qty=1;
          if not found then
            update public.warehouse_box_items set qty=qty-1 where count_id=draft.id and row_id=item.id and qty>1;
            if not found then raise exception 'ROW_MISSING'; end if;
          end if;
        end if;
        update public.warehouse_box_counts set revision=revision+1 where id=draft.id;
        insert into minimus_private.box_count_operations(box_id,count_id,product_id,delta)
        values(box.id,draft.id,item.product_id,case when p_action='scan' then 1 else -1 end);
      elsif p_action='discard' then
        update public.warehouse_box_counts set status='discarded' where id=draft.id;
      elsif p_action='finish' then
        if not exists (select 1 from public.warehouse_box_items where count_id=draft.id)
           and (p_data->'empty') is distinct from 'true'::jsonb
        then raise exception 'BOX_CONFIRM_EMPTY'; end if;
        select id into previous_count from public.warehouse_box_counts
        where box_id=box.id and session_id=sid and status='confirmed'
        order by confirmed_at desc,id desc limit 1;

        for delta in
          select row_id,sum(change)::integer as change from (
            select row_id,qty as change from public.warehouse_box_items where count_id=draft.id
            union all
            select row_id,-qty as change from public.warehouse_box_items where count_id=previous_count
          ) changes group by row_id having sum(change)<>0 order by row_id
        loop
          select * into strict item from public.inventory_rows where id=delta.row_id and session_id=sid for update;
          old_item:=to_jsonb(item);
          update public.inventory_rows
          set qty=qty+delta.change, box_qty=box_qty+delta.change, counted=true, version=version+1,
              status=case when expected_qty is not null and qty+delta.change<>expected_qty then 'warn' else 'done' end,
              scan_date=(now() at time zone 'Asia/Taipei')::date, last_edited_by=who, last_edited_at=now()
          where id=item.id returning * into item;
          insert into public.audit_log(row_id,action,from_value,to_value,operator,request_id)
          values(item.id,'box_finish',old_item::text,(to_jsonb(item) || jsonb_build_object('box',box.location||' '||box.label))::text,who,p_request);
        end loop;
        update public.warehouse_box_counts set status='confirmed',confirmed_at=clock_timestamp() where id=draft.id;
      else
        raise exception 'INVALID_INPUT';
      end if;
    end if;
    -- Invalidate warehouse completion prompts when draft status or totals change.
    if p_action in ('begin','resume','finish','discard') then
      update public.inventory_sessions set revision=revision+1 where id=sid;
    end if;
  end if;

  receipt:=jsonb_build_object('box',box.id,'count',draft.id);
  update public.operation_receipts set result=receipt where actor=auth.uid() and request_id=p_request;
  return receipt;
end $$;

create or replace function public.activity_packing_write(p_request uuid, p_action text, p_data jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  event_key integer;
  event public.popup_event;
  box public.popup_pack_boxes;
  pick_version integer;
  receipt jsonb;
  item jsonb;
  sku_to_pack text;
  code_to_scan text;
  qty integer;
  columns jsonb;
  quantities jsonb;
  expected_count bigint;
  has_quantity boolean;
  imported integer:=0;
begin
  perform minimus_private.require_writer();
  receipt:=minimus_private.claim(p_request,'packing/'||p_action,p_data);
  if receipt is not null then return receipt; end if;
  event_key:=minimus_private.quantity(p_data->'eventId');
  select * into event from public.popup_event where id=event_key for update;
  if not found then raise exception 'ROW_MISSING'; end if;
  if event.archived_at is not null then raise exception 'ARCHIVED'; end if;

  if p_action='import' then
    select version into pick_version from public.popup_pick_lists where event_id=event_key;
    if coalesce(pick_version,0)<>minimus_private.quantity(p_data->'version') then raise exception 'STALE'; end if;
    if exists(select 1 from public.popup_pack_boxes where event_id=event_key and draft is not null)
      then raise exception 'BOX_DRAFT_OPEN'; end if;
    if jsonb_typeof(p_data->'items') is distinct from 'array'
       or jsonb_array_length(p_data->'items') not between 1 and 5000
      then raise exception 'INVALID_INPUT'; end if;

    columns:=coalesce(p_data->'quantityColumns','[]'::jsonb);
    if jsonb_typeof(columns) is distinct from 'array' then raise exception 'INVALID_INPUT'; end if;
    if jsonb_array_length(columns)>200 or exists (
      select 1 from jsonb_array_elements(columns) as c(column_data)
      where jsonb_typeof(column_data->'name') is distinct from 'string'
        or length(btrim(column_data->>'name')) not between 1 and 500
        or jsonb_typeof(column_data->'includeInPacking') is distinct from 'boolean'
    ) then raise exception 'INVALID_INPUT'; end if;

    insert into public.popup_pick_lists(event_id,version,quantity_columns) values(event_key,1,columns)
    on conflict (event_id) do update set version=popup_pick_lists.version+1, imported_at=now(),
      quantity_columns=excluded.quantity_columns;
    -- Keep product identities referenced by previously confirmed boxes.
    update public.popup_pick_items set expected=null,quantities='[]'::jsonb where event_id=event_key;
    delete from public.popup_pick_codes where event_id=event_key;
    for item in select value from jsonb_array_elements(p_data->'items') loop
      if columns='[]'::jsonb then
        quantities:='[]'::jsonb;
        expected_count:=minimus_private.quantity(item->'expected');
        if expected_count=0 then continue; end if;
      else
        quantities:=item->'quantities';
        if jsonb_typeof(quantities) is distinct from 'array' then raise exception 'INVALID_QTY'; end if;
        if jsonb_array_length(quantities)<>jsonb_array_length(columns) then raise exception 'INVALID_QTY'; end if;
        select coalesce(sum(v.quantity) filter (where (c.column_data->>'includeInPacking')::boolean),0), bool_or(v.quantity>0)
        into expected_count,has_quantity
        from jsonb_array_elements(columns) with ordinality as c(column_data,position)
        join (
          select minimus_private.quantity(quantity_data) as quantity, position
          from jsonb_array_elements(quantities) with ordinality as q(quantity_data,position)
        ) v using (position);
        if not has_quantity then continue; end if;
        if expected_count>2147483647 then raise exception 'INVALID_QTY'; end if;
      end if;
      sku_to_pack:=btrim(item->>'id');
      if jsonb_typeof(item->'id') is distinct from 'string'
         or length(sku_to_pack) not between 1 and 200 or nullif(btrim(item->>'name'),'') is null
         or sku_to_pack ~* '^[+-]?[0-9]+([.][0-9]+)?e[+-]?[0-9]+$'
         or exists (select 1 from public.popup_pick_items i where i.event_id=event_key and i.sku=sku_to_pack
           and (i.expected is not null or i.quantities<>'[]'::jsonb))
        then raise exception 'INVALID_PRODUCT'; end if;
      code_to_scan:=nullif(btrim(item->>'barcode'),'');
      if code_to_scan is not null and (jsonb_typeof(item->'barcode')<>'string'
        or length(code_to_scan)>200 or code_to_scan ~* '^[+-]?[0-9]+([.][0-9]+)?e[+-]?[0-9]+$')
        then raise exception 'INVALID_CODE'; end if;
      insert into public.popup_pick_items(event_id,sku,name,color,size,expected,quantities)
      values(event_key,sku_to_pack,btrim(item->>'name'),coalesce(btrim(item->>'color'),''),
        coalesce(btrim(item->>'size'),''),nullif(expected_count,0)::integer,quantities)
      on conflict (event_id,sku) do update set name=excluded.name,color=excluded.color,size=excluded.size,
        expected=excluded.expected,quantities=excluded.quantities;
      imported:=imported+1;
    end loop;
    if imported=0 then raise exception 'EMPTY_PICK_LIST'; end if;

    -- Materialize all recognized labels. Reject ambiguous codes rather than counting a different SKU.
    begin
      insert into public.popup_pick_codes(event_id,code,sku)
        select event_key,sku,sku from public.popup_pick_items where event_id=event_key and expected>0
        union
        select event_key,btrim(v->>'barcode'),btrim(v->>'id')
          from jsonb_array_elements(p_data->'items') lines(v)
          join public.popup_pick_items i on i.event_id=event_key and i.sku=btrim(v->>'id')
            and i.expected>0 and (case when columns='[]'::jsonb then
              i.expected::text=v->>'expected' else i.quantities=v->'quantities' end)
          where nullif(btrim(v->>'barcode'),'') is not null
        union
        select event_key,c.code,i.sku from public.popup_pick_items i join public.product_codes c on c.product_id=i.sku
          where i.event_id=event_key and i.expected>0
        union
        select event_key,c.code,i.sku from public.popup_pick_items i join public.popup_codes c on c.event_id=i.event_id and c.sku=i.sku
          where i.event_id=event_key and i.expected>0;
    exception when unique_violation then
      raise exception 'CODE_CONFLICT';
    end;
  elsif p_action='create' then
    insert into public.popup_pack_boxes(event_id,label) values(event_key,btrim(p_data->>'label')) returning * into box;
  else
    select * into box from public.popup_pack_boxes where event_id=event_key and id=(p_data->>'box')::uuid;
    if not found then raise exception 'ROW_MISSING'; end if;
    if p_action='begin' then
      if not exists (select 1 from public.popup_pick_lists where event_id=event_key) then raise exception 'PICK_LIST_REQUIRED'; end if;
      update public.popup_pack_boxes set draft='{}', draft_id=gen_random_uuid(), revision=revision+1
        where id=box.id and draft is null;
    else
      if box.draft_id is null or box.draft_id is distinct from (p_data->>'count')::uuid
        then raise exception 'BOX_COUNT_CLOSED'; end if;
      if p_action in ('finish','discard','subtract') then
        if box.revision is distinct from minimus_private.quantity(p_data->'version') then raise exception 'STALE'; end if;
      end if;
      if p_action='scan' then
        code_to_scan:=btrim(p_data->>'code');
        select c.sku into sku_to_pack from public.popup_pick_codes c
          join public.popup_pick_items i using (event_id,sku)
          where c.event_id=event_key and c.code=code_to_scan and i.expected>0;
        if sku_to_pack is null then raise exception 'PICK_UNKNOWN'; end if;
        if sku_to_pack is distinct from p_data->>'row' then raise exception 'STALE'; end if;
        qty:=coalesce((box.draft->>sku_to_pack)::integer,0)+1;
        update public.popup_pack_boxes
          set draft=draft||jsonb_build_object(sku_to_pack,qty),revision=revision+1 where id=box.id;
        insert into minimus_private.box_count_operations(box_id,event_id,count_id,product_id,delta)
        values(box.id,event_key,box.draft_id,sku_to_pack,1);
      elsif p_action='subtract' then
        sku_to_pack:=p_data->>'row';
        qty:=(box.draft->>sku_to_pack)::integer;
        if qty is null then raise exception 'ROW_MISSING'; end if;
        update public.popup_pack_boxes set revision=revision+1,
          draft=case when qty=1 then draft-sku_to_pack else draft||jsonb_build_object(sku_to_pack,qty-1) end where id=box.id;
        insert into minimus_private.box_count_operations(box_id,event_id,count_id,product_id,delta)
        values(box.id,event_key,box.draft_id,sku_to_pack,-1);
      elsif p_action='finish' then
        if box.draft='{}'::jsonb and p_data->'empty' is distinct from 'true'::jsonb then raise exception 'BOX_CONFIRM_EMPTY'; end if;
        update public.popup_pack_boxes
          set contents=draft,confirmed_count_id=draft_id,draft=null,draft_id=null,
              confirmed_at=clock_timestamp(),revision=revision+1 where id=box.id;
      elsif p_action='discard' then
        update public.popup_pack_boxes set draft=null,draft_id=null,revision=revision+1 where id=box.id;
      else
        raise exception 'INVALID_INPUT';
      end if;
    end if;
  end if;
  receipt:=jsonb_build_object('activity',event_key,'box',box.id);
  update public.operation_receipts set result=receipt where actor=auth.uid() and request_id=p_request;
  return receipt;
end $$;

create function public.box_item_count_history(
  p_box uuid,p_event integer,p_draft uuid,p_sku text,p_before bigint default null
) returns table(id text,delta smallint,recorded_at timestamptz)
language sql stable security definer set search_path='' as $$
  with member as (select public.warehouse_role() as role_name),
  warehouse_count as (
    select c.id,coalesce(c.history_root,c.id) as root
    from public.warehouse_box_counts c
    join public.warehouse_boxes b on b.id=c.box_id and b.deleted_at is null
    where p_event is null and b.id=p_box and not c.transfer and (
      (p_draft is null and c.status='confirmed') or
      (p_draft=c.id and c.status='draft' and exists (
        select 1 from public.inventory_sessions s where s.id=c.session_id and s.status='active'
      ))
    )
    order by c.confirmed_at desc,c.id desc limit 1
  ), activity_count as (
    select case when p_draft is null then b.confirmed_count_id else b.draft_id end as id
    from public.popup_pack_boxes b
    join public.popup_event e on e.id=b.event_id and e.deleted_at is null
    where b.id=p_box and b.event_id=p_event and b.deleted_at is null
      and (p_draft is null or (b.draft_id=p_draft and e.archived_at is null))
  )
  select o.id::text,o.delta,o.recorded_at
  from minimus_private.box_count_operations o
  where (select role_name is not null from member)
    and o.box_id=p_box and o.product_id=p_sku and o.event_id is not distinct from p_event
    and (p_before is null or o.id<p_before)
    and (
      (p_event is not null and o.count_id=(select a.id from activity_count a)) or
      (p_event is null and exists (
        select 1 from warehouse_count latest
        join public.warehouse_box_counts c on c.id=o.count_id
        where coalesce(c.history_root,c.id)=latest.root
          and (c.status='confirmed' or c.id=latest.id)
      ))
    )
  order by o.id desc limit 26
$$;
revoke all on function public.box_item_count_history(uuid,integer,uuid,text,bigint) from public,anon;
grant execute on function public.box_item_count_history(uuid,integer,uuid,text,bigint) to authenticated;

commit;
