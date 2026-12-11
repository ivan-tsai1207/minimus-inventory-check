import {
  countLabel,
  countState,
  difference,
  referenceLocations,
  taipei,
} from "./model";
import type { Count } from "./model";
export type Table = { name: string; rows: (string | number | null)[][] };
export async function saveWorkbook(filename: string, tables: Table[]) {
  const x = await import("xlsx");
  const book = x.utils.book_new();
  for (const table of tables) {
    const sheet = x.utils.aoa_to_sheet(table.rows);
    sheet["!cols"] = (table.rows[0] || []).map((_, i) => ({
      wch: Math.min(
        46,
        Math.max(
          12,
          ...table.rows
            .slice(0, 100)
            .map((row) => String(row[i] ?? "").length + 6),
        ),
      ),
    }));
    x.utils.book_append_sheet(book, sheet, table.name);
  }
  x.writeFile(book, filename.replace(/[\\/:*?"<>|]/g, "_") + ".xlsx", {
    compression: true,
  });
}
export function countTables(s: Count): Table[] {
  const locations = referenceLocations(s.source_mapping);
  const columnMapping = Object.fromEntries(
    Object.entries(s.source_mapping).filter(
      ([key]) => key !== "locationQuantities",
    ),
  );
  return [
    {
      name: "盤點摘要",
      rows: [
        ["盤點名稱", s.title],
        ["狀態", countLabel[s.status]],
        ["範圍", "台灣倉庫"],
        ["基準時間（台灣）", taipei(s.as_of)],
        ["完成或取消時間", taipei(s.completed_at)],
        ["建立人", s.created_by],
        ["結束人", s.closed_by],
        ["資料來源", s.sheet_url],
        ["分頁", s.sheet_name],
        ["欄位對應", JSON.stringify(columnMapping)],
        [
          "已盤／總品項",
          s.rows.filter((r) => r.counted).length + " / " + s.rows.length,
        ],
      ],
    },
    {
      name: "盤點明細",
      rows: [
        [
          "商品 ID",
          "商品名",
          "顏色",
          "尺寸",
          "參考數量",
          "實盤數量",
          "差異",
          "盤點狀態",
          "備註",
          "最後操作人",
          "台灣時間",
          "原始狀態",
          "確認狀態",
          "另列條碼",
          ...locations.names.map((name) => name + " 參考數量"),
        ],
        ...s.rows.map((r) => [
          r.product_id,
          r.product_name,
          r.color,
          r.size,
          r.expected_qty,
          r.counted ? r.qty : null,
          difference(r),
          countState(r),
          r.note,
          r.last_edited_by,
          taipei(r.last_edited_at),
          r.status,
          r.confirm_status,
          r.codes.join("\n") || null,
          ...locations.names.map((name) =>
            locations.quantity(r.product_id, name),
          ),
        ]),
      ],
    },
  ];
}
