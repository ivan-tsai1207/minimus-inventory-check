import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { command, database } from "./database.mjs";

test("箱內盤點暫存、重盤、跨箱加總、空箱、權限與舊盤點數量", async () => {
  const db = await database(undefined, { through: "2026121206_restore_uncounted.sql" });
  const active = async () => (await db.query("select warehouse_snapshot() as value")).rows[0].value;
  try {
    const items = [
      { id: "COAT-M", name: "外套", color: "灰", size: "M", barcode: "5901234123457", expected: 5 },
      { id: "TOP-L", name: "上衣", color: "黑", size: "L", expected: 2 },
    ];
    const { session } = await command(db, "inventory", "start", {
      title: "台灣試盤", source: "fixture", asOf: "2026-12-12T00:00:00Z", mapping: {}, items,
    });
    const [coat, top] = (await active()).rows;
    await command(db, "inventory", "scan", { session, row: coat.id, code: "COAT-M" });

    await db.exec("reset role");
    const migration = await readFile(
      new URL("../supabase/migrations/2026121207_warehouse_boxes.sql", import.meta.url), "utf8");
    await db.exec(migration);
    await db.exec("set role authenticated");

    const write = async (action, data, key = crypto.randomUUID()) =>
      (await db.query("select warehouse_box_write($1,$2,$3) as value", [key, action, JSON.stringify(data)])).rows[0].value;
    const detail = async (box) =>
      (await db.query("select warehouse_box_snapshot($1) as value", [box])).rows[0].value;
    const summarize = async () => (await active()).rows.map((row) => [row.qty, row.box_qty, row.counted]);
    assert.deepEqual(await summarize(), [[1, 0, true], [0, 0, false]]);

    const { box: mixed } = await write("create", { location: "ZENLET", label: "BOX-001" });
    const { box: single } = await write("create", { location: "JPass", label: "BOX-001" });
    assert.equal((await detail(mixed)).box.label, "BOX-001");
    assert.equal((await detail(mixed)).confirmed, null);
    const { count } = await write("begin", { session, box: mixed });
    const scope = { session, box: mixed, count };
    const key = crypto.randomUUID();
    const firstScan = { ...scope, row: coat.id, code: "5901234123457" };
    await write("scan", firstScan, key);
    await write("scan", firstScan, key);
    await write("scan", { ...scope, row: top.id, code: "TOP-L" });
    await assert.rejects(write("scan", { ...scope, box: single, row: top.id, code: "TOP-L" }), /BOX_COUNT_CLOSED/);
    await assert.rejects(write("scan", { ...scope, row: top.id, code: "COAT-M" }), /INVALID_CODE/);
    await assert.rejects(write("finish", { ...scope, version: 1 }), /STALE/);
    assert.equal((await detail(mixed)).draft.revision, 2);
    await assert.rejects(command(db, "inventory", "finish", { session, version: (await active()).revision }), /INCOMPLETE|BOX_DRAFT_OPEN/);
    assert.deepEqual(await summarize(), [[1, 0, true], [0, 0, false]]);
    await write("finish", { ...scope, version: 2 });
    assert.deepEqual(await summarize(), [[2, 1, true], [1, 1, true]]);
    assert.equal((await detail(mixed)).confirmed.items.length, 2);

    const second = await write("begin", { session, box: single });
    const otherScope = { session, ...second };
    await write("scan", { ...otherScope, row: coat.id, code: "COAT-M" });
    await write("scan", { ...otherScope, row: coat.id, code: "COAT-M" });
    await write("subtract", { ...otherScope, row: coat.id, version: 2 });
    await write("finish", { ...otherScope, version: 3 });
    assert.deepEqual(await summarize(), [[3, 2, true], [1, 1, true]]);
    await assert.rejects(command(db, "inventory", "set", {
      session, row: coat.id, version: (await active()).rows[0].version, qty: 1,
    }), /inventory_box_qty/);
    await assert.rejects(db.query("select restore_inventory_row($1,$2)", [crypto.randomUUID(), {
      session, row: coat.id, version: (await active()).rows[0].version,
    }]), /inventory_box_qty/);

    const replacement = await write("begin", { session, box: mixed });
    const recount = { session, ...replacement };
    await assert.rejects(command(db, "inventory", "finish", { session, version: (await active()).revision }), /BOX_DRAFT_OPEN/);
    await assert.rejects(write("finish", { ...recount, version: 0 }), /BOX_CONFIRM_EMPTY/);
    assert.equal((await detail(mixed)).confirmed.items.length, 2);
    await write("finish", { ...recount, version: 0, empty: true });
    assert.equal((await detail(mixed)).confirmed.items.length, 0);
    assert.equal((await detail(single)).confirmed.items[0].qty, 1);
    assert.deepEqual(await summarize(), [[2, 1, true], [0, 0, true]]);
    assert.ok((await db.query("select action from audit_log where action='box_finish'")).rows.length >= 4);

    await db.exec("reset role; update members set role='viewer'; set role authenticated");
    assert.equal((await detail(single)).confirmed.items[0].qty, 1);
    await assert.rejects(write("begin", { session, box: single }), /FORBIDDEN/);
    await assert.rejects(db.query("update warehouse_boxes set label='TEST'"), /permission denied/);
    await db.exec("reset role; update members set status='disabled'; set role authenticated");
    assert.equal((await detail(single)).box, null);
  } finally {
    await db.close();
  }
});

