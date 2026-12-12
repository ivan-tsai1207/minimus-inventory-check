"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { boxPath, type BoxSnapshot } from "@/lib/warehouse/boxes";
import { matches, stockLocations, taipei } from "@/lib/warehouse/model";
import { useWorkspace } from "@/lib/warehouse/useWorkspace";
import SaveState from "../../components/SaveState";
import ImportList from "../../components/ImportList";
import { ProductTitle } from "../../components/CountRows";
import ProductSearch, { resolveWorkspaceBarcode } from "../../components/ProductSearch";
import BoxLabel, { type LabelBox } from "./BoxLabel";

const status = { draft: "盤點中", confirmed: "本輪已完成", pending: "本輪未盤" };

export default function BoxList({ actor, initial, writable }: {
  actor: string;
  initial: BoxSnapshot;
  writable: boolean;
}) {
  const eventId = initial.event?.id;
  const ws = useWorkspace(eventId ? "packing" : "boxes", actor, initial, eventId);
  const data = ws.data ?? initial;
  const router = useRouter();
  const [adding, setAdding] = useState(false);
  const [importing, setImporting] = useState(false);
  const [quantityFilter, setQuantityFilter] = useState(-1);
  const [query, setQuery] = useState("");
  const [created, setCreated] = useState<{ label: string; location?: string } | null>(null);
  const [selecting, setSelecting] = useState(false);
  const [checked, setChecked] = useState(new Set<string>());
  const [printing, setPrinting] = useState<LabelBox[] | null>(null);
  const boxes = data.boxes ?? [];
  const printable = boxes.filter((box) => box.confirmed_at);
  const selected = printable.filter((box) => checked.has(box.id));
  const allSelected = printable.length > 0 && selected.length === printable.length;
  const event = data.event;
  const canWrite = writable && !event?.archived_at;
  const quantityColumns = data.plan?.quantity_columns ?? [];
  const effectiveFilter = quantityColumns[quantityFilter] ? quantityFilter : -1;
  const checklist = (data.checklist ?? []).filter((item) =>
    matches(item, query) && (effectiveFilter < 0 || (item.quantities?.[effectiveFilter] ?? 0) > 0));

  useEffect(() => {
    if (!created) return;
    const box = data.boxes?.find((entry) =>
      entry.label === created.label && entry.location === created.location);
    if (box) router.push(boxPath(box.id, eventId));
  }, [created, eventId, router, data.boxes]);

  if (!ws.data) return <main className="work"><h1>找不到箱子清單</h1><Link href={eventId ? "/event" : "/inventory"}>返回</Link></main>;
  if (printing) {
    return (
      <main className="work box-print-view">
        <BoxLabel boxes={printing} batch eventId={eventId} onClose={() => setPrinting(null)} />
      </main>
    );
  }

  return (
    <main className="work">
      <Link className="work-link" href={eventId ? "/event/" + eventId : "/inventory"}>
        {eventId ? "返回活動用貨" : "返回庫存盤點"}
      </Link>
      <header className="page-head">
        <div>{event && <p className="kicker">{event.name}</p>}<h1>{event ? "備貨清單與裝箱" : "按箱盤點"}</h1></div>
        {canWrite && !adding && !selecting && (
          <div className="actions">
            {!importing && <button className="primary" onClick={() => setAdding(true)}>新增箱子</button>}
            {event && (
              <button type="button" aria-expanded={importing} onClick={() => setImporting(!importing)}>
                {importing ? "關閉匯入" : data.plan ? "重新匯入備貨清單" : "匯入備貨清單"}
              </button>
            )}
          </div>
        )}
      </header>
      <SaveState {...ws} />
      {adding && (
        <section className="panel">
          <h2>新增箱子</h2>
          <form onSubmit={async (submission) => {
            submission.preventDefault();
            const fields = new FormData(submission.currentTarget);
            const entry = {
              label: String(fields.get("label")).trim(),
              location: event ? undefined : String(fields.get("location")),
            };
            if (await ws.send("create", entry)) setCreated(entry);
          }}>
            <div className="field-grid">
              <label>外箱名稱
                <input autoFocus name="label" placeholder="BOX-001" maxLength={24} spellCheck={false} required />
              </label>
              {!event && <label>存放地點
                <select name="location">
                  {stockLocations.map((location) => <option key={location}>{location}</option>)}
                </select>
              </label>}
            </div>
            <div className="actions">
              <button className="primary" disabled={ws.locked || !!created}>建立箱子</button>
              <button type="button" disabled={ws.locked} onClick={() => setAdding(false)}>取消</button>
            </div>
          </form>
        </section>
      )}
      {event && importing && (
        <ImportList mode="packing" locked={ws.locked} onStart={async ({ items, quantityColumns }) => {
          const saved = await ws.send("import", {
            quantityColumns,
            items: items.map(({ id, name, color, size, barcode, expected, packingQuantities }) => ({
              id, name, color, size, barcode, expected, quantities: packingQuantities,
            })),
            version: data.plan?.version ?? 0,
          });
          if (saved) {
            setImporting(false);
            setQuantityFilter(-1);
          }
          return saved;
        }} />
      )}
      <section className="panel">
        <div className="bar">
          <h2>選擇箱子</h2>
          {!selecting && !adding && !importing && printable.length > 0 && (
            <button onClick={() => setSelecting(true)}>批次列印 QR 標籤</button>
          )}
        </div>
        {selecting && (
          <div className="box-select-bar bar">
            <strong role="status">已選 {selected.length} 箱</strong>
            <div className="actions">
              <button onClick={() => setChecked(new Set(allSelected ? [] : printable.map((box) => box.id)))}>
                {allSelected ? "取消全選" : "全選已確認的箱子"}
              </button>
              <button className="primary" disabled={!selected.length} onClick={() => setPrinting(selected)}>
                預覽列印
              </button>
              <button onClick={() => { setChecked(new Set()); setSelecting(false); }}>取消</button>
            </div>
          </div>
        )}
        {!boxes.length && <p className="muted">{event && data.plan ? "新增一個箱子即可開始掃碼裝箱。" : "目前還沒有箱子。"}</p>}
        {(event ? [undefined] : stockLocations).map((location) => {
          const stored = boxes.filter((box) => box.location === location);
          if (!stored.length) return null;
          return (
            <section className="box-location" key={location ?? "event"}>
              {location && <h3>{location}</h3>}
              <ul className="box-list">
                {stored.map((box) => {
                  const updated = box.updated_at === undefined ? box.confirmed_at : box.updated_at;
                  return (
                    <li key={box.id}>
                      {selecting ? (
                        <label className="box-check">
                          <input type="checkbox" aria-label={box.location ? box.label + " · " + box.location : box.label}
                            disabled={!box.confirmed_at} checked={!!box.confirmed_at && checked.has(box.id)}
                            onChange={(event) => {
                              const isChecked = event.currentTarget.checked;
                              setChecked((previous) => {
                                const next = new Set(previous);
                                if (isChecked) next.add(box.id);
                                else next.delete(box.id);
                                return next;
                              });
                            }} />
                          <strong>{box.label}</strong>
                          {!box.confirmed_at && <small>尚無箱內清單</small>}
                        </label>
                      ) : (
                        <Link href={boxPath(box.id, eventId)}>
                          <strong>{box.label}</strong>
                          <span>{data.session ? status[box.progress] : box.confirmed_at ? "已確認" : "待盤點"}</span>
                          {box.item_count !== undefined || updated ? (
                            <div className="box-list-meta">
                              {box.item_count !== undefined && (
                                <span>{box.item_count} 個品項 · {box.piece_count} 件</span>
                              )}
                              {updated && <time dateTime={updated}>更新 {taipei(updated)}</time>}
                            </div>
                          ) : <small>尚無箱內清單</small>}
                        </Link>
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })}
      </section>
      {event && !importing && (
        <section className="panel" aria-label="本場備貨清單">
          <div className="bar">
            <h2>本場備貨清單</h2>
          </div>
          {data.plan ? (
            <>
              <ProductSearch label="搜尋備貨商品" placeholder="品名、商品 ID、顏色或尺寸" value={query}
                onChange={setQuery}
                resolveCode={(code) => resolveWorkspaceBarcode("/api/workspace/packing?eventId=" + event.id, code)} />
              {quantityColumns.length > 1 && (
                <label className="packing-filter">
                  按數量欄篩選
                  <select aria-label="按數量欄篩選" value={effectiveFilter} onChange={(e) => setQuantityFilter(Number(e.target.value))}>
                    <option value={-1}>全部品項</option>
                    {quantityColumns.map((column, index) => <option value={index} key={index}>{column.name}</option>)}
                  </select>
                </label>
              )}
              {!checklist.length && <p className="muted">沒有符合的品項。</p>}
              <ul className="box-items" aria-label="備貨品項">
                {checklist.map((item) => {
                  const quantities = item.quantities ?? [];
                  return (
                    <li key={item.id}>
                      <ProductTitle row={item} />
                      <div className="packing-tally">
                        {item.expected === null ? (
                          <span>{quantities.length ? "只供核對" : "清單外"}</span>
                        ) : <span>預計帶出 {item.expected} 件</span>}
                        {(item.expected !== null || item.qty > 0) && <strong>已裝箱 {item.qty} 件</strong>}
                        {item.expected !== null && item.qty !== item.expected && (
                          <span>{item.qty < item.expected ? "還差 " : "多裝 "}{Math.abs(item.qty - item.expected)} 件</span>
                        )}
                      </div>
                      {quantityColumns.length > 0 && quantities.length > 0 && (
                        <div className="packing-breakdown">
                          {quantityColumns.map((column, index) => quantities[index] > 0 && (
                            <span key={index}>{column.name} <strong>{quantities[index]} 件</strong></span>
                          ))}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            </>
          ) : <p className="muted">匯入商品 ID、品名和預計帶出件數，即可開始裝箱核對。</p>}
        </section>
      )}
    </main>
  );
}
