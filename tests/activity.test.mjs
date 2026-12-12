import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { database, command } from "./database.mjs";

test("舊空盤點接上備貨，受委派的盤點員可改名、封存、刪除活動", async () => {
  const db = await database(undefined, { through: "2026121210_packing_quantity_columns.sql" });
  try {
    const rpc = async (functionName, action, data = {}, key = crypto.randomUUID()) =>
      (await db.query("select public." + functionName + "($1,$2,$3) v",
        [key, action, JSON.stringify({ eventId: 1, ...data })])).rows[0].v;
    const manage = (action, data, key) => rpc("activity_write", action, data, key);
    const count = (action, data) => rpc("activity_count_write", action, data);
    const pack = (action, data) => rpc("activity_packing_write", action, data);
    const event = async () => (await db.query("select activity_snapshot(1) v")).rows[0].v;
    await pack("import", {
      version: 0,
      quantityColumns: [
        { name: "帶出", includeInPacking: true },
        { name: "歸還", includeInPacking: false },
      ],
      items: [
        { id: "COAT", name: "外套", barcode: "COAT-TAG", quantities: [2, 1] },
        { id: "RETURN", name: "歸還品", quantities: [0, 1] },
      ],
    });
    const { box } = await pack("create", { label: "原有外箱" });
    const empty = (await count("count_start")).count;
    assert.deepEqual((await event()).stock_count.rows, []);
    await db.exec("reset role");
    await db.exec(await readFile(new URL("../supabase/migrations/2026121211_event_workflow.sql", import.meta.url), "utf8"));
    await db.exec("set role authenticated");
    const other = (await manage("create",{name:"後匯入",date:"2026-12-12"})).activity;
    await count("count_start",{eventId:other});
    await pack("import",{eventId:other,version:0,items:[{id:"LATE",name:"後匯入商品",expected:1}]});
    const later = (await db.query("select activity_snapshot($1) v",[other])).rows[0].v.stock_count;
    assert.deepEqual(later.rows.map(({ sku, expected })=>[sku,expected]),[["LATE",1]]);
    await db.exec("reset role; update public.members set role='operator'; set role authenticated");
    const active = await event();
    assert.equal(active.has_picking_plan, true);
    assert.equal(active.stock_count.id, empty);
    assert.deepEqual(active.stock_count.rows.map(({ sku, expected, actual })=>[sku,expected,actual]),[["COAT",2,null]]);
    await count("count_scan", { count: empty, sku: "COAT", code: "COAT-TAG" });
    assert.equal((await event()).stock_count.rows[0].actual, 1);
    await assert.rejects(manage("update", { version: active.revision, name: "快閃活動", date: "" }), /FORBIDDEN/);
    await db.exec("reset role; update public.members set can_manage_activities=true; set role authenticated");
    await manage("update", { version: active.revision, name: "快閃活動", date: "" });
    assert.equal((await event()).name,"快閃活動");
    assert.equal((await event()).event_date,null);
    await assert.rejects(manage("delete_event", { version: (await event()).revision, confirmed: true }), /COUNT_ACTIVE/);
    await count("count_cancel", { count: empty, version: (await event()).stock_count.revision });
    const next = (await count("count_start")).count;
    assert.deepEqual((await event()).stock_count.rows.map(({ sku, expected })=>[sku,expected]),[["COAT",2]]);
    await count("count_cancel", { count: next, version: (await event()).stock_count.revision });
    await pack("begin", { box });
    await assert.rejects(manage("archive", { version: (await event()).revision }), /BOX_DRAFT_OPEN/);
    const { draft } = (await db.query("select activity_packing_snapshot(1,$1) v",[box])).rows[0].v;
    await pack("discard", { box, count:draft.id, version:draft.revision });
    await manage("archive", { version: (await event()).revision });
    assert.ok((await event()).archived_at);
    const key=crypto.randomUUID();
    const remove={version:(await event()).revision, confirmed:true};
    assert.deepEqual(await manage("delete_event",remove,key), await manage("delete_event",remove,key));
    assert.equal(await event(),null);
    assert.deepEqual((await db.query("select activity_list() v")).rows[0].v.map(({id})=>id),[other]);
    assert.equal((await db.query("select activity_packing_snapshot(1,$1) v",[box])).rows[0].v,null);
    await assert.rejects(pack("create",{label:"不應新增"}), /ARCHIVED/);
    await assert.rejects(manage("create",{name:"未授權",date:"2026-12-12"}), /FORBIDDEN/);
    await db.exec("reset role");
    assert.equal((await db.query("select count(*)::int n from popup_pick_items where event_id=1")).rows[0].n,2);
    assert.equal((await db.query("select count(*)::int n from popup_pack_boxes where event_id=1")).rows[0].n,1);
  } finally {
    await db.close();
  }
});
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

