"use client";
/* eslint-disable @next/next/no-img-element */

import { ChangeEvent, FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Papa from "papaparse";
import * as XLSX from "xlsx";

type Product = {
  productId: string;
  itemName: string;
  color: string;
  size: string;
  category?: string;
  price?: number;
  imageUrl?: string;
};

type InventoryStatus = "待盤點" | "已盤點" | "異常";
type InboundConfirmStatus = "未確認" | "已確認" | "異常" | "不入庫";

type InventoryCheckItem = {
  inventoryStatus: InventoryStatus;
  productId: string;
  itemName: string;
  color: string;
  size: string;
  quantity: number;
  inboundConfirmStatus: InboundConfirmStatus;
  note: string;
  inventoryDate: string;
  firstScannedAt: string;
  lastScannedAt: string;
};

type UnknownItem = {
  id: string;
  productId: string;
  scannedAt: string;
  note: string;
};

type LastScannedProduct = {
  productId: string;
  itemName: string;
  color: string;
  size: string;
  imageUrl?: string;
  quantity: number;
  scannedAt: string;
};

type ScanStatus =
  | { type: "idle"; message: string }
  | { type: "success"; message: string }
  | { type: "error"; message: string }
  | { type: "info"; message: string };

const OPERATOR_STORAGE_KEY = "operator";
const PRODUCTS_STORAGE_KEY = "products";
const INVENTORY_ITEMS_STORAGE_KEY = "inventoryCheckItems";
const UNKNOWN_ITEMS_STORAGE_KEY = "unknownItems";
const QUANTITY_LABEL_STORAGE_KEY = "quantityColumnLabel";
const LAST_SCANNED_STORAGE_KEY = "lastScannedProduct";
const DEFAULT_QUANTITY_COLUMN_LABEL = "庫存盤點數量";
const DEFAULT_INVENTORY_SHEET_NAME = "棚卸 2026年4月27日";

const INVENTORY_STATUS_OPTIONS: InventoryStatus[] = ["待盤點", "已盤點", "異常"];
const INBOUND_CONFIRM_OPTIONS: InboundConfirmStatus[] = ["未確認", "已確認", "異常", "不入庫"];

function readStorage<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) {
      return fallback;
    }
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function normalizeHeader(value: string): string {
  return value.toLowerCase().replace(/\s+/g, "").replace(/[()（）\[\]{}\-_/]/g, "");
}

