import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { database, command } from "./database.mjs";

// Single black pixels. The test data contains no product images.
function asset(mime, base64) {
  return {
    version: createHash("sha256").update(Buffer.from(base64, "base64")).digest("hex"),
    mime,
    base64,
  };
}
const webp = asset("image/webp", "UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAUAmJaQAA3AA/v02aAA=");
const jpeg = asset("image/jpeg", "/9j/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAj/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAAAP/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AJUAB//Z");

test("私有縮圖可冪等分批匯入，僅授權目前的商品對應，且歷史盤點保持原貌", async () => {
  const db = await database();
  try {
    const batch = async (assets, links) => (await db.query(
      "select minimus_private.import_product_photos($1::jsonb,$2::jsonb) as result",
      [JSON.stringify(assets), JSON.stringify(links)],
    )).rows[0].result;
    const link = (sku, photo = webp, previous = null) => ({ sku, version: photo.version, previous });
    const read = async (sku, photo, metadataOnly = false) => (await db.query(
      "select public.read_product_photo($1,$2,$3) as result",
      [sku, photo.version, metadataOnly],
    )).rows[0].result;
    const snapshot = async (id) => (await db.query(
      "select warehouse_snapshot($1) as result", [id],
    )).rows[0].result;
    const start = () => command(db, "inventory", "start", {
      title: "照片測試", source: "測試資料", sheet: "倉庫", asOf: "2026-01-10", mapping: {},
      items: ["001", "002", "003"].map((id) => ({ id, name: "測試商品", expected: 1 })),
    });
    const { session: closed } = await start();
    for (const row of (await snapshot(closed)).rows) {
      await command(db, "inventory", "scan", { session: closed, row: row.id, code: row.product_id });
    }
    await command(db, "inventory", "finish", { session: closed, version: 3 });
    const history = await snapshot(closed);
    const { session: active } = await start();
    const before = await snapshot(active);
    await assert.rejects(batch([], []), { code: "42501" });

    await db.exec("reset role");
    assert.deepEqual(await batch([webp], []), { assets_inserted: 1, products_updated: 0 });
    assert.deepEqual(await batch([webp], []), { assets_inserted: 0, products_updated: 0 });
    assert.equal(await read("001", webp), null);
    const links = [link("001"), link("002")];
    assert.deepEqual(await batch([], links), { assets_inserted: 0, products_updated: 2 });
    assert.deepEqual(await batch([], links), { assets_inserted: 0, products_updated: 0 });

    await assert.rejects(batch([jpeg], [link("001", jpeg, webp.version), link("004", jpeg)]), /UNKNOWN_PHOTO_SKU/);
    assert.deepEqual((await db.query("select version from minimus_private.product_photo_assets")).rows, [{ version: webp.version }]);
    await assert.rejects(batch([jpeg], [link("001", jpeg)]), /PHOTO_CONFLICT/);
    await assert.rejects(batch([], [link("001"), link("001")]), /DUPLICATE_PHOTO_SKU/);
    await assert.rejects(batch([{ ...webp, version: jpeg.version }], []), { code: "23514" });
    await assert.rejects(batch([{ ...webp, mime: jpeg.mime }], []), { code: "23514" });
    await assert.rejects(batch([asset("image/webp", Buffer.alloc(204801).toString("base64"))], []), { code: "23514" });
    await assert.rejects(batch([], [link("003", jpeg)]), { code: "23503" });
    assert.deepEqual(await batch([jpeg], [link("001", jpeg, webp.version)]), { assets_inserted: 1, products_updated: 1 });

    await db.exec("update public.members set role='viewer'; set role authenticated");
    assert.equal(await read("001", webp), null);
    assert.equal(await read("003", webp), null);
    assert.deepEqual(await read("001", jpeg, true), { mime: "image/jpeg", content: null });
    assert.deepEqual(Buffer.from((await read("001", jpeg)).content, "base64"), Buffer.from(jpeg.base64, "base64"));
    assert.deepEqual(await read("002", webp), { mime: "image/webp", content: webp.base64 });
    await assert.rejects(db.query("select * from minimus_private.product_photo_assets"), { code: "42501" });
    await assert.rejects(db.query("delete from public.product_photos"), { code: "42501" });
    const current = await snapshot(active);
    assert.deepEqual(current.rows.map((row) => row.photo_version), [jpeg.version, webp.version, undefined]);
    current.rows.forEach((row) => { delete row.photo_version; });
    assert.deepEqual(current, before);
    assert.deepEqual(await snapshot(closed), history);

    await db.exec("reset role; update public.members set status='disabled'; set role authenticated");
    assert.deepEqual((await db.query("select product_id from public.product_photos")).rows, []);
    await assert.rejects(read("001", jpeg, true), { code: "42501" });
    await db.exec("set role anon");
    await assert.rejects(read("001", jpeg), { code: "42501" });
  } finally {
    await db.close();
  }
});
