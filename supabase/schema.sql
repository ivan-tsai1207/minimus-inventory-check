-- ============================================================
-- MINIMUS 庫存系統 — Supabase Database Schema
-- ============================================================
-- 舊版基線。新建的空白測試庫先套用本檔，再依檔名順序執行 migrations/。
-- 既有系統須先比對現況及備份，只執行尚未套用的增量遷移。
-- ============================================================

-- ——— 啟用 UUID 擴充 ———
create extension if not exists "pgcrypto";

-- ============================================================
-- 1. members — 成員管理
-- ============================================================
create table if not exists members (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,
  email       text unique not null,
  role        text not null default 'operator'
                check (role in ('admin','manager','operator','viewer')),
  status      text not null default 'active'
                check (status in ('active','disabled','invited')),
  last_used_at timestamptz,
  created_at  timestamptz not null default now()
);

-- ============================================================
-- 2. products — 商品主檔
-- ============================================================
create table if not exists products (
  id           text primary key,       -- 品番 / 條碼
  name         text not null,
  color        text not null default '',
  size         text not null default '',
  expected_qty integer not null default 0,
  created_at   timestamptz not null default now()
);

-- ============================================================
-- 3. inventory_sessions — 盤點作業
-- ============================================================
create table if not exists inventory_sessions (
  id           uuid primary key default gen_random_uuid(),
  title        text not null,
  sheet_name   text,
  sheet_url    text,
  status       text not null default 'active'
                 check (status in ('active','completed')),
  created_by   text,                   -- operator email / name
  completed_at timestamptz,
  created_at   timestamptz not null default now()
);

-- ============================================================
-- 4. inventory_rows — 盤點明細
-- ============================================================
create table if not exists inventory_rows (
  id               uuid primary key default gen_random_uuid(),
  session_id       uuid not null references inventory_sessions(id) on delete cascade,
  product_id       text not null,
  product_name     text not null,
  color            text not null default '',
  size             text not null default '',
  qty              integer not null default 0,
  expected_qty     integer not null default 0,
  scan_date        date,
  status           text not null default 'pending'
                     check (status in ('pending','done','warn','danger')),
  confirm_status   text not null default 'unconfirmed'
                     check (confirm_status in ('unconfirmed','confirmed','rejected','warn')),
  note             text not null default '',
  is_new           boolean not null default false,
  last_edited_at   timestamptz,
  last_edited_by   text,
  first_scanned_at timestamptz,
  last_scanned_at  timestamptz,
  created_at       timestamptz not null default now()
);

create index if not exists inventory_rows_session_id_idx on inventory_rows(session_id);

-- ============================================================
-- 5. audit_log — 編輯歷程
-- ============================================================
create table if not exists audit_log (
  id         uuid primary key default gen_random_uuid(),
  row_id     uuid not null references inventory_rows(id) on delete cascade,
  action     text not null,
  from_value text,
  to_value   text,
  operator   text not null,
  created_at timestamptz not null default now()
);

create index if not exists audit_log_row_id_idx on audit_log(row_id);

-- ============================================================
-- Row Level Security (RLS) — 啟用但允許已登入的所有使用者存取
-- 未來可根據 members.role 加上更細的限制
-- ============================================================
alter table members           enable row level security;
alter table products          enable row level security;
alter table inventory_sessions enable row level security;
alter table inventory_rows    enable row level security;
alter table audit_log         enable row level security;

-- 允許已驗證使用者（logged in）存取所有資料（重複執行安全）
drop policy if exists "authenticated users can do everything on members"           on members;
drop policy if exists "authenticated users can do everything on products"          on products;
drop policy if exists "authenticated users can do everything on inventory_sessions" on inventory_sessions;
drop policy if exists "authenticated users can do everything on inventory_rows"    on inventory_rows;
drop policy if exists "authenticated users can do everything on audit_log"         on audit_log;

create policy "authenticated users can do everything on members"
  on members for all to authenticated using (true) with check (true);

create policy "authenticated users can do everything on products"
  on products for all to authenticated using (true) with check (true);

