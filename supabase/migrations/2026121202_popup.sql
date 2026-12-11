-- One activity for this popup. Quantities belong to this ledger only.
begin;
create table public.popup_event (
  id integer primary key check(id=1), archived_at timestamptz, archived_by text,
  archive_note text not null default '', resolutions jsonb not null default '{}', revision integer not null default 0
);
insert into public.popup_event(id) values(1);
create table public.popup_items (
  sku text primary key, name text not null, color text not null, size text not null,
  planned integer check(planned>=0), note text not null default '', version integer not null default 0
);
create table public.popup_codes(code text primary key, sku text not null references public.popup_items);
create index popup_codes_sku_idx on public.popup_codes(sku);
create table public.popup_movements (
  id uuid primary key default gen_random_uuid(), sku text not null references public.popup_items,
  source text not null check(source in ('jp','tw')), from_loc text not null, to_loc text not null,
  qty integer not null check(qty>0), occurred_at timestamptz not null, created_at timestamptz not null default now(),
  operator text not null, note text not null default '', request_id uuid not null, reverses uuid unique references public.popup_movements,
  check(from_loc in ('origin','warehouse','site','japan') and to_loc in ('origin','warehouse','site','japan') and from_loc<>to_loc)
);
create index popup_movements_item_idx on public.popup_movements(sku,source,occurred_at);
create table public.popup_plan_log (
  id uuid primary key default gen_random_uuid(),sku text not null references public.popup_items,
  before_plan integer,after_plan integer,before_note text,after_note text,reason text not null,
  operator text not null,request_id uuid not null,created_at timestamptz not null default now()
);
do $$
declare tbl text;
begin
  foreach tbl in array array['popup_event','popup_items','popup_codes','popup_movements','popup_plan_log'] loop
    execute format('alter table public.%I enable row level security',tbl);
    execute format('revoke all on table public.%I from public, anon, authenticated',tbl);
    execute format('grant select on table public.%I to authenticated',tbl);
    execute format('create policy active_member_read on public.%I for select to authenticated using ((select public.warehouse_role()) is not null)',tbl);
  end loop;
end $$;

-- A reversal contributes the exact opposite legs, so every displayed balance comes from the same entries.
create view public.popup_balances with (security_invoker=true) as
select sku,source,loc,sum(delta)::bigint as qty from (
  select sku,source,to_loc loc,qty::bigint delta from public.popup_movements
  union all select sku,source,from_loc,-qty::bigint from public.popup_movements
) legs group by sku,source,loc;
revoke all on public.popup_balances from public,anon,authenticated;
grant select on public.popup_balances to authenticated;

create function minimus_private.balance(s text, src text, loc_name text) returns bigint language sql stable
set search_path='' as $$ select coalesce((select qty from public.popup_balances where sku=s and source=src and loc=loc_name),0) $$;

create function minimus_private.add_event_item(item jsonb, initial_loc text, happened timestamptz, who text, k uuid) returns void
language plpgsql set search_path='' as $$
declare s text:=btrim(item->>'id'); tag text:=btrim(item->>'barcode'); jp integer; tw integer; plan integer;
begin
  if jsonb_typeof(item->'id') is distinct from 'string' or nullif(s,'') is null or length(s)>200
    or s ~* '^[+-]?[0-9]+([.][0-9]+)?e[+-]?[0-9]+$' or nullif(btrim(item->>'name'),'') is null
    or initial_loc is null or initial_loc not in ('warehouse','site') or happened is null or happened>now()+interval '5 minutes'
    then raise exception 'INVALID_INPUT'; end if;
  if item->>'planned' is not null then plan:=minimus_private.quantity(item->'planned'); end if;
  if item->>'japan' is not null then jp:=minimus_private.quantity(item->'japan'); end if;
  if item->>'taiwan' is not null then tw:=minimus_private.quantity(item->'taiwan'); end if;
  insert into public.popup_items(sku,name,color,size,planned,note)
    values(s,btrim(item->>'name'),coalesce(item->>'color',''),coalesce(item->>'size',''),plan,coalesce(item->>'note',''));
  insert into public.popup_codes values(s,s);
  if nullif(tag,'') is not null and tag<>s then
    if jsonb_typeof(item->'barcode') is distinct from 'string' or length(tag)>200 or tag ~* '^[+-]?[0-9]+([.][0-9]+)?e[+-]?[0-9]+$' then raise exception 'INVALID_CODE'; end if;
    insert into public.popup_codes values(tag,s);
  end if;
  if jp>0 then insert into public.popup_movements(sku,source,from_loc,to_loc,qty,occurred_at,operator,request_id)
    values(s,'jp','origin',initial_loc,jp,happened,who,k); end if;
  if tw>0 then insert into public.popup_movements(sku,source,from_loc,to_loc,qty,occurred_at,operator,request_id)
    values(s,'tw','origin','site',tw,happened,who,k); end if;
  insert into public.popup_plan_log(sku,after_plan,after_note,reason,operator,request_id)
    values(s,plan,item->>'note','建立活動品項',who,k);
