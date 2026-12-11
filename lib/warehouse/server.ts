import { requireRole } from "@/lib/auth/requireRole";
import { cache } from "react";
export const workspaceMember = cache(() =>
  requireRole(["admin", "manager", "operator", "viewer"]),
);
export type Domain = "inventory" | "event";
export async function snapshot(
  domain: Domain,
  id?: string,
  connection?: Awaited<ReturnType<typeof workspaceMember>>["supabase"],
) {
  const supabase = connection ?? (await workspaceMember()).supabase;
  const { data, error } =
    domain === "inventory"
      ? await supabase.rpc("warehouse_snapshot", { p_id: id || null })
      : await supabase.rpc("activity_snapshot");
  if (error) throw Error("無法讀取資料，請重新整理或請管理員確認資料庫版本。");
  return data;
}
