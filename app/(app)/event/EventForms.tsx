"use client";
import { useState } from "react";
import type { EventItem, Activity } from "@/lib/warehouse/activity";
import { remaining, needsResolution, place } from "@/lib/warehouse/activity";
import { taipei, taipeiInput } from "@/lib/warehouse/model";
import type { Send } from "@/lib/warehouse/useWorkspace";
const kinds = {
  receive: "登記日本來貨",
  take: "台灣倉庫首次補取",
  to_site: "已登記貨品移到現場",
  to_warehouse: "從活動現場回倉",
  return: "實際寄還日本",
};
type Kind = keyof typeof kinds;
export function MovementForm({
  item,
  send,
  locked,
}: {
  item: EventItem;
  send: Send;
  locked: boolean;
}) {
  const [kind, setKind] = useState<Kind>("take"),
    [source, setSource] = useState("tw"),
    [location, setLocation] = useState("site");
  const [qty, setQty] = useState("1"),
    [at, setAt] = useState(taipeiInput),
    [editedTime, setEditedTime] = useState(false),
    [note, setNote] = useState("");
  const src = kind === "take" ? "tw" : kind === "receive" ? "jp" : source;
  const from =
    kind === "to_site"
      ? "warehouse"
      : kind === "to_warehouse"
        ? "site"
        : kind === "return"
          ? location
          : "origin";
  const available =
      from === "origin" ? null : (item.balances[src + "_" + from] ?? 0),
    number = Number(qty);
  const valid =
    /^\d+$/.test(qty) &&
    number > 0 &&
    (available === null || number <= available) &&
    (kind !== "return" || (remaining(item) ?? 0) >= number);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (
      valid &&
      (await send("move", {
        sku: item.sku,
        source: src,
        kind,
        qty: number,
        location,
        at: editedTime ? new Date(at + ":00+08:00").toISOString() : new Date().toISOString(),
        note,
      }))
    ) {
      setQty("1");
      setNote("");
      setAt(taipeiInput());
      setEditedTime(false);
    }
  }
  return (
    <form onSubmit={submit}>
      <fieldset disabled={locked}>
        <h3>登記取用與歸還</h3>
        <label>
          作業
          <select
            aria-label="作業"
            value={kind}
            onChange={(e) => setKind(e.target.value as Kind)}
          >
            {Object.entries(kinds).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </label>
        {kind !== "take" && kind !== "receive" && (
          <label>
            貨品來源
            <select value={source} onChange={(e) => setSource(e.target.value)}>
              <option value="tw">台灣原有</option>
              <option value="jp">日本來貨</option>
            </select>
          </label>
        )}
        {(kind === "return" || kind === "receive") && (
          <label>
            {kind === "return" ? "從哪裡寄出" : "目前位置"}
            <select
              value={location}
              onChange={(e) => setLocation(e.target.value)}
            >
              <option value="warehouse">台灣倉庫</option>
              <option value="site">活動現場</option>
            </select>
          </label>
        )}
        {available !== null && (
          <p>
            這批{src === "jp" ? "日本貨" : "台灣貨"}在{place(from, src)}有{" "}
            {available} 件。
          </p>
        )}
        {kind === "return" && (
          <p>
            尚待歸還 {remaining(item) ?? "待確認"}。
            {item.planned === null ? "請先核對歸還計畫。" : ""}
          </p>
        )}
        <div className="field-grid">
          <label>
            本次件數
            <input
              required
              inputMode="numeric"
              pattern="[0-9]+"
              value={qty}
              onChange={(e) => setQty(e.target.value)}
            />
          </label>
          <label>
            發生時間（台灣）
            <input
              type="datetime-local"
              required
              value={at}
            onChange={(e) => { setAt(e.target.value); setEditedTime(true); }}
            />
          </label>
        </div>
        <label>
          備註
          <input value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
        <button className="primary" disabled={!valid || !at}>
          確認{kinds[kind]} {qty || 0} 件
        </button>
      </fieldset>
    </form>
  );
}
export function PlanForm({
  item,
  send,
  locked,
}: {
  item: EventItem;
  send: Send;
  locked: boolean;
}) {
  const [qty, setQty] = useState(
      item.planned === null ? "" : String(item.planned),
    ),
    [note, setNote] = useState(item.note),
    [reason, setReason] = useState("");
  const [version] = useState(item.version);
  return (
    <details>
      <summary>修改歸還計畫與備註</summary>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (
            await send("plan", {
              sku: item.sku,
              version,
              planned: qty === "" ? null : Number(qty),
              itemNote: note,
              note: reason,
            })
          )
            setReason("");
        }}
      >
        <fieldset disabled={locked}>
          <label>
            預計歸還件數（未確認可留白）
            <input
              inputMode="numeric"
              pattern="[0-9]+"
              value={qty}
              onChange={(e) => setQty(e.target.value)}
            />
          </label>
          <label>
            品項備註
            <input value={note} onChange={(e) => setNote(e.target.value)} />
          </label>
          <label>
            核對或更正原因
            <input
              required
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </label>
          <button disabled={!reason.trim()}>儲存歸還計畫</button>
        </fieldset>
      </form>
    </details>
  );
}
export function AddItem({ send, locked }: { send: Send; locked: boolean }) {
  return (
    <details className="panel">
      <summary>手動新增活動品項</summary>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          const form = e.currentTarget,
            values = Object.fromEntries(new FormData(form));
          if (
            await send("add", {
              location: "warehouse",
              asOf: new Date().toISOString(),
              items: [{ ...values, planned: null }],
            })
          )
            form.reset();
        }}
      >
        <fieldset disabled={locked}>
          <div className="field-grid">
            {[
              ["id", "商品 ID"],
              ["name", "商品名"],
              ["color", "顏色"],
              ["size", "尺寸"],
              ["barcode", "條碼（若與 ID 不同）"],
            ].map(([k, v]) => (
              <label key={k}>
                {v}
                <input
                  name={k}
                  required={k === "id" || k === "name"}
                  autoCapitalize="none"
                />
              </label>
            ))}
          </div>
          <button>新增品項</button>
        </fieldset>
      </form>
    </details>
  );
}
export function ArchiveForm({
  event,
  send,
  locked,
  onClose,
}: {
  event: Activity;
  send: Send;
  locked: boolean;
  onClose: () => void;
}) {
  const [note, setNote] = useState(""),
    [checked, setChecked] = useState(false),
    [notes, setNotes] = useState<Record<string, string>>({});
  const pending = event.items.filter(needsResolution),
    japan = event.items.reduce((n, i) => n + i.japan, 0);
  const explainDifference = event.items.length > 0 &&
    event.expected_japan !== null && japan !== event.expected_japan;
  const needsLedger = event.expected_japan !== null && !event.items.length && !event.has_picking_plan;
  return (
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (await send("archive", {
            note,
            resolutions: notes,
            version: event.revision,
          })) onClose();
        }}
      >
        <fieldset disabled={locked}>
          {event.items.length > 0 ? <p>
            日本來貨已登記 {japan}
            {event.expected_japan !== null && "／" + event.expected_japan}
            件。請核對剩餘貨品的位置，並記下未結項目的處理結果。
          </p> : <p>{needsLedger ? "請先匯入備貨清單或登記活動用貨。" : "封存後仍可查看這場活動的備貨與盤點紀錄。"}</p>}
          {pending.map((i) => (
            <label key={i.sku}>
              {i.name} · {i.sku}（現場 {i.site}，待還 {remaining(i) ?? "待確認"}
              ）
              <input
                required
                value={notes[i.sku] || ""}
                onChange={(e) =>
                  setNotes({ ...notes, [i.sku]: e.target.value })
                }
                placeholder="處理結果或剩餘貨品位置"
              />
            </label>
          ))}
          <label>
            結案說明{explainDifference ? "（請說明來貨數量差異）" : ""}
            <textarea
              required={explainDifference}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={checked}
              onChange={(e) => setChecked(e.target.checked)}
            />
            已核對剩餘用貨，確認封存為唯讀紀錄
          </label>
          <div className="actions">
            <button disabled={!checked || needsLedger}>確認封存活動</button>
            <button type="button" onClick={onClose}>取消</button>
          </div>
        </fieldset>
      </form>
  );
}
export function MoveHistory({
  event,
  item,
  manage,
  send,
  locked,
}: {
  event: Activity;
  item: EventItem;
  manage: boolean;
  send: Send;
  locked: boolean;
}) {
  const moves = event.movements.filter((m) => m.sku === item.sku),
    [rev, setRev] = useState(""),
    [why, setWhy] = useState("");
  const reversed = new Set(moves.map((m) => m.reverses));
  return (
    <details>
      <summary>移動紀錄 · {moves.length} 筆</summary>
      <ul className="product-list">
        {moves.map((m) => (
          <li key={m.id}>
            <strong>
              {m.reverses ? "更正 · " : ""}
              {place(m.from_loc, m.source)} → {place(m.to_loc, m.source)}　
              {m.qty} 件
            </strong>
            <small>
              {m.source === "jp" ? "日本貨" : "台灣貨"} ·{" "}
              {taipei(m.occurred_at)} · {m.operator}
            </small>
            {m.activity_box_label && <small>
              {m.warehouse_box_label && ("庫存箱 " + m.warehouse_box_label + " · ")}活動箱 {m.activity_box_label}
            </small>}
            {m.note && <p>{m.note}</p>}
            {manage &&
              !event.archived_at &&
              !m.reverses &&
              !reversed.has(m.id) && (
                <button disabled={locked} onClick={() => setRev(m.id)}>
                  更正這筆紀錄
                </button>
              )}
            {rev === m.id && (
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (
                    await send(m.activity_box_id ? "undo_supply" : "reverse", {
                      sku: item.sku,
                      movement: m.id,
                      at: new Date().toISOString(),
                      note: why,
                    })
                  ) {
                    setRev("");
                    setWhy("");
                  }
                }}
              >
                <label>
                  更正原因
                  <input
                    required
                    value={why}
                    onChange={(e) => setWhy(e.target.value)}
                  />
                </label>
                <button disabled={locked || !why.trim()}>
                  確認沖回 {m.qty} 件
                </button>
              </form>
            )}
            {reversed.has(m.id) && <small>已有更正紀錄</small>}
          </li>
        ))}
      </ul>
    </details>
  );
}
