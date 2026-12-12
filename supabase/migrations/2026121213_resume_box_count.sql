begin;

create or replace function public.warehouse_box_write(p_request uuid, p_action text, p_data jsonb)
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

    if p_action in ('begin','resume') then
      if p_action='resume' then
        if box.deleted_at is not null then raise exception 'BOX_REMOVED'; end if;
        if box.revision is distinct from minimus_private.quantity(p_data->'version')
        then raise exception 'STALE'; end if;
        -- Only a box already counted this round may carry its counts forward.
        if not exists (select 1 from public.warehouse_box_counts
            where box_id=box.id and session_id=sid and status='confirmed' and not transfer)
        then raise exception 'STALE'; end if;
        select id into strict previous_count from public.warehouse_box_counts
        where box_id=box.id and session_id=sid and status='confirmed'
        order by confirmed_at desc,id desc limit 1;
      end if;

      insert into public.warehouse_box_counts(box_id,session_id) values(box.id,sid)
      on conflict do nothing returning * into draft;
      if found then
        if p_action='resume' then
          insert into public.warehouse_box_items(count_id,row_id,qty)
          select draft.id,row_id,qty from public.warehouse_box_items where count_id=previous_count;
        end if;
      else
        select * into strict draft from public.warehouse_box_counts
        where box_id=box.id and session_id=sid and status='draft';
      end if;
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
    if p_action in ('begin','resume','finish','discard') then
      update public.inventory_sessions set revision=revision+1 where id=sid;
    end if;
  end if;

  receipt:=jsonb_build_object('box',box.id,'count',draft.id);
  update public.operation_receipts set result=receipt where actor=auth.uid() and request_id=p_request;
  return receipt;
end $$;

commit;
