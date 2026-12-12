begin;

create table public.popup_pick_lists (
  event_id integer primary key references public.popup_event(id),
  version integer not null,
  imported_at timestamptz not null default now()
);
create table public.popup_pick_items (
  event_id integer not null references public.popup_pick_lists(event_id),
  sku text not null,
  name text not null,
  color text not null,
  size text not null,
  expected integer check (expected >= 0),
  primary key (event_id,sku)
);
create table public.popup_pick_codes (
  event_id integer not null,
  code text not null,
  sku text not null,
  primary key (event_id,code),
  foreign key (event_id,sku) references public.popup_pick_items(event_id,sku)
);
create table public.popup_pack_boxes (
  id uuid primary key default gen_random_uuid(),
  event_id integer not null references public.popup_event(id),
  label text not null check (char_length(label) between 1 and 24 and label=btrim(label) and label !~ '[[:cntrl:]]'),
  revision integer not null default 0,
  draft_id uuid,
  draft jsonb,
  contents jsonb not null default '{}',
  confirmed_at timestamptz,
  unique (event_id,label),
  check ((draft is null) = (draft_id is null))
);

do $$
declare tbl text;
begin
  foreach tbl in array array['popup_pick_lists','popup_pick_items','popup_pick_codes','popup_pack_boxes'] loop
    execute format('alter table public.%I enable row level security',tbl);
    execute format('revoke all on public.%I from public, anon, authenticated',tbl);
    execute format('grant select on public.%I to authenticated',tbl);
    execute format('create policy active_member_read on public.%I for select to authenticated using ((select public.warehouse_role()) is not null)',tbl);
  end loop;
end $$;

create function public.activity_packing_write(p_request uuid, p_action text, p_data jsonb)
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

    insert into public.popup_pick_lists(event_id,version) values(event_key,1)
    on conflict (event_id) do update set version=popup_pick_lists.version+1, imported_at=now();
    -- Keep product identities referenced by previously confirmed boxes.
    update public.popup_pick_items set expected=null where event_id=event_key;
    delete from public.popup_pick_codes where event_id=event_key;
    for item in select value from jsonb_array_elements(p_data->'items') loop
      sku_to_pack:=btrim(item->>'id');
      if jsonb_typeof(item->'id') is distinct from 'string'
         or length(sku_to_pack) not between 1 and 200 or nullif(btrim(item->>'name'),'') is null
         or sku_to_pack ~* '^[+-]?[0-9]+([.][0-9]+)?e[+-]?[0-9]+$'
         or exists (select 1 from public.popup_pick_items where event_id=event_key and sku=sku_to_pack and expected is not null)
        then raise exception 'INVALID_PRODUCT'; end if;
      code_to_scan:=nullif(btrim(item->>'barcode'),'');
      if code_to_scan is not null and (jsonb_typeof(item->'barcode')<>'string'
        or length(code_to_scan)>200 or code_to_scan ~* '^[+-]?[0-9]+([.][0-9]+)?e[+-]?[0-9]+$')
        then raise exception 'INVALID_CODE'; end if;
      insert into public.popup_pick_items(event_id,sku,name,color,size,expected)
      values(event_key,sku_to_pack,btrim(item->>'name'),coalesce(btrim(item->>'color'),''),
        coalesce(btrim(item->>'size'),''),minimus_private.quantity(item->'expected'))
      on conflict (event_id,sku) do update set name=excluded.name,color=excluded.color,size=excluded.size,expected=excluded.expected;
    end loop;

    -- Materialize all recognized labels. Reject ambiguous codes rather than counting a different SKU.
    begin
      insert into public.popup_pick_codes(event_id,code,sku)
        select event_key,sku,sku from public.popup_pick_items where event_id=event_key and expected is not null
        union
        select event_key,btrim(v->>'barcode'),btrim(v->>'id')
          from jsonb_array_elements(p_data->'items') lines(v) where nullif(btrim(v->>'barcode'),'') is not null
        union
        select event_key,c.code,i.sku from public.popup_pick_items i join public.product_codes c on c.product_id=i.sku
          where i.event_id=event_key and i.expected is not null
        union
        select event_key,c.code,i.sku from public.popup_pick_items i join public.popup_codes c on c.event_id=i.event_id and c.sku=i.sku
          where i.event_id=event_key and i.expected is not null;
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
        select sku into sku_to_pack from public.popup_pick_codes where event_id=event_key and code=code_to_scan;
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

