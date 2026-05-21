"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import * as XLSX from "xlsx";
import type { InventoryRow, InventorySession, RowStatus, ConfirmStatus } from "@/lib/types";
import {
  createSession, completeSession, clearSession, bulkUpsertRows,
  updateRowQty, updateRowStatus, updateRowConfirm, updateRowNote,
  deleteRow, getRowAudit,
} from "./actions";

// ──────────────────────────────────────────
// Icons
// ──────────────────────────────────────────
function IconScan({ size = 16 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="3" width="6" height="6" rx="1"/><rect x="15" y="3" width="6" height="6" rx="1"/><rect x="3" y="15" width="6" height="6" rx="1"/><path d="M15 15h2v2M17 21h4v-4M15 19v2"/></svg>;
}
function IconCheck({ size = 14 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12"/></svg>;
}
function IconPlus({ size = 12 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>;
}
function IconMinus({ size = 12 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="5" y1="12" x2="19" y2="12"/></svg>;
}
function IconTrash({ size = 12 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>;
}
function IconSearch({ size = 14 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><circle cx="11" cy="11" r="8"/><path d="M21 21l-4.35-4.35"/></svg>;
}
function IconSheet({ size = 14 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18M3 15h18M9 3v18"/></svg>;
}
function IconDownload({ size = 14 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>;
}
function IconHistory({ size = 13 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 4v5h5"/><path d="M12 7v5l3 2"/></svg>;
}
function IconClose({ size = 14 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>;
}

// ──────────────────────────────────────────
// Types
// ──────────────────────────────────────────
type SessionWithRows = InventorySession & { inventory_rows: InventoryRow[] };

interface Props {
  initialSession: SessionWithRows | null;
  userEmail: string;
}

const STATUS_LABEL: Record<RowStatus, { label: string; kind: string }> = {
  pending: { label: "待盤點", kind: "pending" },
  done:    { label: "已盤點", kind: "done" },
  warn:    { label: "數量異常", kind: "warn" },
  danger:  { label: "不入庫", kind: "danger" },
};
const CONFIRM_LABEL: Record<ConfirmStatus, { label: string; kind: string }> = {
  unconfirmed: { label: "未確認", kind: "pending" },
  confirmed:   { label: "已確認", kind: "done" },
  rejected:    { label: "不入庫", kind: "danger" },
  warn:        { label: "異常",   kind: "warn" },
};

// ──────────────────────────────────────────
// Pill component
// ──────────────────────────────────────────
function Pill({ kind, children }: { kind: string; children: React.ReactNode }) {
  return (
    <span className={`pill pill--${kind}`}>
      <span className="dot" />
      {children}
    </span>
  );
}

// ──────────────────────────────────────────
// Toast
// ──────────────────────────────────────────
function Toast({ toast, onDismiss }: { toast: { kind: "success" | "error" | "info"; text: string } | null; onDismiss: () => void }) {
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(onDismiss, 3000);
    return () => clearTimeout(t);
  }, [toast, onDismiss]);
  if (!toast) return null;
  return (
    <div style={{
      position: "fixed", bottom: 24, left: "50%", transform: "translateX(-50%)",
      zIndex: 200, display: "flex", alignItems: "center", gap: 12,
      padding: "10px 14px 10px 10px", background: "var(--ink)", color: "#fff",
      borderRadius: 10, boxShadow: "var(--shadow-pop)", minWidth: 280, maxWidth: 460,
    }}>
      <div style={{
        width: 28, height: 28, borderRadius: "50%",
        background: toast.kind === "error" ? "var(--danger)" : "var(--scan)",
        color: "#fff", display: "grid", placeItems: "center",
      }}>
        <IconCheck size={14} />
      </div>
      <div style={{ flex: 1, fontSize: 13 }}>{toast.text}</div>
    </div>
  );
}

// ──────────────────────────────────────────
// Scan Modal
// ──────────────────────────────────────────
type BarcodeDetectorResult = { rawValue?: string };
type BarcodeDetectorConstructor = new (options?: { formats?: string[] }) => {
  detect: (source: ImageBitmapSource) => Promise<BarcodeDetectorResult[]>;
};
declare global { interface Window { BarcodeDetector?: BarcodeDetectorConstructor; } }

function ScanModal({
  sessionId,
  rows,
  onScan,
  onClose,
}: {
  sessionId: string;
  rows: InventoryRow[];
  onScan: (barcode: string) => void;
  onClose: () => void;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [status, setStatus] = useState<string>("正在啟動鏡頭…");
  const [lastScanned, setLastScanned] = useState<string | null>(null);
  const [manualInput, setManualInput] = useState("");
  const cooldownRef = useRef<Set<string>>(new Set());
  const stopRef = useRef(false);

  useEffect(() => {
    stopRef.current = false;
    let stream: MediaStream | null = null;

    async function start() {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
        }

        if (!window.BarcodeDetector) {
          setStatus("此裝置不支援相機掃碼，請使用手動輸入。");
          return;
        }
        const detector = new window.BarcodeDetector({ formats: ["ean_13", "code_128", "qr_code", "upc_a", "code_39"] });
        setStatus("準備就緒，請對準條碼");

        const scan = async () => {
          if (stopRef.current || !videoRef.current) return;
          try {
            const results = await detector.detect(videoRef.current);
            for (const r of results) {
              const code = r.rawValue?.trim();
              if (!code || cooldownRef.current.has(code)) continue;
              cooldownRef.current.add(code);
              setTimeout(() => cooldownRef.current.delete(code), 2000);
              setLastScanned(code);
              onScan(code);
              const match = rows.find((row) => row.product_id === code);
              setStatus(match ? `✓ ${match.product_name}` : `條碼: ${code}`);
            }
          } catch { /* ignore */ }
          if (!stopRef.current) requestAnimationFrame(scan);
        };
        requestAnimationFrame(scan);
      } catch {
        setStatus("無法存取鏡頭，請使用手動輸入。");
      }
    }

    start();
    return () => {
      stopRef.current = true;
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [rows, onScan]);

  function handleManual(e: React.FormEvent) {
    e.preventDefault();
    const code = manualInput.trim();
    if (!code) return;
    onScan(code);
    setLastScanned(code);
    const match = rows.find((row) => row.product_id === code);
    setStatus(match ? `✓ ${match.product_name}` : `條碼: ${code}`);
    setManualInput("");
  }

  return (
    <div onClick={onClose} style={{
      position: "fixed", inset: 0, zIndex: 90,
      background: "var(--overlay)", display: "grid", placeItems: "center", padding: 24,
    }}>
      <div onClick={(e) => e.stopPropagation()} style={{
        background: "var(--surface)", borderRadius: 14,
        boxShadow: "var(--shadow-pop)", width: "100%", maxWidth: 480, overflow: "hidden",
      }}>
        <div style={{ padding: "16px 20px", borderBottom: "1px solid var(--border)", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <div>
            <div className="section-eyebrow">SCAN</div>
            <div style={{ fontSize: 16, fontWeight: 500, marginTop: 2 }}>掃描條碼</div>
          </div>
          <button className="btn btn--ghost btn--sm" onClick={onClose}><IconClose size={14} /></button>
        </div>

        <div style={{ padding: 20 }}>
          {/* Camera view */}
          <div style={{
            position: "relative", width: "100%", aspectRatio: "4/3",
            background: "#000", borderRadius: 8, overflow: "hidden", marginBottom: 14,
          }}>
            <video ref={videoRef} playsInline muted style={{ width: "100%", height: "100%", objectFit: "cover" }} />
            {/* Scanline animation */}
            <div style={{
              position: "absolute", left: "10%", right: "10%", height: 2,
              background: "var(--scan)", opacity: 0.85,
              animation: "scanline 2s linear infinite",
            }} />
            {/* Target corners */}
            {[["0%","0%",1,1],["0%","100%",1,-1],["100%","0%",-1,1],["100%","100%",-1,-1]].map(([t,l,sx,sy], i) => (
              <span key={i} style={{
                position:"absolute", top: t as string, left: l as string,
                width:20, height:20, borderTop: `2px solid var(--scan)`, borderLeft: `2px solid var(--scan)`,
                transform: `scaleX(${sx}) scaleY(${sy})`, transformOrigin: "top left",
              }} />
            ))}
          </div>

          {/* Status */}
          <div style={{
            padding: "8px 12px", borderRadius: 6, marginBottom: 14,
            background: lastScanned ? "var(--scan-bg)" : "var(--surface-2)",
            border: "1px solid " + (lastScanned ? "var(--scan-border)" : "var(--border)"),
            fontSize: 13, color: lastScanned ? "var(--scan-ink)" : "var(--ink-3)",
          }}>
            {status}
          </div>

          {/* Manual input */}
          <form onSubmit={handleManual} style={{ display: "flex", gap: 8 }}>
            <input
              className="input"
              placeholder="手動輸入條碼…"
              value={manualInput}
              onChange={(e) => setManualInput(e.target.value)}
              style={{ flex: 1 }}
            />
            <button type="submit" className="btn btn--primary">確認</button>
          </form>
        </div>
      </div>
    </div>
  );
}

// ──────────────────────────────────────────
// Audit Popover
// ──────────────────────────────────────────
function AuditPopover({ rowId, onClose }: { rowId: string; onClose: () => void }) {
  const [entries, setEntries] = useState<Array<{ id: string; action: string; from_value: string | null; to_value: string | null; operator: string; created_at: string }>>([]);
  useEffect(() => {
    getRowAudit(rowId).then(setEntries);
  }, [rowId]);
  return (
    <div style={{
      position: "fixed", inset: 0, zIndex: 90,
      background: "var(--overlay)", display: "grid", placeItems: "center", padding: 24,
    }} onClick={onClose}>
      <div onClick={(e) => e.stopPropagation()} style={{
        background: "var(--surface)", borderRadius: 12, boxShadow: "var(--shadow-pop)",
        width: "100%", maxWidth: 420, overflow: "hidden",
      }}>
        <div style={{ padding: "14px 18px", borderBottom: "1px solid var(--border)", display: "flex", justifyContent: "space-between" }}>
          <div style={{ fontSize: 14, fontWeight: 500 }}>編輯歷程</div>
          <button className="btn btn--ghost btn--sm" onClick={onClose}><IconClose size={14} /></button>
        </div>
        <div style={{ maxHeight: 340, overflow: "auto" }}>
          {entries.length === 0 ? (
            <div style={{ padding: 24, textAlign: "center", color: "var(--ink-4)", fontSize: 13 }}>尚無編輯紀錄</div>
          ) : (
            entries.map((e) => (
              <div key={e.id} style={{ padding: "10px 18px", borderBottom: "1px solid var(--border-subtle)" }}>
                <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 4 }}>
                  <span style={{ fontSize: 12, fontWeight: 500 }}>{e.action}</span>
                  <span style={{ fontFamily: "var(--font-mono)", fontSize: 10, color: "var(--ink-4)" }}>
                    {e.created_at.slice(0, 16).replace("T", " ")}
                  </span>
                </div>
                <div style={{ fontSize: 11, color: "var(--ink-3)" }}>
                  {e.from_value} → {e.to_value} · {e.operator}
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}

// ──────────────────────────────────────────
// Note Popover
// ──────────────────────────────────────────
function NotePopover({ rowId, initialNote, onClose, onSave }: { rowId: string; initialNote: string; onClose: () => void; onSave: (note: string) => void }) {
  const [val, setVal] = useState(initialNote);
  const [saving, startSaving] = useTransition();
  async function save() {
    startSaving(async () => {
      await updateRowNote(rowId, val);
      onSave(val);
      onClose();
    });
  }
  return (
    <div style={{
      position: "fixed", inset: 0, zIndex: 90,
      background: "var(--overlay)", display: "grid", placeItems: "center", padding: 24,
    }} onClick={onClose}>
      <div onClick={(e) => e.stopPropagation()} style={{
        background: "var(--surface)", borderRadius: 12, boxShadow: "var(--shadow-pop)",
        width: "100%", maxWidth: 400, overflow: "hidden",
      }}>
        <div style={{ padding: "14px 18px", borderBottom: "1px solid var(--border)", display: "flex", justifyContent: "space-between" }}>
          <div style={{ fontSize: 14, fontWeight: 500 }}>備考</div>
          <button className="btn btn--ghost btn--sm" onClick={onClose}><IconClose size={14} /></button>
        </div>
        <div style={{ padding: 18 }}>
          <textarea
            autoFocus
            className="input"
            value={val}
            onChange={(e) => setVal(e.target.value)}
            rows={4}
            style={{ height: "auto", padding: 10, resize: "vertical" }}
          />
          <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 12 }}>
            <button className="btn" onClick={() => { setVal(""); }}>清除</button>
            <button className="btn" onClick={onClose}>取消</button>
            <button className="btn btn--primary" onClick={save} disabled={saving}>
              <IconCheck size={14} /> 儲存
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ──────────────────────────────────────────
// Confirm Dialog
// ──────────────────────────────────────────
function ConfirmDialog({ title, desc, onConfirm, onCancel }: {
  title: string; desc?: string; onConfirm: () => void; onCancel: () => void;
}) {
  return (
    <div style={{
      position: "fixed", inset: 0, zIndex: 90,
      background: "var(--overlay)", display: "grid", placeItems: "center", padding: 24,
    }} onClick={onCancel}>
      <div onClick={(e) => e.stopPropagation()} style={{
        background: "var(--surface)", borderRadius: 14, boxShadow: "var(--shadow-pop)",
        width: "100%", maxWidth: 420, padding: 24,
      }}>
        <div className="section-eyebrow" style={{ color: "var(--danger-ink)", marginBottom: 6 }}>確認操作</div>
        <h3 style={{ fontSize: 18, fontWeight: 500, margin: "0 0 8px" }}>{title}</h3>
        {desc && <p style={{ fontSize: 13, color: "var(--ink-3)", margin: "0 0 18px", lineHeight: 1.6 }}>{desc}</p>}
        <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
          <button className="btn" onClick={onCancel}>取消</button>
          <button className="btn btn--danger" onClick={onConfirm}><IconTrash size={12} /> 確認</button>
        </div>
      </div>
    </div>
  );
}

// ──────────────────────────────────────────
// Status Picker Dropdown
// ──────────────────────────────────────────
function StatusPicker({
  row,
  kind,
  onUpdate,
}: {
  row: InventoryRow;
  kind: "status" | "confirm_status";
  onUpdate: (patch: Partial<InventoryRow>) => void;
}) {
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();

  const options = kind === "status"
    ? [["pending", "待盤點"], ["done", "已盤點"], ["warn", "數量異常"], ["danger", "不入庫"]] as const
    : [["unconfirmed", "未確認"], ["confirmed", "已確認"], ["rejected", "不入庫"], ["warn", "異常"]] as const;

  const current = kind === "status"
    ? STATUS_LABEL[row.status]
    : CONFIRM_LABEL[row.confirm_status];

  function choose(val: string) {
    setOpen(false);
    const patch = kind === "status" ? { status: val as RowStatus } : { confirm_status: val as ConfirmStatus };
    onUpdate(patch);
    startTransition(async () => {
      if (kind === "status") await updateRowStatus(row.id, val as RowStatus);
      else await updateRowConfirm(row.id, val as ConfirmStatus);
    });
  }

  return (
    <div style={{ position: "relative", display: "inline-block" }}>
      <button onClick={() => setOpen((o) => !o)} style={{ background: "transparent", border: 0, padding: 0, cursor: "pointer", opacity: pending ? 0.6 : 1 }}>
        <Pill kind={current.kind}>{current.label}</Pill>
      </button>
      {open && (
        <>
          <div onClick={() => setOpen(false)} style={{ position: "fixed", inset: 0, zIndex: 10 }} />
          <div style={{
            position: "absolute", left: 0, top: "calc(100% + 4px)", zIndex: 11,
            background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 6,
            boxShadow: "var(--shadow-pop)", padding: 4, minWidth: 140,
          }}>
            {options.map(([k, l]) => (
              <button key={k} onClick={() => choose(k)} style={{
                display: "flex", alignItems: "center", gap: 8,
                background: row[kind as keyof InventoryRow] === k ? "var(--surface-2)" : "transparent",
                border: 0, width: "100%", textAlign: "left", padding: "6px 8px", borderRadius: 4, cursor: "pointer", fontSize: 12, fontFamily: "inherit",
              }}>
                <Pill kind={kind === "status" ? STATUS_LABEL[k as RowStatus].kind : CONFIRM_LABEL[k as ConfirmStatus].kind}>{l}</Pill>
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

// ──────────────────────────────────────────
// Editable Qty
// ──────────────────────────────────────────
function EditableQty({ row, onUpdate }: { row: InventoryRow; onUpdate: (patch: Partial<InventoryRow>) => void }) {
  const [editing, setEditing] = useState(false);
  const [val, setVal] = useState(row.qty);
  const inputRef = useRef<HTMLInputElement>(null);
  const [pending, startTransition] = useTransition();

  useEffect(() => { if (editing) inputRef.current?.select(); }, [editing]);

  function commit() {
    const n = Math.max(0, parseInt(String(val), 10) || 0);
    if (n !== row.qty) {
      const newStatus: RowStatus = n === 0 ? "pending" : row.expected_qty > 0 && n > row.expected_qty ? "warn" : "done";
      onUpdate({ qty: n, status: newStatus });
      startTransition(() => updateRowQty(row.id, n));
    }
    setEditing(false);
  }

  if (editing) {
    return (
      <input
        ref={inputRef}
        className="input mono"
        value={val}
        onChange={(e) => setVal(Number(e.target.value))}
        onBlur={commit}
        onKeyDown={(e) => { if (e.key === "Enter") commit(); else if (e.key === "Escape") setEditing(false); }}
        style={{ height: 26, width: 56, textAlign: "right", fontSize: 14, fontWeight: 600, padding: "0 6px", outline: "2px solid var(--ink)", outlineOffset: -1 }}
      />
    );
  }
  return (
    <span
      className="mono"
      onClick={() => { setVal(row.qty); setEditing(true); }}
      style={{
        fontSize: 14, fontWeight: row.qty > 0 ? 600 : 400,
        color: row.qty === 0 ? "var(--ink-4)" : "var(--ink)",
        cursor: "pointer", padding: "2px 6px", borderRadius: 4,
        display: "inline-block", minWidth: 28, textAlign: "right",
        opacity: pending ? 0.5 : 1,
      }}
    >
      {row.qty}
    </span>
  );
}

// ──────────────────────────────────────────
// Main component
// ──────────────────────────────────────────
export default function InventoryClient({ initialSession, userEmail }: Props) {
  const [session, setSession] = useState<SessionWithRows | null>(initialSession);
  const [rows, setRows] = useState<InventoryRow[]>(initialSession?.inventory_rows ?? []);
  const [filter, setFilter] = useState<RowStatus | "all">("all");
  const [search, setSearch] = useState("");
  const [scanOpen, setScanOpen] = useState(false);
  const [toast, setToast] = useState<{ kind: "success" | "error" | "info"; text: string } | null>(null);
  const [notePopover, setNotePopover] = useState<string | null>(null);
  const [auditPopover, setAuditPopover] = useState<string | null>(null);
  const [confirmDialog, setConfirmDialog] = useState<{ kind: "clear" | "complete" | "deleteRow"; rowId?: string } | null>(null);

  // Sheet loader state
  const [sheetUrl, setSheetUrl] = useState(initialSession?.sheet_url ?? "");
  const [sheetName, setSheetName] = useState(initialSession?.sheet_name ?? "");
  const [sheetLoading, setSheetLoading] = useState(false);

  const [isPending, startTransition] = useTransition();

  function flash(text: string, kind: "success" | "error" | "info" = "success") {
    setToast({ kind, text });
  }

  // ── Load sheet ──
  async function loadSheet() {
    if (!sheetUrl.trim()) { flash("請輸入工作表連結", "error"); return; }
    setSheetLoading(true);
    try {
      const params = new URLSearchParams({ url: sheetUrl, sheetName: sheetName || "" });
      const res = await fetch(`/api/sheet-products?${params}`);
      if (!res.ok) throw new Error(await res.text());
      const products: Array<{ id: string; name: string; color: string; size: string; expected_qty?: number }> = await res.json();

      let currentSession = session;
      if (!currentSession) {
        const title = sheetName || `盤點 ${new Date().toLocaleDateString("zh-TW")}`;
        const newSession = await createSession(title, sheetName, sheetUrl);
        currentSession = { ...newSession, inventory_rows: [] };
        setSession(currentSession);
      }

      const newRows: Omit<InventoryRow, "id" | "created_at">[] = products.map((p) => ({
        session_id: currentSession!.id,
        product_id: p.id,
        product_name: p.name,
        color: p.color,
        size: p.size,
        qty: 0,
        expected_qty: p.expected_qty ?? 0,
        scan_date: null,
        status: "pending" as RowStatus,
        confirm_status: "unconfirmed" as ConfirmStatus,
        note: "",
        is_new: false,
        last_edited_at: null,
        last_edited_by: null,
        first_scanned_at: null,
        last_scanned_at: null,
      }));

      await bulkUpsertRows(currentSession!.id, newRows);

      // Refresh rows from server
      const r = await fetch(`/api/session-rows?sessionId=${currentSession!.id}`).then(r => r.json()).catch(() => null);
      if (r) setRows(r);
      else setRows((prev) => [...prev, ...newRows.map((row) => ({ ...row, id: crypto.randomUUID(), created_at: new Date().toISOString() }))]);

      flash(`已載入 ${products.length} 個品項`);
    } catch (err) {
      flash(`載入失敗：${err instanceof Error ? err.message : "未知錯誤"}`, "error");
    } finally {
      setSheetLoading(false);
    }
  }

  // ── Scan ──
  async function handleScan(barcode: string) {
    if (!session) return;
    try {
      const existing = rows.find((r) => r.product_id === barcode);
      if (existing) {
        const newQty = existing.qty + 1;
        const newStatus: RowStatus = existing.expected_qty > 0 && newQty > existing.expected_qty ? "warn" : "done";
        updateRowLocal(existing.id, { qty: newQty, status: newStatus });
        flash(`${existing.product_name} → ${newQty}`, "success");
      } else {
        const newRow: InventoryRow = {
          id: "temp-" + barcode,
          session_id: session.id,
          product_id: barcode,
          product_name: barcode,
          color: "", size: "", qty: 1, expected_qty: 0,
          scan_date: new Date().toISOString().slice(0, 10),
          status: "done", confirm_status: "unconfirmed",
          note: "", is_new: true,
          last_edited_at: new Date().toISOString(),
          last_edited_by: userEmail,
          first_scanned_at: new Date().toISOString(),
          last_scanned_at: new Date().toISOString(),
          created_at: new Date().toISOString(),
        };
        setRows((prev) => [newRow, ...prev]);
        flash(`新品項: ${barcode}`, "info");
      }
      // Persist in background
      startTransition(async () => {
        const { createClient } = await import("@/lib/supabase/client");
        const supabase = createClient();
        const now = new Date().toISOString();
        const today = now.slice(0, 10);
        const existing2 = rows.find((r) => r.product_id === barcode);
        if (existing2 && !existing2.id.startsWith("temp-")) {
          const newQty = existing2.qty + 1;
          const newStatus: RowStatus = existing2.expected_qty > 0 && newQty > existing2.expected_qty ? "warn" : "done";
          await supabase.from("inventory_rows").update({
            qty: newQty, status: newStatus,
            scan_date: today, last_scanned_at: now,
            first_scanned_at: existing2.first_scanned_at ?? now,
            last_edited_at: now, last_edited_by: userEmail,
          }).eq("id", existing2.id);
          await supabase.from("audit_log").insert({
            row_id: existing2.id, action: "掃碼",
            from_value: String(existing2.qty), to_value: String(newQty),
            operator: userEmail,
          });
        } else {
          const { data } = await supabase.from("inventory_rows").insert({
            session_id: session.id, product_id: barcode,
            product_name: barcode, color: "", size: "", qty: 1,
            expected_qty: 0, scan_date: today,
            status: "done" as RowStatus, confirm_status: "unconfirmed" as ConfirmStatus,
            note: "", is_new: true, first_scanned_at: now, last_scanned_at: now,
            last_edited_at: now, last_edited_by: userEmail,
          }).select().single();
          if (data) {
            setRows((prev) => prev.map((r) => r.id === "temp-" + barcode ? data : r));
          }
        }
      });
    } catch (err) {
      flash("掃碼失敗", "error");
    }
  }

  function updateRowLocal(id: string, patch: Partial<InventoryRow>) {
    setRows((prev) => prev.map((r) => r.id === id ? { ...r, ...patch } : r));
  }

  // ── Complete ──
  async function handleComplete() {
    if (!session) return;
    setConfirmDialog(null);
    startTransition(async () => {
      await completeSession(session.id);
      flash("盤點作業已完成，儲存至歷史紀錄");
      setSession(null);
      setRows([]);
    });
  }

  // ── Clear ──
  async function handleClear() {
    if (!session) return;
    setConfirmDialog(null);
    startTransition(async () => {
      await clearSession(session.id);
      setSession(null);
      setRows([]);
      flash("已清除盤點資料");
    });
  }

  // ── Delete row ──
  async function handleDeleteRow(rowId: string) {
    setConfirmDialog(null);
    setRows((prev) => prev.filter((r) => r.id !== rowId));
    startTransition(() => deleteRow(rowId));
    flash("已刪除品項");
  }

  // ── Export ──
  function handleExport() {
    const data = rows.map((r) => ({
      "品番": r.product_id,
      "品名": r.product_name,
      "顏色": r.color,
      "尺寸": r.size,
      "預期數量": r.expected_qty,
      "盤點數量": r.qty,
      "盤點日期": r.scan_date ?? "",
      "狀態": STATUS_LABEL[r.status].label,
      "入庫確認": CONFIRM_LABEL[r.confirm_status].label,
      "備考": r.note,
    }));
    const ws = XLSX.utils.json_to_sheet(data);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "盤點");
    const dateStr = new Date().toISOString().slice(0, 10);
    XLSX.writeFile(wb, `MINIMUS_inventory_${dateStr}.xlsx`);
  }

  // ── Filtered rows ──
  const filtered = useMemo(() => {
    let rs = rows;
    if (filter !== "all") rs = rs.filter((r) => r.status === filter);
    if (search.trim()) {
      const q = search.toLowerCase();
      rs = rs.filter((r) => r.product_id.toLowerCase().includes(q) || r.product_name.toLowerCase().includes(q));
    }
    return [...rs].sort((a, b) => {
      if (!a.scan_date && !b.scan_date) return a.product_id.localeCompare(b.product_id);
      if (!a.scan_date) return 1;
      if (!b.scan_date) return -1;
      if (a.scan_date !== b.scan_date) return b.scan_date.localeCompare(a.scan_date);
      return (b.last_edited_at ?? "").localeCompare(a.last_edited_at ?? "");
    });
  }, [rows, filter, search]);

  const counts = useMemo(() => ({
    all: rows.length,
    pending: rows.filter((r) => r.status === "pending").length,
    done: rows.filter((r) => r.status === "done").length,
    warn: rows.filter((r) => r.status === "warn").length,
    danger: rows.filter((r) => r.status === "danger").length,
  }), [rows]);

  // ──────────────────────────────────────────
  // Render
  // ──────────────────────────────────────────
  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", overflow: "hidden" }}>
      {/* Top bar */}
      <div style={{
        height: 56, borderBottom: "1px solid var(--border)", background: "var(--surface)",
        display: "flex", alignItems: "center", padding: "0 24px", gap: 16, flexShrink: 0,
      }}>
        <div>
          <div style={{ fontSize: 14, fontWeight: 500 }}>盤點作業</div>
          <div style={{ fontSize: 11, color: "var(--ink-3)", marginTop: 1 }}>
            {session
              ? <>{session.sheet_name || "盤點中"} · {counts.done} / {counts.all} 已盤點</>
              : <span style={{ color: "var(--ink-4)" }}>尚未載入工作表</span>
            }
          </div>
        </div>
        <div style={{ flex: 1 }} />
        <div style={{ position: "relative", width: 260 }}>
          <span style={{ position: "absolute", left: 10, top: "50%", transform: "translateY(-50%)", color: "var(--ink-4)", pointerEvents: "none" }}>
            <IconSearch size={14} />
          </span>
          <input
            className="input"
            placeholder="搜尋品番、品名…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            style={{ paddingLeft: 32, height: 32 }}
          />
        </div>
        {session && <Pill kind="done">已自動儲存</Pill>}
      </div>

      {/* Work bar */}
      <div style={{
        padding: "12px 24px", borderBottom: "1px solid var(--border)", background: "var(--bg)",
        display: "grid", gridTemplateColumns: "1.8fr 1fr", gap: 16, flexShrink: 0,
      }}>
        {/* Sheet loader */}
        <div style={{
          background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 10,
          padding: 14, display: "flex", flexDirection: "column", gap: 10,
        }}>
          <div style={{ display: "grid", gridTemplateColumns: "auto 1fr 1fr auto", gap: 12, alignItems: "end" }}>
            <div style={{
              width: 32, height: 32, borderRadius: 6, background: "var(--surface-2)",
              display: "grid", placeItems: "center", color: "var(--ink-2)", alignSelf: "center",
            }}>
              <IconSheet size={14} />
            </div>
            <div>
              <label className="field-label">工作表連結</label>
              <input className="input" value={sheetUrl} onChange={(e) => setSheetUrl(e.target.value)} disabled={sheetLoading} placeholder="Google Sheets URL…" />
            </div>
            <div>
              <label className="field-label">工作表名稱</label>
              <input className="input" value={sheetName} onChange={(e) => setSheetName(e.target.value)} disabled={sheetLoading} placeholder="Sheet1" />
            </div>
            <button className="btn btn--primary" onClick={loadSheet} disabled={sheetLoading || isPending}>
              {sheetLoading ? "載入中…" : session ? "重新載入" : "載入工作表"}
            </button>
          </div>
        </div>

        {/* Scan card */}
        <div style={{
          background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 10,
          padding: 14, display: "flex", flexDirection: "column", gap: 10,
        }}>
          <div className="section-eyebrow">SCAN</div>
          <button
            className="btn btn--scan"
            onClick={() => {
              if (!session) {
                flash("請先載入工作表再開始掃碼", "error");
                return;
              }
              setScanOpen(true);
            }}
            style={{ height: 44, fontSize: 14, fontWeight: 600, width: "100%" }}
          >
            <IconScan size={18} /> 開始掃碼
          </button>
          <div style={{ fontSize: 11, color: "var(--ink-3)", lineHeight: 1.5 }}>
            支援 EAN-13、Code 128、QR Code
          </div>
        </div>
      </div>

      {/* Filter bar */}
      <div style={{
        display: "flex", alignItems: "center", gap: 8,
        padding: "10px 24px", borderBottom: "1px solid var(--border)", background: "var(--surface)", flexShrink: 0,
      }}>
        <div style={{ display: "inline-flex", border: "1px solid var(--border-strong)", borderRadius: 6, overflow: "hidden", height: 32 }}>
          {([["all", "全部"], ["pending", "待盤點"], ["done", "已盤點"], ["warn", "異常"], ["danger", "不入庫"]] as const).map(([key, label], i, arr) => {
            const active = filter === key;
            const n = counts[key];
            return (
              <button key={key} onClick={() => setFilter(key)} style={{
                border: 0, background: active ? "var(--ink)" : "var(--surface)",
                color: active ? "#fff" : "var(--ink-2)",
                fontSize: 12, padding: "0 12px", display: "inline-flex", alignItems: "center", gap: 6,
                borderRight: i < arr.length - 1 ? "1px solid var(--border-strong)" : "none",
                cursor: "pointer", fontFamily: "inherit",
              }}>
                {label}
                <span style={{ fontFamily: "var(--font-mono)", fontSize: 11, color: active ? "rgba(255,255,255,0.65)" : "var(--ink-4)" }}>{n}</span>
              </button>
            );
          })}
        </div>
        <div style={{ flex: 1 }} />
      </div>

      {/* Table */}
      <div style={{ flex: 1, background: "var(--surface)", overflow: "auto" }}>
        {rows.length === 0 ? (
          <div style={{ flex: 1, padding: 48 }}>
            <div style={{ maxWidth: 520, margin: "0 auto" }}>
              <div style={{ background: "var(--bg)", border: "1px solid var(--border)", borderRadius: 10, padding: 28 }}>
                <div className="section-eyebrow" style={{ marginBottom: 8 }}>START</div>
                <div style={{ fontSize: 18, fontWeight: 600, letterSpacing: "-0.01em" }}>開始盤點</div>
                <p style={{ fontSize: 13, color: "var(--ink-3)", lineHeight: 1.6, margin: "6px 0 16px" }}>
                  先載入 Google Sheets 工作表，或直接開始掃碼新增品項。
                </p>
                <div style={{ display: "flex", gap: 8 }}>
                  <button className="btn btn--primary" onClick={() => document.querySelector<HTMLInputElement>(".input")?.focus()}>
                    載入工作表
                  </button>
                  <button className="btn btn--scan" onClick={() => setScanOpen(true)}>
                    <IconScan size={14} /> 直接掃碼
                  </button>
                </div>
              </div>
            </div>
          </div>
        ) : (
          <table className="tbl" style={{ minWidth: 1200 }}>
            <colgroup>
              <col style={{ width: 148 }} />
              <col style={{ width: 160 }} />
              <col style={{ width: 120 }} />
              <col style={{ width: 60 }} />
              <col style={{ width: 68 }} />
              <col style={{ width: 68 }} />
              <col style={{ width: 116 }} />
              <col style={{ width: 112 }} />
              <col />
              <col style={{ width: 130 }} />
            </colgroup>
            <thead>
              <tr>
                <th>品番</th>
                <th>品名</th>
                <th>顏色</th>
                <th>尺寸</th>
                <th style={{ textAlign: "right" }}>預期</th>
                <th style={{ textAlign: "right" }}>數量</th>
                <th>狀態</th>
                <th>入庫確認</th>
                <th>備考</th>
                <th style={{ textAlign: "right" }}>操作</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((r) => (
                <tr key={r.id} className={r.is_new ? "is-new" : ""}>
                  <td className="mono" style={{ fontSize: 11.5, color: "var(--ink-2)", whiteSpace: "nowrap" }}>
                    {r.product_id}
                    {r.is_new && <span className="pill pill--info" style={{ marginLeft: 6, height: 16, padding: "0 5px", fontSize: 9 }}><span className="dot" />NEW</span>}
                  </td>
                  <td style={{ fontWeight: 500 }}>{r.product_name}</td>
                  <td style={{ color: "var(--ink-2)", fontSize: 12 }}>{r.color}</td>
                  <td className="mono" style={{ color: "var(--ink-2)", fontSize: 12 }}>{r.size}</td>
                  <td className="mono" style={{ textAlign: "right", color: "var(--ink-3)" }}>{r.expected_qty || "—"}</td>
                  <td style={{ textAlign: "right" }}>
                    <EditableQty row={r} onUpdate={(patch) => updateRowLocal(r.id, patch)} />
                  </td>
                  <td>
                    <StatusPicker row={r} kind="status" onUpdate={(patch) => updateRowLocal(r.id, patch)} />
                  </td>
                  <td>
                    <StatusPicker row={r} kind="confirm_status" onUpdate={(patch) => updateRowLocal(r.id, patch)} />
                  </td>
                  <td style={{ verticalAlign: "middle", padding: "8px 12px" }}>
                    <div
                      onClick={() => setNotePopover(r.id)}
                      style={{
                        cursor: "pointer", minHeight: 28, maxHeight: 56,
                        padding: "6px 8px", borderRadius: 4,
                        background: r.note ? "var(--warn-bg)" : "transparent",
                        border: "1px solid " + (r.note ? "var(--warn-border)" : "transparent"),
                        fontSize: 12, lineHeight: 1.45, color: r.note ? "var(--warn-ink)" : "var(--ink-4)",
                        overflow: "hidden", display: "-webkit-box",
                        WebkitLineClamp: 2, WebkitBoxOrient: "vertical",
                        fontStyle: r.note ? "normal" : "italic",
                      } as React.CSSProperties}
                    >
                      {r.note || "點擊新增備考"}
                    </div>
                  </td>
                  <td>
                    <div style={{ display: "inline-flex", gap: 2, alignItems: "center", justifyContent: "flex-end" }}>
                      <button className="btn btn--sm" onClick={() => {
                        updateRowLocal(r.id, { qty: r.qty + 1, status: (r.expected_qty > 0 && r.qty + 1 > r.expected_qty ? "warn" : "done") as RowStatus });
                        startTransition(() => updateRowQty(r.id, r.qty + 1));
                      }} title="+1"><IconPlus size={12} /></button>
                      <button className="btn btn--sm" onClick={() => {
                        const newQty = Math.max(0, r.qty - 1);
                        updateRowLocal(r.id, { qty: newQty, status: newQty === 0 ? "pending" : "done" });
                        startTransition(() => updateRowQty(r.id, newQty));
                      }} title="-1"><IconMinus size={12} /></button>
                      <button
                        className="btn btn--sm"
                        style={{ color: "var(--danger-ink)" }}
                        onClick={() => setConfirmDialog({ kind: "deleteRow", rowId: r.id })}
                        title="刪除"
                      >
                        <IconTrash size={12} />
                      </button>
                      <button
                        onClick={() => setAuditPopover(r.id)}
                        style={{
                          width: 24, height: 24, border: 0, background: "transparent",
                          borderRadius: 4, color: "var(--ink-4)",
                          display: "inline-grid", placeItems: "center", cursor: "pointer",
                        }}
                        title="編輯歷程"
                      >
                        <IconHistory size={13} />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {/* Bottom bar */}
      <div style={{
        height: 60, borderTop: "1px solid var(--border)", background: "var(--surface)",
        padding: "0 24px", display: "flex", alignItems: "center", gap: 16, flexShrink: 0,
      }}>
        <div style={{ display: "flex", alignItems: "baseline", gap: 12 }}>
          <span style={{ fontSize: 12, color: "var(--ink-3)" }}>已盤點</span>
          <span>
            <span className="mono" style={{ fontSize: 22, fontWeight: 600 }}>{counts.done}</span>
            <span className="mono" style={{ color: "var(--ink-4)", marginLeft: 4 }}>/ {counts.all}</span>
          </span>
          <span style={{ width: 1, height: 18, background: "var(--border)" }} />
          <span style={{ fontSize: 12, color: "var(--ink-3)" }}>異常</span>
          <span className="mono" style={{ fontSize: 16, fontWeight: 600, color: counts.warn > 0 ? "var(--warn-ink)" : "var(--ink-4)" }}>{counts.warn}</span>
          <span style={{ fontSize: 12, color: "var(--ink-3)" }}>不入庫</span>
          <span className="mono" style={{ fontSize: 16, fontWeight: 600, color: counts.danger > 0 ? "var(--danger-ink)" : "var(--ink-4)" }}>{counts.danger}</span>
        </div>
        <div style={{ flex: 1 }} />
        <button className="btn" onClick={handleExport} disabled={rows.length === 0}>
          <IconDownload size={14} /> 匯出 XLSX
        </button>
        {session && (
          <button className="btn btn--ghost" style={{ color: "var(--danger-ink)" }}
            onClick={() => setConfirmDialog({ kind: "clear" })}>
            清除資料
          </button>
        )}
        {session && (
          <button className="btn btn--primary btn--lg" onClick={() => setConfirmDialog({ kind: "complete" })}>
            <IconCheck size={14} /> 完成盤點
          </button>
        )}
      </div>

      {/* Modals */}
      {scanOpen && session && (
        <ScanModal
          sessionId={session.id}
          rows={rows}
          onScan={handleScan}
          onClose={() => setScanOpen(false)}
        />
      )}
      {notePopover && (
        <NotePopover
          rowId={notePopover}
          initialNote={rows.find((r) => r.id === notePopover)?.note ?? ""}
          onClose={() => setNotePopover(null)}
          onSave={(note) => updateRowLocal(notePopover, { note })}
        />
      )}
      {auditPopover && (
        <AuditPopover rowId={auditPopover} onClose={() => setAuditPopover(null)} />
      )}
      {confirmDialog?.kind === "deleteRow" && (
        <ConfirmDialog
          title="刪除品項"
          desc="此操作無法復原。"
          onConfirm={() => handleDeleteRow(confirmDialog.rowId!)}
          onCancel={() => setConfirmDialog(null)}
        />
      )}
      {confirmDialog?.kind === "clear" && (
        <ConfirmDialog
          title="清除所有盤點資料"
          desc="目前的盤點作業與所有品項資料將被刪除，此操作無法復原。"
          onConfirm={handleClear}
          onCancel={() => setConfirmDialog(null)}
        />
      )}
      {confirmDialog?.kind === "complete" && (
        <ConfirmDialog
          title="完成盤點作業"
          desc={`共 ${counts.done} 件已盤點，${counts.pending} 件待盤點，${counts.warn} 件異常。完成後將存入歷史紀錄。`}
          onConfirm={handleComplete}
          onCancel={() => setConfirmDialog(null)}
        />
      )}
      <Toast toast={toast} onDismiss={() => setToast(null)} />
    </div>
  );
}
