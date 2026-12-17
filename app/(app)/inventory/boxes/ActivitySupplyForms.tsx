"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { eventBoxesPath, type BoxItem, type WarehouseBox } from "@/lib/warehouse/boxes";
import type { ActivitySummary } from "@/lib/warehouse/activity";
import type { ProductIdentity } from "@/lib/warehouse/model";
import ProductSearch from "../../components/ProductSearch";
import { ProductTitle } from "../../components/CountRows";

type Save = (fields: Record<string, unknown>) => Promise<boolean>;

async function load<T>(path: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch("/api/workspace/" + path, { cache: "no-store", signal });
  if (!response.ok) throw Error();
  return (await response.json()).data;
}

export function TransferActivity({ source, item, total, locked, save, onClose }: {
  source: WarehouseBox;
  item?: BoxItem;
  total: number;
  locked: boolean;
  save: Save;
  onClose: () => void;
}) {
  const [events, setEvents] = useState<ActivitySummary[] | null>(null);
  const [eventId, setEventId] = useState("");
  const [targets, setTargets] = useState<WarehouseBox[] | null>(null);
  const [targetId, setTargetId] = useState("");
  const [qty, setQty] = useState("1");
  const [eventError, setEventError] = useState(false);
  const [targetError, setTargetError] = useState(false);
  const [retry, setRetry] = useState(0);
  const [version] = useState(source.revision);
  const target = targets?.find((box) => box.id === targetId);
  const pieces = item ? Number(qty) : total;
  const valid = Number.isInteger(pieces) && pieces >= 1 && pieces <= (item?.qty ?? total);
  const stale = version !== source.revision;
  useEffect(() => {
    const request = new AbortController();
    load<ActivitySummary[]>("events", request.signal)
      .then((data) => setEvents(data.filter((event) => !event.archived_at)))
      .catch(() => { if (!request.signal.aborted) setEventError(true); });
    return () => request.abort();
  }, [retry]);
  useEffect(() => {
    if (!eventId) return;
    const request = new AbortController();
    load<{ boxes: WarehouseBox[] }>("packing?eventId=" + eventId, request.signal)
      .then((data) => setTargets(data.boxes.filter((entry) => entry.progress !== "draft")))
      .catch(() => { if (!request.signal.aborted) setTargetError(true); });
    return () => request.abort();
  }, [eventId, retry]);
  return <section className="panel">
    <div className="bar">
      <h2>{item ? "移入活動用貨" : "整箱移入活動"}</h2>
      <button onClick={onClose}>取消移入</button>
    </div>
    {item ? <ProductTitle row={item} /> : <p>來源箱 <strong>{source.label}</strong> · {total} 件</p>}
    {stale && <p role="alert">箱內清單已更新。請關閉後重新開始移入。</p>}
    {(eventError || targetError) && <div className="actions">
      <p role="alert">無法讀取活動或箱子。</p>
      <button onClick={() => { setEventError(false); setTargetError(false); setRetry((prev) => prev + 1); }}>重新讀取</button>
    </div>}
    {events === null && !eventError && <p className="muted" role="status">正在讀取活動…</p>}
    {events?.length === 0 && <p>目前沒有進行中的活動。<Link className="work-link" href="/event">開啟活動用貨</Link></p>}
    {!!events?.length && <form onSubmit={async (event) => {
      event.preventDefault();
      if (!target || !valid || stale || locked) return;
      await save({ version, eventId: Number(eventId), target: target.id, targetVersion: target.revision,
        ...(item ? { sku: item.product_id, qty: pieces } : { all: true }) });
    }}>
      <div className="field-grid">
        <label>活動
          <select aria-label="活動" required value={eventId} onChange={(event) => {
            setTargetId(""); setTargets(null); setTargetError(false); setEventId(event.target.value);
          }}>
            <option value="">選擇活動</option>
            {events.map((entry) =>
              <option key={entry.id} value={entry.id}>{entry.name}{entry.event_date && " · " + entry.event_date}</option>)}
          </select>
        </label>
        <label>移入活動箱
          <select aria-label="移入活動箱" required disabled={!targets?.length} value={targetId}
            onChange={(event) => setTargetId(event.target.value)}>
            <option value="">{eventId && targets === null && !targetError ? "正在讀取活動箱…" : "選擇活動箱"}</option>
            {targets?.map((entry) => <option key={entry.id} value={entry.id}>{entry.label}</option>)}
          </select>
        </label>
        {item && <label>移入件數
          <input type="number" inputMode="numeric" min={1} max={item.qty} required
            value={qty} onChange={(event) => setQty(event.target.value)} />
        </label>}
      </div>
      {eventId && targets?.length === 0 && <p>沒有可移入的箱子。<Link className="work-link" href={eventBoxesPath(Number(eventId))}>管理活動箱</Link></p>}
      {target && <p>確認後，庫存箱扣除 {pieces} 件，活動箱「{target.label}」增加 {pieces} 件，來源記為台灣取用。</p>}
      <div className="actions">
        <button className="primary" disabled={locked || stale || !target || !valid}>確認移入活動</button>
      </div>
    </form>}
  </section>;
}

