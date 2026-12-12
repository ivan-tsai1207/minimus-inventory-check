"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import type { ComponentProps } from "react";
import type { EventCount, EventCountRow } from "@/lib/warehouse/activity";
import { signed, taipei } from "@/lib/warehouse/model";
import type { Send } from "@/lib/warehouse/useWorkspace";
import { prepareScanSound } from "@/lib/warehouse/scanSound";
import Camera from "../components/Camera";
import SaveState from "../components/SaveState";
import RestoreUncounted from "../components/RestoreUncounted";

type Props = {
  boxesHref: string;
  pickingItems: number;
  ledgerItems: number;
  count?: EventCount;
  write: boolean;
  send: Send;
  locked: boolean;
  paused: boolean;
  saveStatus: ComponentProps<typeof SaveState>;
  lookupOpen: boolean;
};

export default function EventStockCount({
  boxesHref, pickingItems, ledgerItems, count, write, send, locked, paused, saveStatus, lookupOpen,
}: Props) {
  const [camera, setCamera] = useState(false);
  const [recentSku, setRecentSku] = useState("");
  const [outside, setOutside] = useState("");
  const [editing, setEditing] = useState<{ row: EventCountRow; qty: string } | null>(null);
  const [closing, setClosing] = useState<{
    action: "count_finish" | "count_cancel";
    revision: number;
  } | null>(null);
  const [confirmZero, setConfirmZero] = useState(false);
  const [notice, setNotice] = useState("");
  const [limit, setLimit] = useState(30);
  const active = count?.status === "active";
  const showCamera = camera && active && write && !lookupOpen;
  const rows = count?.rows ?? [];
  const recent = rows.find((row) => row.sku === recentSku);
  const unchecked = rows.filter((row) => row.actual === null).length;
  const total = rows.reduce((sum, row) => sum + (row.actual ?? 0), 0);
  useEffect(() => {
    if (lookupOpen) {
      setCamera(false);
      setOutside("");
    }
  }, [lookupOpen]);

  async function start() {
    prepareScanSound();
    setNotice("");
    if (await send("count_start", {})) {
      setRecentSku("");
      setOutside("");
      setLimit(30);
      setCamera(true);
    }
  }

  async function scan(code: string) {
    if (!count || !active || paused || outside) return;
    const row = rows.find((r) => r.sku === code)
      ?? rows.find((r) => r.codes.includes(code));
    if (row) {
      if (await send("count_scan", { count: count.id, sku: row.sku, code })) {
        setRecentSku(row.sku);
        return true;
      }
    } else {
      setOutside(code);
    }
  }

  async function addScanned() {
    if (!count || !outside) return;
    const code = outside;
    if (await send("count_scan", { count: count.id, code, outside: true })) {
      // The next snapshot contains the new row. Show its result by barcode.
      setRecentSku(code);
    }
    setOutside("");
  }

  async function close() {
    if (!count || !closing) return;
    if (await send(closing.action, { count: count.id, version: closing.revision, confirmZero })) {
      setCamera(false);
      setClosing(null);
      setConfirmZero(false);
    }
  }

  const last = recent ?? rows.find((row) => row.codes.includes(recentSku));
  return (
    <section className="panel" aria-labelledby="event-count-heading">
      <h2 id="event-count-heading">活動掃碼盤點</h2>
      {!count && <p>{pickingItems > 0
        ? "已匯入備貨清單，可直接開始掃碼。"
        : ledgerItems > 0 ? "逐件掃描這場活動的現場用貨和仍在台灣的活動貨品。"
          : "可先匯入備貨清單，或掃描已登記的商品。"}</p>}
      {count && (
        <p className="muted">
          {active ? "盤點中" : "上次完成 " + taipei(count.closed_at)} · 已盤 {rows.length - unchecked}／{rows.length} 個品項 · 實盤 {total} 件
        </p>
      )}
      {notice && <p className="notice" role="status">{notice}</p>}
      {!showCamera && (
        <div className="actions">
          {write && (!active ? (
            <button className="primary" onClick={() => void start()} disabled={locked || lookupOpen}>
              {count ? "開始新一輪盤點" : "開始活動盤點"}
            </button>
          ) : (
            <button className="primary" onClick={() => {
              prepareScanSound();
              setClosing(null);
              setEditing(null);
              setCamera(true);
            }} disabled={locked || lookupOpen}>
              繼續掃碼
            </button>
          ))}
          <Link className="box-entry" href={boxesHref}>備貨清單與裝箱</Link>
          {write && active && (
            <>
              <button onClick={() => { setEditing(null); setConfirmZero(false); setClosing({ action: "count_finish", revision: count.revision }); }} disabled={locked || !rows.length}>
                完成活動盤點
              </button>
              <button onClick={() => { setEditing(null); setClosing({ action: "count_cancel", revision: count.revision }); }} disabled={locked}>
                取消這次盤點
              </button>
            </>
          )}
        </div>
      )}
      {showCamera && (
        <Camera requireClear paused={paused || !!outside} onCode={scan} onClose={() => { setCamera(false); setOutside(""); }}>
          <SaveState {...saveStatus} />
          {outside ? (
            <div className="recent">
              <p>條碼 <span className="mono">{outside}</span> 未列在這次盤點。</p>
              <div className="actions">
                <button onClick={() => void addScanned()} disabled={locked}>確認是活動商品，加 1 件</button>
                <button onClick={() => setOutside("")}>略過</button>
              </div>
            </div>
          ) : last && (
            <div className="recent" role="status">
              <span>最近辨識</span>
              <strong>{last.name}</strong>
              <div>{last.color || "顏色未提供"} ／ {last.size || "尺寸未提供"}</div>
              <small className="mono">{last.sku}</small>
              <strong>實盤 {last.actual ?? 0} 件</strong>
            </div>
          )}
        </Camera>
      )}
      {active && write && !showCamera && closing && (
        <div className="notice">
          {closing.action === "count_cancel" ? <p>要取消這次活動盤點嗎？</p> : (
            <>
              <p>完成後會保存實盤結果。各品項的帳面件數取自開始盤點當下。</p>
              {!!unchecked && (
                <label className="check">
                  <input type="checkbox" checked={confirmZero} onChange={(e) => setConfirmZero(e.target.checked)} />
                  已檢查未盤到的 {unchecked} 個品項，實盤確認為 0 件
                </label>
              )}
            </>
          )}
          <div className="actions">
            <button className="primary" disabled={locked || (closing.action === "count_finish" && unchecked > 0 && !confirmZero)} onClick={() => void close()}>
              {closing.action === "count_cancel" ? "確認取消盤點" : "確認完成盤點"}
            </button>
            <button onClick={() => setClosing(null)}>返回</button>
          </div>
        </div>
      )}
      {!!rows.length && !showCamera && (
        <ul className="product-list event-count-items">
          {rows.slice(0, limit).map((row) => (
            <li key={row.sku}>
              <div className="bar">
                <strong>{row.name}</strong>
                {active && write && (
                  <button disabled={locked} onClick={() => { setNotice(""); setClosing(null); setEditing({ row, qty: row.actual === null ? "" : String(row.actual) }); }}>修改實盤</button>
                )}
              </div>
              <small>{row.color || "顏色未提供"} ／ {row.size || "尺寸未提供"} · {row.sku}</small>
              <p>
                帳面 {row.expected ?? "未列"} · 實盤 {row.actual ?? "未盤點"}
                {row.actual !== null && row.expected !== null ? " · 差異 " + signed(row.actual - row.expected) : ""}
              </p>
              {editing?.row.sku === row.sku && count && (
                <form onSubmit={async (e) => {
                  e.preventDefault();
                  if (!/^\d+$/.test(editing.qty) || Number(editing.qty) > 2147483647) return;
                  const { version } = editing.row;
                  if (await send("count_set", { count: count.id, sku: row.sku, qty: Number(editing.qty), version })) {
                    setEditing(null);
                  }
                }}>
                  <label>實盤件數<input required inputMode="numeric" pattern="[0-9]+" value={editing.qty}
                    onChange={(e) => setEditing({ ...editing, qty: e.target.value })} /></label>
                  {editing.row.version !== row.version && (
                    <p role="status">數量已更新。請核對上方實盤件數後再儲存。</p>
                  )}
                  <div className="actions">
                    {editing.row.version === row.version ? (
                      <button className="primary" disabled={locked}>儲存實盤件數</button>
                    ) : (
                      <button type="button" onClick={() => setEditing({ ...editing, row })}>已核對新數量</button>
                    )}
                    <button type="button" onClick={() => setEditing(null)}>取消</button>
                  </div>
                </form>
              )}
              {active && write && editing?.row.sku === row.sku &&
                editing.row.version === row.version && count && row.actual !== null && (
                  <RestoreUncounted
                    disabled={locked}
                    onRestore={async () => {
                      if (await send("restore", { count: count.id, sku: row.sku, version: editing.row.version })) {
                        setEditing(null);
                        setNotice(row.name + " 已恢復未盤點。");
                      }
                    }}
                  />
                )}
              {!!row.restores?.length && (
                <details>
                  <summary>查看恢復紀錄</summary>
                  <ul>
                    {row.restores.map((entry) => (
                      <li key={entry.id}>
                        恢復未盤點 · {entry.previous_qty} 件 → 未盤點
                        <br />
                        <small>{taipei(entry.created_at)} · {entry.operator}</small>
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </li>
          ))}
        </ul>
      )}
      {!showCamera && rows.length > limit && <button onClick={() => setLimit(limit + 30)}>顯示更多盤點品項</button>}
    </section>
  );
}
