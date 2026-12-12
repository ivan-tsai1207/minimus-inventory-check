"use client";
import Link from "next/link";
import { useMemo, useState } from "react";
import { boxPath } from "@/lib/warehouse/boxes";
import {
  countLabel,
  countState,
  difference,
  matches,
  pendingReview,
  referenceLocations,
  signed,
} from "@/lib/warehouse/model";
import type { Count, CountRow, ProductBoxLocation, ProductIdentity } from "@/lib/warehouse/model";
import { countTables, saveWorkbook } from "@/lib/warehouse/export";
import RowLog from "./RowLog";
import { ProductPhotoButton } from "./ProductPhoto";
import ProductSearch from "./ProductSearch";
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
export function ProductTitle<T extends ProductIdentity>({
  row,
  onPhotoOpen,
  eager = false,
}: {
  row: T;
  onPhotoOpen?: (row: T) => void;
  eager?: boolean;
}) {
  const label = (
    <>
      <strong>{row.product_name}</strong>
      <div>
        {row.color || "顏色未提供"} ／ {row.size || "尺寸未提供"}
      </div>
      <small className="mono">{row.product_id}</small>
    </>
  );
  if (!onPhotoOpen || !row.photo_version) {
    return <div className="product-heading">{label}</div>;
  }
  return (
    <div className="product-heading with-photo">
      <ProductPhotoButton
        key={row.product_id + ":" + row.photo_version}
        row={row}
        eager={eager}
        onOpen={() => onPhotoOpen(row)}
      />
      <div>{label}</div>
    </div>
  );
}
function ProductBoxes({ locations }: { locations: ProductBoxLocation[] }) {
  function boxLink(box: ProductBoxLocation) {
    return (
      <Link href={boxPath(box.id)} prefetch={false}>
        {box.label}
        {locations.some((other) => other.id !== box.id && other.label === box.label) && "（" + box.location + "）"}
        {" · "}{box.qty} 件{box.draft && "（盤點中）"}
      </Link>
    );
  }
  return (
    <div className="stock-boxes">
      <small>所在箱</small>
      <div>
        <ul aria-label="所在箱"><li>{boxLink(locations[0])}</li></ul>
        {locations.length > 1 && (
          <details className="stock-more-boxes">
            <summary>另有 {locations.length - 1} 箱</summary>
            <ul aria-label="其他所在箱">
              {locations.slice(1).map((box) => <li key={box.id}>{boxLink(box)}</li>)}
            </ul>
          </details>
        )}
      </div>
    </div>
  );
}
export function CountRows({
  rows,
  sourceMapping,
  onEdit,
  onPhotoOpen,
  onAdd,
  locked = false,
}: {
  rows: CountRow[];
  sourceMapping: Count["source_mapping"];
  onEdit?: (r: CountRow) => void;
  onPhotoOpen?: (r: CountRow) => void;
  onAdd?: (code: string) => void;
  locked?: boolean;
}) {
  const [query, setQuery] = useState(""),
    [filter, setFilter] = useState("全部"),
    [limit, setLimit] = useState(35);
  const filtered = useMemo(
    () =>
      rows.filter(
        (r) =>
          (!query.trim() || matches(r, query)) &&
          (filter === "全部" ||
            (filter === "未盤點" && !r.counted) ||
            (filter === "有差異" && (difference(r) ?? 0) !== 0) ||
            (filter === "待確認" && pendingReview(r))),
      ),
    [rows, query, filter],
  );
  const locations = useMemo(
    () => referenceLocations(sourceMapping),
    [sourceMapping],
  );
  return (
    <section className="panel stock-panel">
      <div className="bar">
        <h2>商品明細</h2>
        <div className="bar">
          <span className="muted">{filtered.length} 個品項</span>
          {onAdd && <button type="button" disabled={locked}
            onClick={() => onAdd(/^[\w-]+$/.test(query.trim()) ? query.trim() : "")}>新增商品</button>}
        </div>
      </div>
      <div className="inline stock-filters">
        <ProductSearch label="搜尋商品" placeholder="品名、ID、顏色或尺寸" value={query}
          onChange={(value) => { setQuery(value); setLimit(35); }} />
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
      <ul
        className={
          onEdit
            ? "product-list stock-list editable"
            : "product-list stock-list"
        }
      >
        {filtered.slice(0, limit).map((r) => (
          <li key={r.id} className="stock-row">
            <ProductTitle row={r} onPhotoOpen={onPhotoOpen} />
            <span
              className={
                "tag stock-status " +
                (pendingReview(r) ? "warn" : r.counted ? "live" : "")
              }
            >
              {countState(r)}
            </span>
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
            {!!r.box_locations?.length && <ProductBoxes locations={r.box_locations} />}
            {locations.names.length > 0 && (
              <small className="location-stock">
                各地參考 ·{" "}
                {locations.names
                  .map((name) => {
                    const qty = locations.quantity(r.product_id, name);
                    return name + " " + (qty === null ? "未填" : qty + " 件");
                  })
                  .join(" ／ ")}
              </small>
            )}
            {r.note && <p className="stock-note">備註 · {r.note}</p>}
            {onEdit && (
              <button
                className="stock-edit"
                disabled={locked}
                onClick={() => onEdit(r)}
              >
                {pendingReview(r) ? "核對商品" : "修改數量或備註"}
              </button>
            )}
            {(r.counted || r.last_edited_at) && <RowLog id={r.id} />}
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
