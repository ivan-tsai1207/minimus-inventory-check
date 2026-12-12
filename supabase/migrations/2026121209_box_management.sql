begin;

alter table public.warehouse_boxes
  add column deleted_at timestamptz,
  add column confirmed_at timestamptz,
  add column revision integer not null default 0,
  drop constraint warehouse_boxes_location_label_key;
create unique index warehouse_live_box_label on public.warehouse_boxes(location,label) where deleted_at is null;
alter table public.warehouse_box_counts add column transfer boolean not null default false;

alter table public.popup_pack_boxes
  add column deleted_at timestamptz,
  drop constraint popup_pack_boxes_event_id_label_key;
create unique index popup_live_box_label on public.popup_pack_boxes(event_id,label) where deleted_at is null;

-- The current physical contents may include pieces counted in different warehouse rounds.
-- Count revisions continue to record only a box's contribution to their own round.
create table public.warehouse_box_contents (
  box_id uuid not null references public.warehouse_boxes(id),
  sku text not null,
  row_id uuid not null references public.inventory_rows(id),
  qty integer not null check (qty>0),
  primary key (box_id,sku)
);
alter table public.warehouse_box_contents enable row level security;
revoke all on public.warehouse_box_contents from public,anon,authenticated;
grant select on public.warehouse_box_contents to authenticated;
create policy active_member_read on public.warehouse_box_contents for select to authenticated
using ((select public.warehouse_role()) is not null);

with latest as (
  select distinct on (box_id) box_id,id,confirmed_at from public.warehouse_box_counts
  where status='confirmed' order by box_id,confirmed_at desc,id desc
), marked as (
  update public.warehouse_boxes b set confirmed_at=l.confirmed_at from latest l where b.id=l.box_id
)
insert into public.warehouse_box_contents(box_id,sku,row_id,qty)
select l.box_id,r.product_id,i.row_id,i.qty
from latest l join public.warehouse_box_items i on i.count_id=l.id
join public.inventory_rows r on r.id=i.row_id;

create function minimus_private.reject_removed_warehouse_box() returns trigger
language plpgsql set search_path='' as $$
begin
  if exists (select 1 from public.warehouse_boxes where id=new.box_id and deleted_at is not null)
    then raise exception 'BOX_REMOVED'; end if;
  return new;
end $$;
create trigger reject_removed_warehouse_box before insert on public.warehouse_box_counts
for each row execute function minimus_private.reject_removed_warehouse_box();

create function minimus_private.refresh_warehouse_box_contents() returns trigger
language plpgsql set search_path='' as $$
begin
  delete from public.warehouse_box_contents where box_id=new.box_id;
  insert into public.warehouse_box_contents(box_id,sku,row_id,qty)
  select new.box_id,r.product_id,i.row_id,i.qty
  from public.warehouse_box_items i join public.inventory_rows r on r.id=i.row_id where i.count_id=new.id;
  update public.warehouse_boxes set confirmed_at=new.confirmed_at,revision=revision+1 where id=new.box_id;
  return new;
end $$;
create trigger refresh_warehouse_box_contents after update of status on public.warehouse_box_counts
for each row when (old.status='draft' and new.status='confirmed')
execute function minimus_private.refresh_warehouse_box_contents();

create function minimus_private.reject_removed_activity_box() returns trigger
language plpgsql set search_path='' as $$
begin
  if old.deleted_at is not null then raise exception 'BOX_REMOVED'; end if;
  return new;
end $$;
create trigger reject_removed_activity_box before update on public.popup_pack_boxes
for each row execute function minimus_private.reject_removed_activity_box();

create function minimus_private.transfer_box_count(p_box uuid,p_session uuid,p_row uuid,p_delta integer) returns void
language plpgsql set search_path='' as $$
declare
  previous_count uuid;
  new_count uuid;
