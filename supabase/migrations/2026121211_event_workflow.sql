begin;

alter table public.popup_event add column deleted_at timestamptz;
alter table public.popup_event drop constraint popup_event_name_event_date_key;
create unique index popup_event_live_name_date on public.popup_event(name,event_date) where deleted_at is null;
-- Deletion keeps the activity and its history for audit, while its archived state blocks all write RPCs.
create policy visible_events on public.popup_event as restrictive for select to authenticated
  using (deleted_at is null);

alter table public.members add column can_manage_activities boolean not null default false;
create function public.can_manage_activities() returns boolean
language sql stable security definer set search_path='' as $$
  select exists(select 1 from public.members m join auth.users u on u.email=m.email
    where u.id=(select auth.uid()) and m.status='active'
      and (m.role in ('admin','manager') or (m.role='operator' and m.can_manage_activities)))
$$;
revoke all on function public.can_manage_activities() from public, anon;
grant execute on function public.can_manage_activities() to authenticated;

create function minimus_private.add_picking_rows_to_activity_count(p_event integer,p_count uuid) returns boolean
language plpgsql set search_path='' as $$
begin
  -- The count RPC still seeds registered stock from the ledger, with its current balance.
  -- Add the positive packing targets that are absent from that ledger.
  insert into public.popup_count_items(count_id,sku,name,color,size,codes,expected)
  select p_count,i.sku,i.name,i.color,i.size,
    array(select c.code from public.popup_pick_codes c where c.event_id=p_event and c.sku=i.sku
      and not exists(select 1 from public.popup_codes own where own.event_id=p_event and own.code=c.code)
      and not exists(select 1 from public.product_codes tag
        join public.popup_items registered on registered.event_id=p_event and registered.sku=tag.product_id
        where tag.code=c.code)
      order by c.code),i.expected
  from public.popup_pick_items i where i.event_id=p_event and i.expected>0
    and not exists(select 1 from public.popup_items registered where registered.event_id=p_event and registered.sku=i.sku)
  on conflict (count_id,sku) do nothing;
  return found;
end $$;

create function minimus_private.seed_picking_count() returns trigger
language plpgsql set search_path='' as $$
begin
  perform minimus_private.add_picking_rows_to_activity_count(new.event_id,new.id);
  return new;
end $$;

create trigger seed_picking_count after insert on public.popup_counts
for each row execute function minimus_private.seed_picking_count();

create function minimus_private.fill_empty_picking_count(p_event integer) returns void
language plpgsql set search_path='' as $$
declare count_key uuid;
begin
  select id into count_key from public.popup_counts c where c.event_id=p_event and c.status='active'
    and not exists(select 1 from public.popup_count_items i where i.count_id=c.id);
  if count_key is not null and minimus_private.add_picking_rows_to_activity_count(p_event,count_key) then
    update public.popup_counts set revision=revision+1 where id=count_key;
  end if;
end $$;

create function minimus_private.fill_count_after_picking_import() returns trigger
language plpgsql set search_path='' as $$
begin
  -- The import holds the event lock and has already saved all selected items.
  perform minimus_private.fill_empty_picking_count(event_id)
    from (select distinct event_id from imported_picking_codes) imported;
  return null;
end $$;

create trigger fill_count_after_picking_import after insert on public.popup_pick_codes
referencing new table as imported_picking_codes for each statement
execute function minimus_private.fill_count_after_picking_import();

-- A pre-existing empty count may be the one the operator was unable to scan.
-- Keep its ID so they can resume it. Preserve all snapshots with recorded rows.
do $$
declare event_key integer;
begin
  for event_key in
    select e.id from public.popup_event e where e.archived_at is null
      and exists(select 1 from public.popup_counts c where c.event_id=e.id and c.status='active')
    order by e.id for update
  loop
    perform minimus_private.fill_empty_picking_count(event_key);
  end loop;
end $$;

