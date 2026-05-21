"use client";

import { useMemo, useState, useTransition } from "react";
import type { Member, UserRole } from "@/lib/types";
import { addMember, updateMemberRole, toggleMemberStatus, resetMemberPassword, deleteMember } from "./actions";
import { isInternalEmail } from "@/lib/memberUtils";

const ROLES: { id: UserRole; label: string; desc: string }[] = [
  { id: "admin",    label: "管理員",  desc: "全部權限，可管理成員與設定" },
  { id: "manager",  label: "主管",    desc: "可審核與完成盤點作業" },
  { id: "operator", label: "操作員",  desc: "可執行盤點與編輯數量" },
  { id: "viewer",   label: "檢視者",  desc: "只能查看，無法修改" },
];
const ROLE_COLOR: Record<string, { bg: string; bd: string; fg: string }> = {
  admin:    { bg: "oklch(0.95 0.04 28)",  bd: "oklch(0.85 0.07 28)",  fg: "oklch(0.42 0.14 28)" },
  manager:  { bg: "oklch(0.95 0.04 280)", bd: "oklch(0.85 0.07 280)", fg: "oklch(0.42 0.12 280)" },
  operator: { bg: "var(--scan-bg)",       bd: "var(--scan-border)",    fg: "var(--scan-ink)" },
  viewer:   { bg: "var(--surface-2)",     bd: "var(--border-strong)",  fg: "var(--ink-3)" },
};

function RoleBadge({ role }: { role: UserRole }) {
  const r = ROLES.find((x) => x.id === role);
  const c = ROLE_COLOR[role] ?? ROLE_COLOR.viewer;
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 6, padding: "2px 8px", borderRadius: 999, fontSize: 11, fontWeight: 500, background: c.bg, border: "1px solid " + c.bd, color: c.fg }}>
      <span style={{ width: 6, height: 6, borderRadius: "50%", background: "currentColor" }} />
      {r?.label ?? role}
    </span>
  );
}

