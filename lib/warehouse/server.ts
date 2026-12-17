import { requireRole } from "@/lib/auth/requireRole";
import { cache } from "react";
export const workspaceMember = cache(() =>
  requireRole(["admin", "manager", "operator", "viewer"]),
);
export type Domain = "inventory" | "event" | "events" | "boxes" | "packing" | "sales";
export async function snapshot(
  domain: Domain,
  id?: string,
  connection?: Awaited<ReturnType<typeof workspaceMember>>["supabase"],
  boxId?: string,
) {
  const supabase = connection ?? (await workspaceMember()).supabase;
  const request = () => {
    switch (domain) {
      case "inventory":
        return supabase.rpc("warehouse_snapshot", { p_id: id || null });
      case "events":
        return supabase.rpc("activity_list");
      case "sales":
        return supabase.rpc("sales_snapshot", { p_order: id || null });
      case "boxes":
        return supabase.rpc("warehouse_box_snapshot", { p_box: id || null });
      case "packing":
        return supabase.rpc("activity_packing_snapshot", { p_event: Number(id), p_box: boxId || null });
      case "event":
        return supabase.rpc("activity_snapshot", { p_event: Number(id ?? 1) });
    }
  };
  const { data, error } = await request();
  if (error) throw Error("無法讀取資料，請重新整理或請管理員確認資料庫版本。");
  return data;
}
