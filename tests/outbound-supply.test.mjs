import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { command, database } from "./database.mjs";

async function fixture(db) {
  const rpc = async (functionName, ...args) => {
    const placeholders = args.map((_, i) => "$" + (i + 1)).join(",");
    return (await db.query("select public." + functionName + "(" + placeholders + ") v", args)).rows[0].v;
  };
  const write = (fn, action, data, key = crypto.randomUUID()) => rpc(fn, key, action, JSON.stringify(data));
  const wb = (action, data) => write("warehouse_box_write", action, data);
  const warehouse = () => rpc("warehouse_snapshot", null);
  const box = (id) => rpc("warehouse_box_snapshot", id);
  const sales = (id = null, q = "") => rpc("sales_snapshot", id, q);
  const sell = (action, data, key) => write("sales_write", action, data, key);
  const pack = (eventId, action, data) => write("activity_packing_write", action, { eventId, ...data });
  const supply = (eventId, action, data, key) => write("activity_box_supply", action, { eventId, ...data }, key);
  const activity = (eventId) => rpc("activity_snapshot", eventId);
  const packing = (eventId, id) => rpc("activity_packing_snapshot", eventId, id);
  const { session } = await command(db, "inventory", "start", {
    title: "出庫驗收", asOf: "2026-12-12T00:00:00Z", source: "fixture", mapping: {},
    items: [
      { id: "COAT", name: "外套", color: "黑", size: "M", barcode: "0123456789012", expected: 3 },
      { id: "SHIRT", name: "襯衫", color: "白", size: "L", expected: 1 },
    ],
  });
  const { box: source } = await wb("create", { label: "12/15 活動用", location: "ZENLET" });
  const { box: alternate } = await wb("create", { label: "退貨箱", location: "ZENLET" });
  const { count } = await wb("begin", { box: source, session });
  const rows = (await warehouse()).rows;
  for (const [sku, qty] of [["COAT", 3], ["SHIRT", 1]]) {
    const row = rows.find((item) => item.product_id === sku).id;
    for (let i = 0; i < qty; i++) await wb("scan", { box: source, session, count, row, code: sku });
  }
  await wb("finish", { box: source, session, count, version: (await box(source)).draft.revision });
  return { rpc, write, wb, warehouse, box, session, source, alternate, sales, sell, pack, supply, activity, packing };
}

test("銷貨保留、實際揀出、交付與放回各只影響一次，保留歷史盤點", async () => {
  const db = await database();
  try {
    const { source, alternate, session, box, sales, sell, warehouse, write } = await fixture(db);
    const sku = "COAT";
    const entry = { box: source, sku, qty: 2 };
    const { order } = await sell("create", { reference: "訂單 318", items: [entry] });
    const { lines: [line] } = (await sales(order)).orders[0];
    assert.equal((await sales()).stock.find((item) => item.product_id === sku).available, 1);
    assert.equal((await box(source)).confirmed.items.find((item) => item.product_id === sku).qty, 3);
    assert.equal((await sales(null, "318")).orders[0].id, order);
    await assert.rejects(sell("create", { items: [entry] }), /BOX_INSUFFICIENT/);
    await assert.rejects(write("warehouse_box_manage", "move", {
      box: source, target: alternate, sku, qty: 2,
      version: (await box(source)).box.revision, targetVersion: (await box(alternate)).box.revision,
    }), /BOX_RESERVED/);
    await assert.rejects(sell("deliver", { order }), /SALE_STATE/);
    const pick = { box: source, line: line.id, order, code: "0123456789012" };
    await assert.rejects(sell("pick", { ...pick, box: alternate }), /SALE_WRONG_BOX/);
    await assert.rejects(sell("pick", { ...pick, code: "SHIRT" }), /INVALID_CODE/);
    const request = crypto.randomUUID();
    assert.deepEqual(await sell("pick", pick, request), await sell("pick", pick, request));
    assert.equal((await sales(order)).orders[0].lines[0].picked, 1);
    assert.equal((await warehouse()).rows.find((item) => item.product_id === sku).qty, 2);
    assert.equal((await sales()).stock.find((item) => item.product_id === sku).available, 1);
    await assert.rejects(sell("cancel", { order }), /SALE_STATE/);
    await sell("return", { order, line: line.id, box: source, qty: 1 });
    assert.equal((await sales(order)).orders[0].lines[0].picked, 0);
    await sell("pick", pick);
    await sell("pick", pick);
    await sell("deliver", { order });
    const sold = (await sales(order)).orders[0];
    assert.equal(sold.status, "sold");
    assert.deepEqual(sold.logs.map((item) => item.action), ["create","pick","return","pick","pick","deliver"]);
    assert.equal((await box(source)).confirmed.items.find((item) => item.product_id === sku).qty, 1);
    await sell("return", { order, line: line.id, box: alternate, qty: 1 });
    assert.equal((await sales(order)).orders[0].lines[0].returned, 1);
    assert.equal((await box(alternate)).confirmed.items[0].qty, 1);
    assert.equal((await warehouse()).rows.find((item) => item.product_id === sku).qty, 1);
    await command(db, "inventory", "finish", { session, version: (await warehouse()).revision });
    await sell("return", { order, line: line.id, box: source, qty: 1 });
    assert.equal((await sales(order)).orders[0].lines[0].returned, 2);
    assert.equal((await fixtureSnapshot(db, session)).rows.find((item) => item.product_id === sku).qty, 1);
    const { order: released } = await sell("create", { items: [{ ...entry, qty: 1 }] });
    await sell("cancel", { order: released });
    assert.equal((await sales()).stock.find((item) => item.box_id === source && item.product_id === sku).available, 2);
  } finally {
    await db.close();
  }
});

