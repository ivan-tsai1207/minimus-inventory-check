"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { requireRole } from "@/lib/auth/requireRole";
import type { InventoryRow, RowStatus, ConfirmStatus } from "@/lib/types";

async function getUser() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  return { supabase, userEmail: user?.email ?? "unknown" };
}

// ——— Session ———

export async function createSession(
  title: string,
  sheetName: string,
  sheetUrl: string
) {
  if (!title.trim()) throw new Error("TITLE_REQUIRED");
  const { supabase, userEmail } = await requireRole(["admin", "manager"]);
  const { data, error } = await supabase
    .from("inventory_sessions")
    .insert({
      title,
      sheet_name: sheetName,
      sheet_url: sheetUrl,
      created_by: userEmail,
    })
    .select()
    .single();
  if (error) throw new Error(`DB_INSERT_FAILED: ${error.message}`);
  revalidatePath("/inventory");
  return data;
}

export async function getActiveSession() {
  const { supabase } = await getUser();
  const { data } = await supabase
    .from("inventory_sessions")
    .select("*, inventory_rows(*)")
    .eq("status", "active")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  return data;
}

export async function completeSession(sessionId: string) {
  const { supabase } = await requireRole(["admin", "manager"]);
  const { error } = await supabase
    .from("inventory_sessions")
    .update({ status: "completed", completed_at: new Date().toISOString() })
    .eq("id", sessionId);
  if (error) throw new Error(`DB_UPDATE_FAILED: ${error.message}`);
  revalidatePath("/inventory");
  revalidatePath("/history");
}

export async function clearSession(sessionId: string) {
  const { supabase } = await requireRole(["admin"]);
  // FK cascade on inventory_rows handles row deletion
  const { error } = await supabase
    .from("inventory_sessions")
    .delete()
    .eq("id", sessionId);
  if (error) throw new Error(`DB_DELETE_FAILED: ${error.message}`);
  revalidatePath("/inventory");
}

// ——— Rows ———

export async function bulkUpsertRows(
  sessionId: string,
  rows: Omit<InventoryRow, "id" | "created_at">[]
) {
  const { supabase } = await requireRole(["admin", "manager"]);
  const toInsert = rows.map((r) => ({ ...r, session_id: sessionId }));
  const { error } = await supabase
    .from("inventory_rows")
    .upsert(toInsert, { onConflict: "session_id,product_id" });
  if (error) throw new Error(`DB_UPSERT_FAILED: ${error.message}`);
  revalidatePath("/inventory");
}

export async function scanBarcode(sessionId: string, barcode: string) {
  const { supabase, userEmail } = await requireRole([
    "admin",
    "manager",
    "operator",
  ]);
  // Uses DB-level RPC with SELECT ... FOR UPDATE to prevent concurrent lost updates
  const { data, error } = await supabase.rpc("scan_inventory_barcode", {
    p_session_id: sessionId,
    p_barcode: barcode,
    p_operator: userEmail,
  });
  if (error) throw new Error(`SCAN_FAILED: ${error.message}`);
  revalidatePath("/inventory");
  return data as { action: "created" | "updated"; rowId: string };
}

export async function updateRowQty(
  rowId: string,
  qty: number,
  note?: string
) {
  if (!Number.isInteger(qty) || qty < 0) throw new Error("INVALID_QTY");
  const { supabase, userEmail } = await requireRole([
    "admin",
    "manager",
    "operator",
  ]);
  const now = new Date().toISOString();

  const { data: row } = await supabase
    .from("inventory_rows")
    .select("qty, expected_qty, note")
    .eq("id", rowId)
    .single();
  if (!row) throw new Error("ROW_NOT_FOUND");

  const newStatus: RowStatus =
    qty === 0
      ? "pending"
      : row.expected_qty > 0 && qty > row.expected_qty
      ? "warn"
      : "done";

  const updates: Record<string, unknown> = {
    qty,
    status: newStatus,
    last_edited_at: now,
    last_edited_by: userEmail,
  };
  if (note !== undefined) updates.note = note;

  const { error } = await supabase
    .from("inventory_rows")
    .update(updates)
    .eq("id", rowId);
  if (error) throw new Error(`DB_UPDATE_FAILED: ${error.message}`);

  if (row.qty !== qty) {
    await supabase.from("audit_log").insert({
      row_id: rowId,
      action: "手動編輯數量",
      from_value: String(row.qty),
      to_value: String(qty),
      operator: userEmail,
    });
  }
  if (note !== undefined && note !== row.note) {
    await supabase.from("audit_log").insert({
      row_id: rowId,
      action: "編輯備考",
      from_value: row.note || "",
      to_value: note,
      operator: userEmail,
    });
  }

  revalidatePath("/inventory");
}

