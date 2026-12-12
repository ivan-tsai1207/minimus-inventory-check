import type { ProductIdentity, stockLocations } from "./model";
import type { PackingQuantityColumn } from "./import";

export const boxIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const boxesPath = "/inventory/boxes";
export const eventBoxesPath = (id: number) => "/event/" + id + "/boxes";
export const boxPath = (id: string, eventId?: number) =>
  (eventId === undefined ? boxesPath : eventBoxesPath(eventId)) + "/" + id;
export function parseEventId(value: string) {
  return /^[1-9]\d{0,9}$/.test(value) && Number(value) <= 2147483647 ? Number(value) : null;
}

export function boxLoginDestination(path: string | null) {
  const id = path?.slice(boxesPath.length + 1);
  if (id && boxIdPattern.test(id) && path === boxPath(id)) return path;
  const event = path?.match(/^\/event\/([0-9]+)\/boxes(?:\/([^/]+))?$/);
  if (path && event && parseEventId(event[1]) && (!event[2] || boxIdPattern.test(event[2]))) return path;
  return path === boxesPath ? path : "/inventory";
}

export type WarehouseBox = {
  id: string;
  location?: (typeof stockLocations)[number];
  label: string;
  revision: number;
  confirmed_at: string | null;
  updated_at?: string | null;
  item_count?: number;
  piece_count?: number;
  progress: "draft" | "confirmed" | "pending";
};

export type BoxItem = ProductIdentity & { id: string; qty: number };
export type BoxCount = {
  id: string;
  revision: number;
  session_id?: string;
  confirmed_at: string | null;
  items: BoxItem[];
};

export type BoxSnapshot = {
  session: string | null;
  boxes: WarehouseBox[] | null;
  box: WarehouseBox | null;
  draft: BoxCount | null;
  confirmed: BoxCount | null;
  targets?: WarehouseBox[] | null;
  event?: { id: number; name: string; archived_at: string | null };
  plan?: { version: number; imported_at: string; quantity_columns?: PackingQuantityColumn[] } | null;
  checklist?: (BoxItem & { expected: number | null; quantities?: number[] })[];
  catalog?: { id: string; product_id: string; codes: string[] }[];
};

export const boxTotal = (count: BoxCount) => count.items.reduce((sum, item) => sum + item.qty, 0);
