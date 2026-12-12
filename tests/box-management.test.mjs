import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { command, database } from "./database.mjs";

const sku = "JACKET";
async function rpc(db, fn, action, data, key = crypto.randomUUID()) {
  return (await db.query("select public." + fn + "($1,$2,$3) v",
    [key, action, JSON.stringify(data)])).rows[0].v;
}

test("日常改名、刪空箱，跨盤次移箱後重盤仍能正確加總", async () => {
  const db = await database(undefined, { through: "2026121208_activity_packing.sql" });
  try {
    const write = (action, data) => rpc(db, "warehouse_box_write", action, data);
    const manage = (action, data, key) => rpc(db, "warehouse_box_manage", action, data, key);
    const state = async (box) => (await db.query("select warehouse_box_snapshot($1) v", [box])).rows[0].v;
    const count = async () => (await db.query("select warehouse_snapshot() v")).rows[0].v;
    const start = () => command(db, "inventory", "start", {
      title: "移箱驗收", source: "fixture", asOf: "2026-12-12T00:00:00Z", mapping: {},
      items: [{ id: sku, name: "外套", color: "灰", size: "M", expected: 3 }],
    });
    const { box: source } = await write("create", { label: "BOX-A", location: "JPass" });
    const { box: target } = await write("create", { label: "BOX-B", location: "ZENLET" });
    async function begin(box, session) {
      return { session, ...(await write("begin", { box, session })) };
    }
    async function record(box, session, qty) {
      const scope = await begin(box, session);
      const row = (await count()).rows[0].id;
      for (let index = 0; index < qty; index++) await write("scan", { ...scope, row, code: sku });
      await write("finish", { ...scope, version: qty });
    }
    async function move(qty, key) {
      return manage("move", { box: source, target, sku, qty,
        version: (await state(source)).box.revision, targetVersion: (await state(target)).box.revision }, key);
    }
    async function currentAmounts() {
      const row = (await count()).rows[0];
      return [row.qty, row.box_qty];
    }
    const first = (await start()).session;
    await record(source, first, 3);
    await command(db, "inventory", "finish", { session: first, version: (await count()).revision });
    const original = (await state(source)).confirmed.items;
    await db.exec("reset role");
    await db.exec(await readFile(new URL("../supabase/migrations/2026121209_box_management.sql", import.meta.url), "utf8"));
    await db.exec("set role authenticated");
    assert.deepEqual((await state(source)).confirmed.items, original);
    const second = (await start()).session;
    await move(1);
    assert.deepEqual(await currentAmounts(), [0, 0]);
    assert.equal((await state(target)).confirmed.items[0].qty, 1);
    await record(source, second, 2);
    await move(1);
    assert.deepEqual(await currentAmounts(), [2, 2]);
    await record(target, second, 2);
    assert.deepEqual(await currentAmounts(), [3, 3]);
    assert.equal((await state(source)).confirmed.items[0].qty, 1);
    await assert.rejects(manage("remove", { box: source, version: (await state(source)).box.revision }), /BOX_HAS_ITEMS/);
    await manage("rename", { box: source, label: "冬季外套箱", version: (await state(source)).box.revision });
    assert.equal((await state(source)).box.label, "冬季外套箱");
    const targetDraft = await begin(target, second);
    await assert.rejects(move(1), /BOX_DRAFT_OPEN/);
    await write("discard", { ...targetDraft, version: 0 });
    const request = crypto.randomUUID();
    const payload = { box: source, target, sku, qty: 1,
      version: (await state(source)).box.revision, targetVersion: (await state(target)).box.revision };
    await manage("move", payload, request);
    assert.deepEqual(await manage("move", payload, request), { box: source, target, sku, qty: 1 });
    assert.equal((await state(target)).confirmed.items[0].qty, 3);
    assert.deepEqual(await currentAmounts(), [3, 3]);
    await manage("remove", { box: source, version: (await state(source)).box.revision });
    assert.equal((await state(source)).box, null);
    await assert.rejects(begin(source, second), /BOX_REMOVED/);
  } finally { await db.close(); }
});

test("活動箱管理保留備貨與台帳總數，禁止跨活動或封存後移箱", async () => {
  const db = await database();
  try {
    const second = (await command(db, "event", "create", { name: "另一場活動", date: "2026-12-12" })).activity;
    const write = (action, data, eventId=1) => rpc(db, "activity_packing_write", action, { ...data, eventId });
    const manage = (action, data) => rpc(db, "activity_box_manage", action, { ...data, eventId: 1 });
    const state = async (box = null) => (await db.query("select activity_packing_snapshot(1,$1) v", [box])).rows[0].v;
    await write("import", { version: 0, items: [{ id: sku, name: "外套", expected: 2 }] });
    const { box: source } = await write("create", { label: "活動箱 A" });
    const { box: target } = await write("create", { label: "活動箱 B" });
    const { box: outside } = await write("create", { label: "其他活動箱" }, second);
    await write("begin", { box: source });
    const { draft } = await state(source);
    const scope = { box: source, count: draft.id };
    await write("scan", { ...scope, row: sku, code: sku });
    await write("scan", { ...scope, row: sku, code: sku });
    await write("finish", { ...scope, version: draft.revision + 2 });
    assert.equal((await state()).checklist[0].qty, 2);
    const args = { box: source, version: (await state(source)).box.revision,
      targetVersion: (await state(target)).box.revision, sku, qty: 2 };
    await assert.rejects(manage("move", { ...args, target: outside }), /BOX_REMOVED/);
    await manage("move", { ...args, target });
    assert.equal((await state()).checklist[0].qty, 2);
    assert.equal((await state(target)).confirmed.items[0].qty, 2);
    await manage("rename", { box: target, version: (await state(target)).box.revision, label: "新名稱" });
    assert.equal((await state(target)).box.label, "新名稱");
    await manage("remove", { box: source, version: (await state(source)).box.revision });
    assert.equal((await state(source)).box, null);
    assert.deepEqual((await db.query("select activity_snapshot(1) v")).rows[0].v.movements, []);
    await db.exec("reset role; update popup_event set archived_at=clock_timestamp() where id=1; set role authenticated");
    await assert.rejects(manage("rename", { box: target, version: (await state(target)).box.revision, label: "封存後" }), /ARCHIVED/);
  } finally { await db.close(); }
});