async function fixtureSnapshot(db, session) {
  return (await db.query("select public.warehouse_snapshot($1) as v", [session])).rows[0].v;
}

async function setRole(db, role) {
  await db.exec("reset role");
  await db.query("update public.members set role=$1 where email='test@example.invalid'", [role]);
  await db.exec("set role authenticated");
}

test("未盤的舊箱仍可進出庫，但件數不會提早納入新一輪盤點", async () => {
  const db = await database();
  try {
    const { source, box, sell, sales, session, warehouse, pack, packing, supply, activity } = await fixture(db);
    await command(db, "inventory", "finish", { session, version: (await warehouse()).revision });
    await command(db, "inventory", "start", {
      title: "下一輪", asOf: "2026-12-17T00:00:00Z", source: "fixture", mapping: {},
      items: [{ id: "COAT", name: "外套", color: "黑", size: "M", expected: 3 }],
    });
    const { order } = await sell("create", { items: [{ box: source, sku: "COAT", qty: 1 }] });
    const { lines: [line] } = (await sales(order)).orders[0];
    await sell("pick", { order, line: line.id, box: source, code: "COAT" });
    await sell("return", { order, line: line.id, box: source, qty: 1 });
    await sell("cancel", { order });
    const { activity: event } = await command(db, "event", "create", { name: "未盤箱驗收", date: "2026-12-16" });
    const { box: target } = await pack(event, "create", { label: "活動箱" });
    await supply(event, "transfer", {
      box: source, target, sku: "COAT", qty: 1,
      version: (await box(source)).box.revision, targetVersion: (await packing(event, target)).box.revision,
    });
    const [movement] = (await activity(event)).movements;
    await supply(event, "undo_supply", { movement: movement.id, note: "放回未盤箱" });
    const [row] = (await warehouse()).rows;
    assert.deepEqual([row.qty, row.box_qty, row.counted], [0, 0, false]);
    assert.equal((await box(source)).confirmed.items.find((item) => item.product_id === "COAT").qty, 3);
  } finally {
    await db.close();
  }
});

