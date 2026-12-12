begin;

alter table public.popup_pick_lists
  add column quantity_columns jsonb not null default '[]'::jsonb;
alter table public.popup_pick_items
  add column quantities jsonb not null default '[]'::jsonb;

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
      elsif p_action='subtract' then
        sku_to_pack:=p_data->>'row';
        qty:=(box.draft->>sku_to_pack)::integer;
        if qty is null then raise exception 'ROW_MISSING'; end if;
        update public.popup_pack_boxes set revision=revision+1,
          draft=case when qty=1 then draft-sku_to_pack else draft||jsonb_build_object(sku_to_pack,qty-1) end where id=box.id;
      elsif p_action='finish' then
        if box.draft='{}'::jsonb and p_data->'empty' is distinct from 'true'::jsonb then raise exception 'BOX_CONFIRM_EMPTY'; end if;
        update public.popup_pack_boxes
          set contents=draft,draft=null,draft_id=null,confirmed_at=clock_timestamp(),revision=revision+1 where id=box.id;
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
      coalesce((select jsonb_agg(c.code order by c.code) from public.popup_pick_codes c where c.event_id=p_event and c.sku=i.sku),'[]'::jsonb) as codes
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
      from catalog i where i.expected>0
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
