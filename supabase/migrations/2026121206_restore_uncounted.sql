begin;

create function public.restore_inventory_row(p_request uuid, p_data jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  who text;
  receipt jsonb;
  sid uuid;
  target public.inventory_rows;
  previous jsonb;
begin
  who:=minimus_private.require_writer();
  receipt:=minimus_private.claim(p_request,'inventory/restore',p_data);
  if receipt is not null then return receipt; end if;
  sid:=(p_data->>'session')::uuid;
  -- Use the same lock order as scans, edits and closing the count.
  perform 1 from public.inventory_sessions where id=sid and status='active' for update;
  if not found then raise exception 'SESSION_CLOSED'; end if;
  select * into target from public.inventory_rows where id=(p_data->>'row')::uuid and session_id=sid for update;
  if not found then raise exception 'ROW_MISSING'; end if;
  if target.version is distinct from minimus_private.quantity(p_data->'version') then raise exception 'STALE'; end if;
  if not target.counted then raise exception 'ALREADY_UNCOUNTED'; end if;

  previous:=to_jsonb(target);
  update public.inventory_rows set qty=0,counted=false,status='pending',
    scan_date=null,first_scanned_at=null,last_scanned_at=null,
    last_edited_at=now(),last_edited_by=who,version=version+1
    where id=target.id returning * into target;
  insert into public.audit_log(row_id,action,from_value,to_value,operator,request_id)
    values(target.id,'restore',previous::text,to_jsonb(target)::text,who,p_request);
  update public.inventory_sessions set revision=revision+1 where id=sid;
  receipt:=jsonb_build_object('session',sid,'row',target.id);
  update public.operation_receipts set result=receipt where actor=auth.uid() and request_id=p_request;
  return receipt;
end $$;

create table public.popup_count_restores (
  id uuid primary key default gen_random_uuid(),
  count_id uuid not null,
  sku text not null,
  previous_qty integer not null check (previous_qty>=0),
  operator text not null,
  created_at timestamptz not null default now(),
  foreign key (count_id,sku) references public.popup_count_items(count_id,sku)
);
create index popup_count_restores_item_idx on public.popup_count_restores(count_id,sku,created_at desc,id desc);
alter table public.popup_count_restores enable row level security;
revoke all on public.popup_count_restores from public,anon,authenticated;
grant select on public.popup_count_restores to authenticated;
create policy active_member_read on public.popup_count_restores for select to authenticated
  using ((select public.warehouse_role()) is not null);

create function public.restore_event_count_row(p_request uuid, p_data jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  who text;
  receipt jsonb;
  event_key integer;
  event public.popup_event;
  cid uuid;
  target public.popup_count_items;
begin
  who:=minimus_private.require_writer();
  receipt:=minimus_private.claim(p_request,'event/restore',p_data);
  if receipt is not null then return receipt; end if;
  event_key:=minimus_private.quantity(p_data->'eventId');
  -- Serialize with all scans, edits, completion and archiving of the same event.
  select * into event from public.popup_event where id=event_key for update;
  if not found then raise exception 'ROW_MISSING'; end if;
  if event.archived_at is not null then raise exception 'ARCHIVED'; end if;
  cid:=(p_data->>'count')::uuid;
  perform 1 from public.popup_counts where id=cid and event_id=event_key and status='active';
  if not found then raise exception 'COUNT_CLOSED'; end if;
  select * into target from public.popup_count_items where count_id=cid and sku=p_data->>'sku';
  if not found then raise exception 'ROW_MISSING'; end if;
  if target.version is distinct from minimus_private.quantity(p_data->'version') then raise exception 'STALE'; end if;
  if target.actual is null then raise exception 'ALREADY_UNCOUNTED'; end if;

  insert into public.popup_count_restores(count_id,sku,previous_qty,operator)
    values(cid,target.sku,target.actual,who);
  update public.popup_count_items set actual=null,version=version+1 where count_id=cid and sku=target.sku;
  update public.popup_counts set revision=revision+1 where id=cid;
  receipt:=jsonb_build_object('activity',event_key,'count',cid,'sku',target.sku);
  update public.operation_receipts set result=receipt where actor=auth.uid() and request_id=p_request;
  return receipt;
end $$;

revoke all on function public.restore_inventory_row(uuid,jsonb),public.restore_event_count_row(uuid,jsonb)
  from public,anon,authenticated;
grant execute on function public.restore_inventory_row(uuid,jsonb),public.restore_event_count_row(uuid,jsonb)
  to authenticated;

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
