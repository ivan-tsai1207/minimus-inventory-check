import Papa from "papaparse";
import type { WorkBook } from "xlsx";

export type Cell = { text: string; unsafe?: boolean; subtotal?: boolean };
export type Grid = Cell[][];
export const labels = {
  id: "商品 ID",
  name: "商品名",
  color: "顏色",
  size: "尺寸",
  barcode: "另列的條碼",
  expected: "台灣倉庫參考數量",
  japan: "已收到的日本來貨",
  taiwan: "已實際取用的台灣貨",
  planned: "預計歸還日本",
};
export type Field = keyof typeof labels;
export type Columns = Record<Field, number>;
export type ImportedProduct = {
  id: string;
  name: string;
  color: string;
  size: string;
  barcode: string;
  expected: number | null;
  japan: number | null;
  taiwan: number | null;
  planned: number | null;
  note: string;
  packingQuantities?: number[];
};
export type Mode = "inventory" | "event" | "packing";
export type PackingSelection = { index: number; includeInPacking: boolean; taiwan?: boolean };
export type PackingQuantityColumn = { name: string; includeInPacking: boolean; taiwan?: boolean };
export const isReturnColumn = (label: string) =>
  /返して|返却|返送|歸還|退回|^returns?(?:\s|$)/i.test(label);
export const isTaiwanPackingColumn = (label: string) =>
  /^(?:(?:台湾|台灣)(?:から)?持参|台灣(?:帶出|帶來|取用|補取))$/.test(norm(label));
export const packingColumnName = (header: Cell[], index: number) =>
  header[index]?.text.trim() || "第 " + (index + 1) + " 欄";
export function defaultPackingSelections(header: Cell[], expected: number): PackingSelection[] {
  const selections = header.flatMap(({ text }, index) => {
    const taiwan = isTaiwanPackingColumn(text);
    const includeInPacking = taiwan || /^日本から持参$/.test(norm(text));
    return includeInPacking || isReturnColumn(text) ? [{ index, includeInPacking, taiwan }] : [];
  });
  if (expected >= 0 && !selections.some((column) => column.includeInPacking))
    selections.unshift({ index: expected, includeInPacking: true, taiwan: false });
  return selections;
}
export const fields = (mode: Mode): Field[] => [
  "id",
  "name",
  "color",
  "size",
  "barcode",
  ...(mode === "event"
    ? (["japan", "taiwan", "planned"] as const)
    : mode === "inventory" ? (["expected"] as const) : []),
];
const known: Record<string, string[]> = {
  id: ["商品id", "商品コード", "品番", "sku", "productid", "商品代碼"],
  name: ["商品名", "商品名稱", "品名", "name", "itemname", "アイテム名"],
  color: ["カラー", "色名", "顏色", "color"],
  size: ["サイズ", "サイズ名", "尺寸", "size"],
  barcode: ["バーコード", "barcode", "條碼"],
};
const norm = (s: string) => s.toLowerCase().replace(/[\s_-]/g, "");
export const defaultColumns = (header: Cell[], mode?: Mode): Columns =>
  Object.fromEntries(
    Object.keys(labels).map((k) => [
      k,
      known[k] ? header.findIndex((c) => known[k].includes(norm(c.text)))
        : mode === "packing" && k === "expected"
          ? header.findIndex((c) => ["預計帶出件數", "預計帶出數量", "備貨數量", "需求數量", "數量", "件數", "数量", "qty", "quantity"].includes(norm(c.text)))
          : -2,
    ]),
  ) as Columns;
export const headerIndex = (grid: Grid) =>
  Math.max(
    0,
    grid.slice(0, 20).findIndex((row) => defaultColumns(row).id >= 0),
  );
