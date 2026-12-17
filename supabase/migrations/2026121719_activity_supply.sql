begin;

alter table public.popup_movements
  add column activity_box_id uuid references public.popup_pack_boxes(id),
  add column activity_box_label text,
  add column activity_box_revision integer,
  add column warehouse_box_id uuid references public.warehouse_boxes(id),
  add column warehouse_box_label text;
alter table minimus_private.activity_pickups
  add column supply_movement_id uuid references public.popup_movements(id);

create table minimus_private.activity_box_reductions (
  box_id uuid not null references public.popup_pack_boxes(id),
  sku text not null,
  box_revision integer not null,
  primary key (box_id,sku)
);

-- A recount or box-to-box move can consume a receipt in this box. A linked
-- reversal already identifies its own receipt and cannot consume any other one.
create function minimus_private.record_activity_box_reduction() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  insert into minimus_private.activity_box_reductions(box_id,sku,box_revision)
    select new.id,item.key,new.revision
    from jsonb_each_text(old.contents) as item
    where item.value::integer>coalesce((new.contents->>item.key)::integer,0)
      and not exists(select 1 from public.popup_movements m
        where m.event_id=new.event_id and m.activity_box_id=new.id and m.sku=item.key
          and m.activity_box_revision=new.revision and m.reverses is not null)
  on conflict (box_id,sku) do update set box_revision=excluded.box_revision;
  return null;
end $$;
create trigger record_activity_box_reduction after update of contents on public.popup_pack_boxes
  for each row when (old.contents is distinct from new.contents)
  execute function minimus_private.record_activity_box_reduction();

-- Earlier imports and manual movements retain their original labels and quantities.
create function minimus_private.record_activity_supply(p_event integer,p_box public.popup_pack_boxes,
  p_source public.warehouse_boxes,p_sku text,p_name text,p_color text,p_size text,p_code text,
  p_origin text,p_qty integer,p_who text,p_request uuid,p_box_revision integer) returns uuid
language plpgsql set search_path='' as $$
declare
  aliases text[];
  recorded uuid;
begin
  if p_sku is null or length(p_sku) not between 1 and 200
    or p_sku ~* '^[+-]?[0-9]+([.][0-9]+)?e[+-]?[0-9]+$'
    or p_name is null or length(p_name) not between 1 and 240
    or length(coalesce(p_color,''))>120 or length(coalesce(p_size,''))>120 then raise exception 'INVALID_PRODUCT'; end if;
  if p_code is not null and (length(p_code)>200 or p_code ~* '^[+-]?[0-9]+([.][0-9]+)?e[+-]?[0-9]+$')
    then raise exception 'INVALID_CODE'; end if;
  insert into public.popup_pick_lists(event_id,version) values(p_event,1) on conflict (event_id) do nothing;
  insert into public.popup_items(event_id,sku,name,color,size)
    values(p_event,p_sku,p_name,coalesce(p_color,''),coalesce(p_size,'')) on conflict (event_id,sku) do nothing;
  insert into public.popup_pick_items(event_id,sku,name,color,size)
    select event_id,sku,name,color,size from public.popup_items where event_id=p_event and sku=p_sku
    on conflict (event_id,sku) do nothing;
  select array_agg(mapped.code) into aliases from (
    select unnest(array[p_sku,p_code]) as code
    union select c.code from public.product_codes c where c.product_id=p_sku
  ) mapped where mapped.code is not null;
  if exists(select 1 from public.popup_pick_codes where event_id=p_event and code=any(aliases) and sku<>p_sku)
    or exists(select 1 from public.popup_codes where event_id=p_event and code=any(aliases) and sku<>p_sku)
    then raise exception 'CODE_CONFLICT'; end if;
  insert into public.popup_codes(event_id,code,sku)
    select p_event,code,p_sku from unnest(aliases) code
    on conflict (event_id,code) do nothing;
  insert into public.popup_pick_codes(event_id,code,sku)
    select p_event,code,p_sku from unnest(aliases) code
    on conflict (event_id,code) do nothing;
  insert into public.popup_movements(event_id,sku,source,from_loc,to_loc,qty,occurred_at,operator,request_id,
    activity_box_id,activity_box_label,activity_box_revision,warehouse_box_id,warehouse_box_label)
  values(p_event,p_sku,p_origin,'origin','warehouse',p_qty,clock_timestamp(),p_who,p_request,
    p_box.id,p_box.label,p_box_revision,p_source.id,p_source.label) returning id into recorded;
  update public.popup_items set version=version+1 where event_id=p_event and sku=p_sku;
  update public.popup_event set revision=revision+1 where id=p_event;
  return recorded;
