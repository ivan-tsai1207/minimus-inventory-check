begin;

alter table minimus_private.box_count_operations
  add column reverses_id bigint references minimus_private.box_count_operations(id);
create unique index box_count_one_reversal_per_count
  on minimus_private.box_count_operations(count_id,reverses_id) where reverses_id is not null;

-- Keep reads and cancellation on the same draft / confirmed count and SKU.
create function minimus_private.box_scan_entries(p_box uuid,p_event integer,p_draft uuid,p_sku text)
returns table(id bigint,delta smallint,recorded_at timestamptz,reverses_id bigint,reversed boolean,can_undo boolean)
language sql stable set search_path='' as $$
  with active as (select s.id from public.inventory_sessions s where s.status='active'),
  warehouse_count as (
    select c.id,coalesce(c.history_root,c.id) as root,
      case when p_draft is null then contents.qty else draft_item.qty end as qty,
      c.session_id=(select a.id from active a) and (
        p_draft is not null or (
          b.confirmed_at=c.confirmed_at and not exists (
            select 1 from public.warehouse_box_counts d
            where d.box_id=b.id and d.session_id=c.session_id and d.status='draft'
          )
        )
      ) as editable
    from public.warehouse_box_counts c
    join public.warehouse_boxes b on b.id=c.box_id and b.deleted_at is null
    left join public.warehouse_box_contents contents on p_draft is null and contents.box_id=b.id and contents.sku=p_sku
    left join public.inventory_rows r on p_draft is not null and r.session_id=c.session_id and r.product_id=p_sku
    left join public.warehouse_box_items draft_item on draft_item.count_id=c.id and draft_item.row_id=r.id
    where p_event is null and b.id=p_box and not c.transfer and (
      (p_draft is null and c.status='confirmed') or
      (p_draft=c.id and c.status='draft' and c.session_id=(select a.id from active a))
    )
    order by c.confirmed_at desc,c.id desc limit 1
  ), activity_count as (
    select case when p_draft is null then b.confirmed_count_id else b.draft_id end as id,
      case when p_draft is null then (b.contents->>p_sku)::int else (b.draft->>p_sku)::int end as qty,
      e.archived_at is null and (p_draft is not null or b.draft_id is null) as editable
    from public.popup_pack_boxes b
    join public.popup_event e on e.id=b.event_id and e.deleted_at is null
    where b.id=p_box and b.event_id=p_event and b.deleted_at is null
      and (p_draft is null or (b.draft_id=p_draft and e.archived_at is null))
  ), scope as (
    select w.qty,w.editable from warehouse_count w
    union all
    select a.qty,a.editable from activity_count a
  ), ops as (
    select o.id,o.delta,o.recorded_at,o.reverses_id
    from minimus_private.box_count_operations o
    where o.box_id=p_box and o.product_id=p_sku and o.event_id is not distinct from p_event and (
      (p_event is not null and o.count_id=(select a.id from activity_count a)) or
      (p_event is null and exists (
        select 1 from warehouse_count latest
        join public.warehouse_box_counts c on c.id=o.count_id
        where coalesce(c.history_root,c.id)=latest.root
          and (c.status='confirmed' or c.id=latest.id)
      ))
    )
  ), remaining as (
    -- Undo already-linked pairs first. An ordinary -1 consumes the most recent remaining +1.
    select o.id,o.delta,sum(o.delta) over (order by o.id) as balance
    from ops o left join ops reversal on reversal.reverses_id=o.id
    where o.reverses_id is null and reversal.id is null
  ), removable as (
    select r.id,r.delta=1 and min(r.balance) over (
      order by r.id rows between current row and unbounded following
    )>=r.balance as unmatched
    from remaining r
  )
  select o.id,o.delta,o.recorded_at,o.reverses_id,reversal.id is not null,
    coalesce(r.unmatched and s.editable and s.qty>0 and s.qty>=(select count(*) from removable a where a.unmatched),false)
  from ops o
  cross join scope s
  left join ops reversal on reversal.reverses_id=o.id
  left join removable r on r.id=o.id
$$;

drop function public.box_item_count_history(uuid,integer,uuid,text,bigint);
create function public.box_item_count_history(
  p_box uuid,p_event integer,p_draft uuid,p_sku text,p_before bigint default null
) returns table(id text,delta smallint,recorded_at timestamptz,reverses_id text,reversed boolean,can_undo boolean)
language sql stable security definer set search_path='' as $$
  with member as (select public.warehouse_role() as role_name)
  select o.id::text,o.delta,o.recorded_at,o.reverses_id::text,o.reversed,
    o.can_undo and m.role_name<>'viewer'
  from member m cross join lateral minimus_private.box_scan_entries(p_box,p_event,p_draft,p_sku) o
  where m.role_name is not null and (p_before is null or o.id<p_before)
  order by o.id desc limit 26
$$;
revoke all on function public.box_item_count_history(uuid,integer,uuid,text,bigint) from public,anon;
grant execute on function public.box_item_count_history(uuid,integer,uuid,text,bigint) to authenticated;

