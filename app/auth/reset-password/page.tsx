"use client";

import { FormEvent, useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";

export default function ResetPasswordPage() {
  const router = useRouter();
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [status, setStatus] = useState<"idle" | "loading" | "done" | "error">("idle");
  const [errorMsg, setErrorMsg] = useState("");

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setErrorMsg("");

    if (password.length < 8) {
      setErrorMsg("密碼至少需要 8 個字元。");
      return;
    }
    if (password !== confirm) {
      setErrorMsg("兩次輸入的密碼不相符。");
      return;
    }

    setStatus("loading");
    const supabase = createClient();
    const { error } = await supabase.auth.updateUser({ password });

    if (error) {
      setErrorMsg("重設失敗，連結可能已過期，請重新申請。");
      setStatus("error");
      return;
    }

    setStatus("done");
    setTimeout(() => router.replace("/inventory"), 2000);
  }

  return (
    <main style={{
      minHeight: "100vh", background: "var(--bg)",
      display: "flex", alignItems: "center", justifyContent: "center", padding: "24px",
    }}>
      <div style={{ width: "100%", maxWidth: 380 }}>
        <div style={{ textAlign: "center", marginBottom: 32 }}>
          <div style={{ fontFamily: "var(--font-mono)", fontSize: 11, letterSpacing: "0.18em", textTransform: "uppercase", color: "var(--ink-4)", marginBottom: 8 }}>
            MINIMUS
          </div>
          <h1 style={{ fontSize: 22, fontWeight: 600, color: "var(--ink)", margin: 0 }}>設定新密碼</h1>
        </div>

        <div style={{
          background: "var(--surface)", border: "1px solid var(--border)",
          borderRadius: "var(--r-3)", padding: "28px 24px", boxShadow: "var(--shadow-2)",
        }}>
          {status === "done" ? (
            <div style={{ textAlign: "center", padding: "8px 0" }}>
              <div style={{
                width: 48, height: 48, borderRadius: "50%",
                background: "var(--scan-bg)", border: "1px solid var(--scan-border)",
                display: "grid", placeItems: "center", margin: "0 auto 16px",
                color: "var(--scan-ink)", fontSize: 22,
              }}>
                ✓
              </div>
              <div style={{ fontSize: 15, fontWeight: 500, marginBottom: 8 }}>密碼已更新</div>
              <p style={{ fontSize: 13, color: "var(--ink-3)" }}>正在跳轉至系統…</p>
            </div>
          ) : (
            <form onSubmit={handleSubmit} style={{ display: "flex", flexDirection: "column", gap: 16 }}>
              <div>
                <label className="field-label" htmlFor="password">新密碼</label>
                <input
                  id="password"
                  type="password"
                  className="input input--lg"
                  placeholder="至少 8 個字元"
                  autoFocus
                  autoComplete="new-password"
                  value={password}
                  onChange={(e) => { setPassword(e.target.value); setErrorMsg(""); }}
                  required
                />
              </div>

              <div>
                <label className="field-label" htmlFor="confirm">確認新密碼</label>
                <input
                  id="confirm"
                  type="password"
                  className="input input--lg"
                  placeholder="再輸入一次"
                  autoComplete="new-password"
                  value={confirm}
                  onChange={(e) => { setConfirm(e.target.value); setErrorMsg(""); }}
                  required
                />
              </div>

              {errorMsg && (
                <p style={{
                  fontSize: 13, color: "var(--danger-ink)",
                  background: "var(--danger-bg)", border: "1px solid var(--danger-border)",
                  borderRadius: "var(--r-2)", padding: "8px 12px", margin: 0,
                }}>
                  {errorMsg}
                </p>
              )}

              <button
                type="submit"
                className="btn btn--primary btn--lg"
                disabled={status === "loading"}
                style={{ width: "100%" }}
              >
                {status === "loading" ? "更新中…" : "確認更新密碼"}
              </button>
            </form>
          )}
        </div>
      </div>
    </main>
  );
}