test("整箱移入具原子性，同一商品合併裝箱並保留台日來源", async () => {
  const db = await database();
  try {
    const { rpc, source, box, pack, supply, activity, packing, sell, sales, warehouse } = await fixture(db);
    const { activity: event } = await command(db, "event", "create", { name: "台灣快閃", date: "2026-12-15" });
    const { box: target } = await pack(event, "create", { label: "活動 01" });
    const transfer = async (params) => ({ box: source, version: (await box(source)).box.revision,
      target, targetVersion: (await packing(event, target)).box.revision, ...params });
    const { order } = await sell("create", { items: [{ box: source, sku: "COAT", qty: 1 }] });
    await assert.rejects(supply(event, "transfer", await transfer({ all: true })), /BOX_INSUFFICIENT/);
    assert.equal((await activity(event)).movements.length, 0);
    assert.equal((await box(source)).confirmed.items.length, 2);
    await sell("cancel", { order });
    const params = await transfer({ all: true });
    const key = crypto.randomUUID();
    assert.deepEqual(await supply(event, "transfer", params, key), await supply(event, "transfer", params, key));
    assert.equal((await box(source)).confirmed.items.length, 0);
    assert.equal((await sales()).stock.length, 0);
    assert.equal((await warehouse()).rows.find((item) => item.product_id === "COAT").qty, 0);
    await pack(event, "begin", { box: target });
    const started = (await packing(event, target)).draft;
    await pack(event, "scan", { box: target, count: started.id, row: "COAT", code: "0123456789012" });
    const scanned = (await packing(event, target)).draft;
    assert.equal(scanned.items[0].qty, 1);
    await pack(event, "discard", { box: target, count: scanned.id, version: scanned.revision });
    const receive = async (fields) => supply(event, "receive_japan", {
      box: target, targetVersion: (await packing(event, target)).box.revision, ...fields,
    });
    const existing = await rpc("activity_supply_product", event, "0123456789012");
    assert.equal(existing.product_id, "COAT");
    await assert.rejects(receive({ code: "0123456789012", sku: "SHIRT", qty: 2 }), /CODE_CONFLICT/);
    await receive({ code: "0123456789012", qty: 2 });
    await receive({ code: "JP-99-QR", sku: "JP-99", name: "日本專用商品", color: "藍", size: "F", qty: 1 });
    const coat = (await activity(event)).items.find((item) => item.sku === "COAT");
    assert.deepEqual([coat.taiwan, coat.japan, coat.warehouse], [3, 2, 5]);
    const eventBox = (await packing(event, target)).confirmed.items;
    assert.equal(eventBox.find((item) => item.product_id === "COAT").qty, 5);
    assert.equal(eventBox.find((item) => item.product_id === "JP-99").qty, 1);
    assert.equal((await warehouse()).rows.some((item) => item.product_id === "JP-99"), false);
    const movement = (await activity(event)).movements.find((item) => item.sku === "COAT" && item.source === "tw");
    assert.equal(movement.warehouse_box_label, "12/15 活動用");
    assert.equal(movement.activity_box_label, "活動 01");
    await setRole(db, "operator");
    await assert.rejects(supply(event, "undo_supply", { movement: movement.id, note: "盤點員嘗試更正" }), /FORBIDDEN/);
    await setRole(db, "admin");
    await supply(event, "undo_supply", { movement: movement.id, note: "測試歸回原箱" });
    assert.equal((await box(source)).confirmed.items[0].qty, 3);
    assert.equal((await activity(event)).items.find((item) => item.sku === "COAT").taiwan, 0);
    assert.equal((await packing(event, target)).confirmed.items.find((item) => item.product_id === "COAT").qty, 2);
    await pack(event, "import", { version: 1, items: [{ id: "SHIRT", name: "襯衫", expected: 1 }] });
    await pack(event, "begin", { box: target });
    const draft = (await packing(event, target)).draft;
    await pack(event, "scan", { count: draft.id, box: target, row: "JP-99", code: "JP-99-QR" });
    assert.equal((await packing(event, target)).draft.items[0].product_id, "JP-99");
  } finally {
    await db.close();
  }
});