function createUnknownId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function parseNumber(value: unknown): number | undefined {
  const source = String(value ?? "")
    .replaceAll(",", "")
    .trim();

  if (!source) {
    return undefined;
  }

  const parsed = Number(source);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function formatDateTime(value: string): string {
  if (!value) {
    return "-";
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }
  return date.toLocaleString("zh-TW", { hour12: false });
}

function sortItemsByLastScannedAtDesc(items: InventoryCheckItem[]): InventoryCheckItem[] {
  return [...items].sort((a, b) => b.lastScannedAt.localeCompare(a.lastScannedAt));
}

function downloadBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function formatFileTimestamp(date: Date): string {
  const y = date.getFullYear();
  const m = `${date.getMonth() + 1}`.padStart(2, "0");
  const d = `${date.getDate()}`.padStart(2, "0");
  const hh = `${date.getHours()}`.padStart(2, "0");
  const mm = `${date.getMinutes()}`.padStart(2, "0");
  const ss = `${date.getSeconds()}`.padStart(2, "0");
  return `${y}${m}${d}-${hh}${mm}${ss}`;
}

function pickRowValue(
  rowMap: Map<string, unknown>,
  candidates: string[],
): string {
  for (const candidate of candidates) {
    const normalized = normalizeHeader(candidate);
    const value = rowMap.get(normalized);
    if (value === null || value === undefined) {
      continue;
    }
    const text = String(value).trim();
    if (text) {
      return text;
    }
  }
  return "";
}

function mapRowToProduct(rawRow: Record<string, unknown>): Product | null {
  const rowMap = new Map<string, unknown>();
  for (const [key, value] of Object.entries(rawRow)) {
    rowMap.set(normalizeHeader(key), value);
  }

  const productId = pickRowValue(rowMap, [
    "SKU",
    "商品 ID",
    "商品ID",
    "條碼編號",
    "條碼",
    "barcode",
    "productId",
  ]);

  if (!productId) {
    return null;
  }

  const itemName = pickRowValue(rowMap, ["アイテム名", "アイテム", "商品名", "itemName", "item"]);
  const color = pickRowValue(rowMap, ["カラー", "顏色", "color"]);
  const size = pickRowValue(rowMap, ["サイズ", "尺寸", "size"]);
  const category = pickRowValue(rowMap, ["カテゴリー", "category"]);
  const imageUrl = pickRowValue(rowMap, ["Image Src", "imageUrl", "image", "商品圖片"]);
  const priceText = pickRowValue(rowMap, ["TWD（価格）", "TWD(価格)", "TWD（價格）", "price", "価格"]);
  const price = parseNumber(priceText);

  return {
    productId,
    itemName,
    color,
    size,
    category: category || undefined,
    price,
    imageUrl: imageUrl || undefined,
  };
}

function mapRowsToProducts(rows: Record<string, unknown>[]): Product[] {
  const productMap = new Map<string, Product>();

  for (const row of rows) {
    const product = mapRowToProduct(row);
    if (!product) {
      continue;
    }
    productMap.set(product.productId, product);
  }

  return [...productMap.values()].sort((a, b) => a.productId.localeCompare(b.productId));
}

function parseSheetId(sheetUrl: string): string {
  const match = sheetUrl.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  return match?.[1] ?? "";
}

function inferDateFromSheetName(sheetName: string): string {
  const match = sheetName.match(/(\d{4})\D+(\d{1,2})\D+(\d{1,2})/);
  if (!match) return "";
  const y = match[1];
  const m = match[2].padStart(2, "0");
  const d = match[3].padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function parseCsvRows(text: string): Promise<Record<string, unknown>[]> {
  return new Promise((resolve, reject) => {
    Papa.parse<Record<string, unknown>>(text, {
      header: true,
      skipEmptyLines: true,
      complete: (results) => resolve(results.data),
      error: (error: unknown) => reject(error),
    });
  });
}

async function parseProductFile(file: File): Promise<Product[]> {
  if (/\.csv$/i.test(file.name)) {
    const csvText = await file.text();
    const rows = await parseCsvRows(csvText);
    return mapRowsToProducts(rows);
  }

  const arrayBuffer = await file.arrayBuffer();
  const workbook = XLSX.read(arrayBuffer, { type: "array" });
  const firstSheetName = workbook.SheetNames[0];

  if (!firstSheetName) {
    return [];
  }

  const firstSheet = workbook.Sheets[firstSheetName];
  const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(firstSheet, {
    defval: "",
  });

  return mapRowsToProducts(rows);
}

function getScanStatusStyle(type: ScanStatus["type"]): string {
  switch (type) {
    case "success":
      return "border-emerald-300 bg-emerald-50 text-emerald-700";
    case "error":
      return "border-rose-300 bg-rose-50 text-rose-700";
    case "info":
      return "border-sky-300 bg-sky-50 text-sky-700";
    default:
      return "border-slate-200 bg-slate-100 text-slate-600";
  }
}

export default function InventoryCheckPage() {
  const router = useRouter();
  const barcodeInputRef = useRef<HTMLInputElement>(null);
  const productFileInputRef = useRef<HTMLInputElement>(null);

  const [isHydrated, setIsHydrated] = useState(false);
  const [operator, setOperator] = useState("");
  const [products, setProducts] = useState<Product[]>([]);
  const [inventoryItems, setInventoryItems] = useState<InventoryCheckItem[]>([]);
  const [unknownItems, setUnknownItems] = useState<UnknownItem[]>([]);
  const [quantityColumnLabel, setQuantityColumnLabel] = useState(DEFAULT_QUANTITY_COLUMN_LABEL);
  const [lastScannedProduct, setLastScannedProduct] = useState<LastScannedProduct | null>(null);
  const [barcodeInput, setBarcodeInput] = useState("");
  const [scanStatus, setScanStatus] = useState<ScanStatus>({
    type: "info",
    message: "請先匯入商品主檔，然後開始掃描商品 ID",
  });
  const [barcodeTestMode, setBarcodeTestMode] = useState(false);
  const [sheetUrl, setSheetUrl] = useState(
    "https://docs.google.com/spreadsheets/d/1CVbE5drRU9j7MtHPBIqB4Yu1nehpSJzppOuPtWodsIU/edit?usp=sharing",
  );
  const [sheetName, setSheetName] = useState(DEFAULT_INVENTORY_SHEET_NAME);
  const [inventoryDate, setInventoryDate] = useState(inferDateFromSheetName(DEFAULT_INVENTORY_SHEET_NAME));

  const effectiveQuantityColumnLabel = quantityColumnLabel.trim() || DEFAULT_QUANTITY_COLUMN_LABEL;

  const productMap = useMemo(() => {
    return new Map(products.map((product) => [product.productId, product]));
  }, [products]);

  const totalQuantity = useMemo(() => {
    return inventoryItems.reduce((sum, item) => sum + item.quantity, 0);
  }, [inventoryItems]);

  useEffect(() => {
    const savedOperator = localStorage.getItem(OPERATOR_STORAGE_KEY);
    if (!savedOperator) {
      router.replace("/login");
      return;
    }

    setOperator(savedOperator);
    setProducts(readStorage<Product[]>(PRODUCTS_STORAGE_KEY, []));
    setInventoryItems(sortItemsByLastScannedAtDesc(readStorage<InventoryCheckItem[]>(INVENTORY_ITEMS_STORAGE_KEY, [])));
    setUnknownItems(readStorage<UnknownItem[]>(UNKNOWN_ITEMS_STORAGE_KEY, []));
    setQuantityColumnLabel(
      readStorage<string>(QUANTITY_LABEL_STORAGE_KEY, DEFAULT_QUANTITY_COLUMN_LABEL) ||
        DEFAULT_QUANTITY_COLUMN_LABEL,
    );
    setLastScannedProduct(readStorage<LastScannedProduct | null>(LAST_SCANNED_STORAGE_KEY, null));
    setIsHydrated(true);
    setScanStatus({ type: "info", message: "系統已就緒，請掃描商品 ID" });

    window.requestAnimationFrame(() => {
      barcodeInputRef.current?.focus();
    });
  }, [router]);

  useEffect(() => {
    if (!isHydrated) {
      return;
    }
    localStorage.setItem(PRODUCTS_STORAGE_KEY, JSON.stringify(products));
  }, [products, isHydrated]);

  useEffect(() => {
    if (!isHydrated) {
      return;
    }
    localStorage.setItem(INVENTORY_ITEMS_STORAGE_KEY, JSON.stringify(inventoryItems));
  }, [inventoryItems, isHydrated]);

  useEffect(() => {
    if (!isHydrated) {
      return;
    }
    localStorage.setItem(UNKNOWN_ITEMS_STORAGE_KEY, JSON.stringify(unknownItems));
  }, [unknownItems, isHydrated]);

  useEffect(() => {
    if (!isHydrated) {
      return;
    }
    localStorage.setItem(QUANTITY_LABEL_STORAGE_KEY, quantityColumnLabel);
  }, [quantityColumnLabel, isHydrated]);

  useEffect(() => {
    if (!isHydrated) {
      return;
    }
    if (!lastScannedProduct) {
      localStorage.removeItem(LAST_SCANNED_STORAGE_KEY);
      return;
    }
    localStorage.setItem(LAST_SCANNED_STORAGE_KEY, JSON.stringify(lastScannedProduct));
  }, [lastScannedProduct, isHydrated]);

  const focusBarcodeInput = () => {
    window.requestAnimationFrame(() => {
      barcodeInputRef.current?.focus();
    });
  };

  const updateInventoryItem = (
    productId: string,
    updater: (item: InventoryCheckItem) => InventoryCheckItem | null,
    options: { touchTimestamp?: boolean; reorderByLastScanned?: boolean } = {},
  ) => {
    const touchTimestamp = options.touchTimestamp ?? true;
    const reorderByLastScanned = options.reorderByLastScanned ?? false;
    const now = new Date().toISOString();

    setInventoryItems((prevItems) => {
      const nextItems: InventoryCheckItem[] = [];

      for (const item of prevItems) {
        if (item.productId !== productId) {
          nextItems.push(item);
          continue;
        }

        const updated = updater(item);
        if (!updated) {
          continue;
        }

        nextItems.push({
          ...updated,
          lastScannedAt: touchTimestamp ? now : updated.lastScannedAt,
        });
      }

      return reorderByLastScanned ? sortItemsByLastScannedAtDesc(nextItems) : nextItems;
    });
  };

  const handleBarcodeSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const productId = barcodeInput.trim();

    if (!productId) {
      setScanStatus({ type: "error", message: "請掃描商品 ID" });
      focusBarcodeInput();
      return;
    }

    if (barcodeTestMode) {
      setScanStatus({
        type: "info",
        message: `條碼槍測試成功，掃描內容：${productId}`,
      });
      setBarcodeInput("");
      focusBarcodeInput();
      return;
    }

    const product = productMap.get(productId);
    const now = new Date().toISOString();

    if (!product) {
      setUnknownItems((prevItems) => [
        {
          id: createUnknownId(),
          productId,
          scannedAt: now,
          note: "",
        },
        ...prevItems,
      ]);
      setScanStatus({ type: "error", message: `查無商品 ID：${productId}` });
      setBarcodeInput("");
      focusBarcodeInput();
      return;
    }

    let currentQuantity = 1;

    setInventoryItems((prevItems) => {
      const existingIndex = prevItems.findIndex((item) => item.productId === productId);

      if (existingIndex >= 0) {
        const nextItems = [...prevItems];
        const existingItem = nextItems[existingIndex];
        const quantity = existingItem.quantity + 1;
        currentQuantity = quantity;
        nextItems[existingIndex] = {
          ...existingItem,
          quantity,
          inventoryStatus: "已盤點",
          lastScannedAt: now,
        };
        return sortItemsByLastScannedAtDesc(nextItems);
      }

      const newItem: InventoryCheckItem = {
        inventoryStatus: "已盤點",
        productId: product.productId,
        itemName: product.itemName,
        color: product.color,
        size: product.size,
        quantity: 1,
        inboundConfirmStatus: "未確認",
        note: "",
        inventoryDate: inventoryDate || new Date().toISOString().slice(0, 10),
        firstScannedAt: now,
        lastScannedAt: now,
      };

      currentQuantity = 1;
      return sortItemsByLastScannedAtDesc([newItem, ...prevItems]);
    });

    setLastScannedProduct({
      productId: product.productId,
      itemName: product.itemName,
      color: product.color,
      size: product.size,
      imageUrl: product.imageUrl,
      quantity: currentQuantity,
      scannedAt: now,
    });
    setScanStatus({
      type: "success",
      message: `已掃描：${product.itemName} / ${product.color} / ${product.size}（數量 ${currentQuantity}）`,
    });
    setBarcodeInput("");
    focusBarcodeInput();
  };

  const handleProductFileImport = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) {
      return;
    }

    try {
      const importedProducts = await parseProductFile(file);
      if (importedProducts.length === 0) {
        setScanStatus({
          type: "error",
          message: "匯入失敗：找不到 SKU / 商品 ID 欄位，請確認檔案格式",
        });
        return;
      }

      setProducts(importedProducts);
      setScanStatus({
        type: "success",
        message: `匯入成功：共 ${importedProducts.length} 筆商品主檔`,
      });
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : "檔案讀取失敗，請確認檔案格式是否正確";
      setScanStatus({
        type: "error",
        message: `匯入失敗：${errorMessage}`,
      });
    } finally {
      event.target.value = "";
      focusBarcodeInput();
    }
  };

  const handleLoadFromGoogleSheet = async () => {
    const sheetId = parseSheetId(sheetUrl.trim());
    const targetSheet = sheetName.trim();
    if (!sheetId || !targetSheet) {
      setScanStatus({ type: "error", message: "請確認 Google Sheet 連結與工作表名稱" });
      return;
    }
    try {
      const response = await fetch(
        `/api/sheet-products?sheetUrl=${encodeURIComponent(sheetUrl.trim())}&sheetName=${encodeURIComponent(
          targetSheet,
        )}`,
      );
      if (!response.ok) throw new Error("讀取 Google Sheet 失敗");
      const data = (await response.json()) as { products?: Product[]; error?: string };
      if (data.error) throw new Error(data.error);
      const importedProducts = data.products ?? [];
      if (importedProducts.length === 0) {
        setScanStatus({ type: "error", message: "讀取成功，但找不到商品 ID / 商品名欄位" });
        return;
      }
      setProducts(importedProducts);
      if (!inventoryDate) {
        setInventoryDate(inferDateFromSheetName(targetSheet));
      }
      setScanStatus({ type: "success", message: `已載入 ${targetSheet}，共 ${importedProducts.length} 筆` });
      focusBarcodeInput();
    } catch (error) {
      setScanStatus({
        type: "error",
        message: `載入 Google Sheet 失敗：${error instanceof Error ? error.message : "未知錯誤"}`,
      });
    }
  };

  const getInventoryExportRows = (): Record<string, string | number>[] => {
    return inventoryItems.map((item) => ({
      庫存盤點狀態: item.inventoryStatus,
      "商品 ID": item.productId,
      商品名: item.itemName,
      盤點日期: item.inventoryDate || "-",
      顏色: item.color,
      尺寸: item.size,
      [effectiveQuantityColumnLabel]: item.quantity,
      入庫確認狀態: item.inboundConfirmStatus,
      備註: item.note,
      首次掃描時間: formatDateTime(item.firstScannedAt),
      最後掃描時間: formatDateTime(item.lastScannedAt),
    }));
  };

  const getUnknownExportRows = (): Record<string, string>[] => {
    return unknownItems.map((item) => ({
      "商品 ID": item.productId,
      掃描時間: formatDateTime(item.scannedAt),
      備註: item.note,
    }));
  };

  const handleExportCsv = () => {
    if (inventoryItems.length === 0) {
      setScanStatus({ type: "error", message: "目前沒有盤點資料可匯出" });
      return;
    }

    const rows = getInventoryExportRows();
    const csv = Papa.unparse(rows);
    const blob = new Blob([`\uFEFF${csv}`], { type: "text/csv;charset=utf-8;" });
    const fileName = `inventory-check-${formatFileTimestamp(new Date())}.csv`;
    downloadBlob(blob, fileName);
    setScanStatus({ type: "success", message: "CSV 匯出完成" });
    focusBarcodeInput();
  };

  const handleExportXlsx = () => {
    if (inventoryItems.length === 0 && unknownItems.length === 0) {
      setScanStatus({ type: "error", message: "目前沒有資料可匯出" });
      return;
    }

    const detailsRows = getInventoryExportRows();
    const unknownRows = getUnknownExportRows();

    const detailHeaders = [
      "庫存盤點狀態",
      "商品 ID",
      "商品名",
      "盤點日期",
      "顏色",
      "尺寸",
      effectiveQuantityColumnLabel,
      "入庫確認狀態",
      "備註",
      "首次掃描時間",
      "最後掃描時間",
    ];
    const unknownHeaders = ["商品 ID", "掃描時間", "備註"];

    const workbook = XLSX.utils.book_new();

    const detailSheet = XLSX.utils.json_to_sheet(detailsRows, { header: detailHeaders });
    if (detailsRows.length === 0) {
      XLSX.utils.sheet_add_aoa(detailSheet, [detailHeaders], { origin: "A1" });
    }
    XLSX.utils.book_append_sheet(workbook, detailSheet, "盤點明細");

    const unknownSheet = XLSX.utils.json_to_sheet(unknownRows, { header: unknownHeaders });
    if (unknownRows.length === 0) {
      XLSX.utils.sheet_add_aoa(unknownSheet, [unknownHeaders], { origin: "A1" });
    }
    XLSX.utils.book_append_sheet(workbook, unknownSheet, "查無商品");

    const workbookBuffer = XLSX.write(workbook, { bookType: "xlsx", type: "array" });
    const blob = new Blob([workbookBuffer], {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    });
    const fileName = `inventory-check-${formatFileTimestamp(new Date())}.xlsx`;
    downloadBlob(blob, fileName);
    setScanStatus({ type: "success", message: "XLSX 匯出完成（含盤點明細與查無商品）" });
    focusBarcodeInput();
  };

  const handleCompleteInbound = () => {
    if (inventoryItems.length === 0) {
      setScanStatus({ type: "error", message: "目前沒有盤點資料可完成入庫" });
      return;
    }

    const now = new Date().toISOString();
    setInventoryItems((prevItems) =>
      prevItems.map((item) => ({
        ...item,
        inboundConfirmStatus: "已確認",
        lastScannedAt: now,
      })),
    );
    setScanStatus({ type: "success", message: "完成入庫：所有明細已標記為已確認" });
    focusBarcodeInput();
  };

  const handleClearData = () => {
    const confirmed = window.confirm("確定要清空本次盤點資料嗎？此動作無法復原。");
    if (!confirmed) {
      return;
    }

    setInventoryItems([]);
    setUnknownItems([]);
    setLastScannedProduct(null);
    setScanStatus({ type: "info", message: "已清空本次盤點資料" });
    focusBarcodeInput();
  };

  const handleLogout = () => {
    localStorage.removeItem(OPERATOR_STORAGE_KEY);
    router.replace("/login");
  };

  if (!isHydrated) {
    return (
      <main className="flex min-h-screen items-center justify-center p-6">
        <p className="text-sm text-slate-500">載入中...</p>
      </main>
    );
  }

  return (
    <main className="mx-auto w-full max-w-[1400px] space-y-4 px-4 py-6 md:px-6">
      <section className="flex flex-col gap-3 rounded-lg border border-slate-200 bg-white p-4 shadow-sm md:flex-row md:items-center md:justify-between">
        <div>
          <h1 className="text-xl font-semibold">服飾條碼入庫 / 盤點系統</h1>
          <p className="mt-1 text-sm text-slate-600">
            操作人：{operator}｜本次盤點總數：{totalQuantity} 件｜主檔筆數：{products.length}
          </p>
        </div>
        <button
          type="button"
          className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-medium text-slate-700 transition hover:bg-slate-100 md:w-auto"
          onClick={handleLogout}
        >
          登出
        </button>
      </section>

      <section className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
        <form className="space-y-3" onSubmit={handleBarcodeSubmit}>
          <label className="block text-sm font-medium text-slate-700" htmlFor="barcode-input">
            條碼掃描（商品 ID）
          </label>
          <input
            id="barcode-input"
            ref={barcodeInputRef}
            value={barcodeInput}
            onChange={(event) => setBarcodeInput(event.target.value)}
            className="w-full rounded-md border border-slate-300 px-3 py-3 text-lg tracking-wide outline-none transition focus:border-slate-500"
            placeholder="請掃描商品條碼後按 Enter"
            autoComplete="off"
            inputMode="numeric"
          />
          <p className={`rounded-md border px-3 py-2 text-sm ${getScanStatusStyle(scanStatus.type)}`}>
            {scanStatus.message}
          </p>
        </form>
      </section>

      <section className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
        <h2 className="text-base font-semibold">最近掃描商品</h2>
        {lastScannedProduct ? (
          <div className="mt-3 grid gap-4 md:grid-cols-[1fr_auto] md:items-start">
            <div className="grid gap-2 sm:grid-cols-2">
              <p className="text-sm text-slate-700">商品 ID：{lastScannedProduct.productId}</p>
              <p className="text-sm text-slate-700">商品名：{lastScannedProduct.itemName || "-"}</p>
              <p className="text-sm text-slate-700">顏色：{lastScannedProduct.color || "-"}</p>
              <p className="text-sm text-slate-700">尺寸：{lastScannedProduct.size || "-"}</p>
              <p className="text-sm text-slate-700">本次數量：{lastScannedProduct.quantity}</p>
              <p className="text-sm text-slate-700">掃描時間：{formatDateTime(lastScannedProduct.scannedAt)}</p>
            </div>
            {lastScannedProduct.imageUrl ? (
              <img
                src={lastScannedProduct.imageUrl}
                alt={lastScannedProduct.itemName || "商品圖片"}
                className="h-28 w-28 rounded-md border border-slate-200 object-cover"
              />
            ) : null}
          </div>
        ) : (
          <p className="mt-2 text-sm text-slate-500">尚無掃描紀錄</p>
        )}
      </section>

      <section className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
        <label className="block text-sm font-medium text-slate-700" htmlFor="quantity-label-input">
          數量欄位名稱
        </label>
        <input
          id="quantity-label-input"
          value={quantityColumnLabel}
          onChange={(event) => setQuantityColumnLabel(event.target.value)}
          className="mt-2 w-full max-w-sm rounded-md border border-slate-300 px-3 py-2 text-sm outline-none transition focus:border-slate-500"
          placeholder={DEFAULT_QUANTITY_COLUMN_LABEL}
        />
      </section>

      <section className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
        <div className="grid gap-3 md:grid-cols-3">
          <div>
            <label className="block text-sm font-medium text-slate-700">Google Sheet 連結</label>
            <input
              className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
              value={sheetUrl}
              onChange={(event) => setSheetUrl(event.target.value)}
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-slate-700">工作表名稱</label>
            <input
              className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
              value={sheetName}
              onChange={(event) => {
                const nextName = event.target.value;
                setSheetName(nextName);
                setInventoryDate(inferDateFromSheetName(nextName) || inventoryDate);
              }}
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-slate-700">盤點日期</label>
            <input
              type="date"
              className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
              value={inventoryDate}
              onChange={(event) => setInventoryDate(event.target.value)}
            />
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <input
            ref={productFileInputRef}
            type="file"
            className="hidden"
            accept=".csv,.xlsx,.xls"
            onChange={handleProductFileImport}
          />
          <button
            type="button"
            className="rounded-md bg-slate-900 px-3 py-2 text-sm font-medium text-white transition hover:bg-slate-800"
            onClick={() => productFileInputRef.current?.click()}
          >
            匯入商品主檔
          </button>
          <button
            type="button"
            className="rounded-md border border-slate-300 px-3 py-2 text-sm font-medium text-slate-700 transition hover:bg-slate-100"
            onClick={handleLoadFromGoogleSheet}
          >
            載入指定工作表
          </button>
          <button
            type="button"
            className={`rounded-md px-3 py-2 text-sm font-medium transition ${
              barcodeTestMode
                ? "bg-amber-500 text-white hover:bg-amber-600"
                : "border border-slate-300 text-slate-700 hover:bg-slate-100"
            }`}
            onClick={() => {
              const nextMode = !barcodeTestMode;
              setBarcodeTestMode(nextMode);
              setScanStatus({
                type: "info",
                message: nextMode ? "條碼槍測試模式已開啟" : "條碼槍測試模式已關閉",
              });
              focusBarcodeInput();
            }}
          >
            {barcodeTestMode ? "關閉條碼槍測試" : "條碼槍測試"}
          </button>
          <button
            type="button"
            className="rounded-md border border-slate-300 px-3 py-2 text-sm font-medium text-slate-700 transition hover:bg-slate-100"
            onClick={handleExportCsv}
          >
            匯出 CSV
          </button>
          <button
            type="button"
            className="rounded-md border border-slate-300 px-3 py-2 text-sm font-medium text-slate-700 transition hover:bg-slate-100"
            onClick={handleExportXlsx}
          >
            匯出 XLSX
          </button>
          <button
            type="button"
            className="rounded-md border border-emerald-300 px-3 py-2 text-sm font-medium text-emerald-700 transition hover:bg-emerald-50"
            onClick={handleCompleteInbound}
          >
            完成入庫
          </button>
          <button
            type="button"
            className="rounded-md border border-rose-300 px-3 py-2 text-sm font-medium text-rose-700 transition hover:bg-rose-50"
            onClick={handleClearData}
          >
            清空本次資料
          </button>
        </div>
      </section>

      <section className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
        <h2 className="text-base font-semibold">盤點明細表</h2>
        <div className="mt-3 overflow-x-auto">
          <table className="min-w-full border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-100">
                <th className="px-2 py-2 font-medium text-slate-700">庫存盤點狀態</th>
                <th className="px-2 py-2 font-medium text-slate-700">商品 ID</th>
                <th className="px-2 py-2 font-medium text-slate-700">商品名</th>
                <th className="px-2 py-2 font-medium text-slate-700">盤點日期</th>
                <th className="px-2 py-2 font-medium text-slate-700">顏色</th>
                <th className="px-2 py-2 font-medium text-slate-700">尺寸</th>
                <th className="px-2 py-2 font-medium text-slate-700">{effectiveQuantityColumnLabel}</th>
                <th className="px-2 py-2 font-medium text-slate-700">入庫確認狀態</th>
                <th className="px-2 py-2 font-medium text-slate-700">備註</th>
                <th className="px-2 py-2 font-medium text-slate-700">首次掃描時間</th>
                <th className="px-2 py-2 font-medium text-slate-700">最後掃描時間</th>
                <th className="px-2 py-2 font-medium text-slate-700">操作</th>
              </tr>
            </thead>
            <tbody>
              {inventoryItems.length === 0 ? (
                <tr>
                  <td colSpan={12} className="px-2 py-6 text-center text-slate-500">
                    尚無盤點資料
                  </td>
                </tr>
              ) : (
                inventoryItems.map((item) => (
                  <tr key={item.productId} className="border-b border-slate-100 align-top">
                    <td className="px-2 py-2">
                      <select
                        className="rounded-md border border-slate-300 px-2 py-1"
                        value={item.inventoryStatus}
                        onChange={(event) => {
                          const nextValue = event.target.value as InventoryStatus;
                          updateInventoryItem(item.productId, (currentItem) => ({
                            ...currentItem,
                            inventoryStatus: nextValue,
                          }));
                        }}
                      >
                        {INVENTORY_STATUS_OPTIONS.map((option) => (
                          <option key={option} value={option}>
                            {option}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="px-2 py-2 font-mono">{item.productId}</td>
                    <td className="px-2 py-2">{item.itemName || "-"}</td>
                    <td className="px-2 py-2 whitespace-nowrap">{item.inventoryDate || "-"}</td>
                    <td className="px-2 py-2">{item.color || "-"}</td>
                    <td className="px-2 py-2">{item.size || "-"}</td>
                    <td className="px-2 py-2">
                      <input
                        type="number"
                        min={0}
                        step={1}
                        className="w-24 rounded-md border border-slate-300 px-2 py-1"
                        value={item.quantity}
                        onChange={(event) => {
                          const parsed = Number(event.target.value);
                          const nextQuantity = Number.isFinite(parsed) ? Math.max(0, Math.trunc(parsed)) : 0;
                          updateInventoryItem(item.productId, (currentItem) => ({
                            ...currentItem,
                            quantity: nextQuantity,
                          }));
                        }}
                      />
                    </td>
                    <td className="px-2 py-2">
                      <select
                        className="rounded-md border border-slate-300 px-2 py-1"
                        value={item.inboundConfirmStatus}
                        onChange={(event) => {
                          const nextValue = event.target.value as InboundConfirmStatus;
                          updateInventoryItem(item.productId, (currentItem) => ({
                            ...currentItem,
                            inboundConfirmStatus: nextValue,
                          }));
                        }}
                      >
                        {INBOUND_CONFIRM_OPTIONS.map((option) => (
                          <option key={option} value={option}>
                            {option}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="px-2 py-2">
                      <input
                        value={item.note}
                        className="w-40 rounded-md border border-slate-300 px-2 py-1"
                        onChange={(event) => {
                          updateInventoryItem(item.productId, (currentItem) => ({
                            ...currentItem,
                            note: event.target.value,
                          }));
                        }}
                      />
                    </td>
                    <td className="px-2 py-2 whitespace-nowrap">{formatDateTime(item.firstScannedAt)}</td>
                    <td className="px-2 py-2 whitespace-nowrap">{formatDateTime(item.lastScannedAt)}</td>
                    <td className="px-2 py-2">
                      <div className="flex gap-1">
                        <button
                          type="button"
                          className="rounded-md border border-slate-300 px-2 py-1 text-xs hover:bg-slate-100"
                          onClick={() =>
                            updateInventoryItem(
                              item.productId,
                              (currentItem) => ({
                                ...currentItem,
                                quantity: currentItem.quantity + 1,
                              }),
                              { reorderByLastScanned: true },
                            )
                          }
                        >
                          +1
                        </button>
                        <button
                          type="button"
                          className="rounded-md border border-slate-300 px-2 py-1 text-xs hover:bg-slate-100"
                          onClick={() =>
                            updateInventoryItem(
                              item.productId,
                              (currentItem) => ({
                                ...currentItem,
                                quantity: Math.max(0, currentItem.quantity - 1),
                              }),
                              { reorderByLastScanned: true },
                            )
                          }
                        >
                          -1
                        </button>
                        <button
                          type="button"
                          className="rounded-md border border-rose-300 px-2 py-1 text-xs text-rose-700 hover:bg-rose-50"
                          onClick={() => updateInventoryItem(item.productId, () => null, { touchTimestamp: false })}
                        >
                          刪除
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      <section className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
        <h2 className="text-base font-semibold">查無商品清單</h2>
        <div className="mt-3 overflow-x-auto">
          <table className="min-w-full border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-100">
                <th className="px-2 py-2 font-medium text-slate-700">商品 ID</th>
                <th className="px-2 py-2 font-medium text-slate-700">掃描時間</th>
                <th className="px-2 py-2 font-medium text-slate-700">備註</th>
                <th className="px-2 py-2 font-medium text-slate-700">操作</th>
              </tr>
            </thead>
            <tbody>
              {unknownItems.length === 0 ? (
                <tr>
                  <td colSpan={4} className="px-2 py-6 text-center text-slate-500">
                    尚無查無商品資料
                  </td>
                </tr>
              ) : (
                unknownItems.map((item) => (
                  <tr key={item.id} className="border-b border-slate-100">
                    <td className="px-2 py-2 font-mono">{item.productId}</td>
                    <td className="px-2 py-2 whitespace-nowrap">{formatDateTime(item.scannedAt)}</td>
                    <td className="px-2 py-2">
                      <input
                        value={item.note}
                        className="w-56 rounded-md border border-slate-300 px-2 py-1"
                        onChange={(event) =>
                          setUnknownItems((prevItems) =>
                            prevItems.map((row) =>
                              row.id === item.id ? { ...row, note: event.target.value } : row,
                            ),
                          )
                        }
                      />
                    </td>
                    <td className="px-2 py-2">
                      <button
                        type="button"
                        className="rounded-md border border-rose-300 px-2 py-1 text-xs text-rose-700 hover:bg-rose-50"
                        onClick={() =>
                          setUnknownItems((prevItems) => prevItems.filter((row) => row.id !== item.id))
                        }
                      >
                        刪除
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </main>
  );
}
