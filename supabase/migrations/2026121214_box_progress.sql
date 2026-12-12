begin;

-- Existing drafts have no reliable update timestamp. Record their next saved change.
alter table public.warehouse_box_counts add column updated_at timestamptz;
alter table public.warehouse_box_counts alter column updated_at set default clock_timestamp();

create function minimus_private.touch_warehouse_box_progress() returns trigger
language plpgsql set search_path='' as $$
begin
  new.updated_at:=clock_timestamp();
  return new;
end $$;
create trigger touch_warehouse_box_progress before update of revision on public.warehouse_box_counts
for each row when (old.revision is distinct from new.revision)
execute function minimus_private.touch_warehouse_box_progress();

create or replace function public.warehouse_snapshot(p_id uuid default null) returns jsonb
language sql stable security invoker set search_path='' as $$
  with selected as (
    select * from public.inventory_sessions
    where (p_id is null and status='active') or id=p_id
  ), located as (
    select b.id,b.label,b.location,c.sku,c.qty,false as draft
    from selected s
    join public.warehouse_box_contents c on s.status='active' and p_id is null
    join public.warehouse_boxes b on b.id=c.box_id and b.deleted_at is null
    union all
    select b.id,b.label,b.location,r.product_id,i.qty,true
    from selected s
    join public.warehouse_box_counts d
      on d.session_id=s.id and d.status='draft' and s.status='active' and p_id is null
    join public.warehouse_boxes b on b.id=d.box_id and b.deleted_at is null
    join public.warehouse_box_items i on i.count_id=d.id
    join public.inventory_rows r on r.id=i.row_id
  ), latest as (
    -- Prefer a saved draft that includes this SKU; otherwise show its confirmed location.
    select distinct on (sku,id) id,label,location,sku,qty,draft
    from located order by sku,id,draft desc
  ), distribution as (
    select sku,jsonb_agg(to_jsonb(latest)-'sku' order by label,location,id) as locations
    from latest group by sku
  )
  select to_jsonb(s) || jsonb_build_object('rows',coalesce((
    select jsonb_agg((to_jsonb(r)-'closed_codes')
      || jsonb_build_object('codes',coalesce(to_jsonb(r.closed_codes),(
        select jsonb_agg(c.code order by c.code) from public.product_codes c
        where c.product_id=r.product_id and c.code<>r.product_id),'[]'::jsonb)
          || case when r.provisional_code is null then '[]'::jsonb else jsonb_build_array(r.provisional_code) end)
      || case when ph.photo_version is null then '{}'::jsonb else jsonb_build_object('photo_version',ph.photo_version) end
      || case when d.locations is null then '{}'::jsonb else jsonb_build_object('box_locations',d.locations) end
      order by r.product_id)
    from public.inventory_rows r left join public.product_photos ph on s.status='active' and ph.product_id=r.product_id
    left join distribution d on d.sku=r.product_id
    where r.session_id=s.id),'[]'::jsonb))
  from selected s
$$;

create or replace function public.warehouse_box_snapshot(p_box uuid default null)
returns jsonb language sql stable security invoker set search_path='' as $$
  with active as (select id from public.inventory_sessions where status='active'),
  boxes as (
    select b.id,b.location,b.label,b.confirmed_at,b.revision,
      case when draft.id is not null then 'draft'
           when exists (select 1 from public.warehouse_box_counts c where c.box_id=b.id and c.session_id=(select id from active)
             and c.status='confirmed' and not c.transfer) then 'confirmed'
           else 'pending' end as progress,
      draft.id as draft_id,draft.revision as draft_revision,
      case when draft.id is not null then draft.updated_at else b.confirmed_at end as updated_at
    from public.warehouse_boxes b
    left join public.warehouse_box_counts draft on draft.box_id=b.id and draft.status='draft'
      and draft.session_id=(select id from active)
    where b.deleted_at is null
  ), counts as (
    select b.id,count(*) as item_count,sum(i.qty) as piece_count
    from boxes b join public.warehouse_box_items i on i.count_id=b.draft_id
    where p_box is null group by b.id
    union all
    select b.id,count(*),sum(c.qty)
    from boxes b join public.warehouse_box_contents c on c.box_id=b.id
    where p_box is null and b.draft_id is null group by b.id
  ), selected as (select * from boxes where id=p_box)
  select jsonb_build_object('session',(select id from active),
    'boxes',case when p_box is null then coalesce((
      select jsonb_agg((to_jsonb(b)-'draft_id'-'draft_revision') || jsonb_build_object(
        'item_count',coalesce(c.item_count,0),'piece_count',coalesce(c.piece_count,0)
      ) order by b.location,b.label)
      from boxes b left join counts c on c.id=b.id),'[]'::jsonb) end,
    'box',(select to_jsonb(b)-'draft_id'-'draft_revision' from selected b),
    'targets',case when p_box is not null and not exists(select 1 from selected where draft_id is not null) then
      coalesce((select jsonb_agg(to_jsonb(b)-'draft_id'-'draft_revision' order by location,label)
        from boxes b where b.id<>p_box and b.draft_id is null),'[]'::jsonb) end,
    'draft',(select jsonb_build_object('id',b.draft_id,'revision',b.draft_revision,'session_id',(select id from active),
      'items',coalesce((select jsonb_agg(jsonb_build_object(
        'id',r.id,'product_id',r.product_id,'product_name',r.product_name,'color',r.color,'size',r.size,
        'qty',i.qty,'photo_version',p.photo_version
      ) order by r.product_name,r.color,r.size,r.product_id)
      from public.warehouse_box_items i join public.inventory_rows r on r.id=i.row_id
      left join public.product_photos p on p.product_id=r.product_id
      where i.count_id=b.draft_id),'[]'::jsonb)) from selected b where b.draft_id is not null),
    'confirmed',(select jsonb_build_object('id',b.id,'revision',b.revision,'confirmed_at',b.confirmed_at,
      'items',coalesce((select jsonb_agg(jsonb_build_object(
        'id',r.id,'product_id',r.product_id,'product_name',r.product_name,'color',r.color,'size',r.size,
        'qty',i.qty,'photo_version',p.photo_version
      ) order by r.product_name,r.color,r.size,r.product_id)
      from public.warehouse_box_contents i join public.inventory_rows r on r.id=i.row_id
      left join public.product_photos p on p.product_id=r.product_id
      where i.box_id=b.id),'[]'::jsonb)) from selected b where b.confirmed_at is not null))
$$;

commit;
