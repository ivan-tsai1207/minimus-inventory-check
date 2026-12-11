import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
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

test("單場資料升級後保留明細和舊收據，同款用貨、結餘與結案均依活動隔離", async () => {
  const db = await database(undefined, { through: "2026121202_popup.sql" });
  const send = (action, payload, key) =>
    command(db, "event", action, payload, key);
  const snapshot = async (id) =>
    (await db.query("select activity_snapshot($1::integer) v", [id])).rows[0].v;
  const list = async () =>
    (await db.query("select activity_list() v")).rows[0].v;
  const oldRead = async () =>
    (await db.query("select activity_snapshot() v")).rows[0].v;
  const at = "2025-02-10T10:00:00+08:00";
  const sku = "00123";
  const imported = {
    asOf: at,
    location: "warehouse",
    items: [{ id: sku, name: "帽子", barcode: "TAG", japan: 2, planned: 1 }],
  };
  try {
    const oldKey = crypto.randomUUID();
    const receipt = await send("import", imported, oldKey);
    const old = await oldRead();
    await db.exec("reset role");
    await db.exec(
      await readFile(
        new URL(
          "../supabase/migrations/2026121203_events.sql",
          import.meta.url,
        ),
        "utf8",
      ),
    );
    await db.exec("set role authenticated");
    const migrated = await snapshot(1);
    assert.deepEqual(migrated, await oldRead());
    assert.equal(migrated.expected_japan, 19);
    assert.equal(migrated.event_date, null);
    for (const field of ["items", "plans", "movements"]) {
      assert.deepEqual(
        migrated[field].map(({ event_id, ...row }) => row),
        old[field],
      );
    }
    assert.deepEqual(await send("import", imported, oldKey), receipt);
    await send("update", {
      eventId: 1,
      name: "春季活動",
      date: "2025-02-01",
      version: old.revision,
    });
    const beforeOtherEvent = await snapshot(1);
    assert.equal(beforeOtherEvent.name, "春季活動");

    const metadata = { name: "春季活動", date: "2026-02-01" };
    const createKey = crypto.randomUUID();
    const { activity } = await send("create", metadata, createKey);
    assert.ok(activity > 1);
    assert.deepEqual(await send("create", metadata, createKey), { activity });
    await assert.rejects(send("create", metadata), /EVENT_EXISTS/);
    await assert.rejects(
      send("create", { ...metadata, name: "  " }),
      /INVALID_INPUT/,
    );
    await assert.rejects(
      send("create", { ...metadata, date: "2026-02-30" }),
      /date/,
    );
    const sendNew = (action, data, key) =>
      send(action, { ...data, eventId: activity }, key);
    await assert.rejects(
      sendNew("import", imported, oldKey),
      /REQUEST_CONFLICT/,
    );
    await sendNew("import", {
      ...imported,
      items: [{ ...imported.items[0], japan: 3, planned: 0 }],
    });
    const next = await snapshot(activity);
    assert.equal(next.expected_japan, null);
    assert.equal(next.items[0].japan, 3);
    assert.equal(next.plans.length, 1);
    assert.equal(next.movements.length, 1);
    await assert.rejects(
      sendNew("reverse", {
        sku,
        movement: old.movements[0].id,
        at,
        note: "其他場次",
      }),
      /ALREADY_REVERSED/,
    );
    await assert.rejects(
      sendNew("update", { ...metadata, name: "新名", version: 0 }),
      /STALE/,
    );
    await sendNew("archive", {
      version: next.revision,
      resolutions: {},
      note: "",
    });
    assert.ok((await snapshot(activity)).archived_at);
    await assert.rejects(
      sendNew("update", { ...metadata, version: 2 }),
      /ARCHIVED/,
    );
    assert.deepEqual(await snapshot(1), beforeOtherEvent);
    assert.deepEqual(
      (await list()).map((row) => row.id),
      [activity, 1],
    );
    assert.equal(await snapshot(99999), null);

    const empty = await send("create", {
      name: "取消空場",
      date: "2026-02-01",
    });
    await send("archive", { eventId: empty.activity, version: 0 });
    assert.ok((await snapshot(empty.activity)).archived_at);

    for (const role of ["operator", "viewer"]) {
      await db.exec("reset role");
      await db.query("update members set role=$1", [role]);
      await db.exec("set role authenticated");
      assert.equal((await list()).length, 3);
      await assert.rejects(
        send("create", { name: "未授權", date: "2025-02-10" }),
        /FORBIDDEN/,
      );
      await assert.rejects(
        send("update", { ...metadata, eventId: 1, version: 2 }),
        /FORBIDDEN/,
      );
      await assert.rejects(
        db.exec("update popup_event set name='覆寫'"),
        /permission denied/,
      );
    }
  } finally {
    await db.close();
  }
});
