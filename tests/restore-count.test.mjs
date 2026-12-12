import assert from "node:assert/strict";
import { test } from "node:test";
import { command, database } from "./database.mjs";

const asOf = "2026-01-01T00:00:00Z";
const items = [
  { id: "0001", name: "外套", color: "灰", size: "XL", expected: 2, japan: 2, planned: 0, barcode: "TAG1" },
  { id: "0002", name: "帽子", size: "F", expected: 1, japan: 1, planned: 0 },
];

async function rpc(db, fn, input, key = crypto.randomUUID()) {
  return (await db.query("select public." + fn + "($1,$2::jsonb) as value", [key, JSON.stringify(input)])).rows[0].value;
}

test("日常恢復未盤點保留備註、條碼與他項，記錄原件數且可重送", async () => {
  const db = await database();
  try {
    const write = (a, data) => command(db, "inventory", a, data);
    const { session } = await write("start", { title: "台灣", source: "測試", sheet: "商品", asOf, mapping: {}, items });
    const view = async () => (await db.query("select warehouse_snapshot() v")).rows[0].v;
    const [a, b] = (await view()).rows;
    await write("scan", { session, row: a.id, code: "TAG1" });
    await write("set", { session, row: a.id, version: 1, qty: 0, note: "保留備註" });
    await write("scan", { session, row: b.id, code: b.product_id });
    const before = await view();
    const restore = (version, key) => rpc(db, "restore_inventory_row", { session, row: a.id, version }, key);
    await assert.rejects(restore(1), /STALE/);
    const request = crypto.randomUUID();
    const response = await restore(2, request);
    assert.deepEqual(await restore(2, request), response);
    await assert.rejects(restore(3), /ALREADY_UNCOUNTED/);
    const after = await view();
    const row = after.rows[0];
    assert.deepEqual(after.rows[1], before.rows[1]);
    assert.equal(after.revision, before.revision + 1);
    assert.deepEqual([row.qty, row.counted, row.status, row.expected_qty, row.note, row.codes],
      [0,false,"pending",2,"保留備註",["TAG1"]]);
    assert.deepEqual([row.scan_date,row.first_scanned_at,row.last_scanned_at], [null,null,null]);
    const history = (await db.query("select action,from_value,to_value from audit_log where row_id=$1 order by created_at", [row.id])).rows;
    assert.deepEqual(history.map(r=>r.action), ["scan","set","restore"]);
    assert.equal(JSON.parse(history[2].from_value).counted,true);
    assert.equal(JSON.parse(history[2].to_value).counted,false);
    await assert.rejects(write("finish", { session, version: after.revision }), /INCOMPLETE/);
    await write("scan", { session, row: row.id, code: "TAG1" });
    assert.equal((await view()).rows[0].qty, 1);
    await write("finish", { session, version: after.revision+1 });
    assert.deepEqual(await restore(2, request), response);
    await assert.rejects(restore(4), /SESSION_CLOSED/);
  } finally {
    await db.close();
  }
});

test("活動恢復只有該品項、保留台帳、禁止跨場與完結後重設，紀錄可回讀", async () => {
  const db = await database();
  try {
    await command(db, "event", "import", { asOf, location: "site", items });
    const { activity: otherEvent } = await command(db, "event", "create", { name: "第二場", date: "2026-01-01" });
    const send = (a, data) => rpcCount(db, a, { eventId: 1, ...data });
    const snapshot = async () => (await db.query("select activity_snapshot(1) v")).rows[0].v;
    const { count } = await send("count_start", {});
    await send("count_scan", { count, code: "TAG1" });
    await send("count_scan", { count, code: "0002" });
    const before = await snapshot();
    const change = { eventId: 1,count,sku:"0001",version:1 };
    const restore = (data, key) => rpc(db, "restore_event_count_row", data, key);
    await assert.rejects(restore({ ...change,eventId:otherEvent }), /COUNT_CLOSED/);
    await assert.rejects(restore({ ...change,version:0 }), /STALE/);
    const key = crypto.randomUUID();
    const response = await restore(change,key);
    assert.deepEqual(await restore(change,key),response);
    const after = await snapshot();
    assert.deepEqual(after.items,before.items);
    assert.deepEqual(after.movements,before.movements);
    assert.deepEqual(after.stock_count.rows[1],before.stock_count.rows[1]);
    assert.equal(after.stock_count.revision,before.stock_count.revision+1);
    assert.deepEqual(after.stock_count.rows[0].restores.map(r=>r.previous_qty),[1]);
    assert.deepEqual([after.stock_count.rows[0].expected, after.stock_count.rows[0].actual],[2,null]);
    await send("count_scan",{ count,code:"TAG1" });
    assert.equal((await snapshot()).stock_count.rows[0].actual,1);
    await send("count_finish",{ count,version:after.stock_count.revision+1 });
    await assert.rejects(restore({ ...change,version:3 }), /COUNT_CLOSED/);
    assert.equal((await snapshot()).stock_count.rows[0].restores[0].previous_qty,1);
    await db.exec("reset role; update members set role='viewer'; set role authenticated");
    await assert.rejects(restore(change,key), /FORBIDDEN/);
    await assert.rejects(db.query("delete from popup_count_restores"), /permission denied/);
  } finally {
    await db.close();
  }
});

async function rpcCount(db, action, input) {
  return (await db.query("select activity_count_write($1,$2,$3::jsonb) v",
    [crypto.randomUUID(),action,JSON.stringify(input)])).rows[0].v;
}
