import type { InventoryRow } from "@/lib/types";

export type ProductBoxLocation = {
  id: string;
  label: string;
  location: string;
  qty: number;
  draft: boolean;
};

export type CountRow = Omit<InventoryRow, "expected_qty"> & {
  expected_qty: number | null;
  counted: boolean;
  version: number;
  codes: string[];
  photo_version?: string | null;
  box_qty?: number;
  box_locations?: ProductBoxLocation[];
};
export type ProductIdentity = Pick<CountRow, "product_id" | "product_name" | "color" | "size" | "photo_version">;
export type Count = {
  id: string;
  title: string;
  status: "active" | "completed" | "cancelled";
  as_of: string;
  sheet_url: string | null;
  sheet_name: string | null;
  source_mapping: Record<string, unknown>;
  revision: number;
  created_at: string;
  created_by: string | null;
  completed_at: string | null;
  closed_by: string | null;
  rows: CountRow[];
};
export const stockLocations = ["JPass", "ZENLET"] as const;
export function referenceLocations(mapping: Count["source_mapping"]) {
  const columns = mapping.locationColumns;
  const quantities = mapping.locationQuantities;
  const names = stockLocations.filter(
    (name) => Array.isArray(columns) && columns.includes(name),
  );
  function quantity(sku: string, name: (typeof stockLocations)[number]) {
    if (!quantities || typeof quantities !== "object") return null;
    const row = (quantities as Record<string, unknown>)[sku];
    if (!row || typeof row !== "object") return null;
    const value = (row as Record<string, unknown>)[name];
    return typeof value === "number" &&
      Number.isSafeInteger(value) &&
      value >= 0
      ? value
      : null;
  }
  return { names, quantity };
}
export const pendingReview = (r: CountRow) =>
  r.is_new && r.confirm_status !== "confirmed";
export const difference = (r: CountRow) =>
  r.counted && r.expected_qty !== null ? r.qty - r.expected_qty : null;
export const countState = (r: CountRow) =>
  pendingReview(r)
    ? (r.counted ? "待確認" : "未盤點 · 待確認")
    : (r.counted ? "已盤點" : "未盤點");
export const signed = (n: number | null) =>
  n === null ? "—" : n > 0 ? "+" + n : String(n);
export const countLabel = {
  active: "未完成",
  completed: "已完成",
  cancelled: "已取消",
};
const taipeiFormat = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Taipei",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
  numberingSystem: "latn",
});
export function taipei(date: string | null) {
  if (!date) return "—";
  // ICU separators vary between Node and Safari. Use the same markup for hydration and export.
  const p = Object.fromEntries(
    taipeiFormat
      .formatToParts(new Date(date))
      .map(({ type, value }) => [type, value]),
  );
  return p.year + "/" + p.month + "/" + p.day + " " + p.hour + ":" + p.minute;
}
export const taipeiInput = () =>
  new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 16);
export function matches(r: ProductIdentity & Partial<Pick<CountRow, "codes">>, query: string) {
  const q = query.trim().toLowerCase();
  return [r.product_id, r.product_name, r.color, r.size, ...(r.codes ?? [])].some((v) =>
    v.toLowerCase().includes(q),
  );
}
