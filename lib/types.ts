// ============================================================
// MINIMUS 庫存系統 — Shared TypeScript Types
// ============================================================

export type Lang = "zh-Hant" | "ja";

// ——— Auth ———
export type UserRole = "admin" | "manager" | "operator" | "viewer";

export type Member = {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  status: "active" | "disabled" | "invited";
  last_used_at: string | null;
  created_at: string;
};

// ——— Products ———
export type Product = {
  id: string;         // barcode / 品番
  name: string;
  color: string;
  size: string;
  expected_qty: number;
  created_at?: string;
};

// ——— Inventory Session ———
export type SessionStatus = "active" | "completed";

export type InventorySession = {
  id: string;
  title: string;
  sheet_name: string | null;
  sheet_url: string | null;
  status: SessionStatus;
  created_by: string | null;
  completed_at: string | null;
  created_at: string;
};

// ——— Inventory Row ———
export type RowStatus = "pending" | "done" | "warn" | "danger";
export type ConfirmStatus = "unconfirmed" | "confirmed" | "rejected" | "warn";

export type InventoryRow = {
  id: string;
  session_id: string;
  product_id: string;
  product_name: string;
  color: string;
  size: string;
  qty: number;
  expected_qty: number;
  scan_date: string | null;
  status: RowStatus;
  confirm_status: ConfirmStatus;
  note: string;
  is_new: boolean;
  last_edited_at: string | null;
  last_edited_by: string | null;
  first_scanned_at: string | null;
  last_scanned_at: string | null;
  created_at: string;
};

// ——— Audit Log ———
export type AuditEntry = {
  id: string;
  row_id: string;
  action: string;
  from_value: string | null;
  to_value: string | null;
  operator: string;
  created_at: string;
};

// ——— Row with audit entries (joined) ———
export type InventoryRowWithAudit = InventoryRow & {
  audit_log?: AuditEntry[];
};

// ——— Session with rows (joined) ———
export type InventorySessionWithRows = InventorySession & {
  inventory_rows: InventoryRowWithAudit[];
};

// ——— UI helpers ———
export type FilterKey = "all" | RowStatus;

export type ToastKind = "success" | "info" | "error";
export type Toast = { kind: ToastKind; text: string } | null;