end $$;

create function public.activity_write(p_request uuid, p_action text, p_data jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare who text; receipt jsonb; ev public.popup_event; item public.popup_items; old_move public.popup_movements;
  s text:=btrim(p_data->>'sku'); tag jsonb; src text; origin text; dest text; n integer; sent bigint;
  happened timestamptz; note_text text:=btrim(coalesce(p_data->>'note','')); plan integer; rev uuid;
  close_notes jsonb; tally bigint; next_note text;
begin
  who:=minimus_private.require_writer(p_action in ('import','archive','reverse'));
  receipt:=minimus_private.claim(p_request,'event/'||p_action,p_data);
  if receipt is not null then return receipt; end if;
  select * into strict ev from public.popup_event where id=1 for update;
  if ev.archived_at is not null then raise exception 'ARCHIVED'; end if;
  if p_action in ('import','add') then
    if jsonb_typeof(p_data->'items') is distinct from 'array' or jsonb_array_length(p_data->'items') not between 1 and 5000
      or (p_action='add' and jsonb_array_length(p_data->'items')<>1) then raise exception 'INVALID_INPUT'; end if;
    for tag in select value from jsonb_array_elements(p_data->'items') loop
      perform minimus_private.add_event_item(tag,p_data->>'location',(p_data->>'asOf')::timestamptz,who,p_request);
    end loop;
  elsif p_action='archive' then
    if ev.revision is distinct from (p_data->>'version')::integer then raise exception 'STALE'; end if;
    if not exists(select 1 from public.popup_items) then raise exception 'INCOMPLETE';end if;
    close_notes:=coalesce(p_data->'resolutions','{}'::jsonb);
    select coalesce(-sum(qty),0) into tally from public.popup_balances where source='jp' and loc='origin';
    if tally<>19 and note_text='' then raise exception 'REASON_REQUIRED';end if;
    for item in select * from public.popup_items loop
      sent:=minimus_private.balance(item.sku,'tw','japan')+minimus_private.balance(item.sku,'jp','japan');
      if (item.planned is null or item.planned>sent or minimus_private.balance(item.sku,'tw','site')+minimus_private.balance(item.sku,'jp','site')>0)
        and nullif(btrim(close_notes->>item.sku),'') is null then raise exception 'REASON_REQUIRED';end if;
    end loop;
    update public.popup_event set archived_at=now(),archived_by=who,archive_note=note_text,resolutions=close_notes where id=1;
  else
    select * into item from public.popup_items where sku=s;
    if not found then raise exception 'ROW_MISSING';end if;
    sent:=minimus_private.balance(s,'jp','japan')+minimus_private.balance(s,'tw','japan');
    if p_action='plan' then
      if item.version is distinct from (p_data->>'version')::integer then raise exception 'STALE';end if;
      if p_data->>'planned' is not null then plan:=minimus_private.quantity(p_data->'planned');end if;
      if sent>0 and coalesce(plan,0)<sent then raise exception 'RETURN_LIMIT';end if;
      if note_text='' then raise exception 'REASON_REQUIRED';end if;
      next_note:=coalesce(p_data->>'itemNote',item.note);
      update public.popup_items set planned=plan,note=next_note where sku=s;
      insert into public.popup_plan_log(sku,before_plan,after_plan,before_note,after_note,reason,operator,request_id)
        values(s,item.planned,plan,item.note,next_note,note_text,who,p_request);
    elsif p_action in ('move','reverse') then
      happened:=(p_data->>'at')::timestamptz;
      if happened is null or happened>now()+interval '5 minutes' then raise exception 'INVALID_INPUT';end if;
      if p_action='reverse' then
        if note_text='' then raise exception 'REASON_REQUIRED';end if;
        select * into old_move from public.popup_movements where id=(p_data->>'movement')::uuid and sku=s;
        if not found or old_move.reverses is not null or exists(select 1 from public.popup_movements where reverses=old_move.id)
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
      if exists(select 1 from public.popup_movements where sku=s and source=src and occurred_at>happened)
        then raise exception 'MOVE_DATE';end if;
      if origin<>'origin' and n>minimus_private.balance(s,src,origin) then raise exception 'INSUFFICIENT';end if;
      insert into public.popup_movements(sku,source,from_loc,to_loc,qty,occurred_at,operator,note,reverses,request_id)
        values(s,src,origin,dest,n,happened,who,note_text,rev,p_request);
    else raise exception 'INVALID_INPUT';end if;
    update public.popup_items set version=version+1 where sku=s;
  end if;
  update public.popup_event set revision=revision+1 where id=1;
  receipt:=jsonb_build_object('activity',1,'sku',s);
  update public.operation_receipts set result=receipt where actor=auth.uid() and request_id=p_request;
  return receipt;
end $$;

create function public.activity_snapshot() returns jsonb language sql stable security invoker set search_path='' as $$
with totals as (
  select sku, coalesce(-sum(qty) filter(where source='jp' and loc='origin'),0) as japan,
    coalesce(-sum(qty) filter(where source='tw' and loc='origin'),0) as taiwan,
    coalesce(sum(qty) filter(where loc='japan'),0) as returned,
    coalesce(sum(qty) filter(where loc='warehouse'),0) as warehouse,
    coalesce(sum(qty) filter(where loc='site'),0) as site
  from public.popup_balances group by sku
), items as (
  select i.*,coalesce(t.japan,0) japan,coalesce(t.taiwan,0) taiwan,coalesce(t.returned,0) returned,
    coalesce(t.warehouse,0) warehouse,coalesce(t.site,0) site,
    coalesce((select jsonb_agg(c.code) from public.popup_codes c where c.sku=i.sku),'[]'::jsonb) codes,
    coalesce((select jsonb_object_agg(b.source||'_'||b.loc,b.qty) from public.popup_balances b
      where b.sku=i.sku and b.loc in ('warehouse','site','japan')),'{}'::jsonb) balances
  from public.popup_items i left join totals t using(sku)
)
select to_jsonb(e) || jsonb_build_object(
 'items',coalesce((select jsonb_agg(to_jsonb(i) order by i.sku) from items i),'[]'::jsonb),
 'movements',coalesce((select jsonb_agg(to_jsonb(m) order by m.occurred_at desc,m.created_at desc,m.id) from public.popup_movements m),'[]'::jsonb),
 'plans',coalesce((select jsonb_agg(to_jsonb(p) order by p.created_at desc,p.id) from public.popup_plan_log p),'[]'::jsonb))
from public.popup_event e where id=1
$$;
revoke all on function public.activity_write(uuid,text,jsonb), public.activity_snapshot() from public,anon;
grant execute on function public.activity_write(uuid,text,jsonb), public.activity_snapshot() to authenticated;
commit;
