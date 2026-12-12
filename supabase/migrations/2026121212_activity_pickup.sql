begin;

create table minimus_private.activity_pickups (
  actor uuid not null,
  request_id uuid not null,
  event_id integer not null references public.popup_event(id),
  sku text not null,
  source_row uuid not null references public.inventory_rows(id),
  source_box uuid not null references public.warehouse_boxes(id),
  target_box uuid not null references public.popup_pack_boxes(id),
  created_at timestamptz not null default now(),
  primary key (actor,request_id)
);
create index activity_pickups_need_idx on minimus_private.activity_pickups(event_id,sku);

create function minimus_private.activity_taiwan_shortage(p_event integer,p_sku text) returns integer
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
    - (select count(*) from minimus_private.activity_pickups t where t.event_id=p_event and t.sku=p_sku),
    i.expected - coalesce((
      -- One box can have a confirmed list and a replacement in progress. Reserve the larger amount once.
      select sum(greatest(coalesce((b.contents->>p_sku)::integer,0),coalesce((b.draft->>p_sku)::integer,0)))
      from public.popup_pack_boxes b where b.event_id=p_event and b.deleted_at is null
    ),0)
  ))::integer
  from public.popup_pick_items i join public.popup_pick_lists p using(event_id)
  where i.event_id=p_event and i.sku=p_sku and i.expected>0
$$;

create function public.activity_pickup_targets(p_sku text) returns jsonb
language sql stable security definer set search_path='' as $$
  with candidates as (
    select e.id,e.name,p.version,minimus_private.activity_taiwan_shortage(e.id,p_sku) needed
    from public.popup_event e join public.popup_pick_lists p on p.event_id=e.id
    join public.popup_pick_items i on i.event_id=e.id and i.sku=p_sku and i.expected>0
    where e.archived_at is null and e.deleted_at is null
      and public.warehouse_role() in ('admin','manager','operator')
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'event_id',c.id,'event_name',c.name,'needed',c.needed,'plan_version',c.version,
    'boxes',coalesce((select jsonb_agg(jsonb_build_object('id',b.id,'label',b.label,'revision',b.revision) order by b.label)
      from public.popup_pack_boxes b where b.event_id=c.id and b.deleted_at is null and b.draft is null),'[]'::jsonb)
  ) order by c.name,c.id),'[]'::jsonb)
  from candidates c where c.needed>0
$$;

