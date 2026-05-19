import { NextResponse } from "next/server";
import Papa from "papaparse";

type Product = {
  productId: string;
  itemName: string;
  color: string;
  size: string;
  category?: string;
  price?: number;
  imageUrl?: string;
};

function normalizeHeader(value: string): string {
  return value.toLowerCase().replace(/\s+/g, "").replace(/[()（）\[\]{}\-_/]/g, "");
}

function parseSheetId(sheetUrl: string): string {
  const match = sheetUrl.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  return match?.[1] ?? "";
}

function parseNumber(value: unknown): number | undefined {
  const source = String(value ?? "").replaceAll(",", "").trim();
  if (!source) return undefined;
  const parsed = Number(source);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function pickRowValue(rowMap: Map<string, unknown>, candidates: string[]): string {
  for (const candidate of candidates) {
    const normalized = normalizeHeader(candidate);
    const value = rowMap.get(normalized);
    if (value === null || value === undefined) continue;
    const text = String(value).trim();
    if (text) return text;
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
    "品番",
    "barcode",
    "productId",
  ]);

  if (!productId) return null;

  const itemName = pickRowValue(rowMap, ["アイテム名", "アイテム", "商品名", "itemName", "item"]);
  const color = pickRowValue(rowMap, ["カラー", "顏色", "color"]);
  const size = pickRowValue(rowMap, ["サイズ", "尺寸", "size"]);
  const category = pickRowValue(rowMap, ["カテゴリー", "category"]);
  const imageUrl = pickRowValue(rowMap, ["Image Src", "imageUrl", "image", "商品圖片"]);
  const priceText = pickRowValue(rowMap, ["TWD（価格）", "TWD(価格)", "TWD（價格）", "price", "価格"]);

  return {
    productId,
    itemName,
    color,
    size,
    category: category || undefined,
    price: parseNumber(priceText),
    imageUrl: imageUrl || undefined,
  };
}

function mapRowsToProducts(rows: Record<string, unknown>[]): Product[] {
  const productMap = new Map<string, Product>();
  for (const row of rows) {
    const product = mapRowToProduct(row);
    if (product) productMap.set(product.productId, product);
  }
  return [...productMap.values()].sort((a, b) => a.productId.localeCompare(b.productId));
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

function parseCsvMatrix(text: string): Promise<string[][]> {
  return new Promise((resolve, reject) => {
    Papa.parse<string[]>(text, {
      skipEmptyLines: true,
      complete: (results) => resolve(results.data),
      error: (error: unknown) => reject(error),
    });
  });
}

function mapMatrixToProducts(rows: string[][]): Product[] {
  const productMap = new Map<string, Product>();

  for (const row of rows) {
    const productId = String(row[0] ?? "").trim();
    const itemName = String(row[1] ?? "").trim();

    if (!/^\d{6,}$/.test(productId) || !itemName) {
      continue;
    }

    productMap.set(productId, {
      productId,
      itemName,
      color: String(row[2] ?? "").trim(),
      size: String(row[3] ?? "").trim(),
    });
  }

  return [...productMap.values()].sort((a, b) => a.productId.localeCompare(b.productId));
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const sheetUrl = searchParams.get("sheetUrl") ?? "";
  const sheetName = searchParams.get("sheetName") ?? "";
  const sheetId = parseSheetId(sheetUrl);

  if (!sheetId || !sheetName.trim()) {
    return NextResponse.json({ error: "Missing sheetUrl or sheetName" }, { status: 400 });
  }

  const csvUrl = `https://docs.google.com/spreadsheets/d/${sheetId}/gviz/tq?tqx=out:csv&sheet=${encodeURIComponent(
    sheetName.trim(),
  )}`;

  const response = await fetch(csvUrl, { cache: "no-store" });
  if (!response.ok) {
    return NextResponse.json({ error: "Failed to read Google Sheet" }, { status: 502 });
  }

  const csvText = await response.text();
  const rows = await parseCsvRows(csvText);
  let products = mapRowsToProducts(rows);

  if (products.length === 0) {
    const matrixRows = await parseCsvMatrix(csvText);
    products = mapMatrixToProducts(matrixRows);
  }

  return NextResponse.json({ products });
}
