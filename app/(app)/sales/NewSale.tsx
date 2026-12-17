"use client";

import { useState } from "react";
import { matches } from "@/lib/warehouse/model";
import type { SaleStock } from "@/lib/warehouse/sales";
import type { Send } from "@/lib/warehouse/useWorkspace";
import { ProductTitle } from "../components/CountRows";
import ProductSearch, { resolveWorkspaceBarcode } from "../components/ProductSearch";

type Entry = { box: string; sku: string; qty: number };
const entryKey = (entry: Entry) => JSON.stringify([entry.box, entry.sku]);

export default function NewSale({ stock, locked, send, onClose, sourceBox, sourceSku }: {
  stock: SaleStock[];
  locked: boolean;
  send: Send;
  onClose: () => void;
  sourceBox?: string;
  sourceSku?: string;
}) {
  const [reference, setReference] = useState("");
  const [query, setQuery] = useState(sourceSku || "");
  const [searching, setSearching] = useState(false);
  const [entries, setEntries] = useState<Record<string, Entry>>({});
  const [showMore, setShowMore] = useState(false);
  const selected = Object.values(entries);
  const pieces = selected.reduce((qty, line) => qty + line.qty, 0);
  const available = stock.filter((record) => record.available > 0);
  const found = query.trim() ? available.filter((record) => matches(record, query)) : [];
  const prioritized = [...found.filter((r) => r.box_id === sourceBox), ...found.filter((r) => r.box_id !== sourceBox)];
  const results = showMore ? prioritized : prioritized.slice(0, 12);
  const update = (entry: Entry) => setEntries((previous) => {
    const next = { ...previous };
    if (entry.qty > 0) next[entryKey(entry)] = entry;
    else delete next[entryKey(entry)];
    return next;
  });
  return (
    <section className="panel" aria-labelledby="new-sale">
      <h2 id="new-sale">建立出庫單</h2>
      <form onSubmit={async (event) => {
        event.preventDefault();
        if (!selected.length || selected.length > 50 || locked || searching) return;
        if (await send("create", { reference, items: selected })) onClose();
      }}>
        <label>訂單編號或備註（選填）
          <input value={reference} maxLength={120} onChange={(e) => setReference(e.target.value)} />
        </label>
        <div className="actions">
          <button className="primary" disabled={locked || searching || !selected.length || selected.length > 50}>
            建立並保留 {pieces} 件
          </button>
          <button type="button" onClick={onClose}>關閉</button>
        </div>
        {!!selected.length && <ul className="sale-selected" aria-label="已選商品">
          {selected.map((item) => {
            const source = stock.find((r) => r.box_id === item.box && r.product_id === item.sku);
            return <li key={entryKey(item)}>
              <span>{source?.product_name ?? item.sku} · {source?.box_label ?? "箱子已變更"} · {item.qty} 件</span>
              <button type="button" aria-label={"移除 " + (source?.product_name ?? item.sku) + " " + (source?.box_label ?? "")}
                onClick={() => update({ ...item, qty: 0 })}>移除</button>
            </li>;
          })}
        </ul>}
        {selected.length > 50 && <p className="notice">每張出庫單最多 50 筆來源箱商品。</p>}
        <ProductSearch label="搜尋要出庫的商品" placeholder="品名、商品 ID、顏色或尺寸" value={query}
          onChange={(value) => { setQuery(value); setShowMore(false); }} onOpenChange={setSearching}
          resolveCode={(code) => resolveWorkspaceBarcode("/api/workspace/boxes", code)} />
        {available.length === 0 ? <p className="muted">目前沒有可出庫的已盤點庫存。</p>
          : query.trim() && !found.length && <p className="muted">找不到可出庫的商品。</p>}
        <ul className="box-items">
          {results.map((item) => {
            const source = { box: item.box_id, sku: item.product_id, qty: 0 };
            const key = entryKey(source);
            return <li key={key}>
              <div>
                <ProductTitle row={item} />
                <p className="muted">{item.location} · {item.box_label} · 可用 {item.available} 件</p>
              </div>
              <label>保留件數
                <input type="number" inputMode="numeric" min={0} max={item.available} step={1}
                  value={entries[key]?.qty ?? ""} placeholder="0" disabled={locked || searching}
                  onChange={(e) => {
                    const qty = e.currentTarget.valueAsNumber;
                    update({ ...source, qty: Number.isInteger(qty) ? Math.max(0, Math.min(qty, item.available)) : 0 });
                  }} />
              </label>
            </li>;
          })}
        </ul>
        {prioritized.length > results.length && <button type="button" onClick={() => setShowMore(true)}>顯示全部 {prioritized.length} 筆</button>}
      </form>
    </section>
  );
}
