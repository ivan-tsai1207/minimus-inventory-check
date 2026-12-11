"use client";
import { useState } from "react";
import {
  countLabel,
  countState,
  difference,
  matches,
  pendingReview,
  referenceLocations,
  signed,
} from "@/lib/warehouse/model";
import type { Count, CountRow } from "@/lib/warehouse/model";
import { countTables, saveWorkbook } from "@/lib/warehouse/export";
import RowLog from "./RowLog";
export function ExportCount({
  s,
  disabled = false,
}: {
  s: Count;
  disabled?: boolean;
}) {
  const [error, setError] = useState(""),
    [working, setWorking] = useState(false);
  async function download() {
    setWorking(true);
    setError("");
    try {
      const res = await fetch("/api/workspace/inventory?id=" + s.id, {
        cache: "no-store",
      });
      if (!res.ok) throw Error();
      const { data } = await res.json();
      if (!data) throw Error();
      await saveWorkbook(
        data.title + "-" + countLabel[(data as Count).status],
        countTables(data),
      );
    } catch {
      setError("無法取得已儲存的盤點結果，請再試一次。");
    } finally {
      setWorking(false);
    }
  }
  return (
    <>
      <button disabled={disabled || working} onClick={() => void download()}>
        {working ? "正在匯出…" : "匯出 Excel"}
      </button>
      {error && <p role="alert">{error}</p>}
    </>
  );
}
export function ProductTitle({ row }: { row: CountRow }) {
  return (
    <div className="product-heading">
      <strong>{row.product_name}</strong>
      <div>
        {row.color || "顏色未提供"} ／ {row.size || "尺寸未提供"}
      </div>
      <small className="mono">{row.product_id}</small>
    </div>
  );
}
export function CountRows({
  rows,
  sourceMapping,
  onEdit,
  locked = false,
}: {
  rows: CountRow[];
  sourceMapping: Count["source_mapping"];
  onEdit?: (r: CountRow) => void;
  locked?: boolean;
}) {
  const [query, setQuery] = useState(""),
    [filter, setFilter] = useState("全部"),
    [limit, setLimit] = useState(35);
  const filtered = rows.filter(
    (r) =>
      matches(r, query) &&
      (filter === "全部" ||
        (filter === "未盤點" && !r.counted) ||
        (filter === "有差異" && (difference(r) ?? 0) !== 0) ||
        (filter === "待確認" && pendingReview(r))),
  );
  const locations = referenceLocations(sourceMapping);
  return (
    <section className="panel">
      <div className="bar">
        <h2>商品明細</h2>
        <span className="muted">{filtered.length} 個品項</span>
      </div>
      <div className="inline">
        <label>
          搜尋商品
          <input
            type="search"
            placeholder="品名、ID、顏色或尺寸"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setLimit(35);
            }}
          />
        </label>
        <label>
          顯示
          <select
            value={filter}
            onChange={(e) => {
              setFilter(e.target.value);
              setLimit(35);
            }}
          >
            {["全部", "未盤點", "有差異", "待確認"].map((f) => (
              <option key={f}>{f}</option>
            ))}
          </select>
        </label>
      </div>
      <ul className="product-list">
        {filtered.slice(0, limit).map((r) => (
          <li key={r.id}>
            <div className="bar">
              <ProductTitle row={r} />
              <span className={"tag " + (pendingReview(r) ? "warn" : "")}>
                {countState(r)}
              </span>
            </div>
            <dl className="quantities">
              <div>
                <dt>參考</dt>
                <dd>{r.expected_qty ?? "未提供"}</dd>
              </div>
              <div>
                <dt>實盤</dt>
                <dd>{r.counted ? r.qty : "未盤"}</dd>
              </div>
              <div>
                <dt>差異</dt>
                <dd>{signed(difference(r))}</dd>
              </div>
            </dl>
            {locations.names.length > 0 && (
              <small>
                各地參考 ·{" "}
                {locations.names
                  .map((name) => {
                    const qty = locations.quantity(r.product_id, name);
                    return name + " " + (qty === null ? "未填" : qty + " 件");
                  })
                  .join(" ／ ")}
              </small>
            )}
            {r.note && <p>備註 · {r.note}</p>}
            {(r.counted || r.last_edited_at) && <RowLog id={r.id} />}
            {onEdit && (
              <button disabled={locked} onClick={() => onEdit(r)}>
                {pendingReview(r) ? "核對商品" : "修改數量或備註"}
              </button>
            )}
          </li>
        ))}
      </ul>
      {!filtered.length && <p className="muted">沒有符合的品項。</p>}
      {limit < filtered.length && (
        <button onClick={() => setLimit(limit + 35)}>顯示更多</button>
      )}
    </section>
  );
}