create or replace function public.activity_write(p_request uuid, p_action text, p_data jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare who text; receipt jsonb; ev public.popup_event; item public.popup_items; old_move public.popup_movements;
  s text:=btrim(p_data->>'sku'); tag jsonb; src text; origin text; dest text; n integer; sent bigint;
  happened timestamptz; note_text text:=btrim(coalesce(p_data->>'note','')); plan integer; rev uuid;
  event_key integer; event_name text; start_date date;
  close_notes jsonb; tally bigint; next_note text;
begin
  who:=minimus_private.require_writer(p_action in ('create','import','reverse'));
  if p_action in ('update','archive','delete_event') and not public.can_manage_activities()
    then raise exception 'FORBIDDEN'; end if;
  receipt:=minimus_private.claim(p_request,'event/'||p_action,p_data);
  if receipt is not null then return receipt; end if;
  if p_action in ('create','update') then
    event_name := btrim(p_data->>'name');
    if jsonb_typeof(p_data->'name') is distinct from 'string'
      or length(event_name) not between 1 and 120
      or jsonb_typeof(p_data->'date') is distinct from 'string'
      or (p_data->>'date'='' and p_action='create')
      or (p_data->>'date'<>'' and (p_data->>'date') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$')
      then raise exception 'INVALID_INPUT'; end if;
    start_date := nullif(p_data->>'date','')::date;
  end if;
  if p_action = 'create' then
    begin
      insert into public.popup_event(name,event_date) values(event_name,start_date) returning id into event_key;
    exception when unique_violation then raise exception 'EVENT_EXISTS'; end;
    receipt := jsonb_build_object('activity',event_key);
    update public.operation_receipts set result=receipt where actor=auth.uid() and request_id=p_request;
    return receipt;
  end if;

  -- Old clients and their persisted requests have no eventId and always belong to event 1.
  if p_data ? 'eventId' then
    event_key := minimus_private.quantity(p_data->'eventId');
  else
    event_key := 1;
  end if;
  select * into ev from public.popup_event where id=event_key for update;
  if not found then raise exception 'ROW_MISSING'; end if;
  if ev.deleted_at is not null then raise exception 'EVENT_REMOVED'; end if;
  if ev.archived_at is not null and p_action<>'delete_event' then raise exception 'ARCHIVED'; end if;
  if p_action='delete_event' then
    if ev.revision is distinct from minimus_private.quantity(p_data->'version') then raise exception 'STALE'; end if;
    if p_data->'confirmed' is distinct from 'true'::jsonb then raise exception 'INVALID_INPUT'; end if;
    if exists(select 1 from public.popup_counts where event_id=event_key and status='active')
      then raise exception 'COUNT_ACTIVE'; end if;
    if exists(select 1 from public.popup_pack_boxes where event_id=event_key and draft is not null)
      then raise exception 'BOX_DRAFT_OPEN'; end if;
    update public.popup_event set deleted_at=now(),archived_at=coalesce(archived_at,now()),
      archived_by=coalesce(archived_by,who) where id=event_key;
  elsif p_action='update' then
    if start_date is null and event_key<>1 then raise exception 'INVALID_INPUT'; end if;
    if ev.revision is distinct from (p_data->>'version')::integer then raise exception 'STALE'; end if;
    begin
      update public.popup_event set name=event_name,event_date=start_date where id=event_key;
    exception when unique_violation then raise exception 'EVENT_EXISTS'; end;
  elsif p_action in ('import','add') then
    if jsonb_typeof(p_data->'items') is distinct from 'array' or jsonb_array_length(p_data->'items') not between 1 and 5000
      or (p_action='add' and jsonb_array_length(p_data->'items')<>1) then raise exception 'INVALID_INPUT'; end if;
    for tag in select value from jsonb_array_elements(p_data->'items') loop
      perform minimus_private.add_event_item(event_key,tag,p_data->>'location',(p_data->>'asOf')::timestamptz,who,p_request);
    end loop;
  elsif p_action='archive' then
    if ev.revision is distinct from (p_data->>'version')::integer then raise exception 'STALE'; end if;
    if ev.expected_japan is not null
      and not exists(select 1 from public.popup_items where event_id=event_key)
      and not exists(select 1 from public.popup_pick_lists where event_id=event_key)
      then raise exception 'INCOMPLETE'; end if;
    close_notes:=coalesce(p_data->'resolutions','{}'::jsonb);
    select coalesce(-sum(qty),0) into tally from public.popup_event_balances where event_id=event_key and source='jp' and loc='origin';
    if ev.expected_japan is not null and tally<>ev.expected_japan and note_text=''
      and exists(select 1 from public.popup_items where event_id=event_key)
      then raise exception 'REASON_REQUIRED'; end if;
    for item in select * from public.popup_items where event_id=event_key loop
      sent:=minimus_private.event_balance(event_key,item.sku,'tw','japan')+minimus_private.event_balance(event_key,item.sku,'jp','japan');
      if (item.planned is null or item.planned>sent or minimus_private.event_balance(event_key,item.sku,'tw','site')+minimus_private.event_balance(event_key,item.sku,'jp','site')>0)
        and nullif(btrim(close_notes->>item.sku),'') is null then raise exception 'REASON_REQUIRED';end if;
    end loop;
    update public.popup_event set archived_at=now(),archived_by=who,archive_note=note_text,resolutions=close_notes where id=event_key;
  else
    select * into item from public.popup_items where event_id=event_key and sku=s;
    if not found then raise exception 'ROW_MISSING';end if;
    sent:=minimus_private.event_balance(event_key,s,'jp','japan')+minimus_private.event_balance(event_key,s,'tw','japan');
    if p_action='plan' then
      if item.version is distinct from (p_data->>'version')::integer then raise exception 'STALE';end if;
      if p_data->>'planned' is not null then plan:=minimus_private.quantity(p_data->'planned');end if;
      if sent>0 and coalesce(plan,0)<sent then raise exception 'RETURN_LIMIT';end if;
      if note_text='' then raise exception 'REASON_REQUIRED';end if;
      next_note:=coalesce(p_data->>'itemNote',item.note);
      update public.popup_items set planned=plan,note=next_note where event_id=event_key and sku=s;
      insert into public.popup_plan_log(event_id,sku,before_plan,after_plan,before_note,after_note,reason,operator,request_id)
        values(event_key,s,item.planned,plan,item.note,next_note,note_text,who,p_request);
    elsif p_action in ('move','reverse') then
      happened:=(p_data->>'at')::timestamptz;
      if happened is null or happened>now()+interval '5 minutes' then raise exception 'INVALID_INPUT';end if;
      if p_action='reverse' then
        if note_text='' then raise exception 'REASON_REQUIRED';end if;
        select * into old_move from public.popup_movements where event_id=event_key and id=(p_data->>'movement')::uuid and sku=s;
        if not found or old_move.reverses is not null or exists(select 1 from public.popup_movements where event_id=event_key and reverses=old_move.id)
          then raise exception 'ALREADY_REVERSED';end if;
        rev:=old_move.id; origin:=old_move.to_loc;dest:=old_move.from_loc;src:=old_move.source;n:=old_move.qty;
      else
        src:=p_data->>'source'; n:=minimus_private.quantity(p_data->'qty');
        if src is null or src not in ('tw','jp') or n<1 then raise exception 'INVALID_INPUT';end if;
        case p_data->>'kind'
          when 'receive' then origin:='origin'; dest:=p_data->>'location';
            if src<>'jp' or dest is null or dest not in ('warehouse','site') then raise exception 'INVALID_INPUT';end if;
          when 'take' then origin:='origin';dest:='site';if src<>'tw' then raise exception 'INVALID_INPUT';end if;
          when 'to_site' then origin:='warehouse';dest:='site';
          when 'to_warehouse' then origin:='site';dest:='warehouse';
          when 'return' then origin:=p_data->>'location';dest:='japan';
            if origin is null or origin not in ('site','warehouse') then raise exception 'INVALID_INPUT';end if;
            if item.planned is null or n+sent>item.planned then raise exception 'RETURN_LIMIT';end if;
          else raise exception 'INVALID_INPUT';
        end case;
      end if;
      if exists(select 1 from public.popup_movements where event_id=event_key and sku=s and source=src and occurred_at>happened)
        then raise exception 'MOVE_DATE';end if;
      if origin<>'origin' and n>minimus_private.event_balance(event_key,s,src,origin) then raise exception 'INSUFFICIENT';end if;
      insert into public.popup_movements(event_id,sku,source,from_loc,to_loc,qty,occurred_at,operator,note,reverses,request_id)
        values(event_key,s,src,origin,dest,n,happened,who,note_text,rev,p_request);
    else raise exception 'INVALID_INPUT';end if;
    update public.popup_items set version=version+1 where event_id=event_key and sku=s;
  end if;
  update public.popup_event set revision=revision+1 where id=event_key;
  receipt:=jsonb_build_object('activity',event_key,'sku',s);
  update public.operation_receipts set result=receipt where actor=auth.uid() and request_id=p_request;
  return receipt;
end $$;

create or replace function public.activity_snapshot(p_event integer) returns jsonb language sql stable security invoker set search_path='' as $$
with totals as (
  select sku, coalesce(-sum(qty) filter(where source='jp' and loc='origin'),0) as japan,
    coalesce(-sum(qty) filter(where source='tw' and loc='origin'),0) as taiwan,
    coalesce(sum(qty) filter(where loc='japan'),0) as returned,
    coalesce(sum(qty) filter(where loc='warehouse'),0) as warehouse,
    coalesce(sum(qty) filter(where loc='site'),0) as site
  from public.popup_event_balances where event_id=p_event group by sku
), items as (
  select i.*,coalesce(t.japan,0) japan,coalesce(t.taiwan,0) taiwan,coalesce(t.returned,0) returned,
    coalesce(t.warehouse,0) warehouse,coalesce(t.site,0) site,
    coalesce((select jsonb_agg(c.code) from public.popup_codes c where c.event_id=p_event and c.sku=i.sku),'[]'::jsonb) codes,
    coalesce((select jsonb_object_agg(b.source||'_'||b.loc,b.qty) from public.popup_event_balances b
      where b.event_id=p_event and b.sku=i.sku and b.loc in ('warehouse','site','japan')),'{}'::jsonb) balances
  from public.popup_items i left join totals t using(sku) where i.event_id=p_event
)
select to_jsonb(e) || jsonb_build_object(
 'has_picking_plan',exists(select 1 from public.popup_pick_lists where event_id=p_event),
 'picking_count_items',(select count(*) from public.popup_pick_items where event_id=p_event and expected>0),
 'items',coalesce((select jsonb_agg(to_jsonb(i) order by i.sku) from items i),'[]'::jsonb),
 'movements',coalesce((select jsonb_agg(to_jsonb(m) order by m.occurred_at desc,m.created_at desc,m.id) from public.popup_movements m where m.event_id=p_event),'[]'::jsonb),
 'plans',coalesce((select jsonb_agg(to_jsonb(p) order by p.created_at desc,p.id) from public.popup_plan_log p where p.event_id=p_event),'[]'::jsonb))
|| coalesce((select jsonb_build_object('stock_count', to_jsonb(c) || jsonb_build_object('rows',
  coalesce((select jsonb_agg((to_jsonb(r) - 'count_id') ||
      coalesce((select jsonb_build_object('restores',jsonb_agg(to_jsonb(l) - 'count_id' - 'sku' order by l.created_at desc,l.id desc))
        from public.popup_count_restores l where l.count_id=c.id and l.sku=r.sku having count(*)>0),'{}'::jsonb)
      order by r.sku)
    from public.popup_count_items r where r.count_id=c.id),'[]'::jsonb)))
  from public.popup_counts c where c.event_id=p_event and c.status in ('active','completed')
  order by (c.status='active') desc,c.started_at desc,c.id desc limit 1),'{}'::jsonb)
from public.popup_event e where id=p_event
$$;

commit;
