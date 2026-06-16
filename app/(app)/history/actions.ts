"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { requireRole } from "@/lib/auth/requireRole";
import type { RowStatus } from "@/lib/types";

async function getUser() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  return { supabase, userEmail: user?.email ?? "unknown" };
}

export async function getHistorySessions() {
  const { supabase } = await getUser();
  const { data } = await supabase
    .from("inventory_sessions")
    .select("*, inventory_rows(count)")
    .eq("status", "completed")
    .order("completed_at", { ascending: false });
  return data ?? [];
}

export async function getSessionDetail(sessionId: string) {
  const { supabase } = await getUser();
  const { data } = await supabase
    .from("inventory_sessions")
    .select("*, inventory_rows(*)")
    .eq("id", sessionId)
    .single();
  return data;
}

export async function updateHistoryRowQty(rowId: string, qty: number) {
  if (!Number.isInteger(qty) || qty < 0) throw new Error("INVALID_QTY");
  const { supabase, userEmail } = await requireRole(["admin", "manager"]);
  const now = new Date().toISOString();

  const { data: row } = await supabase
    .from("inventory_rows")
    .select("qty, expected_qty")
    .eq("id", rowId)
    .single();
  if (!row) throw new Error("ROW_NOT_FOUND");

  const newStatus: RowStatus =
    qty === 0
      ? "pending"
      : row.expected_qty > 0 && qty > row.expected_qty
      ? "warn"
      : "done";

  const { error } = await supabase
    .from("inventory_rows")
    .update({ qty, status: newStatus, last_edited_at: now, last_edited_by: userEmail })
    .eq("id", rowId);
  if (error) throw new Error(`DB_UPDATE_FAILED: ${error.message}`);

  if (row.qty !== qty) {
    await supabase.from("audit_log").insert({
      row_id: rowId,
      action: "歷程編輯",
      from_value: String(row.qty),
      to_value: String(qty),
      operator: userEmail,
    });
  }

  revalidatePath("/history");
}

export async function updateHistoryRowNote(rowId: string, note: string) {
  const { supabase, userEmail } = await requireRole(["admin", "manager"]);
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
      action: "歷程備考編輯",
      from_value: row.note || "",
      to_value: note,
      operator: userEmail,
    });
  }

  revalidatePath("/history");
}

export async function deleteHistoryRow(rowId: string) {
  const { supabase } = await requireRole(["admin"]);
  const { error } = await supabase
    .from("inventory_rows")
    .delete()
    .eq("id", rowId);
  if (error) throw new Error(`DB_DELETE_FAILED: ${error.message}`);
  revalidatePath("/history");
}
