import { taipei } from "./model";
import type { Table } from "./export";
export type EventItem = {
  sku: string;
  name: string;
  color: string;
  size: string;
  planned: number | null;
  note: string;
  version: number;
  japan: number;
  taiwan: number;
  returned: number;
  warehouse: number;
  site: number;
  codes: string[];
  balances: Record<string, number>;
};
export type Movement = {
  id: string;
  sku: string;
  source: "jp" | "tw";
  from_loc: string;
  to_loc: string;
  qty: number;
  occurred_at: string;
  created_at: string;
  operator: string;
  note: string;
  reverses: string | null;
  activity_box_id?: string | null;
  activity_box_label?: string | null;
  warehouse_box_label?: string | null;
};
type PlanEdit = {
  id: string;
  sku: string;
  before_plan: number | null;
  after_plan: number | null;
  before_note: string | null;
  after_note: string | null;
  reason: string;
  operator: string;
  created_at: string;
};
export type ActivitySummary = {
  id: number;
  name: string;
  event_date: string | null;
  expected_japan: number | null;
  archived_at: string | null;
};
export type EventCountRow = {
  sku: string;
  name: string;
  color: string;
  size: string;
  codes: string[];
  expected: number | null;
  actual: number | null;
  version: number;
  restores?: { id: string; previous_qty: number; operator: string; created_at: string }[];
};
export type EventCount = {
  id: string;
  status: "active" | "completed";
  started_at: string;
  closed_at: string | null;
  revision: number;
  rows: EventCountRow[];
};
export type Activity = ActivitySummary & {
  has_picking_plan?: boolean;
  picking_count_items?: number;
  archived_by: string | null;
  archive_note: string;
  revision: number;
  resolutions: Record<string, string>;
  items: EventItem[];
  movements: Movement[];
  plans: PlanEdit[];
  stock_count?: EventCount;
};
export const remaining = (p: EventItem) =>
  p.planned === null ? null : Math.max(0, p.planned - p.returned);
export const needsResolution = (p: EventItem) =>
  p.planned === null || (remaining(p) ?? 0) > 0 || p.site > 0;
export function place(loc: string, source: string) {
  if (loc === "origin")
    return source === "tw" ? "台灣倉庫（首次取用）" : "日本來貨";
  return (
    (
      {
        warehouse: "台灣倉庫",
        site: "活動現場",
        japan: "已寄還日本",
      } as Record<string, string>
    )[loc] || loc
  );
}
export function activityTables(a: Activity): Table[] {
  return [
    {
      name: "活動摘要",
      rows: [
        ["活動名稱", a.name],
        ["活動日期", a.event_date],
        ["狀態", a.archived_at ? "已封存" : "進行中"],
        ...(a.expected_japan === null
          ? []
          : [["來貨核對總數", a.expected_japan]]),
        ["已登記日本來貨", a.items.reduce((n, i) => n + i.japan, 0)],
        ["封存時間", taipei(a.archived_at)],
        ["封存人", a.archived_by],
        ["結案說明", a.archive_note],
      ],
    },
    {
      name: "用貨及歸還",
      rows: [
        [
          "商品 ID",
          "商品名",
          "顏色",
          "尺寸",
          "日本來貨",
          "台灣取用",
          "台灣倉庫",
          "活動現場",
          "預計歸還",
          "實際歸還",
          "尚待歸還",
          "計畫狀態",
          "備註",
          "結案處理",
          "另列條碼",
        ],
        ...a.items.map((i) => [
          i.sku,
          i.name,
          i.color,
          i.size,
          i.japan,
          i.taiwan,
          i.warehouse,
          i.site,
          i.planned,
          i.returned,
          remaining(i),
          i.planned === null ? "待確認" : "已核對",
          i.note,
          a.resolutions[i.sku] || "",
          i.codes.filter((code) => code !== i.sku).join("\n") || null,
        ]),
      ],
    },
    {
      name: "移動紀錄",
      rows: [
        [
          "商品 ID",
          "來源",
          "原位置",
          "目的位置",
          "來源庫存箱",
          "活動箱",
          "件數",
          "發生時間（台灣）",
          "登記時間（台灣）",
          "操作人",
          "備註",
          "紀錄編號",
          "更正原紀錄",
        ],
        ...a.movements.map((m) => [
          m.sku,
          m.source === "tw" ? "台灣" : "日本",
          place(m.from_loc, m.source),
          place(m.to_loc, m.source),
          m.warehouse_box_label ?? null,
          m.activity_box_label ?? null,
          m.qty,
          taipei(m.occurred_at),
          taipei(m.created_at),
          m.operator,
          m.note,
          m.id,
          m.reverses,
        ]),
      ],
    },
    {
      name: "歸還計畫異動",
      rows: [
        [
          "商品 ID",
          "原定數",
          "新定數",
          "原備註",
          "新備註",
          "原因",
          "操作人",
          "台灣時間",
        ],
        ...a.plans.map((p) => [
          p.sku,
          p.before_plan,
          p.after_plan,
          p.before_note,
          p.after_note,
          p.reason,
          p.operator,
          taipei(p.created_at),
        ]),
      ],
    },
    ...(a.stock_count ? [{
      name: "活動盤點",
      rows: [
        ["狀態", a.stock_count.status === "active" ? "盤點中" : "已完成"],
        ["開始時間（台灣）", taipei(a.stock_count.started_at)],
        ["完成時間（台灣）", taipei(a.stock_count.closed_at)],
        ["商品 ID", "商品名", "顏色", "尺寸", "帳面件數", "實盤件數", "差異"],
        ...a.stock_count.rows.map((r) => [
          r.sku, r.name, r.color, r.size, r.expected, r.actual,
          r.expected === null || r.actual === null ? null : r.actual - r.expected,
        ]),
      ],
    }] : []),
  ];
}
