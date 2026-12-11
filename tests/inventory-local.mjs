import net from "node:net";
import { randomBytes, randomUUID } from "node:crypto";
import {
  link,
  lstat,
  mkdir,
  readFile,
  realpath,
  unlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { command } from "./database.mjs";
import { localApp } from "./local-app.mjs";

const { values } = parseArgs({
  options: {
    "data-dir": { type: "string" },
    import: { type: "string" },
    port: { type: "string", default: "60213" },
  },
});
if (!values["data-dir"])
  throw new Error("請用 --data-dir 指定私有的本機資料目錄。");
const port = Number(values.port);
if (!Number.isInteger(port) || port < 1 || port > 65535)
  throw new Error("無效的本機連接埠。");
process.umask(0o077);
await mkdir(values["data-dir"], { recursive: true, mode: 0o700 });
const root = await realpath(values["data-dir"]);
if ((await lstat(root)).mode & 0o077)
  throw new Error("請指定僅目前使用者可讀寫的目錄（0700）。");
const file = join(root, "credentials.json"),
  dataDir = join(root, "database");

async function credentials() {
  try {
    const stat = await lstat(file);
    if (!stat.isFile() || stat.mode & 0o077)
      throw new Error("本機登入設定必須是僅目前使用者可讀寫的檔案（0600）。");
    const saved = JSON.parse(await readFile(file, "utf8"));
    if (
      !saved.email ||
      !saved.password ||
      !saved.importRequest ||
      !Number.isInteger(saved.apiPort) ||
      saved.apiPort < 1 ||
      saved.apiPort > 65535
    )
      throw new Error("本機登入設定不完整。");
    return saved;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const existing = await lstat(dataDir).catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (existing)
    throw new Error(
      "現有庫存資料庫缺少 credentials.json，請還原原本的本機設定。",
    );
  const reserve = net.createServer();
  await new Promise((resolve, reject) => {
    reserve.once("error", reject);
    reserve.listen(0, "127.0.0.1", resolve);
  });
  const apiPort = reserve.address().port;
  await new Promise((resolve) => reserve.close(resolve));
  const settings = {
    email: "warehouse@minimus.local",
    password: randomBytes(16).toString("hex"),
    apiPort,
    importRequest: randomUUID(),
  };
  const temporary = file + "." + randomUUID();
  await writeFile(temporary, JSON.stringify(settings, null, 2) + "\n", {
    mode: 0o600,
    flag: "wx",
  });
  try {
    await link(temporary, file);
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  } finally {
    await unlink(temporary);
  }
  return credentials();
}

const account = await credentials();
const app = await localApp({
  port,
  apiPort: account.apiPort,
  dataDir,
  credentials: account,
  initialize: async (db) => {
    const existing = await db.query(
      "select id from inventory_sessions limit 1",
    );
    if (existing.rows.length) {
      console.log("已載入原有盤點資料。");
      return;
    }
    if (!values.import)
      throw new Error("首次啟動請用 --import 指定盤點清單 JSON。");
    const input = JSON.parse(await readFile(values.import, "utf8"));
    await command(db, "inventory", "start", input, account.importRequest);
    console.log("已建立盤點清單，共 " + input.items.length + " 個品項。");
  },
});
console.log("本機庫存　" + app.base + "/inventory");
console.log("本機登入資料　" + file);
for (const signal of ["SIGINT", "SIGTERM"])
  process.once(signal, () => void app.close());
