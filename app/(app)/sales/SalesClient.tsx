"use client";

import Link from "next/link";
import { useState } from "react";
import { boxPath } from "@/lib/warehouse/boxes";
import { taipei } from "@/lib/warehouse/model";
import { saleState, type SaleOrder, type SalesSnapshot } from "@/lib/warehouse/sales";
import { useWorkspace } from "@/lib/warehouse/useWorkspace";
import SaveState from "../components/SaveState";
import NewSale from "./NewSale";
import SaleDetail from "./SaleDetail";

type Filter = "open" | "sold" | "cancelled";
const filters: { id: Filter; label: string; empty: string }[] = [
  { id: "open", label: "待處理", empty: "目前沒有待揀貨或待交付的出庫單。" },
  { id: "sold", label: "已售出", empty: "目前沒有已售出的出庫單。" },
  { id: "cancelled", label: "已取消", empty: "目前沒有已取消的出庫單。" },
];

async function lookup(query: string): Promise<SalesSnapshot> {
  const response = await fetch("/api/workspace/sales?" + query, { cache: "no-store" });
  if (!response.ok) throw new Error("無法讀取出庫單。");
  return (await response.json()).data;
}

export default function SalesClient({ initial, actor, writable, sourceBox, sourceSku }: {
  initial: SalesSnapshot;
  actor: string;
  writable: boolean;
  sourceBox?: string;
  sourceSku?: string;
}) {
  const ws = useWorkspace("sales", actor, initial);
  const [creating, setCreating] = useState(writable && !!sourceSku);
  const [filter, setFilter] = useState<Filter>("open");
  const [selected, setSelected] = useState<SaleOrder | null>(null);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SaleOrder[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState("");
  const order = ws.data.orders.find((item) => item.id === selected?.id) ?? selected;
  const list = results ?? ws.data.orders.filter((item) => item.status === filter);
  return <main className="work">
    <header className="page-head">
      <h1>銷售出庫</h1>
      {writable && !creating && !order &&
        <button className="primary" onClick={() => setCreating(true)}>建立出庫單</button>}
    </header>
    <SaveState {...ws} />
    {error && <p className="notice" role="alert">{error}</p>}
    {creating && <>
      {sourceBox && <Link className="work-link" href={boxPath(sourceBox)}>返回來源箱</Link>}
      <NewSale stock={ws.data.stock} send={ws.send} locked={ws.locked} sourceBox={sourceBox} sourceSku={sourceSku}
        onClose={() => { setCreating(false); setFilter("open"); setResults(null); }} />
    </>}
    {order && <SaleDetail key={order.id} order={order} boxes={ws.data.boxes} locked={ws.locked} writable={writable}
      send={async (action, data) => {
        const saved = await ws.send(action, { order: order.id, ...data });
        if (saved && (action !== "pick" || !ws.data.orders.some((item) => item.id === order.id))) {
          try {
            const snapshot = await lookup("saleId=" + order.id);
            const updated = snapshot.orders[0];
            if (updated) {
              setSelected(updated);
              setResults((old) => old?.map((item) => item.id === updated.id ? updated : item) ?? null);
              setFilter(updated.status);
            }
          } catch {
            setError("這次操作已儲存。重新開啟出庫單可確認最新紀錄。");
          }
        }
        return saved;
      }}
      loadHistory={async () => (await lookup("saleId=" + order.id)).orders[0]?.logs ?? []}
      onClose={() => { setSelected(null); setError(""); }} />}
    {!creating && !order && <section className="panel">
      <div className="actions" aria-label="出庫單狀態">
        {filters.map((item) => <button key={item.id} aria-pressed={results === null && filter === item.id}
          className={results === null && filter === item.id ? "primary" : undefined}
          onClick={() => { setFilter(item.id); setResults(null); setQuery(""); setError(""); }}>{item.label}</button>)}
      </div>
      <form className="inline" onSubmit={async (event) => {
        event.preventDefault();
        if (!query.trim()) { setResults(null); return; }
        setSearching(true);
        setError("");
        try { setResults((await lookup("q=" + encodeURIComponent(query.trim()))).orders); }
        catch { setError("無法搜尋出庫單，請重試。"); }
        finally { setSearching(false); }
      }}>
        <label>查找出庫單
          <input placeholder="出庫單號、訂單編號或備註" value={query} maxLength={120} onChange={(e) => {
            setQuery(e.target.value);
            if (!e.target.value.trim()) setResults(null);
          }} />
        </label>
        <button disabled={searching || !query.trim()}>{searching ? "搜尋中…" : "搜尋"}</button>
      </form>
      {list.length ? <ul className="event-links sale-list">
        {list.map((item) => <li key={item.id}>
          <button onClick={() => { setSelected(item); setError(""); }}>
            <span>
              <strong>SO-{item.number}{item.reference && " · " + item.reference}</strong>
              <small>{taipei(item.created_at)} · {item.lines.reduce((qty, line) => qty + line.qty, 0)} 件</small>
            </span>
            <span className="tag">{saleState(item)}</span>
          </button>
        </li>)}
      </ul> : <p className="muted" role="status">{results ? "找不到符合的出庫單。" : filters.find((item) => item.id === filter)?.empty}</p>}
    </section>}
  </main>;
}
