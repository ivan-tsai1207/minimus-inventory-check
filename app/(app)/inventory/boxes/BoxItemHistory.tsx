"use client";

import { useEffect, useState } from "react";
import { taipei } from "@/lib/warehouse/model";

type Entry = { id: string; delta: -1 | 1; recorded_at: string };
type Page = { entries: Entry[]; next: string | null };

export default function BoxItemHistory({ box, eventId, draft, sku, revision, onOpen }: {
  box: string;
  eventId?: number;
  draft?: string;
  sku: string;
  revision: number;
  onOpen?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState<Page | null>(null);
  const [cursor, setCursor] = useState<{ before: string; revision: number } | null>(null);
  const [retry, setRetry] = useState(0);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const before = cursor?.revision === revision ? cursor.before : null;

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const params = new URLSearchParams({ boxId: box, boxHistory: sku });
    if (eventId !== undefined) params.set("eventId", String(eventId));
    if (draft) params.set("draft", draft);
    if (before) params.set("before", before);
    setBusy(true);
    setFailed(false);
    fetch(`/api/workspace/${eventId === undefined ? "boxes" : "packing"}?${params}`, {
      signal: controller.signal, cache: "no-store",
    }).then(async (response) => {
      if (!response.ok) throw Error();
      const result: Page = await response.json();
      if (!controller.signal.aborted) setPage((previous) => ({
        entries: before && previous ? [...previous.entries, ...result.entries] : result.entries,
        next: result.next,
      }));
    }).catch(() => {
      if (!controller.signal.aborted) setFailed(true);
    }).finally(() => {
      if (!controller.signal.aborted) setBusy(false);
    });
    return () => controller.abort();
  }, [open, box, eventId, draft, sku, before, revision, retry]);

  return (
    <details className="box-item-history" onToggle={(event) => {
      const expanded = event.currentTarget.open;
      if (expanded) onOpen?.();
      else setCursor(null);
      setOpen(expanded);
    }}>
      <summary>盤點時間紀錄</summary>
      {busy && <p role="status">讀取中…</p>}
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
                <strong>{entry.delta === 1 ? "掃碼 +1" : "減 1 件"}</strong>
                <time dateTime={entry.recorded_at}>
                  {taipei(entry.recorded_at)}:{new Date(entry.recorded_at).toISOString().slice(17, 23)}
                </time>
              </li>
            ))}
          </ol>
          {page.next && !failed && <button disabled={busy} onClick={() => {
            if (page.next) setCursor({ before: page.next, revision });
          }}>較早的紀錄</button>}
        </>
      )}
    </details>
  );
}
