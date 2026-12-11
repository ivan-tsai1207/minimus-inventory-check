-- Apply once after the existing schema. A failed precondition rolls this transaction back.
begin;
create schema if not exists minimus_private;
revoke all on schema minimus_private from public, anon, authenticated;

alter table public.inventory_sessions
  add column as_of timestamptz,
  add column source_mapping jsonb not null default '{}',
  add column revision integer not null default 0,
  add column closed_by text;
update public.inventory_sessions set as_of = created_at;
alter table public.inventory_sessions alter column as_of set not null;
alter table public.inventory_sessions drop constraint inventory_sessions_status_check;
alter table public.inventory_sessions add check (status in ('active','completed','cancelled'));
alter table public.inventory_rows alter column expected_qty drop not null, alter column expected_qty drop default,
  add column counted boolean not null default false, add column version integer not null default 0,
  add column provisional_code text, add column closed_codes text[];
update public.inventory_rows set counted = true
where qty > 0 or scan_date is not null or first_scanned_at is not null or status = 'done'
   or exists(select 1 from public.audit_log a where a.row_id=inventory_rows.id
     and a.action in ('手動編輯數量','歷程編輯') and a.to_value='0');
create unique index if not exists inventory_sessions_single_active_uidx
  on public.inventory_sessions(status) where status='active';
create unique index if not exists inventory_rows_session_product_uidx on public.inventory_rows(session_id,product_id);

create table public.product_codes (
  code text primary key check (btrim(code) <> ''), product_id text not null
);
create index product_codes_product_idx on public.product_codes(product_id);
alter table public.audit_log add column request_id uuid;
insert into public.product_codes
  select product_id, product_id from public.inventory_rows where btrim(product_id) <> ''
  union select id,id from public.products where btrim(id) <> '';
-- The old application only accepted the product ID. Later aliases must not change a historical export.
update public.inventory_rows r set closed_codes='{}' where exists (
  select 1 from public.inventory_sessions s where s.id=r.session_id and s.status<>'active');

create table public.operation_receipts (
  actor uuid not null, request_id uuid not null, command text not null, fingerprint text not null,
  result jsonb, created_at timestamptz not null default now(), primary key(actor,request_id)
);
create function public.warehouse_role() returns text language sql stable security definer
set search_path = '' as $$
  select m.role from public.members m join auth.users u on u.email=m.email
  where u.id=(select auth.uid()) and m.status='active'
$$;
revoke all on function public.warehouse_role() from public, anon;
grant execute on function public.warehouse_role() to authenticated;

-- PostgREST reads use row policies. Writes to counts, receipts and audits only go through the RPC below.
do $$
declare tbl text;
begin
  foreach tbl in array array['products','inventory_sessions','inventory_rows','audit_log','product_codes','operation_receipts','members'] loop
    execute format('alter table public.%I enable row level security',tbl);
    execute format('drop policy if exists %I on public.%I','authenticated users can do everything on ' || tbl,tbl);
    execute format('revoke all on table public.%I from public, anon, authenticated',tbl);
    execute format('grant select on table public.%I to authenticated',tbl);
    if tbl not in ('members','operation_receipts') then
      execute format('create policy active_member_read on public.%I for select to authenticated using ((select public.warehouse_role()) is not null)',tbl);
    end if;
  end loop;
end $$;
create policy own_receipts on public.operation_receipts for select to authenticated
  using (actor=(select auth.uid()) and (select public.warehouse_role()) is not null);
create policy member_read on public.members for select to authenticated
  using (email=(select auth.jwt()->>'email') or (select public.warehouse_role())='admin');
create policy member_admin on public.members for all to authenticated
  using ((select public.warehouse_role())='admin') with check ((select public.warehouse_role())='admin');
grant update,delete,insert on public.members to authenticated;
drop function if exists public.scan_inventory_barcode(uuid,text,text);

create function minimus_private.require_writer(manage boolean default false) returns text
language plpgsql stable set search_path = '' as $$
declare role_name text := public.warehouse_role();
begin
  if role_name is null or role_name='viewer' or (manage and role_name not in ('admin','manager')) then
    raise exception 'FORBIDDEN';
  end if;
  return (select email from auth.users where id=auth.uid());
