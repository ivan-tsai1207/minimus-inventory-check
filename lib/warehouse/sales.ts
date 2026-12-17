import type { ProductIdentity } from "./model";

export type SaleStock = ProductIdentity & {
  box_id: string;
  box_label: string;
  location: string;
  qty: number;
  available: number;
};

export type SaleLine = ProductIdentity & {
  id: string;
  box_id: string;
  box_label: string;
  current_box_label: string;
  codes: string[];
  location: string;
  qty: number;
  picked: number;
  returned: number;
};

export type SaleLog = {
  id: number;
  line_id: string | null;
  action: "create" | "pick" | "deliver" | "cancel" | "return";
  box_label: string | null;
  qty: number;
  operator: string;
  created_at: string;
};

export type SaleOrder = {
  id: string;
  number: number;
  reference: string;
  status: "open" | "sold" | "cancelled";
  created_at: string;
  closed_at: string | null;
  lines: SaleLine[];
  logs?: SaleLog[];
};

export type SalesSnapshot = {
  orders: SaleOrder[];
  stock: SaleStock[];
  boxes: { id: string; label: string; location: string }[];
};

export function saleState(order: SaleOrder) {
  if (order.status === "cancelled") return "已取消";
  if (order.status === "sold") {
    const net = order.lines.reduce((qty, r) => qty + r.picked - r.returned, 0);
    if (net === 0) return "已全數退回";
    if (order.lines.some((r) => r.returned > 0)) return "已部分退回";
    return "已售出";
  }
  return order.lines.some((line) => line.picked < line.qty) ? "待揀貨" : "待交付";
}
