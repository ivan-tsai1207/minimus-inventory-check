begin;

create table public.popup_counts (
  id uuid primary key default gen_random_uuid(),
  event_id integer not null references public.popup_event(id),
  status text not null default 'active' check (status in ('active','completed','cancelled')),
  started_at timestamptz not null default now(),
  closed_at timestamptz,
  revision integer not null default 0
);
create unique index popup_counts_active_idx on public.popup_counts(event_id) where status='active';
create index popup_counts_event_idx on public.popup_counts(event_id,started_at desc,id desc);

create table public.popup_count_items (
  count_id uuid not null references public.popup_counts(id),
  sku text not null,
  name text not null,
  color text not null,
  size text not null,
  codes text[] not null,
  expected bigint check (expected>=0),
  actual integer check (actual>=0),
  version integer not null default 0,
  primary key (count_id,sku)
);

alter table public.popup_counts enable row level security;
alter table public.popup_count_items enable row level security;
revoke all on public.popup_counts, public.popup_count_items from public, anon, authenticated;
grant select on public.popup_counts, public.popup_count_items to authenticated;
create policy active_member_read on public.popup_counts for select to authenticated
  using ((select public.warehouse_role()) is not null);
create policy active_member_read on public.popup_count_items for select to authenticated
  using ((select public.warehouse_role()) is not null);

create function public.activity_count_write(p_request uuid, p_action text, p_data jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  event_key integer;
  ev public.popup_event;
  receipt jsonb;
  current_count public.popup_counts;
  count_row public.popup_count_items;
  product public.products;
  scanned_code text;
  matched_sku text;
  close_status text;
begin
  perform minimus_private.require_writer();
  receipt:=minimus_private.claim(p_request,'event/'||p_action,p_data);
  if receipt is not null then return receipt; end if;
  event_key:=minimus_private.quantity(p_data->'eventId');
  -- Serialize with other counts and with ledger changes or archive for this event.
  select * into ev from public.popup_event where id=event_key for update;
  if not found then raise exception 'ROW_MISSING'; end if;
  if ev.archived_at is not null then raise exception 'ARCHIVED'; end if;

  if p_action='count_start' then
    if exists(select 1 from public.popup_counts where event_id=event_key and status='active')
      then raise exception 'COUNT_ACTIVE'; end if;
    insert into public.popup_counts(event_id) values(event_key) returning * into current_count;
    insert into public.popup_count_items(count_id,sku,name,color,size,codes,expected)
      select current_count.id,i.sku,i.name,i.color,i.size,
        array(select c.code from public.popup_codes c where c.event_id=event_key and c.sku=i.sku
          union
          select c.code from public.product_codes c where c.product_id=i.sku
            and not exists(select 1 from public.popup_codes own where own.event_id=event_key and own.code=c.code)),
        coalesce((select sum(b.qty) from public.popup_event_balances b
          where b.event_id=event_key and b.sku=i.sku and b.loc in ('site','warehouse')),0)
      from public.popup_items i where i.event_id=event_key;
  else
    select * into current_count from public.popup_counts
      where id=(p_data->>'count')::uuid and event_id=event_key and status='active';
    if not found then raise exception 'COUNT_CLOSED'; end if;
    if p_action='count_scan' then
      scanned_code:=btrim(p_data->>'code');
      if jsonb_typeof(p_data->'code') is distinct from 'string' or length(scanned_code) not between 1 and 200
        then raise exception 'INVALID_CODE'; end if;
      select * into count_row from public.popup_count_items
        where count_id=current_count.id and (sku=scanned_code or scanned_code=any(codes))
        order by (sku=scanned_code) desc, sku limit 1;
      if not found then
        if p_data->'outside' is distinct from 'true'::jsonb then raise exception 'COUNT_UNKNOWN'; end if;
        select sku into matched_sku from public.popup_codes where event_id=event_key and code=scanned_code;
        if found then
          insert into public.popup_count_items(count_id,sku,name,color,size,codes)
            select current_count.id,sku,name,color,size,array[scanned_code] from public.popup_items
            where event_id=event_key and sku=matched_sku
            on conflict (count_id,sku) do nothing;
        else
          select p.* into product from public.products p where p.id=coalesce(
            (select product_id from public.product_codes where code=scanned_code),scanned_code);
          if not found then raise exception 'COUNT_UNKNOWN'; end if;
          matched_sku:=product.id;
          insert into public.popup_count_items(count_id,sku,name,color,size,codes)
            values(current_count.id,product.id,product.name,product.color,product.size,array[scanned_code])
            on conflict (count_id,sku) do nothing;
        end if;
        select * into count_row from public.popup_count_items where count_id=current_count.id and sku=matched_sku;
        if not found then raise exception 'COUNT_UNKNOWN'; end if;
      end if;
      if p_data ? 'sku' and p_data->>'sku' is distinct from count_row.sku then raise exception 'STALE'; end if;
      update public.popup_count_items set actual=coalesce(actual,0)+1, version=version+1,
        codes=case when scanned_code=any(codes) then codes else array_append(codes,scanned_code) end
        where count_id=current_count.id and sku=count_row.sku;
    elsif p_action='count_set' then
      update public.popup_count_items set actual=minimus_private.quantity(p_data->'qty'),version=version+1
        where count_id=current_count.id and sku=p_data->>'sku' and version=minimus_private.quantity(p_data->'version');
      if not found then raise exception 'STALE'; end if;
    elsif p_action in ('count_finish','count_cancel') then
      if current_count.revision is distinct from minimus_private.quantity(p_data->'version') then raise exception 'STALE'; end if;
      if p_action='count_finish' then
        if not exists(select 1 from public.popup_count_items where count_id=current_count.id)
          then raise exception 'COUNT_EMPTY'; end if;
        if exists(select 1 from public.popup_count_items where count_id=current_count.id and actual is null) then
          if p_data->'confirmZero' is distinct from 'true'::jsonb then raise exception 'INCOMPLETE'; end if;
          update public.popup_count_items set actual=0 where count_id=current_count.id and actual is null;
        end if;
        close_status:='completed';
      else
        close_status:='cancelled';
      end if;
    else
      raise exception 'INVALID_INPUT';
    end if;
    update public.popup_counts set revision=revision+1,status=coalesce(close_status,status),
      closed_at=case when close_status is not null then now() end where id=current_count.id;
  end if;
  receipt:=jsonb_build_object('activity',event_key,'count',current_count.id,'sku',count_row.sku);
  update public.operation_receipts set result=receipt where actor=auth.uid() and request_id=p_request;
  return receipt;
end $$;

revoke all on function public.activity_count_write(uuid,text,jsonb) from public, anon;
grant execute on function public.activity_count_write(uuid,text,jsonb) to authenticated;

create function minimus_private.check_event_count_before_archive()
returns trigger language plpgsql set search_path='' as $$
begin
  if exists(select 1 from public.popup_counts where event_id=new.id and status='active')
    then raise exception 'COUNT_ACTIVE'; end if;
  return new;
end $$;
create trigger check_event_count_before_archive before update of archived_at on public.popup_event
  for each row when (old.archived_at is null and new.archived_at is not null)
  execute function minimus_private.check_event_count_before_archive();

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
  coalesce((select jsonb_agg(to_jsonb(r) - 'count_id' order by r.sku)
    from public.popup_count_items r where r.count_id=c.id),'[]'::jsonb)))
  from public.popup_counts c where c.event_id=p_event and c.status in ('active','completed')
  order by (c.status='active') desc,c.started_at desc,c.id desc limit 1),'{}'::jsonb)
from public.popup_event e where id=p_event
$$;

commit;