test("續盤帶入本輪已確認件數，重送不重複帶入，完成只記差額", async () => {
  const db = await database();
  try {
    const stock = async () => (await db.query("select warehouse_snapshot() v")).rows[0].v;
    const snapshot = async (box) => (await db.query("select warehouse_box_snapshot($1) v", [box])).rows[0].v;
    const write = async (action, data, key = crypto.randomUUID()) =>
      (await db.query("select warehouse_box_write($1,$2,$3) v", [key, action, JSON.stringify(data)])).rows[0].v;
    const baseline = {
      title: "續盤測試", source: "fixture", asOf: "2026-12-12T00:00:00Z", mapping: {},
      items: [{ id: "A", name: "外套", expected: 2 }],
    };
    const { session } = await command(db, "inventory", "start", baseline);
    const row = (await stock()).rows[0].id;
    const { box } = await write("create", { location: "ZENLET", label: "BOX-001" });
    const original = { session, ...(await write("begin", { session, box })) };
    await write("scan", { ...original, row, code: "A" });
    await write("finish", { ...original, version: 1 });

    const resume = { session, box, version: (await snapshot(box)).box.revision };
    const key = crypto.randomUUID();
    const continued = { session, ...(await write("resume", resume, key)) };
    assert.equal((await stock()).rows[0].box_qty, 1);
    assert.equal((await snapshot(box)).draft.items[0].qty, 1);
    await write("scan", { ...continued, row, code: "A" });
    assert.equal((await write("resume", resume, key)).count, continued.count);
    assert.equal((await write("resume", resume)).count, continued.count);
    assert.equal((await snapshot(box)).draft.items[0].qty, 2);
    await write("discard", { ...continued, version: 1 });
    assert.equal((await snapshot(box)).confirmed.items[0].qty, 1);

    const nextDraft = { session, ...(await write("resume", resume)) };
    await write("scan", { ...nextDraft, row, code: "A" });
    await write("finish", { ...nextDraft, version: 1 });
    assert.equal((await snapshot(box)).confirmed.items[0].qty, 2);
    assert.equal((await stock()).rows[0].box_qty, 2);
    await assert.rejects(write("resume", resume), /STALE/);

    await command(db, "inventory", "finish", { session, version: (await stock()).revision });
    const { session: nextSession } = await command(db, "inventory", "start", baseline);
    await assert.rejects(write("resume", {
      session: nextSession, box, version: (await snapshot(box)).box.revision,
    }), /STALE/);
    await write("begin", { session: nextSession, box });
    assert.deepEqual((await snapshot(box)).draft.items, []);
  } finally {
    await db.close();
  }
});