end $$;

create function minimus_private.record_count_activity_pickup() returns trigger
language plpgsql set search_path='' as $$
declare
  warehouse public.warehouse_boxes;
  packing public.popup_pack_boxes;
  item public.inventory_rows;
  recorded uuid;
begin
  select * into strict warehouse from public.warehouse_boxes where id=new.source_box;
  select * into strict packing from public.popup_pack_boxes where id=new.target_box;
  select * into strict item from public.inventory_rows where id=new.source_row;
  recorded:=minimus_private.record_activity_supply(new.event_id,packing,warehouse,new.sku,item.product_name,
    item.color,item.size,item.provisional_code,'tw',1,minimus_private.require_writer(),new.request_id,packing.revision);
  update minimus_private.activity_pickups set supply_movement_id=recorded
    where actor=new.actor and request_id=new.request_id;
  return null;
end $$;
create trigger record_count_activity_pickup after insert on minimus_private.activity_pickups
  for each row execute function minimus_private.record_count_activity_pickup();

create function public.activity_supply_product(p_event integer,p_code text) returns jsonb
language sql stable security invoker set search_path='' as $$
  with matched as (
    select coalesce(
      (select sku from public.popup_pick_codes where event_id=p_event and code=p_code),
      (select sku from public.popup_codes where event_id=p_event and code=p_code),
      (select product_id from public.product_codes where code=p_code),
      p_code
    ) as sku
  ), product as (
    select i.sku,i.name,i.color,i.size,1 as rank from public.popup_items i
      join matched m on m.sku=i.sku where i.event_id=p_event
    union all
    select i.sku,i.name,i.color,i.size,2 from public.popup_pick_items i
      join matched m on m.sku=i.sku where i.event_id=p_event
    union all
    select p.id,p.name,p.color,p.size,3 from public.products p join matched m on m.sku=p.id
  )
  select jsonb_build_object('product_id',product.sku,'product_name',product.name,'color',product.color,
    'size',product.size,'photo_version',photo.photo_version)
  from product left join public.product_photos photo on photo.product_id=product.sku
  where exists(select 1 from public.popup_event e where e.id=p_event and e.deleted_at is null)
  order by product.rank limit 1
$$;
revoke all on function public.activity_supply_product(integer,text) from public,anon;
grant execute on function public.activity_supply_product(integer,text) to authenticated;