create policy "authenticated users can do everything on inventory_sessions"
  on inventory_sessions for all to authenticated using (true) with check (true);

create policy "authenticated users can do everything on inventory_rows"
  on inventory_rows for all to authenticated using (true) with check (true);

create policy "authenticated users can do everything on audit_log"
  on audit_log for all to authenticated using (true) with check (true);

-- ============================================================
-- 初始成員 seed（選填 — 可以刪除）
-- 在 Supabase Authentication 建立使用者後，把 email 填進來
-- ============================================================
-- insert into members (name, email, role) values
--   ('星野 あかり', 'your-email@example.com', 'admin');

-- ============================================================
-- v1.2 追加：約束、索引與 RPC（冪等，可重複執行）
-- ============================================================

-- P1：session_id + product_id 唯一索引（供 bulkUpsertRows onConflict 使用）
create unique index if not exists inventory_rows_session_product_uidx
  on inventory_rows(session_id, product_id);

-- P1：單一 active session 約束
-- 注意：若 DB 已有多筆 active session，請先執行：
--   UPDATE inventory_sessions SET status = 'completed' WHERE status = 'active';
create unique index if not exists inventory_sessions_single_active_uidx
  on inventory_sessions(status) where status = 'active';

-- P2：常用查詢索引
create index if not exists inventory_sessions_status_created_idx
  on inventory_sessions(status, created_at desc);

create index if not exists inventory_rows_product_id_idx
  on inventory_rows(product_id);

create index if not exists members_email_idx
  on members(email);

create index if not exists members_role_status_idx
  on members(role, status);

-- P2：數量非負約束（冪等）
do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'inventory_rows_qty_non_negative'
  ) then
    alter table inventory_rows
      add constraint inventory_rows_qty_non_negative check (qty >= 0);
  end if;

  if not exists (
    select 1 from pg_constraint where conname = 'inventory_rows_expected_qty_non_negative'
  ) then
    alter table inventory_rows
      add constraint inventory_rows_expected_qty_non_negative check (expected_qty >= 0);
  end if;
end$$;

-- ============================================================
-- P1：scan_inventory_barcode RPC
-- SELECT ... FOR UPDATE 確保 concurrent scan 不遺失數量
-- ============================================================
create or replace function scan_inventory_barcode(
  p_session_id uuid,
  p_barcode    text,
  p_operator   text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row inventory_rows%rowtype;
  v_now timestamptz := now();
begin
  select * into v_row
  from inventory_rows
  where session_id = p_session_id
    and product_id = p_barcode
  for update;

  if not found then
    insert into inventory_rows (
      session_id, product_id, product_name,
      qty, expected_qty,
      scan_date, status, confirm_status, note, is_new,
      first_scanned_at, last_scanned_at, last_edited_at, last_edited_by
    ) values (
      p_session_id, p_barcode, p_barcode,
      1, 0,
      current_date, 'done', 'unconfirmed', '', true,
      v_now, v_now, v_now, p_operator
    )
    returning * into v_row;

    return jsonb_build_object('action', 'created', 'rowId', v_row.id);
  end if;

  update inventory_rows
  set
    qty              = qty + 1,
    status           = case
                         when expected_qty > 0 and qty + 1 > expected_qty then 'warn'
                         else 'done'
                       end,
    scan_date        = current_date,
    first_scanned_at = coalesce(first_scanned_at, v_now),
    last_scanned_at  = v_now,
    last_edited_at   = v_now,
    last_edited_by   = p_operator
  where id = v_row.id;

  insert into audit_log (row_id, action, from_value, to_value, operator)
  values (v_row.id, '掃碼', v_row.qty::text, (v_row.qty + 1)::text, p_operator);

  return jsonb_build_object('action', 'updated', 'rowId', v_row.id);
end;
$$;

-- 限制僅 authenticated 使用者可呼叫 RPC
revoke all on function scan_inventory_barcode(uuid, text, text) from public;
grant execute on function scan_inventory_barcode(uuid, text, text) to authenticated;
