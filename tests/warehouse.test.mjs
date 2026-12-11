import { test } from "node:test";
import assert from "node:assert/strict";
import { database, command } from "./database.mjs";
test("舊盤點遷移時保留已結束、進行中、已確認零、未盤及原始操作紀錄", async () => {
  let completed, active;
  const db = await database(async (old) => {
    completed = (
      await old.query(
        "insert into inventory_sessions(title,status,completed_at) values('舊盤點','completed',now()) returning id",
      )
    ).rows[0].id;
    active = (
      await old.query(
        "insert into inventory_sessions(title) values('原有進行中盤點') returning id",
      )
    ).rows[0].id;
    const row = (
      await old.query(
        "insert into inventory_rows(session_id,product_id,product_name,qty,status,note) values($1,'001','原品名',5,'done','原備註') returning id",
        [completed],
      )
    ).rows[0].id;
    await old.query(
      "insert into audit_log(row_id,action,to_value,operator) values($1,'掃碼','5','原操作人')",
      [row],
    );
    await old.query(
      "insert into inventory_rows(session_id,product_id,product_name,status) values($1,'AA','已盤為零','done'),($1,'BB','未掃商品','pending')",
      [active],
    );
    const zero = (
      await old.query(
        "insert into inventory_rows(session_id,product_id,product_name) values($1,'CC','手動清零') returning id",
        [active],
      )
    ).rows[0].id;
    await old.query(
      "insert into audit_log(row_id,action,from_value,to_value,operator) values($1,'手動編輯數量','1','0','原操作人')",
      [zero],
    );
  });
  try {
    const previous = (
      await db.query("select warehouse_snapshot($1) v", [completed])
    ).rows[0].v;
    assert.equal(previous.rows[0].qty, 5);
    assert.equal(previous.rows[0].product_name, "原品名");
    assert.equal(previous.rows[0].note, "原備註");
    assert.equal(previous.status, "completed");
    assert.equal(
      (await db.query("select operator from audit_log")).rows[0].operator,
      "原操作人",
    );
    const current = (await db.query("select warehouse_snapshot(null) v"))
      .rows[0].v;
    assert.equal(current.id, active);
    assert.deepEqual(
      current.rows.map((r) => [r.product_id, r.counted, r.qty]),
      [
        ["AA", true, 0],
        ["BB", false, 0],
        ["CC", true, 0],
      ],
    );
    await assert.rejects(
      command(db, "inventory", "scan", {
        session: completed,
        row: previous.rows[0].id,
        code: "001",
      }),
      /SESSION_CLOSED/,
    );
  } finally {
    await db.close();
  }
});
test("台灣倉庫快照、重試、權限及結束後的歷史", async () => {
  const db = await database();
  try {
    const send = (a, b, k) => command(db, "inventory", a, b, k);
    const start = {
      title: "測試盤點",
      source: "樣本.xlsx",
      sheet: "倉庫",
      asOf: "2026-12-12T01:00:00+08:00",
      mapping: { headerRow: 2 },
      items: [
        {
          id: "000001234567890123",
          name: "衣服",
          color: "BK",
          size: "M",
          expected: 2,
          barcode: "TAG-A",
        },
        { id: "002", name: "衣服", color: "BK", size: "", expected: null },
      ],
    };
    const { session } = await send("start", start);
    const snapshot = async () =>
      (await db.query("select warehouse_snapshot($1) x", [session])).rows[0].x;
    const first = (await snapshot()).rows[0],
      second = (await snapshot()).rows[1];
    const key = crypto.randomUUID();
    const scan = { session, row: first.id, code: "TAG-A" };
    await send("scan", scan, key);
    await send("scan", scan, key);
    await send("scan", scan);
    assert.equal((await snapshot()).rows[0].qty, 2);
    await assert.rejects(
      send("scan", { ...scan, code: "different" }, key),
      /REQUEST_CONFLICT/,
    );
    await assert.rejects(
      send("set", { session, row: first.id, qty: 7, version: 0 }),
      /STALE/,
    );
    await assert.rejects(
      send("set", { session, row: second.id, qty: -1, version: 0 }),
      /INVALID_QTY/,
    );
    await assert.rejects(send("finish", { session, version: 2 }), /INCOMPLETE/);
    assert.equal((await snapshot()).rows[1].expected_qty, null);
    await send("set", {
      session,
      row: second.id,
      qty: 0,
      version: 0,
      note: "確認無貨",
      color: "WH",
      size: "L",
    });
    assert.equal((await snapshot()).rows[1].counted, true);
    assert.equal((await snapshot()).rows[1].color, "BK");
    assert.equal((await snapshot()).rows[1].size, "L");
    await send("unknown", { session, sku: "NEW", code: "tag-new", qty: 1 });
    assert.equal(
      (
        await db.query(
          "select count(*)::int n from product_codes where code='tag-new'",
        )
      ).rows[0].n,
      0,
    );
    await assert.rejects(send("finish", { session, version: 4 }), /INCOMPLETE/);
    const extra = (await snapshot()).rows.find((r) => r.product_id === "NEW");
    await send("review", {
      session,
      row: extra.id,
      version: 0,
      qty: 1,
      name: "外套",
      size: "F",
    });
    assert.equal(
      (
        await db.query(
          "select product_id from product_codes where code='tag-new'",
        )
      ).rows[0].product_id,
      "NEW",
    );
    await send("finish", { session, version: 5 });
    await assert.rejects(send("scan", scan), /SESSION_CLOSED/);
    assert.equal((await snapshot()).status, "completed");
    const dup = {
      ...start,
      items: [start.items[0], { ...start.items[1], barcode: "TAG-A" }],
    };
    await assert.rejects(send("start", dup), /CODE_CONFLICT/);
    await assert.rejects(
      send("start", { ...start, items: [{ ...start.items[0], size: "XL" }] }),
      /PRODUCT_CONFLICT/,
    );
    assert.equal(
      (await db.query("select count(*)::int n from inventory_sessions")).rows[0]
        .n,
      1,
    );
    const archived = await snapshot();
    await send("start", {
      ...start,
      items: [{ ...start.items[0], barcode: "NEWER-TAG" }],
    });
    assert.deepEqual(await snapshot(), archived);
    await db.exec(
      "reset role; update members set role='viewer'; set role authenticated;",
    );
    await assert.rejects(send("start", start), /FORBIDDEN/);
    await assert.rejects(
      db.query("update inventory_rows set qty=9"),
      /permission denied/,
    );
    await db.exec(
      "reset role; update members set status='disabled'; set role authenticated;",
    );
    assert.equal(await snapshot(), null);
    await db.exec("reset role;set role anon");
    await assert.rejects(send("scan", scan), /permission denied/);
  } finally {
    await db.close();
  }
});