create function public.activity_box_supply(p_request uuid,p_action text,p_data jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  who text;
  receipt jsonb;
  sid uuid;
  event public.popup_event;
  warehouse public.warehouse_boxes;
  packing public.popup_pack_boxes;
  movement public.popup_movements;
  item record;
  product record;
  event_key integer;
  packing_id uuid;
  target uuid;
  item_sku text;
  tag text;
  units integer;
  moved integer:=0;
begin
  who:=minimus_private.require_writer(p_action='undo_supply');
  receipt:=minimus_private.claim(p_request,
    case p_action when 'transfer' then 'box/activity_transfer' when 'undo_supply' then 'event/undo_supply'
      else 'packing/'||p_action end,p_data);
  if receipt is not null then return receipt; end if;
  event_key:=minimus_private.quantity(p_data->'eventId');
  if p_action='undo_supply' then
    select * into movement from public.popup_movements where id=(p_data->>'movement')::uuid and popup_movements.event_id=event_key;
    if not found or movement.activity_box_id is null or movement.from_loc<>'origin' or movement.reverses is not null
      then raise exception 'ROW_MISSING'; end if;
    packing_id:=movement.activity_box_id;
  else
    packing_id:=(case when p_action='transfer' then p_data->>'target' else p_data->>'box' end)::uuid;
  end if;
  if p_action='transfer' or movement.warehouse_box_id is not null then
    select id into sid from public.inventory_sessions where status='active' for update;
    select * into warehouse from public.warehouse_boxes where deleted_at is null
      and id=coalesce(movement.warehouse_box_id,(p_data->>'box')::uuid) for update;
    if not found then raise exception 'BOX_REMOVED'; end if;
    if p_action='transfer' and warehouse.revision is distinct from minimus_private.quantity(p_data->'version')
      then raise exception 'STALE'; end if;
  end if;
  select * into event from public.popup_event where id=event_key and deleted_at is null for update;
  if not found then raise exception 'EVENT_REMOVED'; end if;
  if event.archived_at is not null then raise exception 'ARCHIVED'; end if;
  select * into packing from public.popup_pack_boxes b where b.event_id=event.id and b.id=packing_id and b.deleted_at is null;
  if not found then raise exception 'BOX_REMOVED'; end if;
  if packing.draft is not null then raise exception 'BOX_DRAFT_OPEN'; end if;
  if p_action<>'undo_supply' and packing.revision is distinct from minimus_private.quantity(p_data->'targetVersion')
    then raise exception 'STALE'; end if;

  if p_action='transfer' then
    item_sku:=nullif(btrim(p_data->>'sku'),'');
    if item_sku is not null then units:=minimus_private.quantity(p_data->'qty'); end if;
    for item in select c.*,r.product_name,r.color,r.size,r.provisional_code
      from public.warehouse_box_contents c join public.inventory_rows r on r.id=c.row_id
      where c.box_id=warehouse.id and (p_data->>'all'='true' or c.sku=item_sku) order by c.sku
    loop
      units:=case when p_data->>'all'='true' then item.qty else units end;
      if units is null or units<1 then raise exception 'INVALID_QTY'; end if;
      perform minimus_private.change_box_stock(warehouse.id,item.row_id,-units,sid,who,p_request,'pickup_activity');
      perform minimus_private.record_activity_supply(event.id,packing,warehouse,item.sku,item.product_name,
        item.color,item.size,item.provisional_code,'tw',units,who,p_request,packing.revision+1);
      packing.contents:=packing.contents||jsonb_build_object(item.sku,coalesce((packing.contents->>item.sku)::integer,0)+units);
      moved:=moved+units;
    end loop;
    if moved=0 then raise exception 'BOX_INSUFFICIENT'; end if;
  elsif p_action='receive_japan' then
    units:=minimus_private.quantity(p_data->'qty');
    if units=0 then raise exception 'INVALID_QTY'; end if;
    tag:=nullif(btrim(p_data->>'code'),'');
    item_sku:=public.activity_supply_product(event.id,tag)->>'product_id';
    if item_sku is not null and coalesce(nullif(btrim(p_data->>'sku'),''),item_sku)<>item_sku
      then raise exception 'CODE_CONFLICT'; end if;
    item_sku:=coalesce(item_sku,nullif(btrim(p_data->>'sku'),''),tag);
    select x.name,x.color,x.size into product from (
      select i.name,i.color,i.size,1 as rank from public.popup_items i where i.event_id=event.id and i.sku=item_sku
      union all select i.name,i.color,i.size,2 from public.popup_pick_items i where i.event_id=event.id and i.sku=item_sku
      union all select i.name,i.color,i.size,3 from public.products i where i.id=item_sku
    ) x order by x.rank limit 1;
    perform minimus_private.record_activity_supply(event.id,packing,warehouse,item_sku,
      coalesce(product.name,nullif(btrim(p_data->>'name'),'')),coalesce(product.color,btrim(p_data->>'color')),
      coalesce(product.size,btrim(p_data->>'size')),tag,'jp',units,who,p_request,packing.revision+1);
    packing.contents:=packing.contents||jsonb_build_object(item_sku,coalesce((packing.contents->>item_sku)::integer,0)+units);
    moved:=units;
  elsif p_action='undo_supply' then
    if nullif(btrim(p_data->>'note'),'') is null then raise exception 'REASON_REQUIRED'; end if;
    if exists(select 1 from public.popup_movements where reverses=movement.id) then raise exception 'ALREADY_REVERSED'; end if;
    if exists(select 1 from minimus_private.activity_box_reductions c
        where c.box_id=packing.id and c.sku=movement.sku and c.box_revision>movement.activity_box_revision)
      or exists(select 1 from public.popup_movements m
        where m.event_id=event.id and m.sku=movement.sku and m.source=movement.source
          and m.from_loc=movement.to_loc and m.to_loc<>'origin' and m.occurred_at>=movement.occurred_at
          and m.reverses is null and not exists(select 1 from public.popup_movements r where r.reverses=m.id))
      then raise exception 'ACTIVITY_SUPPLY_ALREADY_USED'; end if;
    if coalesce((packing.contents->>movement.sku)::integer,0)<movement.qty
      or minimus_private.event_balance(event.id,movement.sku,movement.source,movement.to_loc)<movement.qty
      then raise exception 'BOX_INSUFFICIENT'; end if;
    if movement.warehouse_box_id is not null then
      select i.row_id into target from public.warehouse_box_contents i where i.box_id=warehouse.id and i.sku=movement.sku;
      if target is null then
        select r.id into target from public.inventory_rows r where r.product_id=movement.sku
          order by (r.session_id=sid) desc nulls last,r.last_edited_at desc nulls last,r.id limit 1;
      end if;
      if target is null then raise exception 'ROW_MISSING'; end if;
      perform minimus_private.change_box_stock(warehouse.id,target,movement.qty,sid,who,p_request,'return_activity');
    end if;
    insert into public.popup_movements(event_id,sku,source,from_loc,to_loc,qty,occurred_at,operator,request_id,reverses,note,
      activity_box_id,activity_box_label,activity_box_revision,warehouse_box_id,warehouse_box_label)
    values(event.id,movement.sku,movement.source,movement.to_loc,movement.from_loc,movement.qty,clock_timestamp(),who,p_request,movement.id,btrim(p_data->>'note'),
      packing.id,packing.label,packing.revision+1,warehouse.id,warehouse.label);
    units:=(packing.contents->>movement.sku)::integer-movement.qty;
    packing.contents:=case when units=0 then packing.contents-movement.sku else packing.contents||jsonb_build_object(movement.sku,units) end;
    update public.popup_items set version=version+1 where popup_items.event_id=event.id and popup_items.sku=movement.sku;
    update public.popup_event set revision=revision+1 where id=event.id;
    moved:=movement.qty;
  else raise exception 'INVALID_INPUT'; end if;
  update public.popup_pack_boxes set contents=packing.contents,revision=revision+1,confirmed_at=clock_timestamp() where id=packing.id;
  receipt:=jsonb_build_object('activity',event.id,'box',case when p_action='transfer' then warehouse.id else packing.id end,
    'target',packing.id,'qty',moved);
  update public.operation_receipts set result=receipt where actor=auth.uid() and request_id=p_request;
  return receipt;
end $$;

create function minimus_private.guard_activity_supply_reverse() returns trigger
language plpgsql set search_path='' as $$
begin
  if new.activity_box_id is null and exists(select 1 from public.popup_movements m
    where m.id=new.reverses and m.activity_box_id is not null) then raise exception 'ACTIVITY_SUPPLY_LINKED'; end if;
  return new;
end $$;
create trigger guard_activity_supply_reverse before insert on public.popup_movements
  for each row when (new.reverses is not null) execute function minimus_private.guard_activity_supply_reverse();

revoke all on function public.activity_box_supply(uuid,text,jsonb) from public,anon;
grant execute on function public.activity_box_supply(uuid,text,jsonb) to authenticated;

create or replace function minimus_private.activity_taiwan_shortage(p_event integer,p_sku text) returns integer
language sql stable set search_path='' as $$
  select greatest(0,least(
    case when jsonb_typeof(i.quantities)='array' then coalesce((
      select sum((i.quantities->>(c.ordinality-1)::integer)::bigint)
      from jsonb_array_elements(p.quantity_columns) with ordinality as c(col,ordinality)
      where c.col->'includeInPacking'='true'::jsonb and (
        c.col->'taiwan'='true'::jsonb or
        (not (c.col ? 'taiwan') and regexp_replace(c.col->>'name','[[:space:]　]+','','g')
          in ('台湾から持参','台灣から持参','台湾持参','台灣持参','台灣帶出','台灣帶來','台灣取用','台灣補取'))
      )
    ),0) else 0 end
    - greatest(0,-minimus_private.event_balance(p_event,p_sku,'tw','origin'))
    - (select count(*) from minimus_private.activity_pickups t
       where t.event_id=p_event and t.sku=p_sku and t.supply_movement_id is null),
    i.expected - coalesce((
      -- One box can have a confirmed list and a replacement in progress. Reserve the larger amount once.
      select sum(greatest(coalesce((b.contents->>p_sku)::integer,0),coalesce((b.draft->>p_sku)::integer,0)))
      from public.popup_pack_boxes b where b.event_id=p_event and b.deleted_at is null
    ),0)
  ))::integer
  from public.popup_pick_items i join public.popup_pick_lists p using(event_id)
  where i.event_id=p_event and i.sku=p_sku and i.expected>0
$$;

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
        select coalesce(
          (select c.sku from public.popup_pick_codes c join public.popup_pick_items i using (event_id,sku)
            where c.event_id=event_key and c.code=code_to_scan and i.expected>0),
          (select c.sku from public.popup_codes c join public.popup_pick_items i using (event_id,sku)
            where c.event_id=event_key and c.code=code_to_scan)
        ) into sku_to_pack;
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

create or replace function public.activity_packing_snapshot(p_event integer,p_box uuid default null)
returns jsonb language sql stable security invoker set search_path='' as $$
  with event as (select id,name,archived_at from public.popup_event where id=p_event),
  plan as (select version,imported_at,quantity_columns from public.popup_pick_lists where event_id=p_event),
  boxes as (
    select id,label,confirmed_at,draft_id,revision,draft,contents,
      case when draft_id is not null then 'draft' when confirmed_at is not null then 'confirmed' else 'pending' end progress
    from public.popup_pack_boxes where event_id=p_event and deleted_at is null and (p_box is null or id=p_box)
  ), chosen as (select * from boxes where id=p_box),
  totals as (
    select item.key sku, sum(item.value::integer) qty
    from boxes cross join lateral jsonb_each_text(contents) item
    where p_box is null group by item.key
  ), catalog as (
    select i.sku as id,i.sku as product_id,i.name as product_name,i.color,i.size,nullif(i.expected,0) as expected,i.quantities,p.photo_version,
      coalesce((select jsonb_agg(c.code order by c.code) from (
        select code from public.popup_pick_codes where event_id=p_event and sku=i.sku
        union select code from public.popup_codes where event_id=p_event and sku=i.sku
      ) c),'[]'::jsonb) as codes
    from public.popup_pick_items i left join public.product_photos p on p.product_id=i.sku
    where i.event_id=p_event
  ), payloads as (
    select chosen.id,chosen.revision,chosen.confirmed_at,v.state,v.entry_id,
      coalesce((select jsonb_agg((to_jsonb(i)-'expected'-'codes'-'quantities') || jsonb_build_object('qty',r.value::integer)
        order by i.product_name,i.id) from jsonb_each_text(v.items) r join catalog i on i.id=r.key),'[]'::jsonb) items
    from chosen cross join lateral (values ('draft',draft_id,draft),('confirmed',id,contents)) v(state,entry_id,items)
    where (v.state='draft' and draft_id is not null) or (v.state='confirmed' and confirmed_at is not null)
  )
  select jsonb_build_object(
    'event',to_jsonb(event),'session',case when event.archived_at is null and exists(select 1 from plan) then event.id::text end,
    'plan',(select to_jsonb(plan) from plan),
    'checklist',case when p_box is null then coalesce((
      select jsonb_agg((to_jsonb(i)-'codes') || jsonb_build_object('qty',coalesce(t.qty,0)) order by i.product_name,i.id)
      from catalog i left join totals t on t.sku=i.id where i.expected>0 or i.quantities<>'[]'::jsonb or t.qty>0
    ),'[]'::jsonb) end,
    'catalog',case when p_box is not null then coalesce((
      select jsonb_agg(jsonb_build_object('id',i.id,'product_id',i.product_id,'codes',i.codes))
      from catalog i where i.expected>0 or exists(select 1 from public.popup_items l where l.event_id=p_event and l.sku=i.product_id)
    ),'[]'::jsonb) end,
    'boxes',case when p_box is null then coalesce((
      select jsonb_agg(jsonb_build_object('id',b.id,'label',b.label,'confirmed_at',b.confirmed_at,'progress',b.progress,'revision',b.revision) order by b.label) from boxes b
    ),'[]'::jsonb) end,
    'box',(select jsonb_build_object('id',id,'label',label,'confirmed_at',confirmed_at,'progress',progress,'revision',revision) from chosen),
    'targets',case when p_box is not null and exists(select 1 from chosen where draft_id is null) then
      coalesce((select jsonb_agg(jsonb_build_object('id',id,'label',label,'confirmed_at',confirmed_at,
         'revision',revision,'progress',case when confirmed_at is null then 'pending' else 'confirmed' end) order by label)
        from public.popup_pack_boxes where event_id=p_event and id<>p_box and deleted_at is null and draft_id is null),'[]'::jsonb) end,
    'draft',(select jsonb_build_object('id',entry_id,'revision',revision,'items',items) from payloads where state='draft'),
    'confirmed',(select jsonb_build_object('id',entry_id,'revision',revision,'items',items,'confirmed_at',confirmed_at) from payloads where state='confirmed')
  ) from event
$$;

commit;