end $$;

create function minimus_private.claim(k uuid, op text, body jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare receipt public.operation_receipts;
begin
  if k is null or jsonb_typeof(body) is distinct from 'object' then raise exception 'INVALID_INPUT'; end if;
  insert into public.operation_receipts(actor,request_id,command,fingerprint)
    values(auth.uid(),k,op,md5(body::text)) on conflict do nothing;
  if found then return null; end if;
  select * into strict receipt from public.operation_receipts where actor=auth.uid() and request_id=k;
  if receipt.command<>op or receipt.fingerprint<>md5(body::text) then raise exception 'REQUEST_CONFLICT'; end if;
  return receipt.result;
end $$;

create function minimus_private.quantity(val jsonb) returns integer language plpgsql immutable as $$
begin
  if jsonb_typeof(val) is distinct from 'number' or val::text !~ '^[0-9]+$' or length(val::text)>10
    or (val::text)::numeric>2147483647 then raise exception 'INVALID_QTY'; end if;
  return (val::text)::integer;
end $$;

create function minimus_private.bind_code(tag text, sku text) returns void language plpgsql set search_path='' as $$
begin
  if nullif(btrim(tag),'') is null or length(tag)>200 or nullif(btrim(sku),'') is null or length(sku)>200
    or tag ~* '^[+-]?[0-9]+([.][0-9]+)?e[+-]?[0-9]+$' then raise exception 'INVALID_CODE'; end if;
  insert into public.product_codes(code,product_id) values(tag,sku) on conflict do nothing;
  if (select product_id from public.product_codes where code=tag)<>sku then raise exception 'CODE_CONFLICT'; end if;
end $$;

create function minimus_private.register_product(sku text, label text, shade text, fit text)
returns void language plpgsql set search_path='' as $$
declare existing public.products;
begin
  insert into public.products(id,name,color,size) values(sku,label,shade,fit) on conflict do nothing;
  if found then return; end if;
  select * into strict existing from public.products where id=sku for update;
  if existing.name<>label or (existing.color<>'' and shade<>'' and existing.color<>shade)
    or (existing.size<>'' and fit<>'' and existing.size<>fit) then raise exception 'PRODUCT_CONFLICT' using detail=sku; end if;
  if (existing.color='' and shade<>'') or (existing.size='' and fit<>'') then
    update public.products set color=coalesce(nullif(color,''),shade),size=coalesce(nullif(size,''),fit) where id=sku;
  end if;
end $$;

create function minimus_private.create_count(b jsonb, who text) returns uuid language plpgsql set search_path='' as $$
declare sid uuid; item jsonb; sku text; tag text; expected integer;
begin
  if nullif(btrim(b->>'title'),'') is null or nullif(btrim(b->>'source'),'') is null or
     jsonb_typeof(b->'mapping') is distinct from 'object' or nullif(b->>'asOf','') is null or
     jsonb_typeof(b->'items') is distinct from 'array' or jsonb_array_length(b->'items') not between 1 and 5000
     then raise exception 'INVALID_INPUT'; end if;
  insert into public.inventory_sessions(title,sheet_url,sheet_name,as_of,source_mapping,created_by)
    values(btrim(b->>'title'), b->>'source', b->>'sheet',(b->>'asOf')::timestamptz,b->'mapping',who) returning id into sid;
  for item in select value from jsonb_array_elements(b->'items') loop
    sku:=btrim(item->>'id'); tag:=btrim(item->>'barcode');
    if jsonb_typeof(item->'id') is distinct from 'string' or nullif(btrim(item->>'name'),'') is null
      then raise exception 'INVALID_PRODUCT'; end if;
    perform minimus_private.bind_code(sku,sku);
    if nullif(tag,'') is not null then
      if jsonb_typeof(item->'barcode')<>'string' then raise exception 'INVALID_CODE'; end if;
      perform minimus_private.bind_code(tag,sku);
    end if;
    expected:=null;
    if item->>'expected' is not null then expected:=minimus_private.quantity(item->'expected'); end if;
    insert into public.inventory_rows(session_id,product_id,product_name,color,size,expected_qty)
      values(sid,sku,btrim(item->>'name'),coalesce(item->>'color',''),coalesce(item->>'size',''),expected);
    perform minimus_private.register_product(sku,btrim(item->>'name'),coalesce(item->>'color',''),coalesce(item->>'size',''));
  end loop;
  return sid;
end $$;

create function public.warehouse_write(p_request uuid, p_action text, p_data jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare who text; v_result jsonb; sess public.inventory_sessions; r public.inventory_rows; old_row jsonb;
  sid uuid; sku text; tag text; new_qty integer; manage boolean:=p_action in ('start','finish','cancel');
begin
  who:=minimus_private.require_writer(manage);
  if p_action='cancel' and public.warehouse_role()<>'admin' then raise exception 'FORBIDDEN'; end if;
  v_result:=minimus_private.claim(p_request,'inventory/'||p_action,p_data);
  if v_result is not null then return v_result; end if;
  if p_action='start' then
    sid:=minimus_private.create_count(p_data,who);
  else
    sid:=(p_data->>'session')::uuid;
    select * into sess from public.inventory_sessions where id=sid for update;
    if not found or sess.status<>'active' then raise exception 'SESSION_CLOSED'; end if;
    if p_action in ('finish','cancel') then
      if sess.revision is distinct from (p_data->>'version')::integer then raise exception 'STALE'; end if;
      if p_action='finish' and (not exists(select 1 from public.inventory_rows where session_id=sid) or exists
        (select 1 from public.inventory_rows where session_id=sid and (not counted or (is_new and confirm_status<>'confirmed'))))
        then raise exception 'INCOMPLETE'; end if;
      update public.inventory_rows saved_row set closed_codes=array(select c.code from public.product_codes c
        where c.product_id=saved_row.product_id and c.code<>saved_row.product_id order by c.code) where saved_row.session_id=sid;
      update public.inventory_sessions set status=case p_action when 'finish' then 'completed' else 'cancelled' end,
        completed_at=now(), closed_by=who where id=sid;
    elsif p_action='unknown' then
      sku:=btrim(p_data->>'sku'); tag:=btrim(p_data->>'code');
      if jsonb_typeof(p_data->'sku') is distinct from 'string' then raise exception 'INVALID_CODE'; end if;
      if nullif(sku,'') is null or length(sku)>200 or length(tag)>200
        or sku ~* '^[+-]?[0-9]+([.][0-9]+)?e[+-]?[0-9]+$'
        or tag ~* '^[+-]?[0-9]+([.][0-9]+)?e[+-]?[0-9]+$' then raise exception 'INVALID_CODE';end if;
      if exists(select 1 from public.product_codes where code in (sku,tag) and product_id<>sku) or exists(
        select 1 from public.inventory_rows where session_id=sid and (product_id in (sku,tag) or provisional_code in (sku,tag)))
        then raise exception 'CODE_CONFLICT';end if;
      new_qty:=minimus_private.quantity(p_data->'qty');
      insert into public.inventory_rows(session_id,product_id,product_name,color,size,qty,expected_qty,is_new,counted,
        status,note,last_edited_by,last_edited_at,scan_date,provisional_code)
        values(sid,sku,coalesce(nullif(btrim(p_data->>'name'),''),'待確認商品'),coalesce(p_data->>'color',''),
        coalesce(p_data->>'size',''),new_qty,null,true,true,'done',coalesce(p_data->>'note',''),who,now(),
        (now() at time zone 'Asia/Taipei')::date,nullif(tag,sku)) returning * into r;
    elsif p_action in ('scan','link','set','review') then
      select * into r from public.inventory_rows where session_id=sid and id=(p_data->>'row')::uuid for update;
      if not found then raise exception 'ROW_MISSING'; end if;
      old_row:=to_jsonb(r);
      if p_action in ('set','review','link') and r.version is distinct from (p_data->>'version')::integer then raise exception 'STALE'; end if;
      if p_action in ('scan','link') then
        tag:=btrim(p_data->>'code');
        if p_action='link' then
          if r.is_new and r.confirm_status<>'confirmed' then raise exception 'INVALID_PRODUCT';end if;
          if exists(select 1 from public.inventory_rows where session_id=sid and id<>r.id and (product_id=tag or provisional_code=tag))
            then raise exception 'CODE_CONFLICT';end if;
          perform minimus_private.bind_code(tag,r.product_id);
        end if;
        if tag is null or (tag<>r.product_id and tag is distinct from r.provisional_code and not exists(select 1 from public.product_codes where code=tag and product_id=r.product_id))
          then raise exception 'INVALID_CODE'; end if;
        new_qty:=r.qty+1;
      else
        new_qty:=minimus_private.quantity(p_data->'qty');
      end if;
      if p_action='review' and (not r.is_new or nullif(btrim(p_data->>'name'),'') is null or btrim(p_data->>'name')='待確認商品')
        then raise exception 'INVALID_PRODUCT'; end if;
      update public.inventory_rows set qty=new_qty,counted=true,version=version+1,
        status=case when expected_qty is not null and new_qty<>expected_qty then 'warn' else 'done' end,
        note=case when p_data?'note' then coalesce(p_data->>'note','') else note end,
        product_name=case when p_action='review' then btrim(p_data->>'name') else product_name end,
        color=case when p_action='review' or (p_action='set' and color='' and not is_new)
                   then btrim(coalesce(p_data->>'color','')) else color end,
        size=case when p_action='review' or (p_action='set' and size='' and not is_new)
                  then btrim(coalesce(p_data->>'size','')) else size end,
        confirm_status=case when p_action='review' then 'confirmed' else confirm_status end,
        scan_date=(now() at time zone 'Asia/Taipei')::date,
        first_scanned_at=case when p_action in ('scan','link') then coalesce(first_scanned_at,now()) else first_scanned_at end,
        last_scanned_at=case when p_action in ('scan','link') then now() else last_scanned_at end,
        last_edited_at=now(),last_edited_by=who where id=r.id returning * into r;
      if p_action='review' then
        perform minimus_private.bind_code(r.product_id,r.product_id);
        if r.provisional_code is not null then perform minimus_private.bind_code(r.provisional_code,r.product_id); end if;
        update public.inventory_rows set provisional_code=null where id=r.id returning * into r;
        perform minimus_private.register_product(r.product_id,r.product_name,r.color,r.size);
      elsif p_action='set' and (old_row->>'color'<>r.color or old_row->>'size'<>r.size) then
        perform minimus_private.register_product(r.product_id,r.product_name,r.color,r.size);
      end if;
    else raise exception 'INVALID_INPUT';
    end if;
    if r.id is not null then
      insert into public.audit_log(row_id,action,from_value,to_value,operator,request_id)
        values(r.id,p_action,old_row::text,to_jsonb(r)::text,who,p_request);
    end if;
    update public.inventory_sessions set revision=revision+1 where id=sid;
  end if;
  v_result:=jsonb_build_object('session',sid,'row',r.id);
  update public.operation_receipts set result=v_result where actor=auth.uid() and request_id=p_request;
  return v_result;
end $$;

create function public.warehouse_snapshot(p_id uuid default null) returns jsonb language sql stable security invoker
set search_path='' as $$
  select to_jsonb(s) || jsonb_build_object('rows',coalesce((
    select jsonb_agg((to_jsonb(r)-'closed_codes') || jsonb_build_object('codes',coalesce(to_jsonb(r.closed_codes),(
      select jsonb_agg(c.code order by c.code) from public.product_codes c
      where c.product_id=r.product_id and c.code<>r.product_id),'[]'::jsonb)
        || case when r.provisional_code is null then '[]'::jsonb else jsonb_build_array(r.provisional_code) end) order by r.product_id)
    from public.inventory_rows r where r.session_id=s.id),'[]'::jsonb))
  from public.inventory_sessions s where (p_id is null and s.status='active') or s.id=p_id
$$;
revoke all on function public.warehouse_write(uuid,text,jsonb), public.warehouse_snapshot(uuid) from public,anon;
grant execute on function public.warehouse_write(uuid,text,jsonb), public.warehouse_snapshot(uuid) to authenticated;
commit;