export async function updateRowStatus(rowId: string, status: RowStatus) {
  const { supabase, userEmail } = await requireRole([
    "admin",
    "manager",
    "operator",
  ]);
  const now = new Date().toISOString();

  const { data: row } = await supabase
    .from("inventory_rows")
    .select("status")
    .eq("id", rowId)
    .single();

  const { error } = await supabase
    .from("inventory_rows")
    .update({ status, last_edited_at: now, last_edited_by: userEmail })
    .eq("id", rowId);
  if (error) throw new Error(`DB_UPDATE_FAILED: ${error.message}`);

  await supabase.from("audit_log").insert({
    row_id: rowId,
    action: "修改狀態",
    from_value: row?.status ?? null,
    to_value: status,
    operator: userEmail,
  });

  revalidatePath("/inventory");
}

export async function updateRowConfirm(
  rowId: string,
  confirmStatus: ConfirmStatus
) {
  const { supabase, userEmail } = await requireRole(["admin", "manager"]);
  const now = new Date().toISOString();

  const { data: row } = await supabase
    .from("inventory_rows")
    .select("confirm_status")
    .eq("id", rowId)
    .single();

  const { error } = await supabase
    .from("inventory_rows")
    .update({
      confirm_status: confirmStatus,
      last_edited_at: now,
      last_edited_by: userEmail,
    })
    .eq("id", rowId);
  if (error) throw new Error(`DB_UPDATE_FAILED: ${error.message}`);

  await supabase.from("audit_log").insert({
    row_id: rowId,
    action: "修改確認狀態",
    from_value: row?.confirm_status ?? null,
    to_value: confirmStatus,
    operator: userEmail,
  });

  revalidatePath("/inventory");
}

export async function updateRowNote(rowId: string, note: string) {
  const { supabase, userEmail } = await requireRole([
    "admin",
    "manager",
    "operator",
  ]);
  const now = new Date().toISOString();

  const { data: row } = await supabase
    .from("inventory_rows")
    .select("note")
    .eq("id", rowId)
    .single();

  const { error } = await supabase
    .from("inventory_rows")
    .update({ note, last_edited_at: now, last_edited_by: userEmail })
    .eq("id", rowId);
  if (error) throw new Error(`DB_UPDATE_FAILED: ${error.message}`);

  if (row && row.note !== note) {
    await supabase.from("audit_log").insert({
      row_id: rowId,
      action: "編輯備考",
      from_value: row.note || "",
      to_value: note,
      operator: userEmail,
    });
  }

  revalidatePath("/inventory");
}

export async function deleteRow(rowId: string) {
  const { supabase } = await requireRole(["admin", "manager"]);
  // Note: audit_log entries cascade-delete with the row (TD-009: system audit not yet implemented)
  const { error } = await supabase
    .from("inventory_rows")
    .delete()
    .eq("id", rowId);
  if (error) throw new Error(`DB_DELETE_FAILED: ${error.message}`);
  revalidatePath("/inventory");
}

export async function getRowAudit(rowId: string) {
  const { supabase } = await getUser();
  const { data } = await supabase
    .from("audit_log")
    .select("*")
    .eq("row_id", rowId)
    .order("created_at", { ascending: false })
    .limit(50);
  return data ?? [];
}
