"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import * as XLSX from "xlsx";
import type { InventoryRow, InventorySession, RowStatus } from "@/lib/types";
import { updateHistoryRowQty, updateHistoryRowNote, deleteHistoryRow } from "../actions";

type SessionWithRows = InventorySession & { inventory_rows: InventoryRow[] };

const STATUS_LABEL: Record<RowStatus, { label: string; kind: string }> = {
  pending: { label: "待盤點", kind: "pending" },
  done:    { label: "已盤點", kind: "done" },
  warn:    { label: "數量異常", kind: "warn" },
  danger:  { label: "不入庫", kind: "danger" },
};

function Pill({ kind, children }: { kind: string; children: React.ReactNode }) {
  return <span className={`pill pill--${kind}`}><span className="dot" />{children}</span>;
}
function IconCheck({ size = 14 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12"/></svg>;
}
function IconDownload({ size = 14 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>;
}
function IconTrash({ size = 12 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>;
}
function IconClose({ size = 14 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>;
}

function NoteModal({ rowId, initialNote, onClose, onSave }: { rowId: string; initialNote: string; onClose: () => void; onSave: (note: string) => void }) {
  const [val, setVal] = useState(initialNote);
  const [saving, startSaving] = useTransition();
  function save() {
    startSaving(async () => {
      await updateHistoryRowNote(rowId, val);
      onSave(val);
      onClose();
    });
  }
  return (
    <div style={{ position: "fixed", inset: 0, zIndex: 90, background: "var(--overlay)", display: "grid", placeItems: "center", padding: 24 }} onClick={onClose}>
      <div onClick={(e) => e.stopPropagation()} style={{ background: "var(--surface)", borderRadius: 12, boxShadow: "var(--shadow-pop)", width: "100%", maxWidth: 400, overflow: "hidden" }}>
        <div style={{ padding: "14px 18px", borderBottom: "1px solid var(--border)", display: "flex", justifyContent: "space-between" }}>
          <div style={{ fontSize: 14, fontWeight: 500 }}>備考</div>
          <button className="btn btn--ghost btn--sm" onClick={onClose}><IconClose /></button>
        </div>
        <div style={{ padding: 18 }}>
          <textarea className="input" value={val} onChange={(e) => setVal(e.target.value)} rows={4} style={{ height: "auto", padding: 10, resize: "vertical" }} autoFocus />
          <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 12 }}>
            <button className="btn" onClick={onClose}>取消</button>
            <button className="btn btn--primary" onClick={save} disabled={saving}><IconCheck size={14} /> 儲存</button>
          </div>
        </div>
      </div>
    </div>
  );
}

export default function HistoryDetailClient({ session: initialSession }: { session: SessionWithRows }) {
  const router = useRouter();
  const [rows, setRows] = useState<InventoryRow[]>(initialSession.inventory_rows ?? []);
  const [mode, setMode] = useState<"view" | "edit">("view");
  const [noteModal, setNoteModal] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const counted = rows.filter((r) => r.qty > 0).length;
  const warn = rows.filter((r) => r.status === "warn").length;

  function handleExport() {
    const data = rows.map((r) => ({
      "品番": r.product_id, "品名": r.product_name, "顏色": r.color, "尺寸": r.size,
      "預期數量": r.expected_qty, "盤點數量": r.qty,
      "狀態": STATUS_LABEL[r.status].label, "備考": r.note,
      "最後編輯": r.last_edited_at?.slice(0, 16) ?? "", "編輯者": r.last_edited_by ?? "",
    }));
    const ws = XLSX.utils.json_to_sheet(data);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "盤點");
    XLSX.writeFile(wb, `MINIMUS_${initialSession.title}_${(initialSession.completed_at ?? initialSession.created_at).slice(0, 10)}.xlsx`);
  }

  function EditableQtyCell({ row }: { row: InventoryRow }) {
    const [editing, setEditing] = useState(false);
    const [val, setVal] = useState(row.qty);
    function commit() {
      const n = Math.max(0, parseInt(String(val), 10) || 0);
      if (n !== row.qty) {
        const newStatus: RowStatus = n === 0 ? "pending" : row.expected_qty > 0 && n > row.expected_qty ? "warn" : "done";
        setRows((prev) => prev.map((r) => r.id === row.id ? { ...r, qty: n, status: newStatus } : r));
        startTransition(() => updateHistoryRowQty(row.id, n));
      }
      setEditing(false);
    }
    if (editing && mode === "edit") {
      return <input autoFocus className="input mono" value={val} onChange={(e) => setVal(Number(e.target.value))} onBlur={commit} onKeyDown={(e) => { if (e.key === "Enter") commit(); else if (e.key === "Escape") setEditing(false); }} style={{ height: 26, width: 56, textAlign: "right", fontSize: 13, fontWeight: 600, padding: "0 6px" }} />;
    }
    return (
      <span className="mono" onClick={() => mode === "edit" && (setVal(row.qty), setEditing(true))} style={{ fontSize: 13, fontWeight: row.qty > 0 ? 600 : 400, color: row.qty === 0 ? "var(--ink-4)" : row.qty !== row.expected_qty && row.expected_qty > 0 ? "var(--warn-ink)" : "var(--ink)", cursor: mode === "edit" ? "pointer" : "default", padding: "2px 6px", borderRadius: 4, display: "inline-block", minWidth: 28 }}>
        {row.qty}
      </span>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", background: "var(--bg)", overflow: "hidden" }}>
      {/* Header */}
      <div style={{ padding: "20px 32px 18px", background: "var(--surface)", borderBottom: "1px solid var(--border)", flexShrink: 0 }}>
        <button onClick={() => router.push("/history")} className="btn btn--ghost btn--sm" style={{ marginBottom: 8 }}>
          ← 返回列表
        </button>
        <div style={{ display: "flex", alignItems: "flex-end", gap: 24 }}>
          <div style={{ flex: 1 }}>
            <div className="section-eyebrow" style={{ marginBottom: 6 }}>HISTORY</div>
            <h1 style={{ fontSize: 24, fontWeight: 500, letterSpacing: "-0.01em", margin: 0 }}>
              {initialSession.title}
              <span style={{ fontWeight: 400, color: "var(--ink-3)", marginLeft: 8 }}>
                · {(initialSession.completed_at ?? initialSession.created_at).slice(0, 10)}
              </span>
            </h1>
            <div style={{ fontSize: 12, color: "var(--ink-3)", marginTop: 6, display: "flex", gap: 14, flexWrap: "wrap" }}>
              {initialSession.sheet_name && <span>工作表 <span className="mono" style={{ color: "var(--ink-2)" }}>{initialSession.sheet_name}</span></span>}
              <span>已盤 <span className="mono" style={{ color: "var(--ink)" }}>{counted}</span> / {rows.length}</span>
              {warn > 0 && <span>異常 <span className="mono" style={{ color: "var(--warn-ink)" }}>{warn}</span></span>}
            </div>
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            {mode === "view" ? (
              <>
                <button className="btn" onClick={handleExport}><IconDownload size={14} /> 匯出 XLSX</button>
                <button className="btn btn--primary" onClick={() => setMode("edit")}>編輯</button>
              </>
            ) : (
              <>
                <button className="btn" onClick={() => setMode("view")}>取消</button>
                <button className="btn btn--primary" onClick={() => setMode("view")} disabled={isPending}>
                  <IconCheck size={14} /> 儲存完成
                </button>
              </>
            )}
          </div>
        </div>
        {mode === "edit" && (
          <div style={{ marginTop: 12, padding: "8px 12px", background: "var(--warn-bg)", border: "1px solid var(--warn-border)", color: "var(--warn-ink)", fontSize: 12, borderRadius: 6, display: "flex", alignItems: "center", gap: 8 }}>
            <span style={{ fontWeight: 700 }}>!</span>
            編輯模式：修改將即時儲存至資料庫。
          </div>
        )}
      </div>

      {/* Table */}
      <div style={{ flex: 1, overflow: "auto", padding: 24, background: "var(--bg)" }}>
        <div style={{ background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 10, overflow: "hidden" }}>
          <table className="tbl" style={{ width: "100%", minWidth: 1000 }}>
            <colgroup>
              <col style={{ width: 148 }} />
              <col style={{ width: 160 }} />
              <col style={{ width: 120 }} />
              <col style={{ width: 60 }} />
              <col style={{ width: 68 }} />
              <col style={{ width: 68 }} />
              <col style={{ width: 116 }} />
              <col />
              <col style={{ width: 160 }} />
              {mode === "edit" && <col style={{ width: 80 }} />}
            </colgroup>
            <thead>
              <tr>
                <th>品番</th><th>品名</th><th>顏色</th><th>尺寸</th>
                <th style={{ textAlign: "right" }}>預期</th>
                <th style={{ textAlign: "right" }}>盤點</th>
                <th>狀態</th><th>備考</th><th>最後編輯</th>
                {mode === "edit" && <th style={{ textAlign: "right" }}>操作</th>}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const st = STATUS_LABEL[r.status] ?? STATUS_LABEL.pending;
                return (
                  <tr key={r.id}>
                    <td className="mono" style={{ fontSize: 11.5, color: "var(--ink-2)", whiteSpace: "nowrap" }}>{r.product_id}</td>
                    <td style={{ fontWeight: 500 }}>{r.product_name}</td>
                    <td style={{ color: "var(--ink-2)", fontSize: 12 }}>{r.color}</td>
                    <td className="mono" style={{ color: "var(--ink-2)", fontSize: 12 }}>{r.size}</td>
                    <td className="mono" style={{ textAlign: "right", color: "var(--ink-3)" }}>{r.expected_qty || "—"}</td>
                    <td style={{ textAlign: "right" }}><EditableQtyCell row={r} /></td>
                    <td><Pill kind={st.kind}>{st.label}</Pill></td>
                    <td style={{ verticalAlign: "middle", padding: "8px 12px" }}>
                      <div onClick={() => mode === "edit" && setNoteModal(r.id)} style={{ cursor: mode === "edit" ? "pointer" : "default", minHeight: 24, padding: "4px 8px", borderRadius: 4, background: r.note ? "var(--warn-bg)" : "transparent", border: "1px solid " + (r.note ? "var(--warn-border)" : "transparent"), fontSize: 12, color: r.note ? "var(--warn-ink)" : "var(--ink-4)", fontStyle: r.note ? "normal" : "italic" }}>
                        {r.note || (mode === "edit" ? "點擊新增" : "—")}
                      </div>
                    </td>
                    <td>
                      <div className="mono" style={{ fontSize: 11, color: "var(--ink-2)" }}>{r.last_edited_at?.slice(0, 16).replace("T", " ") ?? "—"}</div>
                      <div style={{ fontSize: 10, color: "var(--ink-4)" }}>{r.last_edited_by ?? ""}</div>
                    </td>
                    {mode === "edit" && (
                      <td style={{ textAlign: "right" }}>
                        <button className="btn btn--sm" style={{ color: "var(--danger-ink)" }}
                          onClick={() => { setRows((prev) => prev.filter((x) => x.id !== r.id)); startTransition(() => deleteHistoryRow(r.id)); }}>
                          <IconTrash size={12} />
                        </button>
                      </td>
                    )}
                  </tr>
                );
              })}
              {rows.length === 0 && (
                <tr><td colSpan={9} style={{ textAlign: "center", color: "var(--ink-4)", padding: 32 }}>此次盤點無品項資料。</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {noteModal && (
        <NoteModal
          rowId={noteModal}
          initialNote={rows.find((r) => r.id === noteModal)?.note ?? ""}
          onClose={() => setNoteModal(null)}
          onSave={(note) => setRows((prev) => prev.map((r) => r.id === noteModal ? { ...r, note } : r))}
        />
      )}
    </div>
  );
}