export function csvGrid(text: string): Grid {
  const result = Papa.parse<string[]>(text.replace(/^\uFEFF/, ""), {
    skipEmptyLines: false,
  });
  if (result.errors.some((e) => e.code !== "UndetectableDelimiter"))
    throw Error("CSV 格式不完整，請檢查引號與欄位。");
  if (result.data.length > 5100 || result.data.some((r) => r.length > 200))
    throw Error("請選取 5,000 個品項、200 欄以內的清單。");
  return result.data.map((row) => row.map((v) => ({ text: v.trim() })));
}
export async function workbookGrid(book: WorkBook, tab: string): Promise<Grid> {
  const { utils } = await import("xlsx");
  const sheet = book.Sheets[tab];
  if (!sheet?.["!ref"]) return [];
  const range = utils.decode_range(sheet["!ref"]);
  if (range.e.r >= 5100 || range.e.c >= 200)
    throw Error("工作表超過 5,100 列或 200 欄，請另存商品資料範圍。");
  return Array.from({ length: range.e.r + 1 }, (_, r) =>
    Array.from({ length: range.e.c + 1 }, (_, c) => {
      const cell = sheet[utils.encode_cell({ r, c })];
      if (!cell) return { text: "" };
      // SheetJS shortens long General-format numbers for display even when the stored integer is exact.
      // Preserve explicit text/zero-padding; reject numeric identifiers beyond Excel's reliable precision.
      const numeric = cell.t === "n",
        general = !cell.z || /^general$/i.test(String(cell.z));
      const unsafe =
        numeric &&
        (!Number.isSafeInteger(cell.v) ||
          Math.abs(cell.v) > 999999999999999 ||
          /e[+-]0/i.test(String(cell.z)));
      const value = numeric && general && !unsafe ? cell.v : (cell.w ?? cell.v);
      return {
        text: String(value ?? "").trim(),
        unsafe,
        subtotal:
          typeof cell.f === "string" && /^(?:SUM|SUBTOTAL)\s*\(/i.test(cell.f),
      };
    }),
  );
}
export const quantityPrompt = "請逐欄選擇數量來源，或選「未提供」。";
export function preview(
  grid: Grid,
  at: number,
  cols: Columns,
  mode: Mode,
  packingSelections = mode === "packing" ? defaultPackingSelections(grid[at] ?? [], cols.expected) : [],
) {
  const errors: string[] = [],
    warnings: string[] = [],
    items: ImportedProduct[] = [];
  const quantityColumns = packingSelections.map(({ index, includeInPacking, taiwan }) => ({
    name: packingColumnName(grid[at] ?? [], index),
    includeInPacking,
    ...(taiwan === undefined ? {} : { taiwan }),
  }));
  const storeColumns = new Map<string, number>();
  // This sheet labels the stores one row above the stock quantity headers.
  if (mode === "inventory" && at > 0) {
    grid[at - 1]?.forEach(({ text }, index) => {
      const name = text.match(/^店舗\s*[:：]\s*(JPass|ZENLET)$/)?.[1];
      if (!name || !/在庫(?:数|量)?$/.test(grid[at]?.[index]?.text || ""))
        return;
      if (storeColumns.has(name))
        errors.push(name + " 有多個庫存欄，請核對來源。");
      storeColumns.set(name, index);
    });
  }
  const locationQuantities: Record<
    string,
    Record<string, number | null>
  > = Object.create(null);
  const locationMapping = storeColumns.size
    ? { locationColumns: [...storeColumns.keys()], locationQuantities }
    : {};
  if (!grid[at] || cols.id < 0 || cols.name < 0)
    errors.push("請選擇商品 ID 與商品名欄。");
  if (mode === "packing" && (!packingSelections.length ||
    packingSelections.some(({ index }) => index < 0 || index >= (grid[at]?.length ?? 0))))
    errors.push("請選擇要匯入的數量欄。");
  const selected = fields(mode)
    .filter((k) => cols[k] >= 0 && (k !== "barcode" || mode === "packing"))
    .map((k) => cols[k]);
  selected.push(...packingSelections.map(({ index }) => index));
  if (new Set(selected).size !== selected.length)
    errors.push("同一欄不能同時表示兩種資料。");
  if (errors.length) return { errors, warnings, items, locationMapping, quantityColumns };
  if (fields(mode).some((k) => cols[k] === -2)) errors.push(quantityPrompt);
  let missingSpecs = 0;
  const ids = new Set<string>(),
    codes = new Map<string, string>();
  grid.slice(at + 1).forEach((row, offset) => {
    if (row.every((cell) => !cell.text)) return;
    const n = at + 2 + offset,
      read = (k: Field) => row[cols[k]]?.text.trim() || "";
    const id = read("id"),
      name = read("name"),
      barcode = read("barcode");
    if (!id && !name) {
      const filled = row.filter((c) => c.text),
        labelled = filled.some((c) =>
          /^(?:合計|総計|合計数|total)$/i.test(c.text),
        );
      if (labelled || (filled.length && filled.every((c) => c.subtotal))) {
        warnings.push("第 " + n + " 列為合計列，未列入商品。");
        return;
      }
    }
    let note = "";
    function parseQuantity(raw: string, label: string, allowNote = false) {
      if (!raw) return null;
      const value = /^\d{1,3}(,\d{3})+$/.test(raw)
        ? raw.replaceAll(",", "")
        : raw;
      if (/^\d+$/.test(value) && Number(value) <= 2147483647)
        return Number(value);
      if (allowNote && !/^[\s\d.,+−–-]+$/.test(raw)) {
        note = raw;
        warnings.push(
          "第 " + n + " 列歸還註記「" + raw + "」將保留，件數待確認。",
        );
      } else errors.push("第 " + n + " 列的「" + label + "」需為非負整數。");
      return null;
    }
    const packingQuantities = mode === "packing" ? packingSelections.map(({ index }, position) =>
      parseQuantity(row[index]?.text.trim() || "", quantityColumns[position].name) ?? 0) : undefined;
    if (packingQuantities && !packingQuantities.some((quantity) => quantity > 0)) return;
    const packingTotal = packingQuantities?.reduce((sum, quantity, index) =>
      sum + (quantityColumns[index].includeInPacking ? quantity : 0), 0);
    if (packingTotal !== undefined && packingTotal > 2147483647)
      errors.push("第 " + n + " 列的裝箱總件數過大。");
    if (!id || !name) {
      errors.push("第 " + n + " 列缺少商品 ID 或商品名。");
      return;
    }
    if (ids.has(id)) errors.push("第 " + n + " 列商品 ID 重複：" + id);
    ids.add(id);
    for (const k of ["id", "barcode"] as const) {
      const tag = read(k);
      if (!tag) continue;
      if (
        row[cols[k]]?.unsafe ||
        /^[+-]?\d+(\.\d+)?e[+-]?\d+$/i.test(tag) ||
        tag.length > 200
      )
        errors.push(
          "第 " +
            n +
            " 列的 " +
            labels[k] +
            " 精度或格式有疑慮，請從原始文字核對。",
        );
      if (packingTotal === 0) continue;
      if (codes.has(tag) && codes.get(tag) !== id)
        errors.push("第 " + n + " 列條碼對應到多個品項：" + tag);
      codes.set(tag, id);
    }
    const qty = (k: "expected" | "japan" | "taiwan" | "planned") =>
      parseQuantity(read(k), labels[k], k === "planned");
    if (storeColumns.size) {
      locationQuantities[id] = Object.fromEntries(
        [...storeColumns].map(([store, index]) => [
          store,
          parseQuantity(row[index]?.text.trim() || "", store),
        ]),
      );
    }
    if (!read("size") || !read("color")) missingSpecs++;
    items.push({
      id,
      name,
      color: read("color"),
      size: read("size"),
      barcode,
      expected: packingQuantities ? packingTotal || null : qty("expected"),
      japan: qty("japan"),
      taiwan: qty("taiwan"),
      planned: qty("planned"),
      note,
      ...(packingQuantities ? { packingQuantities } : {}),
    });
  });
  if (!items.length && mode === "packing")
    errors.push("所選數量欄沒有 1 件以上的品項。");
  else if (!items.length || items.length > 5000)
    errors.push("清單需包含 1 至 5,000 個品項。");
  if (missingSpecs)
    warnings.push(
      missingSpecs +
        " 個品項缺少顏色或尺寸。" +
        (mode === "inventory"
          ? "可在盤點時核對吊牌補填。"
          : "請確認來源欄位。"),
    );
  return { items, errors, warnings, locationMapping, quantityColumns };
}
