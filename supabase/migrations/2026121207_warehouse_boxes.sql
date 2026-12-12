begin;

create table public.warehouse_boxes (
  id uuid primary key default gen_random_uuid(),
  location text not null check (location in ('JPass', 'ZENLET')),
  label text not null check (char_length(label) between 1 and 24 and label=btrim(label) and label !~ '[[:cntrl:]]'),
  unique (location, label)
);

create table public.warehouse_box_counts (
  id uuid primary key default gen_random_uuid(),
  box_id uuid not null references public.warehouse_boxes(id),
  session_id uuid not null references public.inventory_sessions(id),
  status text not null default 'draft' check (status in ('draft', 'confirmed', 'discarded')),
  revision integer not null default 0,
  confirmed_at timestamptz,
  check ((status='confirmed') = (confirmed_at is not null))
);
create unique index warehouse_box_one_draft on public.warehouse_box_counts(box_id, session_id) where status='draft';
create index warehouse_box_latest on public.warehouse_box_counts(box_id, confirmed_at desc, id desc) where status='confirmed';
create index warehouse_box_round on public.warehouse_box_counts(session_id, status);

create table public.warehouse_box_items (
  count_id uuid not null references public.warehouse_box_counts(id),
  row_id uuid not null references public.inventory_rows(id),
  qty integer not null check (qty > 0),
  primary key (count_id, row_id)
);

do $$
declare tbl text;
begin
  foreach tbl in array array['warehouse_boxes', 'warehouse_box_counts', 'warehouse_box_items'] loop
    execute format('alter table public.%I enable row level security', tbl);
    execute format('revoke all on table public.%I from public, anon, authenticated', tbl);
    execute format('grant select on table public.%I to authenticated', tbl);
    execute format('create policy active_member_read on public.%I for select to authenticated using ((select public.warehouse_role()) is not null)', tbl);
  end loop;
end $$;

alter table public.inventory_rows add column box_qty integer not null default 0;
alter table public.inventory_rows add constraint inventory_box_qty
  check (box_qty >= 0 and qty >= box_qty and (counted or box_qty=0));

create function minimus_private.guard_box_drafts() returns trigger
language plpgsql set search_path='' as $$
begin
  if new.status='completed' and old.status='active' and exists (
    select 1 from public.warehouse_box_counts where session_id=old.id and status='draft'
  ) then raise exception 'BOX_DRAFT_OPEN'; end if;
  return new;
end $$;
create trigger guard_box_drafts before update of status on public.inventory_sessions
for each row execute function minimus_private.guard_box_drafts();

create function public.warehouse_box_write(p_request uuid, p_action text, p_data jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  who text;
  receipt jsonb;
  box public.warehouse_boxes;
  draft public.warehouse_box_counts;
  item public.inventory_rows;
  sid uuid;
  previous_count uuid;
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

    if p_action='begin' then
      insert into public.warehouse_box_counts(box_id,session_id) values(box.id,sid) on conflict do nothing;
      select * into strict draft from public.warehouse_box_counts
      where box_id=box.id and session_id=sid and status='draft';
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
    if p_action in ('begin','finish','discard') then
      update public.inventory_sessions set revision=revision+1 where id=sid;
    end if;
  end if;

  receipt:=jsonb_build_object('box',box.id,'count',draft.id);
  update public.operation_receipts set result=receipt where actor=auth.uid() and request_id=p_request;
  return receipt;
end $$;

create function public.warehouse_box_snapshot(p_box uuid default null)
returns jsonb language sql stable security invoker set search_path='' as $$
  with active as (select id from public.inventory_sessions where status='active'),
  boxes as (
    select b.*, latest.confirmed_at,
      case when draft.id is not null then 'draft'
           when latest.session_id=(select id from active) then 'confirmed'
           else 'pending' end as progress
    from public.warehouse_boxes b
    left join lateral (
      select c.confirmed_at,c.session_id from public.warehouse_box_counts c
      where c.box_id=b.id and c.status='confirmed' order by c.confirmed_at desc,c.id desc limit 1
    ) latest on true
    left join public.warehouse_box_counts draft on draft.box_id=b.id and draft.status='draft'
      and draft.session_id=(select id from active)
    where p_box is null or b.id=p_box
  ), selected as (
    select * from boxes where id=p_box
  ), records as (
    (select c.* from public.warehouse_box_counts c
     where c.box_id=p_box and c.status='confirmed' order by c.confirmed_at desc,c.id desc limit 1)
    union all
    select c.* from public.warehouse_box_counts c
    where c.box_id=p_box and c.status='draft' and c.session_id=(select id from active)
  ), manifests as (
    select records.status, jsonb_build_object(
      'id',records.id,'revision',records.revision,'confirmed_at',records.confirmed_at,'session_id',records.session_id,
      'items',coalesce((
        select jsonb_agg(jsonb_build_object(
          'id',r.id,'product_id',r.product_id,'product_name',r.product_name,'color',r.color,'size',r.size,
          'qty',i.qty,'photo_version',p.photo_version
        ) order by r.product_name,r.color,r.size,r.product_id)
        from public.warehouse_box_items i join public.inventory_rows r on r.id=i.row_id
        left join public.product_photos p on p.product_id=r.product_id
        where i.count_id=records.id
      ),'[]'::jsonb)) as manifest
    from records
  )
  select jsonb_build_object('session',(select id from active),
    'boxes',case when p_box is null then coalesce((select jsonb_agg(to_jsonb(boxes) order by location,label) from boxes),'[]'::jsonb) end,
    'box',(select to_jsonb(selected) from selected),
    'draft',(select manifest from manifests where status='draft'),
    'confirmed',(select manifest from manifests where status='confirmed'))
$$;

revoke all on function public.warehouse_box_write(uuid,text,jsonb), public.warehouse_box_snapshot(uuid) from public,anon;
grant execute on function public.warehouse_box_write(uuid,text,jsonb), public.warehouse_box_snapshot(uuid) to authenticated;
commit;
