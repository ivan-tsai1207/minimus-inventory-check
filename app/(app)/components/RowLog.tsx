"use client";
import { useState } from "react";
import { taipei } from "@/lib/warehouse/model";
type Entry = {
  id: string;
  action: string;
  from_value: string | null;
  to_value: string | null;
  operator: string;
  created_at: string;
};
const names: Record<string, string> = {
  scan: "掃碼",
  link: "確認條碼並掃碼",
  set: "修改盤點",
  unknown: "新增待確認品項",
  add_product: "加入庫存清單",
  review: "確認商品",
  restore: "恢復未盤點",
  box_finish: "完成箱內盤點",
  pickup_activity: "移入活動箱",
  return_activity: "活動商品放回",
  sale_pick: "銷售揀貨",
  sale_return: "銷售商品放回",
};
function value(raw: string | null) {
  if (raw === null) return "—";
  try {
    const r = JSON.parse(raw);
    if (r && typeof r === "object" && typeof r.qty === "number")
      return (
        (r.counted ? r.qty + " 件" : "未盤") + (r.activity_box ? " · " + r.activity_box : r.note ? " · " + r.note : "")
      );
  } catch {}
  return raw;
}
export default function RowLog({ id }: { id: string }) {
  const [entries, setEntries] = useState<Entry[]>([]),
    [more, setMore] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  async function load(offset: number) {
    setBusy(true);
    setError("");
    try {
      const res = await fetch(
        "/api/workspace/inventory?rowAudit=" +
          encodeURIComponent(id) +
          "&offset=" +
          offset,
        { cache: "no-store" },
      );
      if (!res.ok) throw Error();
      const { entries: page } = await res.json();
      setEntries((prev) => (offset ? [...prev, ...page] : page));
      setMore(page.length === 25);
    } catch {
      setError("操作紀錄讀取失敗。");
    } finally {
      setBusy(false);
    }
  }
  return (
    <details
      onToggle={(e) => {
        if (e.currentTarget.open) void load(0);
      }}
    >
      <summary>查看操作紀錄</summary>
      {error && (
        <p role="alert">
          {error} <button onClick={() => void load(0)}>重試</button>
        </p>
      )}
      {!error && !busy && !entries.length && <p>尚無操作紀錄。</p>}
      {busy && <p>讀取中…</p>}
      <ul>
        {entries.map((e) => (
          <li key={e.id}>
            <strong>{names[e.action] || e.action}</strong> ·{" "}
            {value(e.from_value)} → {value(e.to_value)}
            <br />
            <small>
              {taipei(e.created_at)} · {e.operator}
            </small>
          </li>
        ))}
      </ul>
      {more && (
        <button disabled={busy} onClick={() => void load(entries.length)}>
          較早的紀錄
        </button>
      )}
    </details>
  );
}
