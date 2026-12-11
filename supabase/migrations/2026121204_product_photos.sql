begin;

create table minimus_private.product_photo_assets (
  version text primary key,
  mime text not null,
  content bytea not null,
  check (octet_length(content) between 12 and 204800),
  check (version = encode(sha256(content), 'hex')),
  check (
    (mime = 'image/webp' and substring(content from 1 for 4) = decode('52494646','hex')
                         and substring(content from 9 for 4) = decode('57454250','hex')) or
    (mime = 'image/jpeg' and substring(content from 1 for 3) = decode('ffd8ff','hex')
                         and substring(content from octet_length(content)-1) = decode('ffd9','hex'))
  )
);
revoke all on minimus_private.product_photo_assets from public, anon, authenticated;

create table public.product_photos (
  product_id text primary key references public.products(id),
  photo_version text not null references minimus_private.product_photo_assets(version)
);
alter table public.product_photos enable row level security;
revoke all on public.product_photos from public, anon, authenticated;
grant select on public.product_photos to authenticated;
create policy active_member_read on public.product_photos for select to authenticated
  using ((select public.warehouse_role()) is not null);

-- The deployment account calls this private function with bound JSON parameters.
-- The expected previous hash protects a reviewed mapping from concurrent changes.
create function minimus_private.import_product_photos(p_assets jsonb, p_links jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  asset jsonb;
  link jsonb;
  previous_version text;
  inserted_assets integer := 0;
  updated_products integer := 0;
begin
  if jsonb_typeof(p_assets) is distinct from 'array' or jsonb_typeof(p_links) is distinct from 'array' then
    raise exception 'INVALID_PHOTO_BATCH';
  end if;
  if exists (select 1 from jsonb_array_elements(p_links) as rows(entry)
             group by entry->>'sku' having count(*) > 1) then
    raise exception 'DUPLICATE_PHOTO_SKU';
  end if;

  for asset in select value from jsonb_array_elements(p_assets) order by value->>'version' loop
    if jsonb_typeof(asset->'base64') is distinct from 'string' or length(asset->>'base64') not between 1 and 273068
      or jsonb_typeof(asset->'version') is distinct from 'string' or asset->>'version' !~ '^[0-9a-f]{64}$'
      or jsonb_typeof(asset->'mime') is distinct from 'string' or asset->>'mime' not in ('image/jpeg','image/webp') then
      raise exception 'INVALID_PHOTO_ASSET';
    end if;
    insert into minimus_private.product_photo_assets(version,mime,content)
      values(asset->>'version',asset->>'mime',decode(asset->>'base64','base64'))
      on conflict (version) do nothing;
    if found then inserted_assets := inserted_assets+1; end if;
  end loop;

  for link in select value from jsonb_array_elements(p_links) order by value->>'sku' loop
    if jsonb_typeof(link->'sku') is distinct from 'string' or length(btrim(link->>'sku')) not between 1 and 200
      or jsonb_typeof(link->'version') is distinct from 'string' or link->>'version' !~ '^[0-9a-f]{64}$'
      or (link->>'previous' is not null and (jsonb_typeof(link->'previous') <> 'string' or link->>'previous' !~ '^[0-9a-f]{64}$')) then
      raise exception 'INVALID_PHOTO_LINK';
    end if;
    perform 1 from public.products where id=link->>'sku' for update;
    if not found then raise exception 'UNKNOWN_PHOTO_SKU' using detail=link->>'sku'; end if;

    select photo_version into previous_version from public.product_photos where product_id=link->>'sku';
    if previous_version = link->>'version' then continue; end if;
    if previous_version is distinct from (link->>'previous') then
      raise exception 'PHOTO_CONFLICT' using detail=link->>'sku';
    end if;
    insert into public.product_photos(product_id,photo_version) values(link->>'sku',link->>'version')
      on conflict (product_id) do update set photo_version=excluded.photo_version;
    updated_products := updated_products+1;
  end loop;
  return jsonb_build_object('assets_inserted',inserted_assets,'products_updated',updated_products);
end $$;
revoke all on function minimus_private.import_product_photos(jsonb,jsonb) from public, anon, authenticated;

create function public.read_product_photo(p_sku text, p_version text, p_metadata_only boolean default false)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  if public.warehouse_role() is null then raise insufficient_privilege; end if;
  return (select jsonb_build_object('mime',a.mime,'content',case when not p_metadata_only then encode(a.content,'base64') end)
    from public.product_photos p join minimus_private.product_photo_assets a on a.version=p.photo_version
    where p.product_id=p_sku and p.photo_version=p_version);
end $$;
revoke all on function public.read_product_photo(text,text,boolean) from public, anon;
grant execute on function public.read_product_photo(text,text,boolean) to authenticated;

create or replace function public.warehouse_snapshot(p_id uuid default null) returns jsonb
language sql stable security invoker set search_path='' as $$
  select to_jsonb(s) || jsonb_build_object('rows',coalesce((
    select jsonb_agg((to_jsonb(r)-'closed_codes')
      || jsonb_build_object('codes',coalesce(to_jsonb(r.closed_codes),(
        select jsonb_agg(c.code order by c.code) from public.product_codes c
        where c.product_id=r.product_id and c.code<>r.product_id),'[]'::jsonb)
          || case when r.provisional_code is null then '[]'::jsonb else jsonb_build_array(r.provisional_code) end)
      || case when ph.photo_version is null then '{}'::jsonb else jsonb_build_object('photo_version',ph.photo_version) end
      order by r.product_id)
    from public.inventory_rows r left join public.product_photos ph on s.status='active' and ph.product_id=r.product_id
    where r.session_id=s.id),'[]'::jsonb))
  from public.inventory_sessions s where (p_id is null and s.status='active') or s.id=p_id
$$;
commit;