export function ReceiveJapan({ eventId, target, locked, save, onClose }: {
  eventId: number;
  target: WarehouseBox;
  locked: boolean;
  save: Save;
  onClose: () => void;
}) {
  const [code, setCode] = useState("");
  const [verified, setVerified] = useState<{ code: string; product: ProductIdentity | null } | null>(null);
  const [searching, setSearching] = useState(false);
  const [loading, setLoading] = useState(false);
  const [lookupError, setLookupError] = useState(false);
  const [sku, setSku] = useState("");
  const [name, setName] = useState("");
  const [color, setColor] = useState("");
  const [size, setSize] = useState("");
  const [qty, setQty] = useState("1");
  const [targetVersion] = useState(target.revision);
  const stale = targetVersion !== target.revision;
  const product = verified?.code === code.trim() ? verified.product : null;
  const ready = verified?.code === code.trim();
  const pieces = Number(qty);
  const eligible = ready && Number.isInteger(pieces) && pieces > 0 && !!(product || name.trim());

  async function verify(value: string) {
    if (!value.trim()) return;
    setLoading(true);
    setLookupError(false);
    try {
      const data = await load<ProductIdentity | null>("packing?eventId=" + eventId + "&supplyCode=" + encodeURIComponent(value.trim()));
      setVerified({ code: value.trim(), product: data });
      setSku(""); setName(""); setColor(""); setSize("");
    } catch {
      setLookupError(true);
      setVerified(null);
    } finally {
      setLoading(false);
    }
  }

  return <section className="panel">
    <div className="bar"><h2>登記日本來貨</h2><button onClick={onClose}>取消登記</button></div>
    <p>活動箱 <strong>{target.label}</strong></p>
    {stale && <p role="alert">箱內清單已更新。請關閉後重新登記來貨。</p>}
    <ProductSearch label="商品 ID 或吊牌條碼" placeholder="輸入或掃描條碼" value={code}
      onChange={setCode} disabled={loading || locked || stale} onOpenChange={setSearching}
      resolveCode={async (value) => { await verify(value); return value; }} />
    <div className="actions">
      <button disabled={!code.trim() || code.length > 200 || loading || searching || locked || stale}
        onClick={() => void verify(code)}>{loading ? "正在辨識…" : "辨識商品"}</button>
    </div>
    {lookupError && <p role="alert">無法核對商品，請重新辨識。</p>}
    {ready && <form onSubmit={async (event) => {
      event.preventDefault();
      if (!eligible || stale || searching || loading || locked) return;
      await save({ targetVersion, code: code.trim(), sku: product?.product_id ?? sku.trim(), name: name.trim(), color: color.trim(),
        size: size.trim(), qty: pieces });
    }}>
      {product ? <ProductTitle row={product} /> : <div className="field-grid">
        <label>商品名<input required maxLength={240} value={name} onChange={(e) => setName(e.target.value)} /></label>
        <label>商品 ID（留空使用吊牌條碼）
          <input maxLength={200} value={sku} onChange={(e) => setSku(e.target.value)} />
        </label>
        <label>顏色<input maxLength={120} value={color} onChange={(e) => setColor(e.target.value)} /></label>
        <label>尺寸<input maxLength={120} value={size} onChange={(e) => setSize(e.target.value)} /></label>
      </div>}
      <label>日本來貨件數
        <input type="number" inputMode="numeric" min={1} max={2147483647} required
          value={qty} onChange={(e) => setQty(e.target.value)} />
      </label>
      <div className="actions">
        <button className="primary" disabled={!eligible || stale || loading || searching || locked}>確認登記日本來貨</button>
      </div>
    </form>}
  </section>;
}