test("箱子清單讀取即時暫存，商品所在箱分別標記盤點中和已確認", async () => {
  const db = await database(undefined, { through: "2026121213_resume_box_count.sql" });
  const get = async (sql, args) => (await db.query(sql, args)).rows[0].v;
  const write = (action, fields, key = crypto.randomUUID()) =>
    get("select warehouse_box_write($1,$2,$3) v", [key, action, JSON.stringify(fields)]);
  const stock = (id = null) => get("select warehouse_snapshot($1) v", [id]);
  const summaries = async () => (await get("select warehouse_box_snapshot() v")).boxes;
  try {
    const { session } = await command(db, "inventory", "start", {
      title: "箱內分佈", source: "fixture", asOf: "2026-12-12T00:00:00Z", mapping: {},
      items: [{ id: "A", name: "外套", expected: 3 }, { id: "B", name: "襯衫", expected: 1 }],
    });
    const [coat, shirt] = (await stock()).rows;
    const { box: first } = await write("create", { location: "ZENLET", label: "BOX-001" });
    const { box: second } = await write("create", { location: "JPass", label: "BOX-002" });
    const firstCount = { session, ...(await write("begin", { session, box: first })) };
    const secondCount = { session, ...(await write("begin", { session, box: second })) };
    await write("scan", { ...firstCount, row: coat.id, code: "A" });
    await write("finish", { ...firstCount, version: 1 });
    await write("scan", { ...secondCount, row: coat.id, code: "A" });

    await db.exec("reset role");
    await db.exec(await readFile(
      new URL("../supabase/migrations/2026121214_box_progress.sql", import.meta.url), "utf8"));
    await db.exec("set role authenticated");
    const overview = async (id) => (await summaries()).find((box) => box.id === id);
    assert.equal((await overview(first)).item_count, 1);
    assert.ok((await overview(first)).updated_at);
    assert.equal((await overview(second)).updated_at, null, "existing draft has no invented timestamp");
    const key = crypto.randomUUID();
    const addition = { ...secondCount, row: shirt.id, code: "B" };
    await write("scan", addition, key);
    const saved = await overview(second);
    assert.deepEqual([saved.progress, saved.item_count, saved.piece_count], ["draft", 2, 2]);
    assert.ok(Date.parse(saved.updated_at) > 0);
    await write("scan", addition, key);
    assert.deepEqual(await overview(second), saved);
    const [savedCoat, savedShirt] = (await stock()).rows;
    assert.deepEqual(savedCoat.box_locations.map(({ id, qty, draft }) => [id, qty, draft]), [
      [first, 1, false], [second, 1, true],
    ]);
    assert.deepEqual(savedShirt.box_locations.map(({ id, qty, draft }) => [id, qty, draft]), [
      [second, 1, true],
    ]);
    assert.equal(savedCoat.qty, 1);
    assert.equal((await stock(session)).rows[0].box_locations, undefined);
    await write("discard", { ...secondCount, version: 2 });
    assert.deepEqual([(await overview(second)).item_count, (await overview(second)).piece_count], [0, 0]);
    assert.deepEqual((await stock()).rows[0].box_locations.map((box) => box.id), [first]);
  } finally {
    await db.close();
  }
});

test("新增庫存商品保留未盤點，重送與條碼衝突不改件數", async () => {
  const db = await database();
  const query = async (sql, args) => (await db.query(sql, args)).rows[0].v;
  const add = (data, key = crypto.randomUUID()) =>
    query("select warehouse_add_product($1,$2::jsonb) v", [key, JSON.stringify(data)]);
  const write = (action, data) => query("select warehouse_box_write($1,$2,$3::jsonb) v",
    [crypto.randomUUID(), action, JSON.stringify(data)]);
  try {
    const { session } = await command(db, "inventory", "start", {
      title: "新增品項試盤", source: "fixture", asOf: "2026-12-12T00:00:00Z", mapping: {},
      items: [{ id: "A", name: "外套", expected: 1, barcode: "12345" }],
    });
    const { box } = await write("create", { location: "ZENLET", label: "BOX-001" });
    const { count } = await write("begin", { session, box });
    const fields = { session, box, sku: "0012", name: "測試商品", color: "黑", size: "L", code: "225566" };
    await assert.rejects(add({ ...fields, code: "12345" }), /CODE_CONFLICT/);
    const key = crypto.randomUUID();
    const receipt = await add(fields, key);
    assert.equal(receipt.box, box);
    assert.deepEqual(await add(fields, key), receipt);
    await assert.rejects(add(fields), /PRODUCT_ALREADY_LISTED/);
    const { rows } = await query("select warehouse_snapshot() v");
    const row = rows.find((entry) => entry.product_id === fields.sku);
    assert.equal(rows.length, 2);
    assert.deepEqual([row.counted, row.qty, row.expected_qty, row.codes], [false, 0, null, ["225566"]]);
    assert.deepEqual((await query("select warehouse_box_snapshot($1) v", [box])).draft.items, []);
    await write("scan", { session, box, count, row: receipt.row, code: "225566" });
    assert.equal((await query("select warehouse_box_snapshot($1) v", [box])).draft.items[0].qty, 1);
    await db.exec("reset role; update members set role='viewer'; set role authenticated");
    await assert.rejects(add({ ...fields, sku: "B" }), /FORBIDDEN/);
  } finally {
    await db.close();
  }
});
