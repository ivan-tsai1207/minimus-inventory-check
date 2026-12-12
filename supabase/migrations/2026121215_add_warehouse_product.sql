begin;

create function public.warehouse_add_product(p_request uuid,p_data jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  who text:=minimus_private.require_writer();
  receipt jsonb;
  sid uuid:=(p_data->>'session')::uuid;
  v_box uuid:=(p_data->>'box')::uuid;
  sku text:=btrim(p_data->>'sku');
  tag text:=nullif(btrim(p_data->>'code'),'');
  label text:=nullif(btrim(p_data->>'name'),'');
  shade text:=btrim(coalesce(p_data->>'color',''));
  fit text:=btrim(coalesce(p_data->>'size',''));
  product public.products;
  v_row uuid;
begin
  receipt:=minimus_private.claim(p_request,
    case when v_box is null then 'inventory/add_product' else 'box/add_product' end,p_data);
  if receipt is not null then return receipt; end if;
  perform 1 from public.inventory_sessions where id=sid and status='active' for update;
  if not found then raise exception 'SESSION_CLOSED'; end if;
  if v_box is not null and not exists(select 1 from public.warehouse_box_counts d
    where d.box_id=v_box and d.session_id=sid and d.status='draft') then
    raise exception 'BOX_COUNT_CLOSED';
  end if;

  if jsonb_typeof(p_data->'sku') is distinct from 'string' or nullif(sku,'') is null then
    raise exception 'INVALID_CODE';
  end if;
  if exists(select 1 from public.inventory_rows
    where session_id=sid and (product_id=sku or provisional_code=sku)) then
    raise exception 'PRODUCT_ALREADY_LISTED';
  end if;
  if tag is not null and exists(select 1 from public.inventory_rows
    where session_id=sid and (product_id=tag or provisional_code=tag)) then
    raise exception 'CODE_CONFLICT';
  end if;
  select * into product from public.products where id=sku;
  label:=coalesce(label,product.name);
  shade:=coalesce(nullif(shade,''),product.color,'');
  fit:=coalesce(nullif(fit,''),product.size,'');
  if label is null or length(label)>200 or length(shade)>80 or length(fit)>80 then
    raise exception 'INVALID_PRODUCT';
  end if;
  perform minimus_private.bind_code(sku,sku);
  if tag is not null and tag<>sku then perform minimus_private.bind_code(tag,sku); end if;
  perform minimus_private.register_product(sku,label,shade,fit);
  insert into public.inventory_rows(session_id,product_id,product_name,color,size,qty,expected_qty,
      counted,confirm_status,last_edited_at,last_edited_by)
    values(sid,sku,label,shade,fit,0,null,false,'confirmed',clock_timestamp(),who) returning id into v_row;
  insert into public.audit_log(row_id,action,to_value,operator,request_id)
    values(v_row,'add_product',(select to_jsonb(r)::text from public.inventory_rows r where r.id=v_row),who,p_request);
  update public.inventory_sessions set revision=revision+1 where id=sid;
  receipt:=jsonb_build_object('session',sid,'row',v_row,'box',v_box);
  update public.operation_receipts set result=receipt where actor=auth.uid() and request_id=p_request;
  return receipt;
end $$;

revoke all on function public.warehouse_add_product(uuid,jsonb) from public,anon;
grant execute on function public.warehouse_add_product(uuid,jsonb) to authenticated;
commit;