create function public.activity_pickup_from_warehouse(p_request uuid,p_data jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  who text;
  receipt jsonb;
  sid uuid;
  source public.warehouse_boxes;
  draft public.warehouse_box_counts;
  item public.inventory_rows;
  old_row jsonb;
  item_sku text;
  event public.popup_event;
  target public.popup_pack_boxes;
  plan_version integer;
  tracked boolean;
begin
  who:=minimus_private.require_writer();
  receipt:=minimus_private.claim(p_request,'box/pickup_activity',p_data);
  if receipt is not null then return receipt; end if;

  -- Share the same source locks as box scans and the event lock used by other packing writes.
  sid:=(p_data->>'session')::uuid;
  perform 1 from public.inventory_sessions where id=sid and status='active' for update;
  if not found then raise exception 'SESSION_CLOSED'; end if;
  select * into source from public.warehouse_boxes where id=(p_data->>'box')::uuid and deleted_at is null for update;
  if not found then raise exception 'BOX_REMOVED'; end if;
  select * into draft from public.warehouse_box_counts
    where id=(p_data->>'count')::uuid and box_id=source.id and session_id=sid and status='draft';
  if not found then raise exception 'BOX_COUNT_CLOSED'; end if;
  if draft.revision is distinct from minimus_private.quantity(p_data->'version') then raise exception 'STALE'; end if;
  select * into item from public.inventory_rows where id=(p_data->>'row')::uuid and session_id=sid for update;
  if not found then raise exception 'ROW_MISSING'; end if;
  if not exists(select 1 from public.warehouse_box_items i where i.count_id=draft.id and i.row_id=item.id)
    then raise exception 'BOX_INSUFFICIENT'; end if;
  item_sku:=item.product_id;

  select * into event from public.popup_event where id=minimus_private.quantity(p_data->'eventId') and deleted_at is null for update;
  if not found then raise exception 'EVENT_REMOVED'; end if;
  if event.archived_at is not null then raise exception 'ARCHIVED'; end if;
  select version into plan_version from public.popup_pick_lists where event_id=event.id;
  if plan_version is distinct from minimus_private.quantity(p_data->'planVersion') then raise exception 'STALE'; end if;
  select * into target from public.popup_pack_boxes
    where id=(p_data->>'target')::uuid and event_id=event.id and deleted_at is null;
  if not found then raise exception 'BOX_REMOVED'; end if;
  if target.draft is not null then raise exception 'BOX_DRAFT_OPEN'; end if;
  if target.revision is distinct from minimus_private.quantity(p_data->'targetVersion') then raise exception 'STALE'; end if;
  if coalesce(minimus_private.activity_taiwan_shortage(event.id,item_sku),0)<=0 then raise exception 'ACTIVITY_PICKUP_FILLED'; end if;

  delete from public.warehouse_box_items where count_id=draft.id and row_id=item.id and qty=1;
  if not found then
    update public.warehouse_box_items set qty=qty-1 where count_id=draft.id and row_id=item.id;
  end if;
  update public.warehouse_box_counts set revision=revision+1 where id=draft.id;

  delete from public.warehouse_box_contents c where c.box_id=source.id and c.sku=item_sku and c.qty=1;
  if not found then
    update public.warehouse_box_contents c set qty=c.qty-1 where c.box_id=source.id and c.sku=item_sku;
  end if;
  update public.warehouse_boxes set revision=revision+1 where id=source.id;

  -- A draft does not add to the warehouse total. Deduct the piece there only if it
  -- was already counted when this box was last confirmed in the same round.
  select exists(
    select 1 from public.warehouse_box_items i where i.row_id=item.id and i.count_id=(
      select c.id from public.warehouse_box_counts c
      where c.box_id=source.id and c.session_id=sid and c.status='confirmed'
      order by c.confirmed_at desc,c.id desc limit 1
    )
  ) into tracked;
  old_row:=to_jsonb(item);
  if tracked then
    perform minimus_private.transfer_box_count(source.id,sid,item.id,-1);
    update public.inventory_rows set qty=qty-1,box_qty=box_qty-1,version=version+1,
      status=case when expected_qty is not null and qty-1<>expected_qty then 'warn' else 'done' end,
      last_edited_by=who,last_edited_at=now() where id=item.id returning * into item;
  end if;
  update public.inventory_sessions set revision=revision+1 where id=sid;
  update public.popup_pack_boxes
    set contents=contents||jsonb_build_object(item_sku,coalesce((contents->>item_sku)::integer,0)+1),
      revision=revision+1,confirmed_at=clock_timestamp() where id=target.id;
  insert into minimus_private.activity_pickups(actor,request_id,event_id,sku,source_row,source_box,target_box)
    values(auth.uid(),p_request,event.id,item_sku,item.id,source.id,target.id);
  insert into public.audit_log(row_id,action,from_value,to_value,operator,request_id)
    values(item.id,'pickup_activity',old_row::text,
      (to_jsonb(item)||jsonb_build_object('activity_box',event.name||' · '||target.label))::text,who,p_request);
  receipt:=jsonb_build_object('box',source.id,'count',draft.id,'activity',event.id,'target',target.id,'qty',1);
  update public.operation_receipts set result=receipt where actor=auth.uid() and request_id=p_request;
  return receipt;
end $$;

revoke all on function public.activity_pickup_targets(text),public.activity_pickup_from_warehouse(uuid,jsonb) from public,anon;
grant execute on function public.activity_pickup_targets(text),public.activity_pickup_from_warehouse(uuid,jsonb) to authenticated;

commit;
