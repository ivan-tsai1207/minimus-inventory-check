import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import {
  csvGrid,
  defaultColumns,
  headerIndex,
  preview,
  workbookGrid,
} from "../lib/warehouse/import.ts";
import { presentationGate } from "../lib/warehouse/scanner.ts";
const XLSX = createRequire(import.meta.url)("xlsx");
test("盤點依店舗表頭保存個別地點數，保留零和空白", () => {
  const grid = csvGrid(
    ",,,店舗：JPass,店舗：ZENLET\n商品ID,商品名,棚卸在庫,棚卸在庫,棚卸在庫\n001,外套,2,2,\n002,襯衫,0,0,0",
  );
  const row = headerIndex(grid),
    cols = { ...defaultColumns(grid[row]), expected: 2 };
  const result = preview(grid, row, cols, "inventory");
  assert.deepEqual(result.errors, []);
  assert.deepEqual(
    result.items.map((x) => x.expected),
    [2, 0],
  );
  assert.deepEqual(result.locationMapping.locationColumns, ["JPass", "ZENLET"]);
  assert.deepEqual(result.locationMapping.locationQuantities["001"], {
    JPass: 2,
    ZENLET: null,
  });
  assert.deepEqual(result.locationMapping.locationQuantities["002"], {
    JPass: 0,
    ZENLET: 0,
  });
  grid[2][3].text = "-1";
  assert.ok(
    preview(grid, row, cols, "inventory").errors.some((message) =>
      message.includes("JPass"),
    ),
  );
  assert.deepEqual(preview(grid, row, cols, "event").locationMapping, {});
});
test("兩列日文表頭、保留文字 ID、明選來源、未提供和歸還註記", () => {
  const grid = csvGrid(
    ",,,日本,台灣\n商品ID,商品名,カラー,在庫数,在庫数,帰還\n000012345678901234,外套,BK,19,0,返却希望\n00002,褲子,NV,3,,1",
  );
  const row = headerIndex(grid);
  assert.equal(row, 1);
  const cols = defaultColumns(grid[row]);
  assert.ok(preview(grid, row, cols, "inventory").errors.length);
  Object.assign(cols, { expected: 4 });
  let p = preview(grid, row, cols, "inventory");
  assert.deepEqual(p.errors, []);
  assert.deepEqual(
    p.items.map((i) => [i.id, i.expected]),
    [
      ["000012345678901234", 0],
      ["00002", null],
    ],
  );
  Object.assign(cols, { japan: 3, taiwan: -1, planned: 5, expected: -1 });
  p = preview(grid, row, cols, "event");
  assert.deepEqual(p.errors, []);
  assert.equal(p.items[0].planned, null);
  assert.equal(p.items[0].note, "返却希望");
  assert.equal(p.items[1].planned, 1);
});
test("重複 ID、不同品項共用條碼、精度疑慮及負數會回報問題", async () => {
  const grid = csvGrid(
    "商品ID,商品名,バーコード,數量\n0001,衣服,A,-1\n0001,褲子,B,2\n0002,其他,A,1\n1.8E+15,背心,C,1",
  );
  const p = preview(
    grid,
    0,
    { ...defaultColumns(grid[0]), expected: 3 },
    "inventory",
  );
  for (const text of ["重複", "非負整數", "多個品項", "精度"])
    assert.ok(p.errors.some((x) => x.includes(text)));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.aoa_to_sheet([
      ["商品コード", "商品名"],
      [1234567890123456, "背心"],
    ]),
    "中央",
  );
  const matrix = await workbookGrid(wb, "中央");
  assert.equal(matrix[1][0].unsafe, true);
});
test("鏡頭停留只計一次，移開後同款再掃，五件交錯辨識", () => {
  const frame = presentationGate();
  const out = [];
  for (const [k, t] of [
    ["A", 0],
    ["A", 3000],
    [null, 3200],
    ["A", 3400],
    [null, 3500],
    [null, 3750],
    [null, 4000],
    ["A", 4100],
    ["B", 4300],
    ["A", 4510],
    ["B", 4800],
  ])
    if (frame(k, t)) out.push(k);
  assert.deepEqual(out, ["A", "A", "B", "A", "B"]);
});
test("Google 匯出的 General 格式 14 位商品 ID 及合計公式", async () => {
  const sheet = XLSX.utils.aoa_to_sheet([
    ["商品ID", "商品名", "在庫数"],
    [16000012345679, "外套", 2],
    [null, null, 2],
  ]);
  sheet.C3.f = "SUM(C2:C2)";
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, sheet, "商品");
  const real = XLSX.read(XLSX.write(wb, { type: "buffer", bookType: "xlsx" }), {
    type: "buffer",
    cellNF: true,
  });
  const matrix = await workbookGrid(real, "商品"),
    cols = { ...defaultColumns(matrix[0]), expected: 2 };
  const data = preview(matrix, 0, cols, "inventory");
  assert.deepEqual(data.errors, []);
  assert.equal(data.items[0].id, "16000012345679");
  assert.ok(data.warnings.some((x) => x.includes("合計列")));
  real.Sheets["商品"].A2 = { t: "n", v: 11, z: "000000", w: "000011" };
  assert.equal((await workbookGrid(real, "商品"))[1][0].text, "000011");
  real.Sheets["商品"].A2 = { t: "n", v: 11, z: "0.00E+00", w: "1.10E+01" };
  assert.equal((await workbookGrid(real, "商品"))[1][0].unsafe, true);
});

test("活動掃碼先移開吊牌，短暫反光或讀到旁邊條碼都不多算", () => {
  const gate = presentationGate(undefined, true);
  assert.equal(gate("A", 0), true);
  assert.equal(gate("B", 300), false);
  assert.equal(gate("A", 600), false);
  for (const now of [700, 950, 1200]) assert.equal(gate(null, now), false);
  assert.equal(gate("A", 1230), false);
  for (const now of [1400, 1750, 2100, 2450]) assert.equal(gate(null, now), false);
  assert.equal(gate("B", 2500), true);
});

test("重開鏡頭或畫面暫停時，同一吊牌必須移開才可再計一次", () => {
  const gate = presentationGate(undefined, true, true);
  assert.equal(gate("A", 0), false);
  for (const now of [10, 300, 700, 3000]) assert.equal(gate(null, now), false);
  assert.equal(gate("A", 3020), false, "paused time is not clear video");
  for (const now of [3200, 3500, 3800, 4200]) assert.equal(gate(null, now), false);
  assert.equal(gate("A", 4350), true);
  assert.equal(gate("A", 9000), false);
  for (const now of [9200, 9550, 9900, 10200]) assert.equal(gate(null, now), false);
  assert.equal(gate("A", 10300), true, "the second piece can share the same barcode");
});