test("活動盤點掃碼累加、隔離場次、明確確認零件並保留原出入庫台帳", async () => {
  const db = await database();
  const asOf = "2025-02-10T10:00:00+08:00";
  const move = (action, data) => command(db, "event", action, data);
  const snapshot = async (eventId = 1) =>
    (await db.query("select activity_snapshot($1::integer) v", [eventId])).rows[0].v;
  const count = async (action, data, key = crypto.randomUUID()) =>
    (await db.query("select activity_count_write($1,$2,$3::jsonb) v",
      [key, action, JSON.stringify({ eventId: 1, ...data })])).rows[0].v;
  try {
    const { activity: other } = await move("create", { name: "另一場", date: "2025-02-10" });
    await command(db, "inventory", "start", {
      title: "台灣盤點", source: "測試", sheet: "倉庫", asOf, mapping: {},
      items: [{ id: "003", name: "商品主檔帽", color: "BLACK", size: "F", barcode: "TAG3", expected: 4 }],
    });
    await move("import", {
      asOf, location: "site",
      items: [
        { id: "001", name: "外套", size: "M", barcode: "TAG1", japan: 2, planned: 1 },
        { id: "002", name: "褲子", taiwan: 1, planned: 0 },
      ],
    });
    await move("move", { sku: "001", kind: "return", source: "jp", location: "site", qty: 1, at: asOf });
    const baseline = await snapshot();
    const otherBefore = await snapshot(other);
    const warehouse = async () => (await db.query("select warehouse_snapshot() v")).rows[0].v;
    const initialStock = await warehouse();
    const key = crypto.randomUUID();
    const { count: id } = await count("count_start", {}, key);
    assert.equal((await count("count_start", {}, key)).count, id);
    await assert.rejects(count("count_start", {}), /COUNT_ACTIVE/);
    await assert.rejects(count("count_scan", { eventId: other, count: id, code: "TAG1" }), /COUNT_CLOSED/);
    await assert.rejects(count("count_scan", { count: id, code: "TAG3" }), /COUNT_UNKNOWN/);
    await assert.rejects(count("count_scan", { count: id, code: "不存在", outside: true }), /COUNT_UNKNOWN/);
    let rows = (await snapshot()).stock_count.rows;
    assert.deepEqual(rows.map((r) => [r.sku, r.expected, r.actual]), [["001",1,null],["002",1,null]]);
    const scanKey = crypto.randomUUID();
    await count("count_scan", { count: id, code: "TAG1", sku: "001" }, scanKey);
    await count("count_scan", { count: id, code: "TAG1", sku: "001" }, scanKey);
    await count("count_scan", { count: id, code: "001", sku: "001" });
    await count("count_scan", { count: id, code: "TAG3", outside: true });
    rows = (await snapshot()).stock_count.rows;
    assert.deepEqual(rows.map((r) => [r.sku, r.expected, r.actual]), [["001",1,2],["002",1,null],["003",null,1]]);
    await assert.rejects(count("count_set", { count: id, sku: "001", qty: 1, version: 0 }), /STALE/);
    await count("count_set", { count: id, sku: "001", qty: 1, version: rows[0].version });
    await assert.rejects(move("archive", { version: baseline.revision, note: "數量已核對", resolutions: { "001": "已核對", "002": "已核對" } }), /COUNT_ACTIVE/);
    const rev = (await snapshot()).stock_count.revision;
    await assert.rejects(count("count_finish", { count: id, version: rev }), /INCOMPLETE/);
    await count("count_finish", { count: id, version: rev, confirmZero: true });
    const { stock_count: finished, ...kept } = await snapshot();
    assert.deepEqual(kept, baseline);
    assert.deepEqual(await snapshot(other), otherBefore);
    assert.deepEqual(await warehouse(), initialStock);
    assert.equal(finished.status, "completed");
    assert.deepEqual(finished.rows.map((r) => r.actual), [1,0,1]);
    await assert.rejects(count("count_scan", { count: id, code: "TAG1" }), /COUNT_CLOSED/);
    const next = await count("count_start", {});
    assert.notEqual(next.count, id);
    await count("count_cancel", { count: next.count, version: 0 });
    assert.deepEqual((await snapshot()).stock_count, finished);
    await db.exec("reset role; update members set role='viewer'; set role authenticated");
    await assert.rejects(count("count_start", {}), /FORBIDDEN/);
    await assert.rejects(db.exec("update popup_count_items set actual=88"), /permission denied/);
  } finally {
    await db.close();
  }
});
