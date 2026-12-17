import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium, webkit, devices } from "playwright-core";
import { localApp } from "./local-app.mjs";
import { command } from "./database.mjs";
const xlsx = createRequire(import.meta.url)("xlsx");
const photoSku = "000012345678901234";
// A portrait WebP, like a full-length photo of trousers.
const photoBase64 =
  "UklGRlIAAABXRUJQVlA4IEYAAACwBACdASowAMAAPm02mUmkIyKhIOgAgA2JaQAACB1V8vcae8m+nTp06dOnTo4AAP7p7PpvX/8W/Bv6FKTIpU3FAAAAAAAA";
const photoVersion = createHash("sha256")
  .update(Buffer.from(photoBase64, "base64"))
  .digest("hex");
const app = await localApp(),
  macChrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
async function checkThumbnail(button) {
  await button.scrollIntoViewIfNeeded();
  const bounds = await button.locator("img").evaluate(async (image) => {
    await image.decode();
    const box = image.getBoundingClientRect();
    const frame = image.closest("button").getBoundingClientRect();
    return {
      portrait: image.naturalHeight > image.naturalWidth,
      fit: getComputedStyle(image).objectFit,
      contained:
        box.width > 0 &&
        box.height > 0 &&
        box.left >= frame.left &&
        box.right <= frame.right &&
        box.top >= frame.top &&
        box.bottom <= frame.bottom,
    };
  });
  assert.deepEqual(bounds, { portrait: true, fit: "contain", contained: true });
}
let browser;
try {
  browser =
    process.env.TEST_ENGINE === "webkit"
      ? await webkit.launch({ headless: true })
      : await chromium.launch({
          headless: true,
          executablePath:
            process.env.CHROME_PATH ||
            (existsSync(macChrome) ? macChrome : undefined),
        });
  const ctx = await browser.newContext({
    ...devices["iPhone 13"],
    defaultBrowserType: undefined,
    acceptDownloads: true,
  });
  await ctx.addInitScript(() => {
    window.scanTones = 0;
    window.scanTonePeak = 0;
    class TestAudioContext {
      state = "suspended";
      currentTime = 0;
      destination = {};
      resume() {
        this.state = "running";
        return Promise.resolve();
      }
      createGain() {
        return {
          gain: {
            setValueAtTime() {},
            exponentialRampToValueAtTime(gain) {
              window.scanTonePeak = Math.max(window.scanTonePeak, gain);
            },
          },
          connect() {},
          disconnect() {},
        };
      }
      createOscillator() {
        return {
          frequency: {},
          connect(node) { return node; },
          disconnect() {},
          start() { window.scanTones++; },
          stop() { this.onended?.(); },
        };
      }
    }
    Object.defineProperty(window, "AudioContext", { value: TestAudioContext, configurable: true });
  });
  const page = await ctx.newPage(),
    jsErrors = [], browserDialogs = [];
  const tones = () => page.evaluate(() => window.scanTones);
  const waitForTones = (count) => page.waitForFunction((n) => window.scanTones === n, count);
  page.on("dialog", async (dialog) => {
    browserDialogs.push(dialog.message());
    await dialog.dismiss();
  });
  for (const [path, status] of [
    ["/api/session-rows?sessionId=fixture", 401],
    ["/api/sheet-products", 403],
    ["/api/workspace/inventory", 403],
    ["/api/workspace/event", 403],
  ]) {
    const response = await ctx.request.get(app.base + path, {
      maxRedirects: 0,
    });
    assert.equal(response.status(), status, path);
    assert.ok((await response.json()).error, path);
  }
  page.on("pageerror", (e) => jsErrors.push(e.message));
  page.setDefaultTimeout(18000);
  page.on("console", (m) => {
    if (m.text().startsWith("MINIMUS camera")) console.log(m.text());
  });
  // Render EAN-13 and Code 39 tags on a video stream for the actual bundled decoder.
  function installCamera() {
    const L = [
      "0001101",
      "0011001",
      "0010011",
      "0111101",
      "0100011",
      "0110001",
      "0101111",
      "0111011",
      "0110111",
      "0001011",
    ];
    const parity = [
      "LLLLLL",
      "LLGLGG",
      "LLGGLG",
      "LLGGGL",
      "LGLLGG",
      "LGGLLG",
      "LGGGLL",
      "LGLGLG",
      "LGLGGL",
      "LGGLGL",
    ];
    const invert = (s) => s.replace(/[01]/g, (c) => (c === "0" ? "1" : "0"));
    window.testTag = "";
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: async () => {
          if (window.testDenyCamera)
            throw new DOMException("Mock permission denied", "NotAllowedError");
          const canvas = document.createElement("canvas");
          canvas.width = 640;
          canvas.height = window.testLandscapeCamera ? 360 : 960;
          const g = canvas.getContext("2d");
          function draw() {
            g.fillStyle = "white";
            g.fillRect(0, 0, canvas.width, canvas.height);
            const n = window.testTag;
            if (!n) return;
            if (window.testCode39) {
              // Code 39 uses nine alternating bars/spaces per symbol; a set bit is wide.
              const digits = [
                0x034, 0x121, 0x061, 0x160, 0x031, 0x130, 0x070, 0x025, 0x124,
                0x064,
              ];
              const symbols = [
                0x094,
                ...[...n].map((d) => digits[Number(d)]),
                0x094,
              ];
              g.save();
              g.translate(canvas.width / 2, canvas.height / 2);
              g.rotate((-8 * Math.PI) / 180);
              g.fillStyle = "black";
              // At a 3:1 ratio each character plus its separator occupies 32 px.
              let x = -symbols.length * 16;
              for (const symbol of symbols) {
                for (let i = 0; i < 9; i++) {
                  const width = symbol & (1 << (8 - i)) ? 6 : 2;
                  if (i % 2 === 0) g.fillRect(x, -20, width, 40);
                  x += width;
                }
                x += 2;
              }
              g.restore();
              return;
            }
            let bits = "101";
            for (let i = 1; i <= 6; i++) {
              const left = L[Number(n[i])];
              bits +=
                parity[Number(n[0])][i - 1] === "L"
                  ? left
                  : invert([...left].reverse().join(""));
            }
            bits += "01010";
            for (let i = 7; i < 13; i++) bits += invert(L[Number(n[i])]);
            bits += "101";
            g.fillStyle = "black";
            const top = window.testTagOutsideView
              ? 175
              : canvas.height / 2 - 60;
            [...bits].forEach((b, i) => {
              if (b === "1") g.fillRect(128 + i * 4, top, 4, 120);
            });
          }
          draw();
          const timer = setInterval(draw, 70);
          const stream = canvas.captureStream(15),
            track = stream.getVideoTracks()[0];
          const stop = track.stop.bind(track);
          track.stop = () => {
            clearInterval(timer);
            stop();
          };
          return stream;
        },
      },
    });
  }
  await page.goto(app.base + "/login");
  const authEvents = [],
    inventoryRequests = [],
    photoRequests = [];
  page.on("request", (req) => {
    const u = new URL(req.url());
    if (u.pathname.startsWith("/auth/"))
      authEvents.push(req.method() + " " + u.pathname);
    if (u.pathname === "/api/product-photo")
      photoRequests.push([u.searchParams.get("sku"), u.searchParams.get("v")]);
    if (u.pathname === "/api/workspace/inventory")
      inventoryRequests.push(
        req.method() + (u.searchParams.has("receipt") ? ":receipt" : ""),
      );
  });
  await page.getByLabel("帳號 / Email").fill(app.email);
  await page.getByLabel("密碼", { exact: true }).fill(app.password);
  await page.getByRole("button", { name: "登入", exact: true }).click();
  try {
    await page.waitForURL("**/inventory");
  } catch (e) {
    console.error(
      "Login feedback",
      await page.locator("main").innerText(),
      await page
        .locator("form")
        .evaluate((f) =>
          [...f.elements].map((x) => [
            x.id || x.type,
            x.validity?.valid,
            x.value?.length,
          ]),
        ),
      authEvents,
      jsErrors,
    );
    throw e;
  }
  const csv =
    ",,,日本,台灣,,店舗：JPass,店舗：ZENLET\n商品ID,商品名,カラー,サイズ,在庫数,バーコード,棚卸在庫,棚卸在庫\n000012345678901234,測試外套,BK,M,2,5901234123457,0,2\n000012345678901235,測試襯衫,WH,L,,4006381333931,0,";
  await page.locator('input[type="file"]').setInputFiles({
    name: "warehouse.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(csv),
  });
  await page.getByLabel("台灣倉庫參考數量").selectOption("4");
  const startInventory = page.getByRole("button", { name: "確認清單並開始盤點", exact: true });
  assert.ok((await startInventory.boundingBox()).y < (await page.locator(".preview").boundingBox()).y);
  assert.equal(
    await page.getByLabel("商品 ID", { exact: true }).isVisible(),
    false,
  );
  assert.deepEqual(
    inventoryRequests,
    [],
    "initial server snapshot needs no duplicate GET",
  );
  // Simulate an older server returning only a receipt, followed by a failed readback.
  const receiptOnlyServer = async (route) => {
    const req = route.request();
    if (req.method() === "POST") {
      const legacyBody = req.postDataJSON();
      assert.equal(legacyBody.returnSnapshot, true);
      delete legacyBody.returnSnapshot;
      return route.continue({ postData: JSON.stringify(legacyBody) });
    }
    return route.fulfill({
      status: 503,
      json: { error: "無法取得已儲存資料" },
    });
  };
  await page.route("**/api/workspace/inventory", receiptOnlyServer);
  await page
    .getByRole("button", { name: "確認清單並開始盤點", exact: true })
    .click();
  await page.getByText(/有 1 筆操作等待核對/).waitFor();
  // A deployment can attach photos after the warehouse list has been imported.
  await app.db.transaction(async (tx) => {
    await tx.exec("reset role");
    await tx.query(
      "select minimus_private.import_product_photos($1::jsonb,$2::jsonb)",
      [
        JSON.stringify([
          { version: photoVersion, mime: "image/webp", base64: photoBase64 },
        ]),
        JSON.stringify([
          { sku: photoSku, version: photoVersion, previous: null },
        ]),
      ],
    );
    await tx.exec("set role authenticated");
  });
  await page.unroute("**/api/workspace/inventory", receiptOnlyServer);
  await page.getByRole("button", { name: "重新核對並繼續" }).click();
  await page.getByText("各地參考 · JPass 0 件 ／ ZENLET 2 件").waitFor();
  const inventoryActions = page.getByText("其他盤點操作", { exact: true });
  await inventoryActions.click();
  const topExport = page.getByRole("button", { name: "匯出 Excel", exact: true });
  assert.ok((await topExport.boundingBox()).y < (await page.locator(".stock-list").boundingBox()).y);
  await inventoryActions.click();
  assert.deepEqual(
    inventoryRequests,
    ["POST", "GET", "GET:receipt"],
    "retry reads the committed start without resending it",
  );
  const photoButton = page.getByRole("button", {
    name: "查看商品照片 · 測試外套 · " + photoSku,
  });
  const photoDialog = page.getByRole("dialog", { name: "測試外套" });
  assert.equal(
    await page.locator(".stock-row").last().locator("img").count(),
    0,
  );
  await checkThumbnail(photoButton);
  await photoButton.click();
  await photoDialog
    .getByRole("img", { name: "測試外套 正面照" })
    .evaluate((image) => image.decode());
  assert.ok(await photoDialog.getByText(photoSku, { exact: true }).isVisible());
  await photoDialog.getByRole("button", { name: "關閉照片" }).click();
  assert.equal(await page.getByRole("button", { name: "開始掃碼", exact: true }).count(),0);
  const firstRound = (await (await ctx.request.get(app.base + "/api/workspace/inventory")).json()).data;
  const firstCoat = firstRound.rows.find((row) => row.product_id === photoSku);
  for (let count = 0; count < 2; count++)
    await command(app.db, "inventory", "scan", { session: firstRound.id, row: firstCoat.id, code: "5901234123457" });
  await page.reload();
  await page.getByRole("button", { name: "修改數量或備註" }).last().click();
  await page.getByRole("button", { name: "確認為零" }).click();
  const beforeZero = inventoryRequests.length;
  await page.route(
    "**/api/workspace/inventory",
    async (route) => {
      const body = route.request().postDataJSON();
      assert.equal(body.action, "set");
      assert.equal(body.returnSnapshot, true);
      const committed = await route.fetch();
      assert.equal(committed.status(), 200);
      await route.fulfill({
        status: 503,
        json: { error: "暫時無法讀回儲存結果" },
      });
    },
    { times: 1 },
  );
  await page.getByRole("button", { name: "儲存 0 件" }).click();
  await page.getByText(/有 1 筆操作等待核對/).waitFor();
  await page.getByRole("button", { name: "重新核對並繼續" }).click();
  await page.getByText("最新實盤數量已儲存 0 件。", { exact: true }).waitFor();
  await page.getByRole("button", { name: "回到盤點" }).click();
  assert.deepEqual(
    inventoryRequests.slice(beforeZero),
    ["POST", "GET:receipt"],
    "a 503 after commit recovers the saved zero without resubmitting it",
  );
  const shirt = page.locator(".stock-row").filter({ hasText: "測試襯衫" });
  const coat = page.locator(".stock-row").filter({ hasText: "測試外套" });
  const originalCoat = await coat.locator(".quantities").innerText();
  const editRow = page.getByRole("region", { name: "修改盤點品項" });
  await shirt.getByRole("button", { name: "修改數量或備註" }).click();
  await editRow.getByRole("button", { name: "恢復未盤點", exact: true }).click();
  await editRow.getByRole("button", { name: "確認恢復未盤點", exact: true }).click();
  await shirt.getByText("未盤點", { exact: true }).waitFor();
  assert.equal(await coat.locator(".quantities").innerText(), originalCoat);
  await shirt.getByText("查看操作紀錄").click();
  await shirt.getByText("恢復未盤點", { exact: true }).waitFor();
  await shirt.getByRole("button", { name: "修改數量或備註" }).click();
  await editRow.getByRole("button", { name: "確認為零" }).click();
  await editRow.getByRole("button", { name: "儲存 0 件" }).click();
  await shirt.getByText("已盤點", { exact: true }).waitFor();
  await page.getByRole("link", { name: "盤點紀錄", exact: true }).click();
  const pendingHistory = page.getByRole("region", { name: "本輪盤點", exact: true });
  await pendingHistory.getByText("進行中", { exact: true }).waitFor();
  await pendingHistory.getByRole("link", { name: "查看本輪明細", exact: true }).click();
  await page.getByRole("heading", { name: "台灣倉庫盤點", exact: true }).waitFor();
  assert.equal(await page.getByText(/結束時間/).count(), 0);
  await page.getByRole("link", { name: "庫存盤點", exact: true }).click();
  await page.getByRole("button", { name: "完成盤點", exact: true }).click();
  await page.getByRole("button", { name: "確認完成", exact: true }).click();
  await page.getByText("盤點已完成，可在盤點紀錄查看。").waitFor();
  await page.getByRole("link", { name: "盤點紀錄", exact: true }).click();
  await page.getByRole("link", { name: "台灣倉庫盤點", exact: true }).click();
  const firstProduct = page.locator(".product-list li").first();
  assert.equal(
    await page.getByRole("button", { name: /查看商品照片/ }).count(),
    0,
  );
  assert.ok(photoRequests.length > 0);
  for (const request of photoRequests)
    assert.deepEqual(request, [photoSku, photoVersion]);
  await page.getByText("各地參考 · JPass 0 件 ／ ZENLET 未填").waitFor();
  await firstProduct.getByText("查看操作紀錄").click();
  await firstProduct.getByText("掃碼", { exact: true }).first().waitFor();
  assert.equal(
    await firstProduct.getByText("掃碼", { exact: true }).count(),
    2,
  );
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "匯出 Excel", exact: true }).click();
  const file = await downloadPromise,
    book = xlsx.read(await readFile(await file.path()), { type: "buffer" }),
    sheet = book.Sheets["盤點明細"];
  assert.equal(sheet.A2.v, "000012345678901234");
  assert.equal(sheet.A2.t, "s");
  assert.equal(sheet.F2.v, 2);
  assert.equal(sheet.F3.v, 0);
  assert.equal(sheet.G3, undefined);
  assert.equal(sheet.N2.v, "5901234123457");
  assert.equal(sheet.N2.t, "s");
  assert.equal(sheet.O1.v, "JPass 參考數量");
  assert.equal(sheet.P1.v, "ZENLET 參考數量");
  assert.deepEqual(
    [sheet.O2.v, sheet.P2.v, sheet.O3.v, sheet.P3],
    [0, 2, 0, undefined],
  );
  const summary = xlsx.utils.sheet_to_json(book.Sheets["盤點摘要"], {
    header: 1,
  });
  assert.ok(
    !summary
      .find(([field]) => field === "欄位對應")[1]
      .includes("locationQuantities"),
  );
  console.log(
    "PASS inventory: single box entry, save reconciliation, zero count, history and Excel.",
  );
  await page.getByRole("link", { name: "活動用貨", exact: true }).click();
  await page.getByRole("button", { name: "新增活動" }).click();
  await page.getByLabel("活動名稱").fill("春季市集");
  await page.getByLabel("活動日期").fill("2026-03-15");
  // Drop the acknowledgement after the DB commits, then reconcile the list receipt.
  await page.route(
    "**/api/workspace/events",
    async (route) => {
      assert.equal(route.request().method(), "POST");
      const response = await route.fetch();
      assert.equal(response.status(), 200);
      await route.abort();
    },
    { times: 1 },
  );
  await page.getByRole("button", { name: "建立活動" }).click();
  await page.getByRole("button", { name: "重新核對並繼續" }).click();
  const ongoing = page.getByRole("region", { name: "進行中", exact: true });
  await ongoing.getByRole("link", { name: /春季市集/ }).waitFor();
  assert.equal(
    await ongoing.getByRole("link", { name: /春季市集/ }).count(),
    1,
  );
  await ongoing.getByRole("link", { name: /本次活動/ }).click();
  await page.getByRole("heading", { name: "本次活動", exact: true }).waitFor();
  const list =
    "商品ID,商品名,カラー,サイズ,日本持参,台灣補取,帰還,バーコード\n000012345678901234,測試外套,BK,M,19,1,2,5901234123457\n000012345678901235,測試襯衫,WH,L,0,0,0,4006381333931";
  await page.locator('input[type="file"]').setInputFiles({
    name: "popup.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(list),
  });
  await page.getByLabel("已收到的日本來貨").selectOption("4");
  await page.getByLabel("已實際取用的台灣貨").selectOption("5");
  await page.getByLabel("預計歸還日本", { exact: true }).selectOption("6");
  await page.getByLabel("這批日本來貨目前的位置").selectOption("site");
  await page.getByLabel("我已核對來貨位置、實際取用數及歸還欄位。").check();
  await page.getByRole("button", { name: "建立活動明細" }).click();
  await page.getByRole("button", { name: "查看品項" }).first().waitFor();
  await page.evaluate(installCamera);
  await page.evaluate(() => { window.testCode39 = true; });
  const eventCount = page.getByRole("region", { name: "活動掃碼盤點" });
  const cameraReady = "將一張吊牌的條碼橫放在畫面中央，掃到後移開。";
  await eventCount.getByRole("button", { name: "開始活動盤點" }).click();
  await eventCount.getByText(cameraReady, { exact: true }).waitFor();
  const recentEventCount = eventCount.locator(".recent");
  const eventToneStart = await tones();
  for (let qty = 1; qty <= 5; qty++) {
    await page.evaluate(() => { window.testTag = "5901234123457"; });
    await recentEventCount.getByText("實盤 " + qty + " 件", { exact: true }).waitFor();
    if (qty < 5) {
      await page.evaluate(() => { window.testTag = ""; });
      await eventCount.getByText(cameraReady, { exact: true }).waitFor();
    }
  }
  await waitForTones(eventToneStart + 5);
  assert.equal(await page.evaluate(() => window.scanTonePeak), 0.36);
  if (process.env.TEST_SCREEN_DIR)
    await eventCount.locator(".camera").screenshot({ path: join(process.env.TEST_SCREEN_DIR, "event-count.png") });
  await page.evaluate(() => { window.testTag = ""; });
  await eventCount.getByText(cameraReady, { exact: true }).waitFor();
  const eventWrites = /\/api\/workspace\/event\?eventId=1$/;
  let eventAckDropped = false;
  const dropEventAck = async (route) => {
    if (!eventAckDropped && route.request().method() === "POST") {
      eventAckDropped = true;
      assert.equal((await route.fetch()).status(), 200);
      return route.abort();
    }
    return route.continue();
  };
  await page.route(eventWrites, dropEventAck);
  await page.evaluate(() => { window.testTag = "5901234123457"; });
  await eventCount.locator(".camera").getByRole("button", { name: "重新核對並繼續" }).waitFor();
  assert.equal(await tones(), eventToneStart + 5);
  await page.unroute(eventWrites, dropEventAck);
  await page.reload();
  await eventCount.getByText(/已盤 1／2 個品項 · 實盤 6 件/).waitFor();
  const eventCoat = eventCount.locator(".event-count-items > li").filter({ hasText: "測試外套" });
  const eventShirt = eventCount.locator(".event-count-items > li").filter({ hasText: "測試襯衫" });
  await eventShirt.getByRole("button", { name: "修改實盤" }).click();
  await eventShirt.getByLabel("實盤件數").fill("4");
  await eventShirt.getByRole("button", { name: "儲存實盤件數" }).click();
  await eventShirt.getByText(/實盤 4/).waitFor();
  const restoreEventItem = async (row) => {
    await row.getByRole("button", { name: "修改實盤" }).click();
    await row.getByRole("button", { name: "恢復未盤點", exact: true }).click();
    await row.getByRole("button", { name: "確認恢復未盤點", exact: true }).click();
    await row.getByText(/實盤 未盤點/).waitFor();
  };
  await restoreEventItem(eventCoat);
  await eventShirt.getByText(/實盤 4/).waitFor();
  await eventCoat.getByText("查看恢復紀錄", { exact: true }).click();
  await eventCoat.getByText(/恢復未盤點 · 6 件/).waitFor();
  await page.evaluate(installCamera);
  await page.evaluate(() => { window.testCode39 = true; });
  await eventCount.getByRole("button", { name: "繼續掃碼" }).click();
  await eventCount.getByText(cameraReady, { exact: true }).waitFor();
  await page.evaluate(() => { window.testTag = "5901234123457"; });
  await recentEventCount.getByText("實盤 1 件", { exact: true }).waitFor();
  await eventCount.getByRole("button", { name: "收起鏡頭" }).click();
  await restoreEventItem(eventShirt);
  await eventCount.getByRole("button", { name: "完成活動盤點" }).click();
  const confirm = eventCount.getByRole("button", { name: "確認完成盤點" });
  assert.equal(await confirm.isEnabled(), false);
  await eventCount.getByLabel(/已檢查未盤到的 1 個品項/).check();
  await confirm.click();
  await eventCount.getByText(/上次完成.*已盤 2／2 個品項 · 實盤 1 件/).waitFor();
  await page.locator(".event-items li").filter({ hasText: "測試外套" }).getByRole("button", { name: "查看品項" }).click();
  await page.getByLabel("作業", { exact: true }).selectOption("return");
  await page.getByLabel("貨品來源").selectOption("jp");
  await page.getByLabel("本次件數").fill("2");
  await page.getByRole("button", { name: "確認實際寄還日本 2 件" }).click();
  await page.getByText(/預計歸還 2\s+實際歸還 2/).waitFor();
  if (process.env.TEST_SCREEN_DIR)
    await page.screenshot({
      path: join(process.env.TEST_SCREEN_DIR, "event.png"),
    });
  const exportEvent = page.waitForEvent("download");
  await page.getByRole("button", { name: "匯出活動及歸還 Excel" }).click();
  const eventSheets = xlsx.read(await readFile(await (await exportEvent).path()), {
    type: "buffer",
  }).Sheets;
  const ret = eventSheets["用貨及歸還"];
  assert.deepEqual(["E5", "F5", "G5", "F6"].map((c) => eventSheets["活動盤點"][c].v), [20, 1, -19, 0]);
  assert.deepEqual(
    ["E2", "F2", "H2", "J2", "K2"].map((c) => ret[c].v),
    [19, 1, 18, 2, 0],
  );
  await page.getByRole("button", { name: "活動設定", exact: true }).click();
  await page.getByRole("button", { name: "封存活動", exact: true }).click();
  await page
    .getByPlaceholder("處理結果或剩餘貨品位置")
    .fill("18 件在活動現場，已交接。");
  await page.getByLabel("已核對剩餘用貨，確認封存為唯讀紀錄").check();
  await page.getByRole("button", { name: "確認封存活動" }).click();
  await page.getByText("已封存", { exact: true }).waitFor();
  await page.getByRole("link", { name: "返回活動用貨" }).click();
  const archived = page.getByRole("region", { name: "已封存", exact: true });
  await archived.getByRole("link", { name: /本次活動/ }).waitFor();
  await ongoing.getByRole("link", { name: /春季市集/ }).click();
  await page.getByRole("heading", { name: "春季市集", exact: true }).waitFor();
  // The second ledger stays empty after importing, posting returns and archiving the first.
  assert.equal(await page.getByRole("button", { name: "查看品項" }).count(), 0);
  const freshEvent = await ctx.request.get(
    app.base + "/api/workspace/event?eventId=2",
  );
  const fresh = (await freshEvent.json()).data;
  assert.equal(fresh.id, 2);
  assert.equal(fresh.expected_japan, null);
  assert.deepEqual(fresh.items, []);
  for (const width of [375, 390, 768]) {
    await page.setViewportSize({ width, height: 800 });
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth + 1,
      ),
      "overflow at " + width,
    );
  }
  await command(app.db, "inventory", "start", {
    title: "箱碼試盤", source: "fixture", asOf: "2026-12-12T00:00:00Z", mapping: {},
    items: [
      { id: photoSku, name: "測試外套", color: "BK", size: "M", barcode: "5901234123457", expected: 2 },
      { id: "000012345678901235", name: "測試襯衫", color: "WH", size: "L", barcode: "4006381333931", expected: 1 },
    ],
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(app.base + "/inventory");
  await page.getByRole("heading", { name: "台灣庫存盤點", exact: true }).waitFor();
  const scanActions = page.locator(".summary-actions");
  await scanActions.getByRole("link", { name: "按箱盤點", exact: true }).waitFor();
  if (process.env.TEST_SCREEN_DIR) {
    await page.locator(".summary").screenshot({ path: join(process.env.TEST_SCREEN_DIR, "box-entry-phone.png") });
    await page.setViewportSize({ width: 1366, height: 900 });
    const scanBounds = await scanActions.getByRole("link", { name: "按箱盤點", exact: true }).boundingBox();
    assert.ok(scanBounds.height <= 60, "desktop scan button stays on one line");
    await page.locator(".summary").screenshot({ path: join(process.env.TEST_SCREEN_DIR, "box-entry-desktop.png") });
    await page.setViewportSize({ width: 390, height: 844 });
  }
  await page.getByRole("link", { name: "按箱盤點", exact: true }).click();
  async function addBox(name, denyCamera = false) {
    await page.getByRole("button", { name: "新增箱子", exact: true }).click();
    await page.getByLabel("外箱名稱").fill(name);
    await page.getByLabel("存放地點").selectOption("ZENLET");
    await page.getByRole("button", { name: "建立箱子" }).click();
    await page.getByRole("heading", { name, exact: true }).waitFor();
    await page.evaluate(installCamera);
    if (denyCamera) await page.evaluate(() => { window.testDenyCamera = true; });
    await page.getByRole("button", { name: "開始盤這箱", exact: true }).click();
    if (denyCamera) {
      await page.getByText(/無法使用鏡頭。請確認/).waitFor();
      assert.ok(await page.getByLabel("手動輸入商品 ID 或條碼").isVisible());
      await page.evaluate(() => { window.testDenyCamera = false; });
      await page.getByRole("button", { name: "重新啟動鏡頭" }).click();
    }
    await page.getByText(cameraReady, { exact: true }).waitFor();
  }
  async function scanBoxTag(code, name, qty) {
    await page.evaluate((tag) => { window.testTag = tag; }, code);
    const reading = page.locator(".recent").filter({ hasText: name });
    await reading.getByText("本箱已儲存 " + qty + " 件", { exact: true }).waitFor();
    await page.evaluate(() => { window.testTag = ""; });
    await page.getByText(cameraReady, { exact: true }).waitFor();
  }
  async function finishBox() {
    await page.getByRole("button", { name: "完成這箱", exact: true }).click();
    await page.getByRole("button", { name: "確認完成這箱", exact: true }).click();
    await page.getByRole("heading", { name: "箱內清單", exact: true }).waitFor();
  }
  await addBox("BOX-001", true);
  assert.deepEqual(await page.locator("video").evaluate((v) => ({
    sourceIsPortrait: v.videoHeight > v.videoWidth,
    viewIsWide: v.clientWidth >= v.clientHeight * 1.8,
    fit: getComputedStyle(v).objectFit,
  })), { sourceIsPortrait: true, viewIsWide: true, fit: "cover" });
  await page.evaluate(() => { window.testTagOutsideView = true; window.testTag = "5901234123457"; });
  await page.waitForTimeout(1100);
  assert.equal(await page.locator(".recent").count(),0);
  let releaseFirstScan;
  const waitForRelease = new Promise((resolve) => { releaseFirstScan = resolve; });
  let startedFirstScan;
  const waitForScan = new Promise((resolve) => { startedFirstScan = resolve; });
  const boxWrites = "**/api/workspace/boxes?boxId=*";
  const beforeFirstScan = await tones();
  const holdFirstScan = async (route) => {
    if (route.request().method() !== "POST" || route.request().postDataJSON()?.action !== "scan")
      return route.continue();
    startedFirstScan();
    await waitForRelease;
    return route.continue();
  };
  await page.route(boxWrites, holdFirstScan);
  await page.evaluate(() => { window.testTagOutsideView = false; });
  try {
    await Promise.race([waitForScan, page.waitForTimeout(6000).then(() => { throw Error("No warehouse scan request"); })]);
    assert.equal(await tones(), beforeFirstScan);
    await page.getByRole("link", { name: "返回箱子清單", exact: true }).click();
    await page.getByRole("link", { name: "儲存後返回清單…", exact: true }).waitFor();
  } finally {
    releaseFirstScan();
  }
  const draftBox = page.getByRole("link", { name: /BOX-001.*盤點中.*1 個品項 · 1 件/ });
  await draftBox.waitFor();
  await page.unroute(boxWrites, holdFirstScan);
  await draftBox.getByText(/^更新 /).waitFor();
  assert.equal(await draftBox.getByText(/^最後/).count(), 0);
  await page.getByRole("link", { name: "返回庫存盤點", exact: true }).click();
  const coatLocations = page.locator(".stock-row").filter({ hasText: "測試外套" })
    .getByRole("list", { name: "所在箱", exact: true });
  await coatLocations.getByRole("link", { name: "BOX-001 · 1 件（盤點中）" }).click();
  await page.getByRole("heading", { name: "BOX-001", exact: true }).waitFor();
  await page.evaluate(installCamera);
  await page.getByRole("button", { name: "繼續盤點", exact: true }).click();
  await page.getByText(cameraReady, { exact: true }).waitFor();
  await scanBoxTag("4006381333931", "測試襯衫", 1);
  const searchBox = page.getByRole("searchbox", { name: "搜尋箱內商品" });
  const boxItems = page.locator(".box-items > li");
  await searchBox.fill("WH");
  assert.equal(await boxItems.count(), 1);
  assert.ok((await boxItems.first().innerText()).includes("測試襯衫"));
  assert.ok(await page.getByText("2 個品項 · 2 件", { exact: true }).isVisible());
  await finishBox();
  await page.getByText("2 個品項 · 2 件", { exact: true }).waitFor();
  await page.getByRole("link", { name: "盤點紀錄", exact: true }).click();
  const boxHistory = page.getByRole("region", { name: "箱子紀錄", exact: true });
  await boxHistory.getByRole("link", { name: /BOX-001.*本輪已完成.*2 個品項 · 2 件/ }).click();
  await searchBox.fill(photoSku);
  assert.equal(await boxItems.count(), 1);
  assert.ok((await boxItems.first().innerText()).includes("測試外套"));
  await searchBox.fill("不存在");
  await page.getByText("箱內沒有符合的商品。", { exact: true }).waitFor();
  await searchBox.fill("");
  assert.equal(await boxItems.count(), 2);
  const beforeSearchTone = await tones();
  await page.getByRole("button", { name: "掃碼搜尋", exact: true }).click();
  const boxLookup = page.getByRole("region", { name: "條碼搜尋", exact: true });
  await boxLookup.getByText("對準商品條碼，搜尋結果會顯示在下方。").waitFor();
  await page.evaluate(() => { window.testTag = "5901234123457"; });
  await boxLookup.waitFor({ state: "hidden" });
  assert.equal(await searchBox.inputValue(), photoSku);
  assert.equal(await boxItems.count(), 1);
  assert.equal(await boxItems.first().getByText("1 件", { exact: true }).count(), 1);
  assert.equal(await tones(), beforeSearchTone);
  await page.evaluate(() => { window.testTag = ""; });
  await page.getByRole("button", { name: "清除搜尋", exact: true }).click();
  assert.equal(await searchBox.inputValue(), "");
  assert.equal(await boxItems.count(), 2);
  const mixedUrl = page.url();
  await page.getByRole("button", { name: "列印 QR 標籤" }).click();
  const printed = page.getByRole("region", { name: "QR 標籤預覽" });
  assert.ok((await printed.getByRole("button", { name: "列印", exact: true }).boundingBox()).y <
    (await page.locator(".box-items").boundingBox()).y);
  const qr = printed.getByRole("img", { name: "開啟箱內清單的 QR Code" });
  const qrSource = await qr.getAttribute("src");
  const printedBox = printed.locator("figcaption strong");
  assert.equal(await printedBox.innerText(), "BOX-001");
  assert.equal(await printed.locator("figure").innerText(), "BOX-001");
  const qrBounds = await qr.boundingBox();
  assert.ok(qrBounds.y + qrBounds.height <= (await printed.locator("figcaption").boundingBox()).y + 1, "box name is below the QR");
  const requireBox = createRequire(import.meta.url);
  const { PNG } = requireBox("pngjs");
  const { QRCodeReader, BinaryBitmap, HybridBinarizer, RGBLuminanceSource, DecodeHintType } = requireBox("@zxing/library");
  const rendered = PNG.sync.read(Buffer.from(qrSource.split(",")[1], "base64"));
  const luminance = Uint8ClampedArray.from({ length: rendered.width * rendered.height },
    (_, i) => rendered.data[4 * i]);
  const bitmap = new BinaryBitmap(new HybridBinarizer(new RGBLuminanceSource(luminance, rendered.width, rendered.height)));
  // The PNG is the generated square itself, before any camera perspective.
  assert.equal(new QRCodeReader().decode(bitmap, new Map([[DecodeHintType.PURE_BARCODE, true]])).getText(), mixedUrl);
  await page.evaluate(() => { window.print = () => { window.didPrintBox = true; }; });
  await printed.getByRole("button", { name: "列印", exact: true }).click();
  assert.equal(await page.evaluate(() => window.didPrintBox), true);
  await page.emulateMedia({ media: "print" });
  assert.equal(await printedBox.isVisible(), true);
  assert.equal(await page.getByRole("heading", { name: "箱內清單", exact: true }).isVisible(), false);
  if (process.env.TEST_SCREEN_DIR)
    await printed.screenshot({ path: join(process.env.TEST_SCREEN_DIR, "box-label.png") });
  await page.emulateMedia({ media: null });
  await page.getByRole("link", { name: "返回箱子清單" }).click();

  await addBox("BOX-002");
  const beforeUnknownTone = await tones();
  await page.evaluate(() => { window.testTag = "1234567890128"; });
  await page.getByText(/本輪清單找不到條碼 1234567890128/).waitFor();
  assert.equal(await tones(), beforeUnknownTone);
  await page.evaluate(() => { window.testTag = ""; });
  await page.getByRole("button", { name: "繼續掃碼", exact: true }).click();
  await page.getByText(cameraReady, { exact: true }).waitFor();
  await scanBoxTag("5901234123457", "測試外套", 1);
  await waitForTones(beforeUnknownTone + 1);
  assert.equal(await page.evaluate(() => window.scanTonePeak), 0.36);
  await scanBoxTag("5901234123457", "測試外套", 2);
  await page.getByRole("button", { name: /減 1 件 · 測試外套/ }).click();
  await page.getByText("1 個品項 · 1 件", { exact: true }).waitFor();
  await finishBox();
  await page.getByText("1 個品項 · 1 件", { exact: true }).waitFor();
  await page.getByRole("button", { name: "繼續盤點", exact: true }).click();
  await page.getByRole("heading", { name: "這箱的實盤清單", exact: true }).waitFor();
  await page.getByText("1 個品項 · 1 件", { exact: true }).waitFor();
  await page.getByText(cameraReady, { exact: true }).waitFor();
  const removeTag = page.getByText("移開吊牌，再掃下一件。", { exact: true });
  const beforeHoldingTag = await tones();
  await page.evaluate(() => { window.testTag = "5901234123457"; });
  await page.locator(".recent").getByText("本箱已儲存 2 件", { exact: true }).waitFor();
  await waitForTones(beforeHoldingTag + 1);
  await page.waitForTimeout(1500);
  assert.ok(await page.locator(".recent").getByText("本箱已儲存 2 件", { exact: true }).isVisible());
  assert.equal(await tones(), beforeHoldingTag + 1);
  await page.getByRole("button", { name: "收起鏡頭" }).click();
  await page.getByRole("button", { name: "掃吊牌", exact: true }).click();
  await removeTag.waitFor();
  await page.waitForTimeout(1500);
  assert.ok(await page.getByText("1 個品項 · 2 件", { exact: true }).isVisible());
  assert.equal(await page.getByRole("dialog").count(), 0);
  assert.deepEqual(browserDialogs, []);
  await page.evaluate(() => { window.testTag = ""; });
  await page.getByText(cameraReady, { exact: true }).waitFor();
  await scanBoxTag("5901234123457", "測試外套", 3);
  const history = boxItems.filter({ hasText: "測試外套" }).locator("details.box-item-history");
  await page.setViewportSize({ width: 320, height: 844 });
  await history.getByText("盤點時間紀錄", { exact: true }).press("Enter");
  await history.locator("time").nth(4).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.equal(await page.getByRole("button", { name: "收起鏡頭" }).count(), 0);
  const firstTwoTimes = await history.locator("time").evaluateAll((entries) => entries.slice(0, 2).map((entry) => entry.dateTime));
  assert.ok(Date.parse(firstTwoTimes[0]) > Date.parse(firstTwoTimes[1]));
  assert.match(await history.locator("time").first().textContent(), /\d{2}:\d{2}:\d{2}$/);
  let releaseUndo;
  const undoResponseGate = new Promise((resolve) => { releaseUndo = resolve; });
  const holdUndo = async (route) => {
    if (route.request().method() === "POST" && route.request().postDataJSON()?.action === "undo_scan")
      await undoResponseGate;
    await route.continue();
  };
  await page.route(boxWrites, holdUndo);
  try {
    await history.getByRole("button", { name: "取消這筆", exact: true }).nth(1).click();
    await history.getByRole("button", { name: "取消中…", exact: true }).waitFor();
  } finally {
    releaseUndo();
  }
  await page.getByText("1 個品項 · 2 件", { exact: true }).waitFor();
  await page.unroute(boxWrites, holdUndo);
  await history.locator("time").nth(5).waitFor();
  assert.deepEqual(await history.locator("li strong").allTextContents(),
    ["取消掃碼 −1", "掃碼 +1", "掃碼 +1", "減 1 件", "掃碼 +1", "掃碼 +1"]);
  assert.equal(await history.locator("li").nth(2).getByText("已取消", { exact: true }).count(), 1);
  let confirmedHistoryReads = 0;
  const isConfirmedHistory = (request) => {
    const url = new URL(request.url());
    return url.pathname === "/api/workspace/boxes" && url.searchParams.has("boxHistory") && !url.searchParams.has("draft");
  };
  const countConfirmedHistory = (request) => { if (isConfirmedHistory(request)) confirmedHistoryReads++; };
  page.on("request", countConfirmedHistory);
  const preloaded = page.waitForResponse((response) => isConfirmedHistory(response.request()));
  await finishBox();
  await preloaded;
  await page.getByText("1 個品項 · 2 件", { exact: true }).waitFor();
  await history.getByText("盤點時間紀錄", { exact: true }).click();
  await history.locator("time").nth(5).waitFor();
  await history.getByText("盤點時間紀錄", { exact: true }).click();
  await history.locator("time").last().waitFor({ state: "hidden" });
  await history.getByText("盤點時間紀錄", { exact: true }).click();
  await history.locator("time").nth(5).waitFor();
  assert.equal(confirmedHistoryReads, 1);
  page.off("request", countConfirmedHistory);
  await page.setViewportSize({ width: 390, height: 844 });
  const tally = (await (await ctx.request.get(app.base + "/api/workspace/inventory")).json()).data;
  assert.deepEqual(tally.rows.map(({qty, box_qty}) => [qty, box_qty]), [[3, 3], [1, 1]]);
  console.log("PASS warehouse resume: existing count, held barcode, reopen, and another piece of the same SKU.");

  const other = await browser.newContext({ ...devices["iPhone 13"], defaultBrowserType: undefined });
  const qrPage = await other.newPage();
  await qrPage.goto(mixedUrl);
  assert.equal(new URL(qrPage.url()).searchParams.get("next"), new URL(mixedUrl).pathname);
  await qrPage.getByLabel("帳號 / Email").fill(app.email);
  await qrPage.getByLabel("密碼", { exact: true }).fill(app.password);
  await qrPage.getByRole("button", { name: "登入", exact: true }).click();
  await qrPage.waitForURL((url) => url.pathname === new URL(mixedUrl).pathname);
  await qrPage.getByText("2 個品項 · 2 件", { exact: true }).waitFor();
  await qrPage.getByText("BK ／ M", { exact: true }).waitFor();
  await qrPage.getByText("WH ／ L", { exact: true }).waitFor();
  await checkThumbnail(qrPage.getByRole("button", { name: /查看商品照片 · 測試外套/ }));
  await other.close();
  console.log("PASS boxes: mixed and single SKU, totals, print layout, real QR decode and login return.");
  async function createBoxFixture(label, finish = true) {
    async function write(action, data) {
      return (await app.db.query("select warehouse_box_write($1,$2,$3) v",
        [crypto.randomUUID(), action, JSON.stringify(data)])).rows[0].v;
    }
    const { box } = await write("create", { label, location: "ZENLET" });
    if (finish) {
      const { count } = await write("begin", { box, session: tally.id });
      await write("finish", { box, count, session: tally.id, version: 0, empty: true });
    }
    return box;
  }
  const names = Array.from({ length: 20 }, (_, index) => "BOX-" + String(index + 1).padStart(3, "0"));
  names[8] = "BOX-009 台灣備品 POP-UP";
  names[9] = "BOX-010 WWWWWWWWWWWWWWWW";
  names[19] = "台灣冬季活動備品整理與日本歸還確認標籤外箱備品單";
  const longNames = new Set([names[8], names[9], names[19]]);
  const extra = new Map();
  for (const name of names.slice(2)) extra.set(name, await createBoxFixture(name));
  const emptyBox = await createBoxFixture("BOX-NEW", false);
  await page.goto(app.base + "/inventory/boxes");
  await page.getByRole("button", { name: "批次列印 QR 標籤", exact: true }).click();
  assert.equal(await page.getByRole("checkbox", { name: "BOX-NEW · ZENLET", exact: true }).isDisabled(), true);
  assert.equal(await page.getByRole("button", { name: "預覽列印", exact: true }).isDisabled(), true);
  for (const name of names.slice(0, 10)) {
    await page.getByRole("checkbox", { name: name + " · ZENLET", exact: true }).check();
  }
  async function verifyBatch(expected) {
    await page.getByText("已選 " + expected + " 箱", { exact: true }).waitFor();
    await page.getByRole("button", { name: "預覽列印", exact: true }).click();
    await printed.getByText(expected + " 張標籤 · A4 " + Math.ceil(expected / 12) + " 頁").waitFor();
    await printed.getByRole("img", { name: "開啟箱內清單的 QR Code" }).last().waitFor();
    assert.deepEqual(await printed.locator("figcaption").allTextContents(), names.slice(0, expected));
    await page.emulateMedia({ media: "print" });
    try {
      const sheets = printed.locator(".box-sheet-batch");
      assert.equal(await sheets.count(), Math.ceil(expected / 12));
      assert.equal(await sheets.first().locator("figure").count(), Math.min(expected, 12));
      if (expected > 12) assert.equal(await sheets.last().locator("figure").count(), expected - 12);
      assert.equal(await printed.getByRole("button", { name: "列印", exact: true }).isVisible(), false);
      assert.equal(await sheets.first().evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(" ").length), 3);
      const layout = await printed.locator("figure").evaluateAll((labels) => labels.map((label) => {
        const frame = label.getBoundingClientRect();
        const qr = label.querySelector("img").getBoundingClientRect();
        const name = label.querySelector("figcaption strong");
        const caption = name.parentElement.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(name);
        const center = frame.left + frame.width / 2;
        const lines = Array.from(range.getClientRects()).filter((line) => line.width > 0);
        return {
          name: name.textContent,
          top: qr.top - frame.top,
          bottom: frame.bottom - caption.bottom,
          qrWidth: qr.width,
          qrCenter: qr.left + qr.width / 2 - center,
          captionWidth: caption.width,
          lineCenters: lines.map((line) => line.left + line.width / 2 - center),
        };
      }));
      for (const label of layout) {
        assert.ok(Math.abs(label.top - label.bottom) <= 1, "QR code and box name are centered vertically");
        assert.ok(Math.min(label.top, label.bottom) > 0, "the label contents fit inside the frame");
        assert.ok(Math.abs(label.qrCenter) <= 1 && Math.abs(label.qrWidth - 34 * 96 / 25.4) <= 1,
          "the centered QR retains its 34 mm print size");
        assert.ok(label.captionWidth <= 38 * 96 / 25.4 + 1, "box name leaves room at both sides");
        assert.ok(label.lineCenters.every((center) => Math.abs(center) <= 1), "each line is centered under the QR");
        if (longNames.has(label.name)) assert.ok(label.lineCenters.length > 1, "the full long name wraps");
      }
      for (const index of [0, expected - 1]) {
        const figure = printed.locator("figure").nth(index);
        const img = figure.locator("img");
        const raw = await img.getAttribute("src");
        const png = PNG.sync.read(Buffer.from(raw.split(",")[1], "base64"));
        const gray = Uint8ClampedArray.from({ length: png.width * png.height }, (_, i) => png.data[4 * i]);
        const binary = new BinaryBitmap(new HybridBinarizer(new RGBLuminanceSource(gray, png.width, png.height)));
        const target = new QRCodeReader().decode(binary, new Map([[DecodeHintType.PURE_BARCODE, true]])).getText();
        assert.equal(new URL(target).pathname, index ? "/inventory/boxes/" + extra.get(names[index]) : new URL(mixedUrl).pathname);
      }
      if (process.env.TEST_BOX_PRINT_DIR && process.env.TEST_ENGINE !== "webkit") {
        await mkdir(process.env.TEST_BOX_PRINT_DIR, { recursive: true });
        await page.pdf({ path: join(process.env.TEST_BOX_PRINT_DIR, expected + "-boxes.pdf"), format: "A4", preferCSSPageSize: true });
        if (expected >= 12) {
          await page.pdf({ path: join(process.env.TEST_BOX_PRINT_DIR, expected + "-boxes-letter.pdf"), format: "Letter", preferCSSPageSize: true });
        }
      }
    } finally {
      await page.emulateMedia({ media: null });
    }
    await printed.getByRole("button", { name: "關閉預覽" }).click();
  }
  await verifyBatch(10);
  for (const name of names.slice(10, 12)) {
    await page.getByRole("checkbox", { name: name + " · ZENLET", exact: true }).check();
  }
  await verifyBatch(12);
  await page.getByRole("button", { name: "全選已確認的箱子", exact: true }).click();
  await verifyBatch(20);
  await page.getByRole("button", { name: "取消全選", exact: true }).click();
  await page.getByText("已選 0 箱", { exact: true }).waitFor();
  console.log("PASS batch labels: selective and all, 10/12/20 pagination, centered long names and QR targets.");

  await page.goto(mixedUrl);
  await page.getByRole("button", { name: "箱子設定", exact: true }).click();
  const settings = page.getByRole("region", { name: "箱子設定" });
  assert.equal(await settings.getByRole("button", { name: "刪除箱子", exact: true }).isDisabled(), true);
  await settings.getByLabel("編輯外箱名稱").fill("BOX-001A");
  await settings.getByRole("button", { name: "儲存名稱", exact: true }).click();
  await page.getByRole("heading", { name: "BOX-001A", exact: true }).waitFor();
  assert.equal(new URL(page.url()).pathname, new URL(mixedUrl).pathname);
  const coatInBox = page.locator(".box-items li").filter({ hasText: "測試外套" });
  await coatInBox.getByRole("button", { name: /^移到其他箱/ }).click();
  await page.getByLabel("移入箱子").selectOption(extra.get("BOX-003"));
  await page.getByLabel("移動件數").fill("1");
  await page.getByRole("button", { name: "確認移箱", exact: true }).click();
  await page.getByText("商品已移到目標箱。", { exact: true }).waitFor();
  await page.getByText("1 個品項 · 1 件", { exact: true }).waitFor();
  const movedInto = (await (await ctx.request.get(app.base + "/api/workspace/boxes?boxId=" + extra.get("BOX-003"))).json()).data;
  assert.equal(movedInto.confirmed.items[0].product_id, photoSku);
  assert.equal(movedInto.confirmed.items[0].qty, 1);
  const afterMove = (await (await ctx.request.get(app.base + "/api/workspace/inventory")).json()).data;
  assert.deepEqual(afterMove.rows.map(({qty, box_qty}) => [qty, box_qty]),
    tally.rows.map(({qty, box_qty}) => [qty, box_qty]));
  await page.goto(app.base + "/inventory/boxes/" + emptyBox);
  await page.getByRole("button", { name: "箱子設定", exact: true }).click();
  await settings.getByRole("button", { name: "刪除箱子", exact: true }).click();
  await settings.getByRole("button", { name: "確認刪除", exact: true }).click();
  await page.waitForURL("**/inventory/boxes");
  assert.equal((await (await ctx.request.get(app.base + "/api/workspace/boxes?boxId=" + emptyBox)).json()).data.box, null);

  await page.goto(app.base + "/event/2");
  await page.getByRole("link", { name: "備貨清單與裝箱", exact: true }).click();
  const packingImport = page.getByRole("button", { name: "匯入備貨清單", exact: true });
  await packingImport.waitFor();
  assert.ok((await packingImport.boundingBox()).y < (await page.getByRole("heading", { name: "選擇箱子" }).boundingBox()).y);
  await packingImport.click();
  await page.locator('input[type="file"]').setInputFiles({
    name: "event-pick.csv",
    mimeType: "text/csv",
    buffer: Buffer.from([
      "商品ID,商品名,顏色,尺寸,日本から持参,台湾から持参,ポップアップ後返してほしいもの,額外批次",
      "000012345678901234,測試外套,BK,M,2,,5,0",
      "000012345678901235,測試襯衫,WH,L,0,1,0,0",
      "RETURN,歸還商品,BK,M,0,0,1,0",
      "ZERO,零件數商品,BK,M,0,,0,0",
    ].join("\n")),
  });
  await page.getByRole("button", { name: "新增數量欄", exact: true }).click();
  await page.getByLabel("數量欄 4", { exact: true }).selectOption("7");
  await page.getByLabel("數量欄 4 的用途").selectOption("reference");
  await page.getByRole("heading", { name: "預覽 · 3 個品項" }).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.getByRole("button", { name: "確認匯入備貨清單", exact: true }).click();
  const listPlan = page.getByRole("list", { name: "備貨品項" });
  const planCoat = listPlan.getByRole("listitem").filter({ hasText: "測試外套" });
  await planCoat.getByText("還差 2 件", { exact: true }).waitFor();
  assert.equal(await page.getByRole("heading", { name: "選擇箱子", exact: true }).evaluate((heading) =>
    !!(heading.compareDocumentPosition(document.querySelector('[aria-label="本場備貨清單"]')) & Node.DOCUMENT_POSITION_FOLLOWING)
  ), true);
  assert.equal(await listPlan.getByText("零件數商品", { exact: true }).count(), 0);
  await page.getByLabel("按數量欄篩選").selectOption("2");
  await planCoat.getByText("ポップアップ後返してほしいもの 5 件", { exact: true }).waitFor();
  await listPlan.getByRole("listitem").filter({ hasText: "歸還商品" }).getByText("只供核對").waitFor();
  assert.equal(await listPlan.getByText("測試襯衫", { exact: true }).count(), 0);
  await page.getByLabel("按數量欄篩選").selectOption("-1");
  await page.getByRole("button", { name: "新增箱子", exact: true }).click();
  await page.getByLabel("外箱名稱").fill("活動箱-01");
  await page.getByRole("button", { name: "建立箱子", exact: true }).click();
  await page.getByRole("heading", { name: "活動箱-01", exact: true }).waitFor();
  const packingUrl = page.url();
  await page.evaluate(installCamera);
  await page.getByRole("button", { name: "開始盤這箱", exact: true }).click();
  await page.getByText(cameraReady, { exact: true }).waitFor();
  await scanBoxTag("5901234123457", "測試外套", 1);
  await scanBoxTag("4006381333931", "測試襯衫", 1);
  await history.getByText("盤點時間紀錄", { exact: true }).click();
  await history.locator("time").waitFor();
  await history.getByRole("button", { name: "取消這筆", exact: true }).click();
  await page.getByText("1 個品項 · 1 件", { exact: true }).waitFor();
  await page.getByRole("button", { name: "掃吊牌", exact: true }).click();
  await page.getByText(cameraReady, { exact: true }).waitFor();
  await scanBoxTag("5901234123457", "測試外套", 1);
  await history.getByText("盤點時間紀錄", { exact: true }).click();
  const eventScanTime = await history.locator("time").first().getAttribute("datetime");
  await finishBox();
  await page.getByText("2 個品項 · 2 件", { exact: true }).waitFor();
  await history.getByText("盤點時間紀錄", { exact: true }).click();
  assert.equal(await history.locator("time").first().getAttribute("datetime"), eventScanTime);
  const eventPhoto = page.getByRole("button", { name: /查看商品照片 · 測試外套/ });
  await checkThumbnail(eventPhoto);
  await page.getByRole("link", { name: "返回箱子清單", exact: true }).click();
  await planCoat.getByText("還差 1 件", { exact: true }).waitFor();
  await listPlan.getByRole("listitem").filter({ hasText: "測試襯衫" }).getByText("已裝箱 1 件", { exact: true }).waitFor();
  await page.getByRole("button", { name: "批次列印 QR 標籤", exact: true }).click();
  await page.getByRole("checkbox", { name: "活動箱-01", exact: true }).check();
  await page.getByRole("button", { name: "預覽列印", exact: true }).click();
  const eventDataUrl = await printed.getByRole("img", { name: "開啟箱內清單的 QR Code" }).getAttribute("src");
  const eventPng = PNG.sync.read(Buffer.from(eventDataUrl.split(",")[1], "base64"));
  const eventGray = Uint8ClampedArray.from({ length: eventPng.width * eventPng.height }, (_, i) => eventPng.data[i * 4]);
  const eventQR = new BinaryBitmap(new HybridBinarizer(new RGBLuminanceSource(eventGray, eventPng.width, eventPng.height)));
  assert.equal(new QRCodeReader().decode(eventQR, new Map([[DecodeHintType.PURE_BARCODE, true]])).getText(), packingUrl);
  assert.deepEqual(await printed.locator("figcaption").allTextContents(), ["活動箱-01"]);
  const packingRead = await ctx.request.get(app.base + "/api/workspace/packing?eventId=1&boxId=" + new URL(packingUrl).pathname.split("/").at(-1));
  assert.equal((await packingRead.json()).data.box, null);
  assert.deepEqual((await (await ctx.request.get(app.base + "/api/workspace/event?eventId=2")).json()).data.movements, []);
  console.log("PASS event packing: CSV, event-specific box scanning, remaining quantities, photo and QR.");
  await printed.getByRole("button", { name: "關閉預覽" }).click();
  await page.locator(".box-select-bar").getByRole("button", { name: "取消", exact: true }).click();
  await page.getByRole("button", { name: "新增箱子", exact: true }).click();
  await page.getByLabel("外箱名稱").fill("活動箱-02");
  await page.getByRole("button", { name: "建立箱子", exact: true }).click();
  await page.getByRole("heading", { name: "活動箱-02", exact: true }).waitFor();
  const activityTarget = new URL(page.url()).pathname.split("/").at(-1);
  await page.goto(packingUrl);
  await page.getByRole("button", { name: "箱子設定", exact: true }).click();
  await settings.getByLabel("編輯外箱名稱").fill("活動箱-01A");
  await settings.getByRole("button", { name: "儲存名稱", exact: true }).click();
  await page.getByRole("heading", { name: "活動箱-01A", exact: true }).waitFor();
  await coatInBox.getByRole("button", { name: /^移到其他箱/ }).click();
  await page.getByLabel("移入箱子").selectOption(activityTarget);
  await page.getByRole("button", { name: "確認移箱", exact: true }).click();
  await page.getByText("商品已移到目標箱。", { exact: true }).waitFor();
  await page.getByText("1 個品項 · 1 件", { exact: true }).waitFor();
  await page.getByRole("link", { name: "返回箱子清單", exact: true }).click();
  await planCoat.getByText("已裝箱 1 件", { exact: true }).waitFor();
  console.log("PASS box management: grouped entry, rename with stable QR, move without changing totals, and remove empty box.");
  await page.getByRole("link", { name: "返回活動用貨", exact: true }).click();
  await page.getByRole("button", { name: "活動設定", exact: true }).click();
  await page.getByRole("button", { name: "變更活動名稱或日期", exact: true }).click();
  await page.getByLabel("活動名稱", { exact: true }).fill("春季市集驗收");
  await page.getByRole("button", { name: "儲存活動資料", exact: true }).click();
  await page.getByRole("heading", { name: "春季市集驗收", exact: true }).waitFor();
  await page.getByRole("button", { name: "活動設定", exact: true }).click();
  await page.evaluate(installCamera);
  await page.evaluate(() => { window.testCode39 = true; });
  await eventCount.getByRole("button", { name: "開始活動盤點", exact: true }).click();
  await eventCount.getByText(cameraReady, { exact: true }).waitFor();
  await page.evaluate(() => { window.testTag = "5901234123457"; });
  await recentEventCount.getByText("實盤 1 件", { exact: true }).waitFor();
  await eventCount.getByRole("button", { name: "收起鏡頭", exact: true }).click();
  await eventCount.getByRole("button", { name: "取消這次盤點", exact: true }).click();
  await eventCount.getByRole("button", { name: "確認取消盤點", exact: true }).click();
  await eventCount.getByRole("button", { name: "開始活動盤點", exact: true }).waitFor();
  await page.getByRole("button", { name: "活動設定", exact: true }).click();
  await page.getByRole("button", { name: "封存活動", exact: true }).click();
  await page.getByLabel("已核對剩餘用貨，確認封存為唯讀紀錄").check();
  await page.getByRole("button", { name: "確認封存活動", exact: true }).click();
  await page.getByText("已封存", { exact: true }).waitFor();
  await page.getByRole("button", { name: "刪除活動", exact: true }).click();
  await page.getByRole("button", { name: "確認刪除活動", exact: true }).click();
  await page.waitForURL("**/event");
  assert.equal(await page.getByRole("link", { name: /春季市集驗收/ }).count(), 0);
  console.log("PASS activity workflow: picking-list scan, box-first layout, rename, archive and remove.");

  const { activity: pickupEvent } = await command(app.db, "event", "create", { name: "台灣出貨活動", date: "2026-12-12" });
  const packingWrite = async (action, data) => (await app.db.query("select activity_packing_write($1,$2,$3) v",
    [crypto.randomUUID(), action, JSON.stringify({ eventId: pickupEvent, ...data })])).rows[0].v;
  await packingWrite("import", {
    version: 0, quantityColumns: [{ name: "台湾から持参", includeInPacking: true }],
    items: [{ id: photoSku, name: "測試外套", color: "BK", size: "M", quantities: [1] }],
  });
  const { box: pickupBox } = await packingWrite("create", { label: "台灣活動箱" });
  await page.goto(app.base + "/inventory");
  await page.getByRole("link", { name: "按箱盤點", exact: true }).click();
  await page.getByRole("link", { name: /BOX-002/ }).click();
  await page.getByRole("heading", { name: "BOX-002", exact: true }).waitFor();
  await page.evaluate(installCamera);
  const sourcePath = new URL(page.url()).pathname;
  const pickupTargetPath = "/api/workspace/packing?eventId=" + pickupEvent + "&boxId=" + pickupBox;
  const pickupSourcePath = "/api/workspace/boxes?boxId=" + sourcePath.split("/").at(-1);
  const readPickup = async (path) => {
    const response = await ctx.request.get(app.base + path);
    assert.equal(response.status(),200,path);
    return (await response.json()).data;
  };
  await page.getByRole("button", { name: "繼續盤點", exact: true }).click();
  await page.getByText(cameraReady, { exact: true }).waitFor();
  await scanBoxTag("5901234123457", "測試外套", 3);
  await page.getByRole("button", { name: /減 1 件 · 測試外套/ }).click();
  await page.getByText("1 個品項 · 2 件", { exact: true }).waitFor();
  await page.getByText("台灣出貨活動 · 台灣帶出還差 1 件", { exact: true }).waitFor();
  await page.getByRole("button", { name: "移入活動箱", exact: true }).click();
  await page.getByLabel("活動箱", { exact: true }).selectOption(pickupBox);
  await page.getByRole("button", { name: "取消", exact: true }).click();
  assert.equal((await readPickup(pickupSourcePath)).draft.items[0].qty,2);
  assert.equal((await readPickup(pickupTargetPath)).confirmed,null);
  await page.getByRole("button", { name: "移入活動箱", exact: true }).click();
  await page.getByRole("button", { name: "確認移入 1 件", exact: true }).click();
  await page.getByText("已移入「台灣活動箱」1 件。", { exact: true }).waitFor();
  assert.equal((await readPickup(pickupSourcePath)).draft.items[0].qty,1);
  assert.equal((await readPickup(pickupSourcePath)).confirmed.items[0].qty,1);
  assert.equal((await readPickup(pickupTargetPath)).confirmed.items[0].qty,1);
  assert.equal((await readPickup("/api/workspace/inventory")).rows.find((row)=>row.product_id===photoSku).qty,2);
  console.log("PASS pickup: one box entry, Taiwan shortage, cancel, and atomic one-piece transfer.");
  await page.goto(app.base + "/inventory");
  await page.getByRole("heading", { name: "台灣庫存盤點", exact: true }).waitFor();
  await page.evaluate(installCamera);
  await page.getByRole("button", { name: "掃碼搜尋", exact: true }).click();
  const inventoryLookup = page.getByRole("region", { name: "條碼搜尋", exact: true });
  await inventoryLookup.getByText("對準商品條碼，搜尋結果會顯示在下方。").waitFor();
  await page.evaluate(() => { window.testTag = "5901234123457"; });
  await inventoryLookup.waitFor({ state: "hidden" });
  const productSearch = page.getByRole("searchbox", { name: "搜尋商品" });
  assert.equal(await productSearch.inputValue(), "5901234123457");
  assert.equal((await readPickup("/api/workspace/inventory")).rows.find((row)=>row.product_id===photoSku).qty,2);
  const coatBoxes = page.locator(".stock-row").filter({ hasText: "測試外套" });
  await coatBoxes.getByText(/另有 \d 箱/).click();
  assert.ok(await coatBoxes.getByRole("list", { name: "其他所在箱" }).isVisible());
  const clearSearch = page.getByRole("button", { name: "清除搜尋", exact: true });
  for (const width of [320, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    const inputBounds = await productSearch.boundingBox();
    const clearBounds = await clearSearch.boundingBox();
    assert.ok(clearBounds.x >= inputBounds.x && clearBounds.x + clearBounds.width <= inputBounds.x + inputBounds.width + 1);
    assert.ok(clearBounds.y >= inputBounds.y && clearBounds.y + clearBounds.height <= inputBounds.y + inputBounds.height + 1);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await clearSearch.click();
  assert.equal(await productSearch.inputValue(), "");
  assert.equal(await clearSearch.count(), 0);
  assert.equal(await page.locator(".stock-row").count(), 2);
  await productSearch.fill("12014010202415");
  await page.getByRole("button", { name: "新增商品", exact: true }).click();
  const addProduct = page.getByRole("region", { name: "新增至庫存清單" });
  assert.equal(await addProduct.getByLabel("商品 ID").inputValue(),"12014010202415");
  assert.ok((await addProduct.getByRole("button", { name: "加入庫存清單", exact: true }).boundingBox()).y <
    (await page.locator(".stock-list").boundingBox()).y);
  await addProduct.getByLabel("商品名").fill("測試清單新商品");
  await addProduct.getByLabel("顏色").fill("黑");
  await addProduct.getByLabel("尺寸").fill("M");
  await addProduct.getByRole("button", { name: "加入庫存清單", exact: true }).click();
  await page.locator(".stock-row").filter({ hasText: "測試清單新商品" }).getByText("未盤點", { exact: true }).waitFor();
  const added = (await readPickup("/api/workspace/inventory")).rows.find((row) => row.product_id === "12014010202415");
  assert.deepEqual([added.qty, added.counted], [0, false]);
  console.log("PASS barcode search remains read-only; multiple boxes and adding uncounted products.");

  const saleBox = extra.get("BOX-003");
  await page.goto(app.base + "/inventory/boxes/" + saleBox);
  await page.getByRole("link", { name: "銷售出庫", exact: true }).last().click();
  await page.getByRole("heading", { name: "建立出庫單", exact: true }).waitFor();
  await page.getByLabel("訂單編號或備註（選填）").fill("手機出庫驗收");
  await page.locator(".box-items li").filter({ hasText: "BOX-003" }).getByLabel("保留件數").fill("1");
  for (const width of [375, 768, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "建立並保留 1 件" }).click();
  await page.getByRole("button", { name: /SO-.*手機出庫驗收/ }).click();
  await page.evaluate(installCamera);
  await page.getByRole("button", { name: "掃碼揀貨", exact: true }).click();
  await page.getByText(cameraReady, { exact: true }).waitFor();
  await page.evaluate(() => { window.testTag = "5901234123457"; });
  await page.getByRole("button", { name: "確認交付", exact: true }).click();
  await page.getByRole("button", { name: "確認交付 1 件", exact: true }).click();
  await page.getByText("已完成出庫。", { exact: true }).waitFor();
  assert.equal((await readPickup("/api/workspace/boxes?boxId=" + saleBox)).confirmed.items.length, 0);
  await page.getByRole("button", { name: "退貨放回", exact: true }).click();
  await page.getByRole("button", { name: "確認放回", exact: true }).click();
  await page.getByText("已放回庫存 1 件。", { exact: true }).waitFor();
  await page.getByRole("button", { name: "操作紀錄", exact: true }).click();
  await page.getByRole("list", { name: "出庫操作紀錄" }).getByText("放回庫存 · 1 件").waitFor();

  await page.goto(app.base + "/inventory/boxes/" + saleBox);
  await page.getByRole("button", { name: "整箱移入活動", exact: true }).click();
  await page.getByLabel("活動", { exact: true }).selectOption(String(pickupEvent));
  await page.getByLabel("移入活動箱", { exact: true }).selectOption(pickupBox);
  await page.getByRole("button", { name: "確認移入活動" }).click();
  await page.getByText("已移入活動箱，活動明細會顯示台灣取用。", { exact: true }).waitFor();
  await page.goto(app.base + "/event/" + pickupEvent + "/boxes/" + pickupBox);
  await page.getByRole("button", { name: "登記日本來貨", exact: true }).click();
  await page.getByRole("searchbox", { name: "商品 ID 或吊牌條碼" }).fill("5901234123457");
  await page.getByRole("button", { name: "辨識商品", exact: true }).click();
  await page.getByLabel("日本來貨件數").fill("2");
  await page.getByRole("button", { name: "確認登記日本來貨", exact: true }).click();
  await page.getByText("已登記日本來貨，商品已加入這個活動箱。", { exact: true }).waitFor();
  assert.equal((await readPickup(pickupTargetPath)).confirmed.items[0].qty, 4);
  const sourced = (await readPickup("/api/workspace/event?eventId=" + pickupEvent)).items.find((row) => row.sku === photoSku);
  assert.deepEqual([sourced.taiwan, sourced.japan], [2, 2]);
  await page.goto(app.base + "/event/" + pickupEvent);
  await page.getByLabel("依來源篩選", { exact: true }).selectOption("jp");
  await page.getByText("日本 2 · 台灣 2 · 待還 待確認", { exact: true }).waitFor();
  console.log("PASS outbound and mixed event supply: reserve, camera pick, deliver, return, box transfer, and source totals.");

  assert.deepEqual(jsErrors, []);
  console.log(
    "PASS popup flow: separate ledger, Japanese return, export, archive; 375/390/768 px layouts.",
  );
} catch (e) {
  console.error(app.logs());
  throw e;
} finally {
  await browser?.close();
  await app.close();
}
