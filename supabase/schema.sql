-- ============================================================
-- MINIMUS 庫存系統 — Supabase Database Schema
-- ============================================================
-- 在 Supabase Dashboard → SQL Editor 貼上此檔案全部內容並執行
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

-- 允許已驗證使用者（logged in）存取所有資料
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
