"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import type { InventoryRow, RowStatus, ConfirmStatus } from "@/lib/types";

// ——— helpers ———
async function getUser() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  return { supabase, userEmail: user?.email ?? "unknown" };
}

// ——— Session ———

export async function createSession(title: string, sheetName: string, sheetUrl: string) {
  const { supabase, userEmail } = await getUser();
  const { data, error } = await supabase
    .from("inventory_sessions")
    .insert({ title, sheet_name: sheetName, sheet_url: sheetUrl, created_by: userEmail })
    .select()
    .single();
  if (error) throw error;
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
  const { supabase } = await getUser();
  await supabase
    .from("inventory_sessions")
    .update({ status: "completed", completed_at: new Date().toISOString() })
    .eq("id", sessionId);
  revalidatePath("/inventory");
  revalidatePath("/history");
}

export async function clearSession(sessionId: string) {
  const { supabase } = await getUser();
  await supabase.from("inventory_rows").delete().eq("session_id", sessionId);
  await supabase.from("inventory_sessions").delete().eq("id", sessionId);
  revalidatePath("/inventory");
}

// ——— Rows ———

export async function bulkUpsertRows(sessionId: string, rows: Omit<InventoryRow, "id" | "created_at">[]) {
  const { supabase } = await getUser();
  const toInsert = rows.map((r) => ({ ...r, session_id: sessionId }));
  const { error } = await supabase.from("inventory_rows").upsert(toInsert, { onConflict: "session_id,product_id" });
  if (error) throw error;
  revalidatePath("/inventory");
}

export async function scanBarcode(sessionId: string, barcode: string) {
  const { supabase, userEmail } = await getUser();
  const now = new Date().toISOString();
  const today = now.slice(0, 10);

  // Find existing row
  const { data: row } = await supabase
    .from("inventory_rows")
    .select("*")
    .eq("session_id", sessionId)
    .eq("product_id", barcode)
    .maybeSingle();

  if (!row) {
    // Insert a new "unknown" row
    const { error } = await supabase.from("inventory_rows").insert({
      session_id: sessionId,
      product_id: barcode,
      product_name: barcode,
      color: "",
      size: "",
      qty: 1,
      expected_qty: 0,
      scan_date: today,
      status: "done" as RowStatus,
      confirm_status: "unconfirmed" as ConfirmStatus,
      note: "",
      is_new: true,
      first_scanned_at: now,
      last_scanned_at: now,
      last_edited_at: now,
      last_edited_by: userEmail,
    });
    if (error) throw error;
    revalidatePath("/inventory");
    return { action: "created" as const };
  }

  const newQty = row.qty + 1;
  const newStatus: RowStatus = newQty === 0 ? "pending"
    : row.expected_qty > 0 && newQty > row.expected_qty ? "warn"
    : "done";

  await supabase
    .from("inventory_rows")
    .update({
      qty: newQty,
      status: newStatus,
      scan_date: today,
      last_scanned_at: now,
      first_scanned_at: row.first_scanned_at ?? now,
      last_edited_at: now,
      last_edited_by: userEmail,
    })
    .eq("id", row.id);

  await supabase.from("audit_log").insert({
    row_id: row.id,
    action: "掃碼",
    from_value: String(row.qty),
    to_value: String(newQty),
    operator: userEmail,
  });

  revalidatePath("/inventory");
  return { action: "updated" as const, rowId: row.id };
}

export async function updateRowQty(rowId: string, qty: number, note?: string) {
  const { supabase, userEmail } = await getUser();
  const now = new Date().toISOString();

  const { data: row } = await supabase
    .from("inventory_rows")
    .select("qty, expected_qty, note")
    .eq("id", rowId)
    .single();

  if (!row) throw new Error("Row not found");

  const newStatus: RowStatus = qty === 0 ? "pending"
    : row.expected_qty > 0 && qty > row.expected_qty ? "warn"
    : "done";

  const updates: Record<string, unknown> = {
    qty, status: newStatus,
    last_edited_at: now, last_edited_by: userEmail,
  };
  if (note !== undefined) updates.note = note;

  await supabase.from("inventory_rows").update(updates).eq("id", rowId);

  if (row.qty !== qty) {
    await supabase.from("audit_log").insert({
      row_id: rowId, action: "手動編輯數量",
      from_value: String(row.qty), to_value: String(qty), operator: userEmail,
    });
  }
  if (note !== undefined && note !== row.note) {
    await supabase.from("audit_log").insert({
      row_id: rowId, action: "編輯備考",
      from_value: row.note || "", to_value: note, operator: userEmail,
    });
  }

  revalidatePath("/inventory");
}

export async function updateRowStatus(rowId: string, status: RowStatus) {
  const { supabase, userEmail } = await getUser();
  const now = new Date().toISOString();
  await supabase.from("inventory_rows")
    .update({ status, last_edited_at: now, last_edited_by: userEmail })
    .eq("id", rowId);
  revalidatePath("/inventory");
}

export async function updateRowConfirm(rowId: string, confirmStatus: ConfirmStatus) {
  const { supabase, userEmail } = await getUser();
  const now = new Date().toISOString();
  await supabase.from("inventory_rows")
    .update({ confirm_status: confirmStatus, last_edited_at: now, last_edited_by: userEmail })
    .eq("id", rowId);
  revalidatePath("/inventory");
}

export async function updateRowNote(rowId: string, note: string) {
  const { supabase, userEmail } = await getUser();
  const now = new Date().toISOString();

  const { data: row } = await supabase
    .from("inventory_rows").select("note").eq("id", rowId).single();

  await supabase.from("inventory_rows")
    .update({ note, last_edited_at: now, last_edited_by: userEmail })
    .eq("id", rowId);

  if (row && row.note !== note) {
    await supabase.from("audit_log").insert({
      row_id: rowId, action: "編輯備考",
      from_value: row.note || "", to_value: note, operator: userEmail,
    });
  }
  revalidatePath("/inventory");
}

export async function deleteRow(rowId: string) {
  const { supabase } = await getUser();
  await supabase.from("inventory_rows").delete().eq("id", rowId);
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