create function public.box_cancel_scan(p_request uuid,p_data jsonb,p_event integer default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  receipt jsonb;
  v_box uuid;
  v_draft uuid;
  scope_session uuid;
  warehouse_box public.warehouse_boxes;
  warehouse_draft public.warehouse_box_counts;
  event_box public.popup_pack_boxes;
  activity public.popup_event;
  item_id uuid;
  product text;
  operation bigint;
  revision int;
  qty int;
  body jsonb;
  deduction_id bigint;
begin
  perform minimus_private.require_writer();
  receipt:=minimus_private.claim(p_request,case when p_event is null then 'box/undo_scan' else 'packing/undo_scan' end,p_data);
  if receipt is not null then return receipt; end if;

  v_box:=(p_data->>'box')::uuid;
  v_draft:=(p_data->>'draft')::uuid;
  product:=p_data->>'sku';
  revision:=minimus_private.quantity(p_data->'version');
  if v_box is null or nullif(btrim(product),'') is null or length(product)>200
    or p_event is distinct from (p_data->>'eventId')::int
    or coalesce(p_data->>'operation','') !~ '^[1-9][0-9]{0,17}$'
  then raise exception 'INVALID_INPUT'; end if;
  operation:=(p_data->>'operation')::bigint;

  if p_event is null then
    -- Match the lock order used by daily counts, stockroom movements and activity pickup.
    select s.id into scope_session from public.inventory_sessions s where s.status='active' for update;
    if not found then raise exception 'SESSION_CLOSED'; end if;
    select b.* into warehouse_box from public.warehouse_boxes b where b.id=v_box and b.deleted_at is null for update;
    if not found then raise exception 'BOX_REMOVED'; end if;
    if v_draft is not null then
      select c.* into warehouse_draft from public.warehouse_box_counts c
        where c.id=v_draft and c.box_id=v_box and c.session_id=scope_session and c.status='draft';
      if not found then raise exception 'BOX_COUNT_CLOSED'; end if;
      if warehouse_draft.revision<>revision then raise exception 'STALE'; end if;
    elsif warehouse_box.revision<>revision then
      raise exception 'STALE';
    end if;
  else
    select e.* into activity from public.popup_event e where e.id=p_event and e.deleted_at is null for update;
    if not found then raise exception 'EVENT_REMOVED'; end if;
    if activity.archived_at is not null then raise exception 'ARCHIVED'; end if;
    select b.* into event_box from public.popup_pack_boxes b where b.id=v_box and b.event_id=p_event and b.deleted_at is null for update;
    if not found then raise exception 'BOX_REMOVED'; end if;
    if event_box.revision<>revision then raise exception 'STALE'; end if;
    if event_box.draft_id is distinct from v_draft then raise exception 'STALE'; end if;
  end if;

  if not exists (
    select 1 from minimus_private.box_scan_entries(v_box,p_event,v_draft,product) o
    where o.id=operation and o.can_undo
  ) then raise exception 'SCAN_NOT_CANCELLABLE'; end if;

  body:=jsonb_build_object('box',v_box);
  if p_event is null then
    body:=body||jsonb_build_object('session',scope_session);
    select r.id into strict item_id from public.inventory_rows r
      where r.session_id=scope_session and r.product_id=product;
    if v_draft is null then
      -- Reuse the count reconciliation so the warehouse total and box both lose exactly one.
      select (public.warehouse_box_write(gen_random_uuid(),'resume',body||jsonb_build_object('version',revision))->>'count')::uuid
        into warehouse_draft.id;
      revision:=0;
    end if;
    body:=body||jsonb_build_object('count',warehouse_draft.id,'row',item_id);
    perform public.warehouse_box_write(gen_random_uuid(),'subtract',body||jsonb_build_object('version',revision));
    select max(o.id) into deduction_id from minimus_private.box_count_operations o
      where o.box_id=v_box and o.event_id is null and o.count_id=warehouse_draft.id and o.product_id=product;
    if v_draft is null then
      perform public.warehouse_box_write(gen_random_uuid(),'finish',body||jsonb_build_object('version',revision+1,'empty',true));
    end if;
  elsif v_draft is not null then
    body:=body||jsonb_build_object('eventId',p_event,'count',v_draft,'row',product,'version',revision);
    perform public.activity_packing_write(gen_random_uuid(),'subtract',body);
    select max(o.id) into deduction_id from minimus_private.box_count_operations o
      where o.box_id=v_box and o.event_id=p_event and o.count_id=v_draft and o.product_id=product;
  else
    qty:=(event_box.contents->>product)::integer;
    update public.popup_pack_boxes b
      set contents=case when qty=1 then b.contents-product else b.contents||jsonb_build_object(product,qty-1) end,
          revision=b.revision+1,confirmed_at=clock_timestamp()
      where b.id=v_box;
    insert into minimus_private.box_count_operations(box_id,event_id,count_id,product_id,delta)
      values(v_box,p_event,event_box.confirmed_count_id,product,-1)
      returning id into deduction_id;
  end if;

  update minimus_private.box_count_operations o set reverses_id=operation
    where o.id=deduction_id and o.delta=-1 and o.reverses_id is null;
  if not found then raise exception 'SCAN_NOT_CANCELLABLE'; end if;
  receipt:=jsonb_build_object('box',v_box,'activity',p_event,'operation',operation::text);
  update public.operation_receipts set result=receipt where actor=auth.uid() and request_id=p_request;
  return receipt;
end $$;
revoke all on function public.box_cancel_scan(uuid,jsonb,integer) from public,anon;
grant execute on function public.box_cancel_scan(uuid,jsonb,integer) to authenticated;

commit;
