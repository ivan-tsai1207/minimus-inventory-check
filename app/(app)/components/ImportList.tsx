"use client";
import { useMemo, useRef, useState } from "react";
import type { WorkBook } from "xlsx";
import {
  csvGrid,
  defaultColumns,
  defaultPackingSelections,
  fields,
  headerIndex,
  isReturnColumn,
  isTaiwanPackingColumn,
  labels,
  packingColumnName,
  preview,
  quantityPrompt,
  workbookGrid,
} from "@/lib/warehouse/import";
import type {
  Cell,
  Columns,
  Field,
  Grid,
  ImportedProduct,
  Mode,
  PackingQuantityColumn,
  PackingSelection,
} from "@/lib/warehouse/import";
import { taipeiInput } from "@/lib/warehouse/model";

export type ImportBody = {
  title: string;
  source: string;
  sheet: string;
  mapping: Record<string, unknown>;
  asOf: string;
  items: ImportedProduct[];
  location: string;
  quantityColumns: PackingQuantityColumn[];
};
function colName(col: number): string {
  return col < 26
    ? String.fromCharCode(65 + col)
    : colName(Math.floor(col / 26) - 1) + colName(col % 26);
}
export default function ImportList({
  mode,
  locked,
  onStart,
}: {
  mode: Mode;
  locked: boolean;
  onStart: (body: ImportBody) => Promise<boolean>;
}) {
  const [url, setUrl] = useState(""),
    [source, setSource] = useState(""),
    [book, setBook] = useState<WorkBook | null>(null);
  const [tab, setTab] = useState(""),
    [grid, setGrid] = useState<Grid>([]),
    [at, setAt] = useState(0),
    [cols, setCols] = useState<Columns>(defaultColumns([]));
  const [packingSelections, setPackingSelections] = useState<PackingSelection[]>([]);
  const [title, setTitle] = useState("台灣倉庫盤點"),
    [asOf, setAsOf] = useState(() =>
      mode === "inventory" ? "" : taipeiInput(),
    ),
    [location, setLocation] = useState("warehouse");
  const [loading, setLoading] = useState(false),
    [error, setError] = useState(""),
    [checked, setChecked] = useState(false);
  const [submitting, setSubmitting] = useState(false),
    file = useRef<HTMLInputElement>(null);
  const [end, setEnd] = useState(0);
  const parsed = useMemo(
    () => preview(grid.slice(0, end), at, cols, mode, packingSelections),
    [grid, at, cols, mode, end, packingSelections],
  );
  const header = grid[at] || [];
  const productFields: Field[] = ["id", "name", "color", "size", "barcode"];
  const quantityFields: Field[] =
    mode === "event" ? ["japan", "taiwan", "planned"] : ["expected"];
  const problems = parsed.errors.filter(
    (message) => message !== quantityPrompt,
  );
  function columnSelect(key: Field) {
    const label = labels[key];
    return (
      <label key={key}>
        {label}
        <select
          aria-label={label}
          value={cols[key]}
          onChange={(e) => {
            setCols({ ...cols, [key]: Number(e.target.value) });
            setChecked(false);
          }}
        >
          <option value={-2}>請選擇欄位</option>
          <option value={-1}>
            {key === "id" || key === "name" ? "未選擇" : "未提供"}
          </option>
          {header.map((h: Cell, i: number) => (
            <option value={i} key={i}>
              {colName(i)} ·{" "}
              {at > 0 && grid[at - 1][i]?.text
                ? grid[at - 1][i].text + " ／ "
                : ""}
              {h.text || "無欄名"}
            </option>
          ))}
        </select>
      </label>
    );
  }
  function chooseHeader(matrix: Grid, index: number) {
    setAt(index);
    const header = matrix[index] || [];
    const next = defaultColumns(header, mode);
    setCols(next);
    if (mode === "packing") {
      const detected = defaultPackingSelections(header, next.expected);
      setPackingSelections(detected.length ? detected : [{ index: -1, includeInPacking: true }]);
    }
    setChecked(false);
  }
  function show(matrix: Grid) {
    setGrid(matrix);
    setEnd(matrix.length);
    chooseHeader(matrix, headerIndex(matrix));
  }
  async function read(bytes: ArrayBuffer, name: string, csv: boolean) {
    if (bytes.byteLength > 8 * 1024 * 1024)
      throw Error("請選擇小於 8 MB 的檔案。");
    if (csv) {
      setBook(null);
      setTab("CSV");
      show(csvGrid(new TextDecoder().decode(bytes)));
    } else {
      const XLSX = await import("xlsx"),
        wb = XLSX.read(bytes, {
          type: "array",
          cellHTML: false,
          cellStyles: false,
          cellNF: true,
        });
      const first = wb.SheetNames[0];
      if (!first) throw Error("找不到分頁。");
      const matrix = await workbookGrid(wb, first);
      setBook(wb);
      setTab(first);
      show(matrix);
    }
    setSource(name);
  }
  async function load(input?: File) {
    setError("");
    setLoading(true);
    setChecked(false);
    setGrid([]);
    setSource("");
    setBook(null);
    try {
      if (input) {
        if (input.size > 8 * 1024 * 1024) throw Error("檔案超過 8 MB。");
        await read(
          await input.arrayBuffer(),
          input.name,
          /\.csv$/i.test(input.name),
        );
      } else {
        const trimmed = url.trim();
        const res = await fetch(
          "/api/sheet-products?url=" + encodeURIComponent(trimmed),
        );
        if (!res.ok) throw Error((await res.json()).error);
        await read(await res.arrayBuffer(), trimmed, false);
      }
    } catch (e) {
      setError((e as Error).message || "無法讀取清單。");
    } finally {
      setLoading(false);
      if (file.current) file.current.value = "";
    }
  }
  async function changeTab(name: string) {
    if (!book) return;
    setTab(name);
    setError("");
    setChecked(false);
    setLoading(true);
    setGrid([]);
    try {
      show(await workbookGrid(book, name));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }
  async function submit() {
    const mapping = Object.fromEntries(
      fields(mode).map((k) => [
        k,
        cols[k] >= 0 ? colName(cols[k]) + " · " + header[cols[k]]?.text : null,
      ]),
    );
    setSubmitting(true);
    try {
      await onStart({
        title: title.trim(),
        asOf: asOf
          ? new Date(asOf + ":00+08:00").toISOString()
          : new Date().toISOString(),
        source,
        sheet: tab,
        mapping: {
          headerRow: at + 1,
          lastRow: end,
          ...mapping,
          ...parsed.locationMapping,
        },
        items: parsed.items,
        location,
        quantityColumns: parsed.quantityColumns,
      });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSubmitting(false);
    }
  }
  return (
    <section className="panel import-list">
      <h2>{mode === "packing" ? "匯入活動備貨清單" : mode === "inventory" ? "載入盤點清單" : "匯入活動用貨"}</h2>
      <fieldset disabled={loading || locked || submitting}>
        <form
          className="inline"
          onSubmit={(e) => {
            e.preventDefault();
            void load();
          }}
        >
          <label>
            Google Sheets 連結
            <input
              type="url"
              required
              value={url}
              placeholder="https://docs.google.com/spreadsheets/…"
              onChange={(e) => setUrl(e.target.value)}
            />
          </label>
          <button>讀取試算表</button>
        </form>
        <label className="file-label">
          或上傳 Excel／CSV
          <input
            type="file"
            accept=".xlsx,.csv"
            ref={file}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void load(f);
            }}
          />
        </label>
        {source && !source.startsWith("https://") && (
          <p className="muted source">已讀取 {source}</p>
        )}
        {book && (
          <label>
            分頁
            <select
              value={tab}
              onChange={(e) => void changeTab(e.target.value)}
            >
              {book.SheetNames.map((n) => (
                <option key={n}>{n}</option>
              ))}
            </select>
          </label>
        )}
        {!!grid.length && (
          <>
            {mode === "packing" ? (
              <div className="packing-columns">
                <h3>要匯入的數量欄</h3>
                <p className="muted">只匯入 1 件以上的數量。歸還欄可選「只供核對」。</p>
                {packingSelections.map((selected, position) => (
                  <div className="packing-column" key={position}>
                    <label>
                      數量欄 {position + 1}
                      <select aria-label={"數量欄 " + (position + 1)} value={selected.index} onChange={(event) => {
                        const index = Number(event.target.value);
                        setPackingSelections((previous) => previous.map((column, i) =>
                          i === position
                            ? { index, includeInPacking: !isReturnColumn(header[index]?.text ?? ""),
                              taiwan: isTaiwanPackingColumn(header[index]?.text ?? "") }
                            : column));
                      }}>
                        <option value={-1}>請選擇欄位</option>
                        {header.map((cell, index) => (
                          <option value={index} key={index} disabled={
                            packingSelections.some((column, i) => i !== position && column.index === index) ||
                            productFields.some((field) => cols[field] === index)
                          }>
                            {colName(index)} · {cell.text || "無欄名"}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      用途
                      <select aria-label={"數量欄 " + (position + 1) + " 的用途"}
                        value={selected.includeInPacking ? selected.taiwan ? "taiwan" : "pack" : "reference"}
                        onChange={(event) => {
                          const { value } = event.target;
                          setPackingSelections((previous) => previous.map((column, i) =>
                            i === position ? { ...column, includeInPacking: value !== "reference", taiwan: value === "taiwan" } : column));
                        }}>
                        <option value="pack">計入裝箱件數</option>
                        <option value="taiwan">台灣倉庫備貨</option>
                        <option value="reference">只供核對</option>
                      </select>
                    </label>
                    {packingSelections.length > 1 && (
                      <button type="button"
                        aria-label={"移除數量欄 " + (position + 1)}
                        onClick={() => setPackingSelections((previous) => previous.filter((_, i) => i !== position))}>
                        移除
                      </button>
                    )}
                  </div>
                ))}
                <button type="button"
                  disabled={packingSelections.some(({ index }) => index < 0) ||
                    !header.some((_, index) => !productFields.some((field) => cols[field] === index) &&
                      !packingSelections.some((column) => column.index === index))}
                  onClick={() => setPackingSelections((previous) => [...previous, { index: -1, includeInPacking: true }])}>
                  新增數量欄
                </button>
              </div>
            ) : <div className="field-grid">{quantityFields.map(columnSelect)}</div>}
            <details open={cols.id < 0 || cols.name < 0 || undefined}>
              <summary>調整商品欄位與匯入範圍</summary>
              <div className="field-grid">
                <label>
                  欄名所在列
                  <select
                    value={at}
                    onChange={(e) => chooseHeader(grid, Number(e.target.value))}
                  >
                    {grid.slice(0, 30).map((r, i) => (
                      <option key={i} value={i}>
                        {i + 1} ·{" "}
                        {r
                          .filter((c) => c.text)
                          .slice(0, 3)
                          .map((c) => c.text)
                          .join(" ／ ")}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  讀取到第幾列
                  <input
                    type="number"
                    inputMode="numeric"
                    min={at + 2}
                    max={grid.length}
                    value={end || ""}
                    onChange={(e) => {
                      setEnd(Number(e.target.value));
                      setChecked(false);
                    }}
                  />
                </label>
                <div className="field-grid">
                  {productFields.map(columnSelect)}
                </div>
              </div>
            </details>
            {problems.length > 0 && (
              <div className="notice warning" role="alert">
                {problems.slice(0, 5).map((s, i) => (
                  <p key={i}>{s}</p>
                ))}
                {problems.length > 5 && (
                  <small>共 {problems.length} 個問題</small>
                )}
              </div>
            )}
            {!!parsed.warnings.length && (
              <details>
                <summary>{parsed.warnings.length} 筆提醒</summary>
                {parsed.warnings.map((s, i) => (
                  <p key={i}>{s}</p>
                ))}
              </details>
            )}
            {mode === "inventory" ? (
              <details>
                <summary>盤點名稱與基準時間</summary>
                <div className="field-grid">
                  <label>
                    盤點名稱
                    <input
                      value={title}
                      onChange={(e) => setTitle(e.target.value)}
                    />
                  </label>
                  <label>
                    盤點基準時間（台灣）
                    <input
                      type="datetime-local"
                      value={asOf}
                      onChange={(e) => setAsOf(e.target.value)}
                    />
                    <small>留白使用開始盤點的時間。</small>
                  </label>
                </div>
              </details>
            ) : mode === "event" && (
              <>
                <label>
                  這批用貨的基準時間（台灣）
                  <input
                    type="datetime-local"
                    value={asOf}
                    onChange={(e) => {
                      setAsOf(e.target.value);
                      setChecked(false);
                    }}
                  />
                </label>
                <label>
                  這批日本來貨目前的位置
                  <select
                    value={location}
                    onChange={(e) => {
                      setLocation(e.target.value);
                      setChecked(false);
                    }}
                  >
                    <option value="warehouse">台灣倉庫</option>
                    <option value="site">活動現場</option>
                  </select>
                  <small>
                    若同批分放兩地，先匯入商品清單，再逐項登記實際位置。
                  </small>
                </label>
              </>
            )}
            {mode === "event" && (
              <label className="check">
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={(e) => setChecked(e.target.checked)}
                />
                我已核對來貨位置、實際取用數及歸還欄位。
              </label>
            )}
            <button
              className="primary"
              onClick={() => void submit()}
              disabled={
                (mode === "event" && !checked) ||
                !!parsed.errors.length ||
                !Number.isInteger(end) ||
                end < at + 2 ||
                end > grid.length ||
                (mode === "event" && !asOf) ||
                !title.trim()
              }
            >
              {mode === "packing" ? "確認匯入備貨清單" : mode === "inventory" ? "確認清單並開始盤點" : "建立活動明細"}
            </button>
            {!!parsed.items.length && (
              <>
                <h3>預覽 · {parsed.items.length} 個品項</h3>
                {parsed.locationMapping.locationColumns && (
                  <p>
                    各地參考 ·{" "}
                    {parsed.locationMapping.locationColumns.join(" ／ ")}
                  </p>
                )}
                <ul className="preview">
                  {parsed.items.slice(0, 3).map((p, i) => (
                    <li key={i}>
                      <strong>{p.name}</strong> · {p.color || "未提供"}／
                      {p.size || "未提供"}
                      <br />
                      <small>
                        {p.id}　
                        {mode === "packing" ? p.packingQuantities?.flatMap((quantity, index) =>
                          quantity > 0 ? [packingColumnName(header, packingSelections[index].index) + " " + quantity + " 件"] : [],
                        ).join(" ／ ")
                          : mode === "inventory"
                          ? "參考 " + (p.expected ?? "未提供")
                          : "日本 " +
                            (p.japan ?? "—") +
                            "／台灣 " +
                            (p.taiwan ?? "—") +
                            "／應還 " +
                            (p.planned ?? "待確認")}
                      </small>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </>
        )}
      </fieldset>
      {loading && <p role="status">正在讀取清單…</p>}
      {error && (
        <p className="notice warning" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
