import type { ProductIdentity, stockLocations } from "./model";

export const boxIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const boxesPath = "/inventory/boxes";
export const boxPath = (id: string) => boxesPath + "/" + id;

export function boxLoginDestination(path: string | null) {
  const id = path?.slice(boxesPath.length + 1);
  if (id && boxIdPattern.test(id) && path === boxPath(id)) return path;
  return path === boxesPath ? path : "/inventory";
}

export type WarehouseBox = {
  id: string;
  location: (typeof stockLocations)[number];
  label: string;
  confirmed_at: string | null;
  progress: "draft" | "confirmed" | "pending";
};

export type BoxItem = ProductIdentity & { id: string; qty: number };
export type BoxCount = {
  id: string;
  revision: number;
  session_id: string;
  confirmed_at: string | null;
  items: BoxItem[];
};

export type BoxSnapshot = {
  session: string | null;
  boxes: WarehouseBox[] | null;
  box: WarehouseBox | null;
  draft: BoxCount | null;
  confirmed: BoxCount | null;
};

export const boxTotal = (count: BoxCount) => count.items.reduce((sum, item) => sum + item.qty, 0);
