import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { readFile, readdir } from "node:fs/promises";
export const userId = "00000000-0000-4000-8000-000000000001";
export async function database(
  beforeMigration,
  { dataDir, email = "test@example.invalid", through } = {},
) {
  const db = new PGlite({ dataDir, extensions: { pgcrypto } });
  await db.waitReady;
  try {
    const catalog = await db.query(
      "select to_regclass('local_inventory.migrations') as table_name",
    );
    if (!catalog.rows[0].table_name) {
      const baseline = await readFile(
        new URL("../supabase/schema.sql", import.meta.url),
        "utf8",
      );
      await db.transaction(async (tx) => {
        await tx.exec(
          "create role anon; create role authenticated; create schema auth; create table auth.users(id uuid primary key,email text);" +
            "create function auth.uid() returns uuid stable language sql as $$ select nullif(current_setting('test.uid',true),'')::uuid $$;" +
            "create function auth.jwt() returns jsonb stable language sql as $$ select jsonb_build_object('email',current_setting('test.email',true)) $$;" +
            "grant usage on schema auth to authenticated, anon; create schema local_inventory; create table local_inventory.migrations(name text primary key);",
        );
        await tx.exec(baseline);
        if (beforeMigration) await beforeMigration(tx);
        await tx.query("insert into auth.users values($1,$2)", [userId, email]);
        await tx.query(
          "insert into public.members(name,email,role) values($1,$2,'admin')",
          [dataDir ? "本機盤點" : "盤點測試", email],
        );
      });
    }
    const dir = new URL("../supabase/migrations/", import.meta.url);
    const applied = new Set(
      (await db.query("select name from local_inventory.migrations")).rows.map(
        (row) => row.name,
      ),
    );
    for (const name of (await readdir(dir))
      .filter((n) => n.endsWith(".sql") && (!through || n <= through))
      .sort()) {
      if (applied.has(name)) continue;
      const script = await readFile(new URL(name, dir), "utf8");
      // The app migrations use top-level BEGIN / COMMIT. Put their receipt into the same transaction.
      const body = script
        .replace(/^((?:\s*--[^\n]*\n)*\s*)begin\s*;/i, "$1")
        .replace(/\bcommit\s*;\s*$/i, "");
      await db.transaction(async (tx) => {
        await tx.exec(body);
        await tx.query(
          "insert into local_inventory.migrations(name) values($1)",
          [name],
        );
      });
    }
    await db.query(
      "select set_config('test.uid',$1,false),set_config('test.email',$2,false)",
      [userId, email],
    );
    await db.exec("set role authenticated");
    return db;
  } catch (error) {
    await db.close();
    throw error;
  }
}
export async function command(
  db,
  domain,
  action,
  data,
  key = crypto.randomUUID(),
) {
  const fn = domain === "event" ? "activity_write" : "warehouse_write";
  const res = await db.query(
    "select public." + fn + "($1,$2,$3::jsonb) as value",
    [key, action, JSON.stringify(data)],
  );
  return res.rows[0].value;
}
