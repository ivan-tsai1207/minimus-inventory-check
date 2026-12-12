import assert from "node:assert/strict";
import test from "node:test";
import { command, database } from "./database.mjs";

test("活動備貨依場次匯入，按箱累加、重盤與更新清單，保留已裝箱件數", async () => {
  const db = await database();
  try {
    const created = await command(db, "event", "create", { name: "第二場試用", date: "2026-12-12" });
    const second = created.activity;
    assert.ok(second > 1);
    async function write(eventId, action, fields = {}, key = crypto.randomUUID()) {
      return (await db.query("select activity_packing_write($1,$2,$3) v",
        [key, action, JSON.stringify({ eventId, ...fields })])).rows[0].v;
    }
    async function state(event, box = null) {
      return (await db.query("select activity_packing_snapshot($1,$2) v", [event, box])).rows[0].v;
    }
    const items = [
      { id: "COAT", name: "外套", color: "黑", size: "M", barcode: "0123", expected: 2 },
      { id: "TOP", name: "上衣", color: "白", size: "L", barcode: "0456", expected: 1 },
    ];
    await write(1, "import", { version: 0, items });
    await write(second, "import", { version: 0, items: [{ ...items[0], expected: 4 }] });
    const { box } = await write(1, "create", { label: "BOX-001" });
    const other = (await write(second, "create", { label: "BOX-001" })).box;
    assert.equal((await state(second, box)).box, null);
    assert.equal((await state(second, other)).box.label, "BOX-001");
    await assert.rejects(write(second, "begin", { box }), /ROW_MISSING/);

    await write(1, "begin", { box });
    const current = { box, count: (await state(1, box)).draft.id };
    await assert.rejects(write(1, "import", { version: 1, items }), /BOX_DRAFT_OPEN/);
    const key = crypto.randomUUID();
    const coat = { ...current, row: "COAT", code: "0123" };
    await write(1, "scan", coat, key);
    await write(1, "scan", coat, key);
    await assert.rejects(write(1, "scan", { ...coat, code: "other" }), /PICK_UNKNOWN/);
    await assert.rejects(write(1, "scan", { ...coat, row: "TOP" }), /STALE/);
    await write(1, "scan", { ...current, row: "TOP", code: "0456" });
    assert.deepEqual((await state(1)).checklist.map((line) => line.qty), [0, 0]);
    const version = (await state(1, box)).draft.revision;
    await assert.rejects(write(1, "finish", { ...current, version: version - 1 }), /STALE/);
    await write(1, "finish", { ...current, version });
    assert.deepEqual((await state(1)).checklist.map(({ qty }) => qty), [1, 1]);
    assert.deepEqual((await state(second)).checklist.map(({ qty }) => qty), [0]);
    assert.deepEqual((await state(1, box)).confirmed.items.map(({ product_id }) => product_id).sort(), ["COAT","TOP"]);
    assert.deepEqual((await db.query("select activity_snapshot(1) v")).rows[0].v.movements, []);

    await write(1, "import", { version: 1, items: [{ ...items[0], expected: 1 }] });
    const updated = (await state(1)).checklist;
    assert.equal(updated.find((i) => i.id === "TOP").expected, null);
    assert.equal(updated.find((i) => i.id === "COAT").qty, 1);
    await write(1, "begin", { box });
    const redo = (await state(1, box)).draft;
    await write(1, "finish", { box, count: redo.id, version: redo.revision, empty: true });
    assert.equal((await state(1)).checklist[0].qty, 0);
    await db.exec("reset role; update popup_event set archived_at=clock_timestamp() where id=1; set role authenticated");
    assert.equal((await state(1, box)).session, null);
    await assert.rejects(write(1, "begin", { box }), /ARCHIVED/);
  } finally {
    await db.close();
  }
});
