import { command } from "./database.mjs";
import { localApp } from "./local-app.mjs";

// A disposable demo for the owner and reviewer. Both servers bind to loopback.
const preview = await localApp({ port: Number(process.env.PREVIEW_PORT || 0) });
try {
  const products = [
    {
      id: "DEMO-001",
      name: "示範短袖上衣",
      color: "黑色",
      size: "M",
      expected: 3,
      barcode: "5901234123457",
    },
    { id: "DEMO-002", name: "示範襯衫", color: "白色", size: "L", expected: 1 },
    {
      id: "DEMO-003",
      name: "示範外套",
      color: "海軍藍",
      size: "S",
      expected: null,
    },
  ];
  const asOf = new Date(Math.floor(Date.now() / 60000) * 60000).toISOString();
  await command(preview.db, "inventory", "start", {
    title: "台灣倉庫試盤（示範資料）",
    source: "本機虛構商品",
    sheet: "示範清單",
    asOf,
    mapping: {},
    items: products,
  });
  await command(preview.db, "event", "import", {
    asOf,
    location: "warehouse",
    items: [
      { ...products[0], japan: 12, taiwan: 1, planned: 2 },
      { ...products[1], japan: 7, taiwan: 0, planned: null },
    ],
  });
  console.log("本機示範站　" + preview.base + "/login");
  console.log("示範帳號　" + preview.email + "　示範密碼　" + preview.password);
  console.log("可手動輸入 DEMO-001 試盤。停止程序後，這次示範資料會清除。");
  for (const signal of ["SIGINT", "SIGTERM"])
    process.once(signal, () => void preview.close());
} catch (error) {
  await preview.close();
  throw error;
}