function IconPlus({ size = 14 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>;
}
function IconSearch({ size = 14 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><circle cx="11" cy="11" r="8"/><path d="M21 21l-4.35-4.35"/></svg>;
}
function IconTrash({ size = 12 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>;
}
function IconKey({ size = 12 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><circle cx="7.5" cy="15.5" r="5.5"/><path d="M21 2l-9.6 9.6M15.5 7.5l3 3"/></svg>;
}
function IconClose({ size = 14 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>;
}

// ── 新增成員 Dialog ──
function AddMemberDialog({ onClose, onAdd }: { onClose: () => void; onAdd: (m: Member) => void }) {
  const [form, setForm] = useState({ name: "", email: "", role: "operator" as UserRole, password: "" });
  const [saving, startSaving] = useTransition();
  const [error, setError] = useState("");
  const noEmail = !form.email.trim();

  function save() {
    if (!form.name.trim()) { setError("請填寫姓名"); return; }
    if (noEmail && form.password.length < 8) { setError("沒有 Email 的帳號需設定至少 8 個字元的密碼"); return; }
    startSaving(async () => {
      try {
        await addMember(form.name, form.email, form.role, noEmail ? form.password : undefined);
        onAdd({
          id: crypto.randomUUID(), name: form.name, email: form.email,
          role: form.role, status: noEmail ? "active" : "invited",
          last_used_at: null, created_at: new Date().toISOString(),
        });
        onClose();
      } catch (err) {
        setError(err instanceof Error ? err.message : "新增失敗");
      }
    });
  }

  return (
    <div style={{ position: "fixed", inset: 0, zIndex: 90, background: "var(--overlay)", display: "grid", placeItems: "center", padding: 24 }} onClick={onClose}>
      <div onClick={(e) => e.stopPropagation()} style={{ background: "var(--surface)", borderRadius: 14, boxShadow: "var(--shadow-pop)", width: "100%", maxWidth: 480, overflow: "hidden" }}>
        <div style={{ padding: 24 }}>
          <div className="section-eyebrow" style={{ marginBottom: 6 }}>ORGANIZATION</div>
          <h3 style={{ fontSize: 20, fontWeight: 500, margin: "0 0 4px" }}>新增成員</h3>
          <p style={{ fontSize: 12, color: "var(--ink-3)", margin: "0 0 18px", lineHeight: 1.55 }}>
            Email 選填。沒有 Email 的帳號需設定初始密碼，無法自行重設密碼。
          </p>
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <div>
              <label className="field-label">姓名 / 帳號名稱 *</label>
              <input className="input input--lg" value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} placeholder="例如：ivan 或 星野 あかり" autoFocus />
            </div>
            <div>
              <label className="field-label">Email（選填）</label>
              <input className="input input--lg" type="email" value={form.email} onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))} placeholder="留空代表此帳號無 Email" />
            </div>
            {noEmail && (
              <div>
                <label className="field-label">初始密碼 *（至少 8 個字元）</label>
                <input className="input input--lg" type="password" value={form.password} onChange={(e) => setForm((f) => ({ ...f, password: e.target.value }))} placeholder="設定登入密碼" autoComplete="new-password" />
              </div>
            )}
            <div>
              <label className="field-label">角色</label>
              <select className="input input--lg" value={form.role} onChange={(e) => setForm((f) => ({ ...f, role: e.target.value as UserRole }))}>
                {ROLES.map((r) => <option key={r.id} value={r.id}>{r.label} — {r.desc}</option>)}
              </select>
            </div>
          </div>
          {error && <p style={{ fontSize: 12, color: "var(--danger-ink)", marginTop: 10 }}>{error}</p>}
        </div>
        <div style={{ padding: "14px 24px", background: "var(--surface-2)", borderTop: "1px solid var(--border-subtle)", display: "flex", alignItems: "center", gap: 10 }}>
          <span style={{ fontSize: 11, color: "var(--ink-3)" }}>角色預覽</span>
          <RoleBadge role={form.role} />
          {noEmail && <span style={{ fontSize: 11, color: "var(--warn-ink)", background: "var(--warn-bg)", border: "1px solid var(--warn-border)", borderRadius: 4, padding: "2px 8px" }}>無 Email</span>}
          <div style={{ flex: 1 }} />
          <button className="btn" onClick={onClose}>取消</button>
          <button className="btn btn--primary" disabled={!form.name || saving} onClick={save}>
            <IconPlus size={12} /> 新增成員
          </button>
        </div>
      </div>
    </div>
  );
}

// ── 重設密碼 Dialog ──
function ResetPasswordDialog({ member, onClose }: { member: Member; onClose: () => void }) {
  const [newPw, setNewPw] = useState("");
  const [confirm, setConfirm] = useState("");
  const [saving, startSaving] = useTransition();
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);

  function save() {
    if (newPw.length < 8) { setError("密碼至少需要 8 個字元"); return; }
    if (newPw !== confirm) { setError("兩次輸入的密碼不相符"); return; }
    startSaving(async () => {
      try {
        await resetMemberPassword(member.id, newPw);
        setDone(true);
      } catch (err) {
        setError(err instanceof Error ? err.message : "重設失敗");
      }
    });
  }

  return (
    <div style={{ position: "fixed", inset: 0, zIndex: 90, background: "var(--overlay)", display: "grid", placeItems: "center", padding: 24 }} onClick={onClose}>
      <div onClick={(e) => e.stopPropagation()} style={{ background: "var(--surface)", borderRadius: 14, boxShadow: "var(--shadow-pop)", width: "100%", maxWidth: 400, overflow: "hidden" }}>
        <div style={{ padding: "16px 20px", borderBottom: "1px solid var(--border)", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <div>
            <div className="section-eyebrow" style={{ marginBottom: 2 }}>重設密碼</div>
            <div style={{ fontSize: 15, fontWeight: 500 }}>{member.name}</div>
          </div>
          <button className="btn btn--ghost btn--sm" onClick={onClose}><IconClose /></button>
        </div>
        <div style={{ padding: 20 }}>
          {done ? (
            <div style={{ textAlign: "center", padding: "12px 0" }}>
              <div style={{ fontSize: 28, marginBottom: 10 }}>✓</div>
              <div style={{ fontSize: 14, fontWeight: 500 }}>密碼已成功重設</div>
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <div>
                <label className="field-label">新密碼</label>
                <input className="input input--lg" type="password" value={newPw} onChange={(e) => { setNewPw(e.target.value); setError(""); }} placeholder="至少 8 個字元" autoFocus autoComplete="new-password" />
              </div>
              <div>
                <label className="field-label">確認新密碼</label>
                <input className="input input--lg" type="password" value={confirm} onChange={(e) => { setConfirm(e.target.value); setError(""); }} placeholder="再輸入一次" autoComplete="new-password" />
              </div>
              {error && <p style={{ fontSize: 12, color: "var(--danger-ink)", margin: 0 }}>{error}</p>}
              <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 4 }}>
                <button className="btn" onClick={onClose}>取消</button>
                <button className="btn btn--primary" onClick={save} disabled={saving}>
                  <IconKey size={12} /> 確認重設
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ── 主元件 ──
export default function MembersClient({ initialMembers }: { initialMembers: Member[] }) {
  const [members, setMembers] = useState<Member[]>(initialMembers);
  const [q, setQ] = useState("");
  const [addOpen, setAddOpen] = useState(false);
  const [resetTarget, setResetTarget] = useState<Member | null>(null);
  const [isPending, startTransition] = useTransition();

  const filtered = useMemo(() => {
    if (!q.trim()) return members;
    const x = q.toLowerCase();
    return members.filter((m) => m.name.toLowerCase().includes(x) || m.email.toLowerCase().includes(x));
  }, [members, q]);

  const active = members.filter((m) => m.status === "active").length;
  const disabled = members.filter((m) => m.status === "disabled").length;

  function handleRoleChange(id: string, role: UserRole) {
    setMembers((prev) => prev.map((m) => m.id === id ? { ...m, role } : m));
    startTransition(() => updateMemberRole(id, role));
  }
  function handleToggle(id: string, status: string) {
    setMembers((prev) => prev.map((m) => m.id === id ? { ...m, status: status === "active" ? "disabled" : "active" } as Member : m));
    startTransition(() => toggleMemberStatus(id, status));
  }
  function handleDelete(id: string) {
    setMembers((prev) => prev.filter((m) => m.id !== id));
    startTransition(() => deleteMember(id));
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", background: "var(--bg)", overflow: "auto" }}>
      {/* Header */}
      <div style={{ padding: "28px 32px 24px", background: "var(--surface)", borderBottom: "1px solid var(--border)", display: "flex", alignItems: "flex-end", gap: 24, flexShrink: 0 }}>
        <div style={{ flex: 1 }}>
          <div className="section-eyebrow" style={{ marginBottom: 8 }}>ORGANIZATION · MEMBERS</div>
          <h1 style={{ fontSize: 26, fontWeight: 500, letterSpacing: "-0.01em", margin: 0 }}>成員管理</h1>
          <p style={{ fontSize: 13, color: "var(--ink-3)", margin: "6px 0 0", lineHeight: 1.55 }}>管理系統使用者的角色與存取權限。</p>
        </div>
        <button className="btn btn--primary" onClick={() => setAddOpen(true)}>
          <IconPlus size={14} /> 新增成員
        </button>
      </div>

      {/* Search bar */}
      <div style={{ padding: "14px 32px", display: "flex", alignItems: "center", gap: 10, borderBottom: "1px solid var(--border)", background: "var(--surface)", flexShrink: 0 }}>
        <div style={{ position: "relative", width: 280 }}>
          <span style={{ position: "absolute", left: 10, top: "50%", transform: "translateY(-50%)", color: "var(--ink-4)", pointerEvents: "none" }}><IconSearch size={14} /></span>
          <input className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜尋姓名或 email…" style={{ paddingLeft: 32, height: 32 }} />
        </div>
        <div style={{ flex: 1 }} />
        <span className="mono" style={{ fontSize: 12, color: "var(--ink-3)" }}>
          共 {members.length} 位 · {active} 啟用中 · {disabled} 已停用
        </span>
      </div>

      {/* Table */}
      <div style={{ padding: "0 32px 32px" }}>
        <div style={{ background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 10, overflow: "hidden", marginTop: 16 }}>
          <table className="tbl" style={{ width: "100%" }}>
            <colgroup>
              <col style={{ width: 200 }} /><col /><col style={{ width: 130 }} />
              <col style={{ width: 130 }} /><col style={{ width: 120 }} /><col style={{ width: 150 }} />
            </colgroup>
            <thead>
              <tr>
                <th>成員</th><th>Email</th><th>角色</th><th>狀態</th><th>最後使用</th><th style={{ textAlign: "right" }}>操作</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((m) => {
                const hasRealEmail = m.email && !isInternalEmail(m.email);
                return (
                  <tr key={m.id}>
                    <td>
                      <div style={{ fontSize: 13, fontWeight: 500 }}>{m.name}</div>
                      <div style={{ fontFamily: "var(--font-mono)", fontSize: 10, color: "var(--ink-4)", marginTop: 2 }}>{m.id.toUpperCase().slice(0, 8)}</div>
                    </td>
                    <td style={{ fontFamily: "var(--font-mono)", fontSize: 12, color: "var(--ink-2)" }}>
                      {hasRealEmail
                        ? m.email
                        : <span style={{ color: "var(--ink-5)", fontStyle: "italic", fontFamily: "inherit" }}>— 無 Email</span>
                      }
                    </td>
                    <td>
                      <select value={m.role} onChange={(e) => handleRoleChange(m.id, e.target.value as UserRole)} className="input" style={{ height: 28, padding: "0 8px", fontSize: 12, width: "100%", background: "var(--surface)" }}>
                        {ROLES.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
                      </select>
                    </td>
                    <td>
                      {m.status === "invited" ? (
                        <span className="pill pill--warn"><span className="dot" />待接受邀請</span>
                      ) : (
                        <label style={{ display: "inline-flex", alignItems: "center", gap: 8, cursor: "pointer" }}>
                          <span onClick={() => handleToggle(m.id, m.status)} style={{ width: 30, height: 18, borderRadius: 999, background: m.status === "active" ? "var(--scan)" : "var(--surface-3)", border: "1px solid " + (m.status === "active" ? "var(--scan-border)" : "var(--border-strong)"), position: "relative", display: "inline-block" }}>
                            <span style={{ position: "absolute", top: 1, left: m.status === "active" ? 13 : 1, width: 14, height: 14, borderRadius: "50%", background: "#fff", boxShadow: "0 1px 2px rgba(0,0,0,0.2)", transition: "left .15s" }} />
                          </span>
                          <span style={{ fontSize: 12, color: m.status === "active" ? "var(--ink)" : "var(--ink-3)" }}>
                            {m.status === "active" ? "啟用中" : "已停用"}
                          </span>
                        </label>
                      )}
                    </td>
                    <td style={{ fontSize: 12, color: "var(--ink-3)" }}>
                      {m.last_used_at ? m.last_used_at.slice(0, 10) : "—"}
                    </td>
                    <td style={{ textAlign: "right" }}>
                      <div style={{ display: "inline-flex", gap: 4 }}>
                        <button className="btn btn--sm btn--ghost" onClick={() => setResetTarget(m)} title="重設密碼">
                          <IconKey size={12} /> 重設密碼
                        </button>
                        <button className="btn btn--sm btn--ghost" style={{ color: "var(--danger-ink)" }} onClick={() => handleDelete(m.id)}>
                          <IconTrash size={12} /> 刪除
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
              {filtered.length === 0 && (
                <tr><td colSpan={6} style={{ textAlign: "center", color: "var(--ink-4)", padding: 32 }}>沒有符合條件的成員。</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {addOpen && (
        <AddMemberDialog onClose={() => setAddOpen(false)} onAdd={(m) => setMembers((prev) => [...prev, m])} />
      )}
      {resetTarget && (
        <ResetPasswordDialog member={resetTarget} onClose={() => setResetTarget(null)} />
      )}
    </div>
  );
}