test("既有抽貨與新來源只各計一次，撤銷已連結的抽貨會恢復缺件", async () => {
  const db = await database(undefined, { through: "2026121317_box_scan_cancellation.sql" });
  try {
    const { rpc, source, box, wb, pack, packing, supply, activity, session, warehouse } = await fixture(db);
    const { activity: event } = await command(db, "event", "create", { name: "跨遷移取貨", date: "2026-12-17" });
    await pack(event, "import", { version: 0,
      quantityColumns: [{ name: "日本から持参", includeInPacking: true }, { name: "台湾から持参", includeInPacking: true }],
      items: [{ id: "COAT", name: "外套", color: "黑", size: "M", quantities: [2, 3] }],
    });
    const { box: target } = await pack(event, "create", { label: "取貨箱" });
    const row = (await warehouse()).rows.find((item) => item.product_id === "COAT").id;
    const begin = () => wb("begin", { session, box: source });
    const scope = (count) => ({ session, box: source, count, row });
    const scan = (count) => wb("scan", { ...scope(count), code: "COAT" });
    const finish = async (count, empty = false) =>
      wb("finish", { ...scope(count), version: (await box(source)).draft.revision, empty });
    const pickup = async (count) => rpc("activity_pickup_from_warehouse", crypto.randomUUID(), JSON.stringify({
      ...scope(count), eventId: event, target, planVersion: 1,
      version: (await box(source)).draft.revision, targetVersion: (await packing(event, target)).box.revision,
    }));
    const { count: original } = await begin();
    await scan(original);
    await scan(original);
    await scan(original);
    await pickup(original);
    await pickup(original);
    await finish(original);
    assert.equal((await activity(event)).movements.length, 0);
    await db.exec("reset role");
    for (const name of ["2026121718_sales_outbound.sql","2026121719_activity_supply.sql"]) {
      await db.exec(await readFile(new URL("../supabase/migrations/" + name, import.meta.url), "utf8"));
    }
    await db.exec("set role authenticated");
    const targets = () => rpc("activity_pickup_targets", "COAT");
    assert.equal((await targets())[0].needed, 1);
    await supply(event, "transfer", { box: source, target, sku: "COAT", qty: 1,
      version: (await box(source)).box.revision, targetVersion: (await packing(event, target)).box.revision });
    assert.deepEqual(await targets(), []);
    const [direct] = (await activity(event)).movements;
    await supply(event, "undo_supply", { movement: direct.id, note: "撤回這件" });
    assert.equal((await targets())[0].needed, 1);
    const { count: newCount } = await begin();
    await scan(newCount);
    await pickup(newCount);
    await finish(newCount, true);
    assert.deepEqual(await targets(), []);
    const linked = (await activity(event)).movements.find((m) => !m.reverses && m.id !== direct.id);
    await supply(event, "undo_supply", { movement: linked.id, note: "還原這次抽貨" });
    assert.equal((await targets())[0].needed, 1);
    assert.equal((await packing(event, target)).confirmed.items[0].qty, 2);
  } finally {
    await db.close();
  }
});

test("移出活動倉庫或活動箱後，其他在庫件數不能被拿來撤銷這筆來貨", async () => {
  const db = await database();
  try {
    const { write, pack, packing, supply, activity } = await fixture(db);
    const { activity: event } = await command(db, "event", "create", { name: "供貨撤銷驗收", date: "2026-12-18" });
    const { box: target } = await pack(event, "create", { label: "主活動箱" });
    const { box: other } = await pack(event, "create", { label: "另一活動箱" });
    const receive = async (qty) => supply(event, "receive_japan", {
      box: target, code: "COAT", qty, targetVersion: (await packing(event, target)).box.revision,
    });
    await receive(2);
    const [receipt] = (await activity(event)).movements;
    await command(db, "event", "move", { eventId: event, sku: "COAT", source: "jp", kind: "receive",
      location: "warehouse", qty: 5, at: new Date(Date.now()+1000).toISOString() });
    await command(db, "event", "move", { eventId: event, sku: "COAT", source: "jp", kind: "to_site",
      qty: 2, at: new Date(Date.now()+2000).toISOString() });
    const undo = () => supply(event, "undo_supply", { movement: receipt.id, note: "核對收貨" });
    await assert.rejects(undo(), /ACTIVITY_SUPPLY_ALREADY_USED/);
    assert.equal((await activity(event)).items[0].warehouse, 5);
    const moved = (await activity(event)).movements.find((m) => m.to_loc === "site");
    await command(db, "event", "reverse", { eventId: event, sku: "COAT", movement: moved.id,
      at: new Date(Date.now()+3000).toISOString(), note: "先將已轉出的貨復原" });
    await receive(2);
    await write("activity_box_manage", "move", {
      eventId: event, box: target, target: other, sku: "COAT", qty: 1,
      version: (await packing(event, target)).box.revision, targetVersion: (await packing(event, other)).box.revision,
    });
    assert.equal((await packing(event, target)).confirmed.items[0].qty, 3);
    await assert.rejects(undo(), /ACTIVITY_SUPPLY_ALREADY_USED/);
  } finally {
    await db.close();
  }
});
