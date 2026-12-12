import assert from "node:assert/strict";
import test from "node:test";
import { command, database } from "./database.mjs";

const sku = "DUPE-M";
const other = "TOP-L";
const items = [{ id: sku, name: "外套", expected: 2 }, { id: other, name: "上衣", expected: 1 }];

function boxHelpers(db) {
  async function rpc(fn, args) {
    const parameters = args.map((_, index) => "$" + (index + 1)).join(",");
    return (await db.query("select " + fn + "(" + parameters + ") as value", args)).rows[0].value;
  }
  return {
    rpc,
    undo: (body, event = null, key = crypto.randomUUID()) => rpc("box_cancel_scan", [key, { sku, ...body }, event]),
    history: async (box, draft = null, event = null) => (
      await db.query("select * from box_item_count_history($1,$2,$3,$4)", [box, event, draft, sku])
    ).rows,
    record: (fn, action, body) => rpc(fn, [crypto.randomUUID(), action, body]),
  };
}

test("日常可取消指定掃碼，避免重複扣除並保留草稿和庫存歷史", async () => {
  const db = await database();
  const { rpc, undo, history, record } = boxHelpers(db);
  const write = (action, body) => record("warehouse_box_write", action, body);
  const detail = (box) => rpc("warehouse_box_snapshot", [box]);
  try {
    const { session } = await command(db, "inventory", "start", {
      title: "掃碼測試", source: "fixture", asOf: "2026-12-13T00:00:00Z", mapping: {},
      items: items.map(item => ({ ...item, color: "黑", size: "M" })),
    });
    const rows = (await rpc("warehouse_snapshot", [null])).rows;
    const row = rows.find(value => value.product_id === sku).id;
    const otherRow = rows.find(value => value.product_id === other).id;
    const { box } = await write("create", { location: "ZENLET", label: "UNDO-1" });
    const draft = await write("begin", { box, session });
    const scope = { ...draft, session, row, code: sku };
    for (let index = 0; index < 3; index++) await write("scan", scope);
    await write("scan", { ...scope, row: otherRow, code: other });
    await write("subtract", { ...scope, version: 4 });
    const [, alreadyDeducted, duplicate, remaining] = await history(box, draft.count);
    assert.equal(alreadyDeducted.can_undo, false);
    assert.equal(duplicate.can_undo, true);
    await assert.rejects(undo({ box, draft: draft.count, version: 5, operation: alreadyDeducted.id }), /SCAN_NOT_CANCELLABLE/);
    const body = { box, draft: draft.count, version: 5, operation: duplicate.id };
    const key = crypto.randomUUID();
    assert.deepEqual(await undo(body, null, key), await undo(body, null, key));
    const audit = await history(box, draft.count);
    assert.equal(audit[0].reverses_id, duplicate.id);
    assert.equal(audit.find(entry => entry.id === duplicate.id).reversed, true);
    assert.equal((await detail(box)).draft.items.find(item => item.product_id === sku).qty, 1);
    await write("finish", { ...scope, version: 6 });

    const kept = await write("resume", { box, session, version: (await detail(box)).box.revision });
    await undo({ box, draft: kept.count, version: 0, operation: remaining.id });
    await write("discard", { ...kept, session, version: 1 });
    assert.equal((await history(box)).find(entry => entry.id === remaining.id).reversed, false);

    await undo({ box, version: (await detail(box)).box.revision, operation: remaining.id });
    await assert.rejects(undo({ box, version: (await detail(box)).box.revision, operation: remaining.id }), /SCAN_NOT_CANCELLABLE/);
    assert.deepEqual((await detail(box)).confirmed.items.map(item => [item.product_id, item.qty]), [[other, 1]]);
    assert.deepEqual((await rpc("warehouse_snapshot", [null])).rows.map(item => [item.product_id, item.qty]), [[sku, 0], [other, 1]]);
    assert.equal((await history(box))[0].reverses_id, remaining.id);
  } finally { await db.close(); }
});

test("活動可取消草稿和已完成箱內的掃碼，跨場或舊版本無法扣回", async () => {
  const db = await database();
  const { rpc, undo, history, record } = boxHelpers(db);
  try {
    const { activity: eventId } = await command(db, "event", "create", { name: "逐筆盤點活動", date: "2026-12-13" });
    const write = (action, body) => record("activity_packing_write", action, { ...body, eventId });
    const detail = (box) => rpc("activity_packing_snapshot", [eventId, box]);
    await write("import", { version: 0, items });
    const { box } = await write("create", { label: "活動試掃" });
    await write("begin", { box });
    const { draft } = await detail(box);
    const scope = { box, count: draft.id, row: sku, code: sku };
    await write("scan", scope);
    await write("scan", scope);
    const [duplicate, remaining] = await history(box, draft.id, eventId);
    const input = { box, eventId, draft: draft.id, operation: duplicate.id, version: (await detail(box)).draft.revision };
    await assert.rejects(undo({ ...input, eventId: eventId + 1 }, eventId + 1), /EVENT_REMOVED|BOX_REMOVED/);
    await assert.rejects(undo({ ...input, version: input.version - 1 }, eventId), /STALE/);
    await undo(input, eventId);
    await write("finish", { ...scope, version: (await detail(box)).draft.revision });
    assert.equal((await detail(box)).confirmed.items[0].qty, 1);
    await undo({ box, eventId, operation: remaining.id, version: (await detail(box)).confirmed.revision }, eventId);
    assert.deepEqual((await detail(box)).confirmed.items, []);
    const audit = await history(box, null, eventId);
    assert.deepEqual(audit.slice(0, 2).map(entry => entry.reverses_id), [remaining.id, duplicate.id]);
    assert.ok(audit.slice(2).every(entry => entry.reversed && !entry.can_undo));
  } finally { await db.close(); }
});
