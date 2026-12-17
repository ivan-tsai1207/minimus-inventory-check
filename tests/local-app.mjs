// Isolated loopback fixture for browser acceptance tests. Production never imports this module.
import http from "node:http";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createHmac, randomBytes } from "node:crypto";
import { mkdtemp, cp, symlink, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { database, command, userId } from "./database.mjs";

export async function localApp({
  port = 0,
  apiPort = 0,
  verbose = false,
  dataDir,
  credentials,
  initialize,
} = {}) {
  const email = credentials?.email || "test@example.invalid",
    password = credentials?.password || randomBytes(8).toString("hex");
  let db;
  const user = {
    id: userId,
    email,
    aud: "authenticated",
    role: "authenticated",
    app_metadata: { provider: "email", providers: ["email"] },
    user_metadata: {},
    identities: [],
    created_at: "2025-01-01T00:00:00Z",
    updated_at: "2025-01-01T00:00:00Z",
    email_confirmed_at: "2025-01-01T00:00:00Z",
  };
  const b64 = (v) => Buffer.from(JSON.stringify(v)).toString("base64url");
  const secret = randomBytes(32),
    sessions = new Map(),
    refreshTokens = new Set();
  const api = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1"),
      path = url.pathname;
    const cors = {
      "Access-Control-Allow-Origin":
        req.headers.origin === "http://localhost:" + port
          ? req.headers.origin
          : "http://127.0.0.1:" + port,
      Vary: "Origin",
      "Access-Control-Allow-Headers":
        req.headers["access-control-request-headers"] ||
        "authorization, apikey, content-type, x-client-info, x-supabase-api-version",
      "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
      "Cache-Control": "no-store",
    };
    function answer(value, status = 200) {
      res.writeHead(status, { ...cors, "Content-Type": "application/json" });
      res.end(JSON.stringify(value));
    }
    if (req.method === "OPTIONS") {
      res.writeHead(204, cors);
      return res.end();
    }
    let body = {};
    try {
      if (req.method === "POST") {
        let raw = "";
        for await (const chunk of req) raw += chunk;
        if (raw) body = JSON.parse(raw);
      }
      if (path === "/auth/v1/token") {
        const refreshing =
          url.searchParams.get("grant_type") === "refresh_token";
        if (
          refreshing
            ? !refreshTokens.delete(body.refresh_token)
            : body.email !== email || body.password !== password
        )
          return answer({ error: "invalid_credentials" }, 400);
        const exp = Math.floor(Date.now() / 1000) + 7200,
          refreshToken = randomBytes(24).toString("hex");
        const payload =
          b64({ alg: "HS256", typ: "JWT" }) +
          "." +
          b64({
            sub: userId,
            email,
            role: "authenticated",
            aud: "authenticated",
            exp,
            jti: crypto.randomUUID(),
          });
        const token =
          payload +
          "." +
          createHmac("sha256", secret).update(payload).digest("base64url");
        refreshTokens.add(refreshToken);
        sessions.set(token, { exp, refreshToken });
        return answer({
          access_token: token,
          token_type: "bearer",
          expires_in: 7200,
          expires_at: exp,
          refresh_token: refreshToken,
          user,
        });
      }
      const access = req.headers.authorization?.replace(/^Bearer /, ""),
        session = sessions.get(access);
      if (!session || session.exp * 1000 <= Date.now())
        return answer({ message: "Sign in to the local test fixture" }, 401);
      if (path === "/auth/v1/user") return answer(user);
      if (path === "/auth/v1/logout") {
        sessions.delete(access);
        refreshTokens.delete(session.refreshToken);
        return answer({});
      }
      const result = async (sql, args = []) => (await db.query(sql, args)).rows;
      if (path === "/rest/v1/members") {
        const m = await result(
          "select id,email,role,status from members where email=$1",
          [email],
        );
        return answer(
          req.headers.accept?.includes("vnd.pgrst.object") ? m[0] : m,
        );
      }
      if (path === "/rest/v1/rpc/warehouse_snapshot")
        return answer(
          (
            await result("select warehouse_snapshot($1) v", [body.p_id || null])
          )[0].v,
        );
      if (path === "/rest/v1/rpc/warehouse_box_snapshot")
        return answer((await result("select warehouse_box_snapshot($1) v", [body.p_box || null]))[0].v);
      if (path === "/rest/v1/rpc/box_item_count_history")
        return answer(await result("select * from box_item_count_history($1,$2,$3,$4,$5)", [
          body.p_box, body.p_event, body.p_draft, body.p_sku, body.p_before,
        ]));
      if (path === "/rest/v1/rpc/box_cancel_scan")
        return answer((await result("select box_cancel_scan($1,$2::jsonb,$3) v", [
          body.p_request, JSON.stringify(body.p_data), body.p_event,
        ]))[0].v);
      if (path === "/rest/v1/rpc/warehouse_box_write")
        return answer((await result("select warehouse_box_write($1,$2,$3::jsonb) v", [
          body.p_request, body.p_action, JSON.stringify(body.p_data),
        ]))[0].v);
      if (path === "/rest/v1/rpc/warehouse_add_product")
        return answer((await result("select warehouse_add_product($1,$2::jsonb) v", [
          body.p_request, JSON.stringify(body.p_data),
        ]))[0].v);
      if (path === "/rest/v1/product_codes" || path === "/rest/v1/popup_pick_codes") {
        const code = url.searchParams.get("code")?.slice(3);
        const found = path.endsWith("/product_codes")
          ? await result("select product_id sku from product_codes where code=$1", [code])
          : await result("select sku from popup_pick_codes where code=$1 and event_id=$2",
            [code, url.searchParams.get("event_id")?.slice(3)]);
        return answer(found);
      }
      if (path === "/rest/v1/rpc/activity_packing_snapshot")
        return answer((await result("select activity_packing_snapshot($1,$2) v", [
          body.p_event, body.p_box || null,
        ]))[0].v);
      if (path === "/rest/v1/rpc/activity_supply_product")
        return answer((await result("select activity_supply_product($1,$2) v", [
          body.p_event, body.p_code,
        ]))[0].v);
      if (path === "/rest/v1/rpc/sales_snapshot")
        return answer((await result("select sales_snapshot($1,$2) v", [
          body.p_order || null, body.p_query || "",
        ]))[0].v);
      if (path === "/rest/v1/rpc/activity_box_supply" || path === "/rest/v1/rpc/sales_write") {
        const fn = path === "/rest/v1/rpc/sales_write" ? "sales_write" : "activity_box_supply";
        return answer((await result("select " + fn + "($1,$2,$3::jsonb) v", [
          body.p_request, body.p_action, JSON.stringify(body.p_data),
        ]))[0].v);
      }
      if (path === "/rest/v1/rpc/activity_packing_write")
        return answer((await result("select activity_packing_write($1,$2,$3::jsonb) v", [
          body.p_request, body.p_action, JSON.stringify(body.p_data),
        ]))[0].v);
      if (path === "/rest/v1/rpc/activity_pickup_targets")
        return answer((await result("select activity_pickup_targets($1) v", [body.p_sku]))[0].v);
      if (path === "/rest/v1/rpc/activity_pickup_from_warehouse")
        return answer((await result("select activity_pickup_from_warehouse($1,$2::jsonb) v", [
          body.p_request, JSON.stringify(body.p_data),
        ]))[0].v);
      if (path === "/rest/v1/rpc/warehouse_box_manage" || path === "/rest/v1/rpc/activity_box_manage") {
        const fn = path.endsWith("warehouse_box_manage") ? "warehouse_box_manage" : "activity_box_manage";
        return answer((await result("select " + fn + "($1,$2,$3::jsonb) v", [
          body.p_request, body.p_action, JSON.stringify(body.p_data),
        ]))[0].v);
      }
      if (path === "/rest/v1/rpc/read_product_photo")
        return answer(
          (
            await result("select read_product_photo($1,$2,$3) v", [
              body.p_sku,
              body.p_version,
              body.p_metadata_only ?? false,
            ])
          )[0].v,
        );
      if (path === "/rest/v1/rpc/activity_snapshot")
        return answer(
          (
            await result("select activity_snapshot($1::integer) v", [
              body.p_event ?? 1,
            ])
          )[0].v,
        );
      if (path === "/rest/v1/rpc/activity_list")
        return answer((await result("select activity_list() v"))[0].v);
      if (path === "/rest/v1/rpc/restore_inventory_row" || path === "/rest/v1/rpc/restore_event_count_row") {
        const fn = path.endsWith("restore_inventory_row") ? "restore_inventory_row" : "restore_event_count_row";
        return answer((await result("select " + fn + "($1,$2::jsonb) v", [
          body.p_request, JSON.stringify(body.p_data),
        ]))[0].v);
      }
      if (path === "/rest/v1/rpc/activity_count_write")
        return answer((await result("select activity_count_write($1,$2,$3::jsonb) v", [
          body.p_request, body.p_action, JSON.stringify(body.p_data),
        ]))[0].v);
      if (
        [
          "/rest/v1/rpc/warehouse_write",
          "/rest/v1/rpc/activity_write",
        ].includes(path)
      )
        return answer(
          await command(
            db,
            path.endsWith("activity_write") ? "event" : "inventory",
            body.p_action,
            body.p_data,
            body.p_request,
          ),
        );
      if (path === "/rest/v1/operation_receipts") {
        const r = await result(
          "select result,command from operation_receipts where request_id=$1",
          [url.searchParams.get("request_id")?.slice(3)],
        );
        return answer(
          req.headers.accept?.includes("vnd.pgrst.object") ? r[0] || null : r,
        );
      }
      if (path === "/rest/v1/audit_log")
        return answer(
          await result(
            "select id,action,from_value,to_value,operator,created_at from audit_log where row_id=$1 order by created_at desc,id limit $2 offset $3",
            [
              url.searchParams.get("row_id")?.slice(3),
              Number(url.searchParams.get("limit") || 25),
              Number(url.searchParams.get("offset") || 0),
            ],
          ),
        );
      if (path === "/rest/v1/inventory_sessions")
        return answer(
          await result(
            "select s.*,jsonb_build_array(jsonb_build_object('count',(select count(*) from inventory_rows r where r.session_id=s.id))) inventory_rows from inventory_sessions s where (status='active')=$1 order by created_at desc,id limit $2 offset $3",
            [url.searchParams.get("status") === "eq.active", Number(url.searchParams.get("limit") || 41), Number(url.searchParams.get("offset") || 0)],
          ),
        );
      return answer(
        { message: "Unimplemented local fixture route: " + path },
        404,
      );
    } catch (e) {
      return answer(
        {
          code: e.code || "ERROR",
          message: e.message,
          details: null,
          hint: null,
        },
        400,
      );
    }
  });
  // A durable directory owns one persisted API port. Bind it before opening its single-process DB.
  await new Promise((resolve, reject) => {
    api.once("error", reject);
    api.listen(apiPort, "127.0.0.1", () => {
      api.off("error", reject);
      resolve();
    });
  });
  try {
    db = await database(undefined, { dataDir, email });
    if (initialize) await initialize(db);
  } catch (error) {
    if (db) await db.close();
    await new Promise((resolve) => api.close(resolve));
    throw error;
  }
  if (!port) {
    const reserve = http.createServer();
    await new Promise((resolve) => reserve.listen(0, "127.0.0.1", resolve));
    port = reserve.address().port;
    await new Promise((r) => reserve.close(r));
  }
  const base = "http://127.0.0.1:" + port,
    backend = "http://127.0.0.1:" + api.address().port;
  // Next writes route types and tsconfig during dev. Give each run its own checkout of source files.
  const root = await mkdtemp(join(tmpdir(), "minimus-browser-"));
  for (const file of [
    "app",
    "lib",
    "middleware.ts",
    "next.config.ts",
    "package.json",
    "tsconfig.json",
    "next-env.d.ts",
    "postcss.config.mjs",
    "tailwind.config.ts",
  ])
    await cp(file, join(root, file), { recursive: true });
  await symlink(resolve("node_modules"), join(root, "node_modules"), "dir");
  const proc = spawn(
    process.execPath,
    [
      "node_modules/next/dist/bin/next",
      "dev",
      "-H",
      "127.0.0.1",
      "-p",
      String(port),
    ],
    {
      cwd: root,
      env: {
        ...process.env,
        NEXT_PUBLIC_SUPABASE_URL: backend,
        NEXT_PUBLIC_SUPABASE_ANON_KEY: "local-fixture",
        SUPABASE_SERVICE_ROLE_KEY: "local-fixture",
        NEXT_TELEMETRY_DISABLED: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let log = "";
  for (const stream of [proc.stdout, proc.stderr])
    stream.on("data", (v) => {
      log = (log + v).slice(-5000);
      if (verbose) process.stdout.write(v);
    });
  let closed = false;
  async function close() {
    if (closed) return;
    closed = true;
    if (proc.exitCode === null && proc.signalCode === null) {
      const done = once(proc, "exit");
      proc.kill("SIGTERM");
      await done;
    }
    api.closeAllConnections();
    await new Promise((r) => api.close(r));
    await db.close();
    await rm(root, { recursive: true, force: true });
  }
  try {
    for (let i = 0; i < 120; i++) {
      if (proc.exitCode !== null) throw Error(log);
      try {
        if (log.includes("Ready in") && (await fetch(base + "/login")).ok)
          return { base, email, password, close, db, logs: () => log };
      } catch {}
      await new Promise((r) => setTimeout(r, 250));
    }
    throw Error("Local app did not start. " + log);
  } catch (e) {
    await close();
    throw e;
  }
}
