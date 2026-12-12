"use client";

import { useEffect, useRef, useState } from "react";
import { taipei } from "@/lib/warehouse/model";

type Entry = {
  id: string;
  delta: -1 | 1;
  recorded_at: string;
  reverses_id: string | null;
  reversed: boolean;
  can_undo: boolean;
};
type Page = { entries: Entry[]; next: string | null };

export default function BoxItemHistory({ box, eventId, draft, sku, revision, preload, locked, onOpen, onUndo }: {
  box: string;
  eventId?: number;
  draft?: string;
  sku: string;
  revision: number;
  preload?: boolean;
  locked?: boolean;
  onOpen?: () => void;
  onUndo?: (operation: string) => Promise<boolean>;
}) {
  const [open, setOpen] = useState(false);
  const [warmRevision, setWarmRevision] = useState<number | null>(null);
  const [page, setPage] = useState<Page | null>(null);
  const [cursor, setCursor] = useState<{ before: string; revision: number } | null>(null);
  const [retry, setRetry] = useState(0);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [undoing, setUndoing] = useState("");
  const cancelPending = useRef(false);
  const loaded = useRef<string | null>(null);
  const before = cursor?.revision === revision ? cursor.before : null;
  const enabled = open || warmRevision === revision;
  const requestKey = JSON.stringify([box, eventId, draft, sku, revision, before, retry]);

  useEffect(() => {
    if (!preload || enabled) return;
    // Warm just the first product after the box itself has had a chance to render.
    const timer = setTimeout(() => setWarmRevision(revision), 250);
    return () => clearTimeout(timer);
  }, [preload, enabled, revision]);

  useEffect(() => {
    if (!enabled || loaded.current === requestKey) return;
    const controller = new AbortController();
    const params = new URLSearchParams({ boxId: box, boxHistory: sku });
    if (eventId !== undefined) params.set("eventId", String(eventId));
    if (draft) params.set("draft", draft);
    if (before) params.set("before", before);
    setBusy(true);
    setFailed(false);
    const domain = eventId === undefined ? "boxes" : "packing";
    fetch("/api/workspace/" + domain + "?" + params, {
      signal: controller.signal, cache: "no-store",
    }).then(async (response) => {
      if (!response.ok) throw Error();
      const result: Page = await response.json();
      if (controller.signal.aborted) return;
      loaded.current = requestKey;
      setPage((previous) => ({
        entries: before && previous ? [...previous.entries, ...result.entries] : result.entries,
        next: result.next,
      }));
    }).catch(() => {
      if (!controller.signal.aborted) setFailed(true);
    }).finally(() => {
      if (!controller.signal.aborted) setBusy(false);
    });
    return () => controller.abort();
  }, [enabled, requestKey, box, eventId, draft, sku, before]);

  async function cancel(operation: string) {
    if (!onUndo || locked || cancelPending.current) return;
    cancelPending.current = true;
    setUndoing(operation);
    try {
      if (await onUndo(operation)) {
        setPage((previous) => previous && ({
          ...previous,
          entries: previous.entries.map((entry) =>
            entry.id === operation ? { ...entry, reversed: true, can_undo: false } : entry),
        }));
      }
    } finally {
      cancelPending.current = false;
      setUndoing("");
    }
  }

  return (
    <details className="box-item-history" onToggle={(event) => {
      const expanded = event.currentTarget.open;
      if (expanded) {
        setWarmRevision(revision);
        onOpen?.();
      }
      setOpen(expanded);
    }}>
      <summary onPointerDown={() => setWarmRevision(revision)}>盤點時間紀錄</summary>
      {busy && !page && <p role="status">讀取中…</p>}
      {failed && <p role="alert">無法讀取紀錄。 <button onClick={() => setRetry(retry + 1)}>重試</button></p>}
      {!busy && !failed && page?.entries.length === 0 && (
        <p className="muted">沒有逐件紀錄。舊版盤點與移入的商品可能沒有本箱掃碼時間。</p>
      )}
      {!!page?.entries.length && (
        <>
          <p className="muted">台灣時間 · 依儲存順序由新到舊</p>
          <ol>
            {page.entries.map((entry) => (
              <li key={entry.id}>
                <div className="box-history-time">
                  <strong>{entry.delta === 1 ? "掃碼 +1" : entry.reverses_id ? "取消掃碼 −1" : "減 1 件"}</strong>
                  <time dateTime={entry.recorded_at}>
                    {taipei(entry.recorded_at)}:{new Date(entry.recorded_at).toISOString().slice(17, 19)}
                  </time>
                </div>
                {entry.reversed && <span className="muted">已取消</span>}
                {entry.can_undo && !entry.reversed && onUndo && (
                  <button className="box-history-action" disabled={locked || !!undoing}
                    onClick={() => void cancel(entry.id)}>
                    {undoing === entry.id ? "取消中…" : "取消這筆"}
                  </button>
                )}
              </li>
            ))}
          </ol>
          {page.next && !failed && <button disabled={busy} onClick={() => {
            if (page.next) setCursor({ before: page.next, revision });
          }}>{busy ? "讀取中…" : "較早的紀錄"}</button>}
        </>
      )}
    </details>
  );
}