create function public.activity_packing_snapshot(p_event integer,p_box uuid default null)
returns jsonb language sql stable security invoker set search_path='' as $$
  with event as (select id,name,archived_at from public.popup_event where id=p_event),
  plan as (select version,imported_at from public.popup_pick_lists where event_id=p_event),
  boxes as (
    select id,label,confirmed_at,draft_id,revision,draft,contents,
      case when draft_id is not null then 'draft' when confirmed_at is not null then 'confirmed' else 'pending' end progress
    from public.popup_pack_boxes where event_id=p_event and (p_box is null or id=p_box)
  ), chosen as (select * from boxes where id=p_box),
  totals as (
    select item.key sku, sum(item.value::integer) qty
    from boxes cross join lateral jsonb_each_text(contents) item
    where p_box is null group by item.key
  ), catalog as (
    select i.sku as id,i.sku as product_id,i.name as product_name,i.color,i.size,i.expected,p.photo_version,
      coalesce((select jsonb_agg(c.code order by c.code) from public.popup_pick_codes c where c.event_id=p_event and c.sku=i.sku),'[]'::jsonb) as codes
    from public.popup_pick_items i left join public.product_photos p on p.product_id=i.sku
    where i.event_id=p_event
  ), payloads as (
    select chosen.id,chosen.revision,chosen.confirmed_at,v.state,v.entry_id,
      coalesce((select jsonb_agg((to_jsonb(i)-'expected'-'codes') || jsonb_build_object('qty',r.value::integer)
        order by i.product_name,i.id) from jsonb_each_text(v.items) r join catalog i on i.id=r.key),'[]'::jsonb) items
    from chosen cross join lateral (values ('draft',draft_id,draft),('confirmed',id,contents)) v(state,entry_id,items)
    where (v.state='draft' and draft_id is not null) or (v.state='confirmed' and confirmed_at is not null)
  )
  select jsonb_build_object(
    'event',to_jsonb(event),'session',case when event.archived_at is null and exists(select 1 from plan) then event.id::text end,
    'plan',(select to_jsonb(plan) from plan),
    'checklist',case when p_box is null then coalesce((
      select jsonb_agg((to_jsonb(i)-'codes') || jsonb_build_object('qty',coalesce(t.qty,0)) order by i.product_name,i.id)
      from catalog i left join totals t on t.sku=i.id where i.expected is not null or t.qty>0
    ),'[]'::jsonb) end,
    'catalog',case when p_box is not null then coalesce((
      select jsonb_agg(jsonb_build_object('id',i.id,'product_id',i.product_id,'codes',i.codes))
      from catalog i where i.expected is not null
    ),'[]'::jsonb) end,
    'boxes',case when p_box is null then coalesce((
      select jsonb_agg(jsonb_build_object('id',b.id,'label',b.label,'confirmed_at',b.confirmed_at,'progress',b.progress) order by b.label) from boxes b
    ),'[]'::jsonb) end,
    'box',(select jsonb_build_object('id',id,'label',label,'confirmed_at',confirmed_at,'progress',progress) from chosen),
    'draft',(select jsonb_build_object('id',entry_id,'revision',revision,'items',items) from payloads where state='draft'),
    'confirmed',(select jsonb_build_object('id',entry_id,'revision',revision,'items',items,'confirmed_at',confirmed_at) from payloads where state='confirmed')
  ) from event
$$;

create function minimus_private.guard_activity_packing() returns trigger
language plpgsql set search_path='' as $$
begin
  if exists(select 1 from public.popup_pack_boxes where event_id=new.id and draft is not null)
    then raise exception 'BOX_DRAFT_OPEN'; end if;
  return new;
end $$;
create trigger guard_activity_packing before update of archived_at on public.popup_event
  for each row when (old.archived_at is null and new.archived_at is not null)
  execute function minimus_private.guard_activity_packing();

revoke all on function public.activity_packing_write(uuid,text,jsonb),public.activity_packing_snapshot(integer,uuid) from public,anon;
grant execute on function public.activity_packing_write(uuid,text,jsonb),public.activity_packing_snapshot(integer,uuid) to authenticated;
commit;
