import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { command, database } from "./database.mjs";

test("逐件紀錄保留重盤、排除重送及放棄的暫存，也不補造舊掃碼時間", async () => {
  const db = await database(undefined, { through: "2026121215_add_warehouse_product.sql" });
  const sku = "TAG-M";
  const write = async (action, data, key = crypto.randomUUID()) =>
    (await db.query("select warehouse_box_write($1,$2,$3) v", [key, action, data])).rows[0].v;
  const detail = async (box) => (await db.query("select warehouse_box_snapshot($1) v", [box])).rows[0].v;
  const history = async (box, draft = null, before = null, event = null) =>
    (await db.query("select * from box_item_count_history($1,$2,$3,$4,$5)", [box, event, draft, sku, before])).rows;
  try {
    const { session } = await command(db, "inventory", "start", {
      title: "逐件盤點", source: "fixture", mapping: {}, asOf: "2026-12-12T00:00:00Z",
      items: [{ id: sku, name: "外套", color: "灰", size: "M", expected: 2 }],
    });
    const { id: row } = (await db.query("select id from inventory_rows where session_id=$1", [session])).rows[0];
    const { box } = await write("create", { location: "ZENLET", label: "BOX-001" });
    const scope = { session, box, row, code: sku };
    const first = { ...scope, ...await write("begin", scope) };
    const legacyKey = crypto.randomUUID();
    await write("scan", first, legacyKey);
    await write("finish", { ...first, version: 1 });
    await db.exec("reset role");
    await db.exec(await readFile(new URL("../supabase/migrations/2026121316_box_count_history.sql", import.meta.url), "utf8"));
    await db.exec("set role authenticated");
    await write("scan", first, legacyKey);
    assert.deepEqual(await history(box), []);
    assert.equal((await detail(box)).confirmed.items[0].qty, 1);

    const resume = async () => ({ ...scope, ...await write("resume", { ...scope, version: (await detail(box)).box.revision }) });
    const resumed = await resume();
    const repeated = crypto.randomUUID();
    await write("scan", resumed, repeated);
    await write("scan", resumed, repeated);
    for (let i = 0; i < 25; i++) await write("scan", resumed);
    await write("subtract", { ...resumed, version: 26 });
    assert.deepEqual(await history(box), []);
    const recent = await history(box, resumed.count);
    assert.equal(recent.length, 26);
    assert.equal(recent[0].delta, -1);
    assert.ok(recent.every(({ recorded_at }) => recorded_at instanceof Date));
    const earlier = await history(box, resumed.count, recent[24].id);
    assert.deepEqual(earlier.map(({ delta }) => delta), [1, 1]);
    await write("finish", { ...resumed, version: 27 });
    assert.deepEqual(await history(box), recent);
    assert.deepEqual(await history(box, null, null, 1), []);

    const discarded = await resume();
    await write("scan", discarded);
    await write("discard", { ...discarded, version: 1 });
    assert.deepEqual(await history(box, discarded.count), []);
    assert.deepEqual(await history(box), recent);
    await db.exec("set role anon");
    await assert.rejects(history(box), /permission denied/);
  } finally {
    await db.close();
  }
});
