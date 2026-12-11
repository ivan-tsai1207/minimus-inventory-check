import { test } from "node:test";
import assert from "node:assert/strict";
import { database, command } from "./database.mjs";
test("同批貨分來源、取用、分次寄回、更正、封存，保持盤點快照", async () => {
  const db = await database();
  try {
    const send = (action, b, key) => command(db, "event", action, b, key);
    const date = "2025-11-15T10:00:00+08:00",
      sku = "000123";
    const { session } = await command(db, "inventory", "start", {
      source: "測試",
      sheet: "TW",
      title: "倉庫快照",
      asOf: date,
      mapping: {},
      items: [{ id: sku, name: "外套", expected: 7 }],
    });
    let s = (await db.query("select warehouse_snapshot($1) x", [session]))
      .rows[0].x;
    await command(db, "inventory", "set", {
      session,
      row: s.rows[0].id,
      qty: 7,
      version: 0,
    });
    await command(db, "inventory", "finish", { session, version: 1 });
    const original = (
      await db.query("select warehouse_snapshot($1) x", [session])
    ).rows[0].x;
    const data = async () =>
      (await db.query("select activity_snapshot() x")).rows[0].x;
    await send("import", {
      location: "warehouse",
      asOf: date,
      items: [
        { id: sku, name: "外套", planned: 2, japan: 2, barcode: "TAG-1" },
        { id: "000999", name: "褲子", planned: 0, japan: 17 },
      ],
    });
    const move = (kind, source, qty, location = "site", key) =>
      send("move", { sku, kind, source, qty, location, at: date }, key);
    await move("to_site", "jp", 2);
    const key = crypto.randomUUID();
    await move("take", "tw", 1, "site", key);
    await move("take", "tw", 1, "site", key);
    let x = (await data()).items[0];
    assert.deepEqual([x.japan, x.taiwan, x.site, x.returned], [2, 1, 3, 0]);
    await assert.rejects(move("return", "jp", 1, "warehouse"), /INSUFFICIENT/);
    await move("return", "jp", 1);
    await move("return", "jp", 1);
    x = (await data()).items[0];
    assert.deepEqual([x.site, x.returned], [1, 2]);
    await assert.rejects(move("return", "tw", 1), /RETURN_LIMIT/);
    await assert.rejects(
      send("plan", { sku, planned: 1, version: x.version, note: "降低計畫" }),
      /RETURN_LIMIT/,
    );
    const past = (await data()).movements.find(
      (m) => m.source === "jp" && m.to_loc === "japan",
    );
    await send("reverse", {
      sku,
      movement: past.id,
      at: date,
      note: "更正包裹件數",
    });
    await assert.rejects(
      send("reverse", { sku, movement: past.id, at: date, note: "再次更正" }),
      /ALREADY_REVERSED/,
    );
    x = (await data()).items[0];
    assert.equal(x.returned, 1);
    await send("plan", {
      sku,
      version: x.version,
      planned: 3,
      note: "核對原表",
      itemNote: "含台灣補取",
    });
    await move("return", "jp", 1);
    await move("to_warehouse", "tw", 1);
    await move("return", "tw", 1, "warehouse");
    let event = await data();
    assert.equal(event.items[0].returned, 3);
    assert.equal(event.items[0].site, 0);
    assert.equal(event.items[0].warehouse, 0);
    assert.equal(
      event.items.reduce((v, i) => v + i.japan, 0),
      19,
    );
    assert.equal(event.plans[0].after_plan, 3);
    await send("archive", {
      version: event.revision,
      note: "已核對",
      resolutions: {},
    });
    await assert.rejects(move("take", "tw", 1), /ARCHIVED/);
    assert.deepEqual(
      (await db.query("select warehouse_snapshot($1) x", [session])).rows[0].x,
      original,
    );
  } finally {
    await db.close();
  }
});
