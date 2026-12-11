import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { readFile, readdir } from "node:fs/promises";
export const userId = "00000000-0000-4000-8000-000000000001";
export async function database(beforeMigration) {
  const db = new PGlite({ extensions: { pgcrypto } });
  await db.waitReady;
  await db.exec(
    "create role anon; create role authenticated; create schema auth; create table auth.users(id uuid primary key,email text);" +
      "create function auth.uid() returns uuid stable language sql as $$ select nullif(current_setting('test.uid',true),'')::uuid $$;" +
      "create function auth.jwt() returns jsonb stable language sql as $$ select jsonb_build_object('email',current_setting('test.email',true)) $$;" +
      "grant usage on schema auth to authenticated, anon;",
  );
  await db.exec(
    await readFile(new URL("../supabase/schema.sql", import.meta.url), "utf8"),
  );
  if (beforeMigration) await beforeMigration(db);
  const dir = new URL("../supabase/migrations/", import.meta.url);
  for (const name of (await readdir(dir))
    .filter((n) => n.endsWith(".sql"))
    .sort())
    await db.exec(await readFile(new URL(name, dir), "utf8"));
  await db.query("insert into auth.users values($1,'test@example.invalid')", [
    userId,
  ]);
  await db.exec(
    "insert into public.members(name,email,role) values('盤點測試','test@example.invalid','admin')",
  );
  await db.query(
    "select set_config('test.uid',$1,false),set_config('test.email','test@example.invalid',false)",
    [userId],
  );
  await db.exec("set role authenticated");
  return db;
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