begin
  select id into previous_count from public.warehouse_box_counts
    where box_id=p_box and session_id=p_session and status='confirmed'
    order by confirmed_at desc,id desc limit 1;
  insert into public.warehouse_box_counts(box_id,session_id,status,confirmed_at,transfer)
    values(p_box,p_session,'confirmed',clock_timestamp(),true) returning id into new_count;
  insert into public.warehouse_box_items(count_id,row_id,qty)
    select new_count,row_id,sum(qty)::integer
    from (
      select row_id,qty from public.warehouse_box_items where count_id=previous_count
      union all select p_row,p_delta
    ) adjusted group by row_id having sum(qty)>0;
end $$;

create function public.warehouse_box_manage(p_request uuid,p_action text,p_data jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  receipt jsonb;
  source public.warehouse_boxes;
  target public.warehouse_boxes;
  item public.warehouse_box_contents;
  source_id uuid;
  target_id uuid;
  active_session uuid;
  active_row uuid;
  tracked int:=0;
  pieces int;
  item_sku text;
begin
  perform minimus_private.require_writer();
  receipt:=minimus_private.claim(p_request,'box/'||p_action,p_data);
  if receipt is not null then return receipt; end if;

  source_id:=(p_data->>'box')::uuid;
  if p_action='move' then
    target_id:=(p_data->>'target')::uuid;
    if target_id is null or source_id=target_id then raise exception 'INVALID_INPUT'; end if;
  end if;
  -- Match the usual count lock order, then acquire both box locks in a stable order.
  select id into active_session from public.inventory_sessions where status='active' for update;
  perform 1 from public.warehouse_boxes where id in (source_id,target_id) order by id for update;
  select * into source from public.warehouse_boxes where id=source_id and deleted_at is null;
  if not found then raise exception 'BOX_REMOVED'; end if;
  if source.revision is distinct from minimus_private.quantity(p_data->'version') then raise exception 'STALE'; end if;

  if p_action='rename' then
    update public.warehouse_boxes set label=btrim(p_data->>'label'),revision=revision+1 where id=source.id;
  elsif p_action in ('remove','move') then
    if exists (select 1 from public.warehouse_box_counts
      where box_id in (source_id,target_id) and status='draft' and session_id=active_session)
      then raise exception 'BOX_DRAFT_OPEN'; end if;
    if p_action='remove' then
      if exists (select 1 from public.warehouse_box_contents where box_id=source.id)
        then raise exception 'BOX_HAS_ITEMS'; end if;
      update public.warehouse_boxes set deleted_at=clock_timestamp(),revision=revision+1 where id=source.id;
    else
      select * into target from public.warehouse_boxes where id=target_id and deleted_at is null;
      if not found then raise exception 'BOX_REMOVED'; end if;
      if target.revision is distinct from minimus_private.quantity(p_data->'targetVersion') then raise exception 'STALE'; end if;
      item_sku:=p_data->>'sku';
      pieces:=minimus_private.quantity(p_data->'qty');
      select * into item from public.warehouse_box_contents c where c.box_id=source.id and c.sku=item_sku;
      if not found or pieces=0 or item.qty<pieces then raise exception 'BOX_INSUFFICIENT'; end if;

      if item.qty=pieces then
        delete from public.warehouse_box_contents c where c.box_id=source.id and c.sku=item_sku;
      else
        update public.warehouse_box_contents c set qty=c.qty-pieces where c.box_id=source.id and c.sku=item_sku;
      end if;
      insert into public.warehouse_box_contents as c(box_id,sku,row_id,qty)
        values(target.id,item.sku,item.row_id,pieces)
        on conflict (box_id,sku) do update set qty=c.qty+excluded.qty;
      update public.warehouse_boxes
        set revision=revision+1,confirmed_at=clock_timestamp() where id in (source.id,target.id);

      if active_session is not null then
        select r.id into active_row from public.inventory_rows r where r.session_id=active_session and r.product_id=item_sku;
        select coalesce(i.qty,0) into tracked
        from (
          select id from public.warehouse_box_counts
          where box_id=source.id and session_id=active_session and status='confirmed'
          order by confirmed_at desc,id desc limit 1
        ) latest left join public.warehouse_box_items i on i.count_id=latest.id and i.row_id=active_row;
        tracked:=least(pieces,coalesce(tracked,0));
        -- Move pieces already assigned to the active round without incrementing its total.
        if tracked>0 then
          perform minimus_private.transfer_box_count(source.id,active_session,active_row,-tracked);
          perform minimus_private.transfer_box_count(target.id,active_session,active_row,tracked);
          update public.inventory_sessions set revision=revision+1 where id=active_session;
        end if;
      end if;
    end if;
  else
    raise exception 'INVALID_INPUT';
  end if;

  receipt:=jsonb_build_object('box',source.id,'target',target.id,'sku',item_sku,'qty',pieces);
  update public.operation_receipts set result=receipt
    where actor=auth.uid() and request_id=p_request;
  return receipt;
end $$;

create function public.activity_box_manage(p_request uuid,p_action text,p_data jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  receipt jsonb;
  event_key integer;
  event public.popup_event;
  source public.popup_pack_boxes;
  target public.popup_pack_boxes;
  item_sku text;
  source_qty integer;
  target_qty integer;
  pieces integer;
begin
  perform minimus_private.require_writer();
  receipt:=minimus_private.claim(p_request,'packing/'||p_action,p_data);
  if receipt is not null then return receipt; end if;
  event_key:=minimus_private.quantity(p_data->'eventId');
  select * into event from public.popup_event where id=event_key for update;
  if not found then raise exception 'ROW_MISSING'; end if;
  if event.archived_at is not null then raise exception 'ARCHIVED'; end if;
  select * into source from public.popup_pack_boxes
    where event_id=event_key and id=(p_data->>'box')::uuid and deleted_at is null;
  if not found then raise exception 'BOX_REMOVED'; end if;
  if source.revision is distinct from minimus_private.quantity(p_data->'version') then raise exception 'STALE'; end if;

  if p_action='rename' then
    update public.popup_pack_boxes set label=btrim(p_data->>'label'),revision=revision+1 where id=source.id;
  elsif p_action in ('remove','move') then
    if source.draft is not null then raise exception 'BOX_DRAFT_OPEN'; end if;
    if p_action='remove' then
      if source.contents<>'{}'::jsonb then raise exception 'BOX_HAS_ITEMS'; end if;
      update public.popup_pack_boxes set deleted_at=clock_timestamp(),revision=revision+1 where id=source.id;
    else
      select * into target from public.popup_pack_boxes
        where event_id=event_key and id=(p_data->>'target')::uuid and deleted_at is null;
      if not found then raise exception 'BOX_REMOVED'; end if;
      if source.id=target.id then raise exception 'INVALID_INPUT'; end if;
      if target.revision is distinct from minimus_private.quantity(p_data->'targetVersion') then raise exception 'STALE'; end if;
      if target.draft is not null then raise exception 'BOX_DRAFT_OPEN'; end if;
      item_sku:=p_data->>'sku';
      pieces:=minimus_private.quantity(p_data->'qty');
      source_qty:=(source.contents->>item_sku)::integer;
      target_qty:=coalesce((target.contents->>item_sku)::integer,0);
      if source_qty is null or pieces=0 or source_qty<pieces then raise exception 'BOX_INSUFFICIENT'; end if;
      update public.popup_pack_boxes set contents=case when source_qty=pieces then contents-item_sku
        else contents||jsonb_build_object(item_sku,source_qty-pieces) end,
        revision=revision+1,confirmed_at=clock_timestamp() where id=source.id;
      update public.popup_pack_boxes set contents=contents||jsonb_build_object(item_sku,target_qty+pieces),
        revision=revision+1,confirmed_at=clock_timestamp() where id=target.id;
    end if;
  else
    raise exception 'INVALID_INPUT';
  end if;

  receipt:=jsonb_build_object('activity',event_key,'box',source.id,'target',target.id,'sku',item_sku,'qty',pieces);
  update public.operation_receipts set result=receipt where actor=auth.uid() and request_id=p_request;
  return receipt;
end $$;

revoke all on function public.warehouse_box_manage(uuid,text,jsonb),public.activity_box_manage(uuid,text,jsonb) from public,anon;
grant execute on function public.warehouse_box_manage(uuid,text,jsonb),public.activity_box_manage(uuid,text,jsonb) to authenticated;

create or replace function public.warehouse_box_snapshot(p_box uuid default null)
returns jsonb language sql stable security invoker set search_path='' as $$
  with active as (select id from public.inventory_sessions where status='active'),
  boxes as (
    select b.id,b.location,b.label,b.confirmed_at,b.revision,
      case when draft.id is not null then 'draft'
           when exists (select 1 from public.warehouse_box_counts c where c.box_id=b.id and c.session_id=(select id from active)
             and c.status='confirmed' and not c.transfer) then 'confirmed'
           else 'pending' end as progress,
      draft.id as draft_id,draft.revision as draft_revision
    from public.warehouse_boxes b
    left join public.warehouse_box_counts draft on draft.box_id=b.id and draft.status='draft'
      and draft.session_id=(select id from active)
    where b.deleted_at is null
  ), selected as (select * from boxes where id=p_box)
  select jsonb_build_object('session',(select id from active),
    'boxes',case when p_box is null then coalesce((select jsonb_agg(to_jsonb(b)-'draft_id'-'draft_revision' order by location,label) from boxes b),'[]'::jsonb) end,
    'box',(select to_jsonb(b)-'draft_id'-'draft_revision' from selected b),
    'targets',case when p_box is not null and not exists(select 1 from selected where draft_id is not null) then
      coalesce((select jsonb_agg(to_jsonb(b)-'draft_id'-'draft_revision' order by location,label)
        from boxes b where b.id<>p_box and b.draft_id is null),'[]'::jsonb) end,
    'draft',(select jsonb_build_object('id',b.draft_id,'revision',b.draft_revision,'session_id',(select id from active),
      'items',coalesce((select jsonb_agg(jsonb_build_object(
        'id',r.id,'product_id',r.product_id,'product_name',r.product_name,'color',r.color,'size',r.size,
        'qty',i.qty,'photo_version',p.photo_version
      ) order by r.product_name,r.color,r.size,r.product_id)
      from public.warehouse_box_items i join public.inventory_rows r on r.id=i.row_id
      left join public.product_photos p on p.product_id=r.product_id
      where i.count_id=b.draft_id),'[]'::jsonb)) from selected b where b.draft_id is not null),
    'confirmed',(select jsonb_build_object('id',b.id,'revision',b.revision,'confirmed_at',b.confirmed_at,
      'items',coalesce((select jsonb_agg(jsonb_build_object(
        'id',r.id,'product_id',r.product_id,'product_name',r.product_name,'color',r.color,'size',r.size,
        'qty',i.qty,'photo_version',p.photo_version
      ) order by r.product_name,r.color,r.size,r.product_id)
      from public.warehouse_box_contents i join public.inventory_rows r on r.id=i.row_id
      left join public.product_photos p on p.product_id=r.product_id
      where i.box_id=b.id),'[]'::jsonb)) from selected b where b.confirmed_at is not null))
$$;

create or replace function public.activity_packing_snapshot(p_event integer,p_box uuid default null)
returns jsonb language sql stable security invoker set search_path='' as $$
  with event as (select id,name,archived_at from public.popup_event where id=p_event),
  plan as (select version,imported_at from public.popup_pick_lists where event_id=p_event),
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
