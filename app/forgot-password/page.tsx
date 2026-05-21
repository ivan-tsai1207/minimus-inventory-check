"use client";

import { FormEvent, useState } from "react";
import Link from "next/link";
import { sendPasswordReset } from "@/app/login/actions";

export default function ForgotPasswordPage() {
  const [identifier, setIdentifier] = useState("");
  const [status, setStatus] = useState<"idle" | "loading" | "sent" | "error">("idle");
  const [errorMsg, setErrorMsg] = useState("");

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setStatus("loading");
    setErrorMsg("");
    try {
      const siteUrl = window.location.origin;
      await sendPasswordReset(identifier.trim(), siteUrl);
      setStatus("sent");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "發送失敗，請稍後再試。");
      setStatus("error");
    }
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
          <h1 style={{ fontSize: 22, fontWeight: 600, color: "var(--ink)", margin: 0 }}>
            重設密碼
          </h1>
        </div>

        <div style={{
          background: "var(--surface)", border: "1px solid var(--border)",
          borderRadius: "var(--r-3)", padding: "28px 24px", boxShadow: "var(--shadow-2)",
        }}>
          {status === "sent" ? (
            <div style={{ textAlign: "center", padding: "8px 0" }}>
              <div style={{
                width: 48, height: 48, borderRadius: "50%",
                background: "var(--scan-bg)", border: "1px solid var(--scan-border)",
                display: "grid", placeItems: "center", margin: "0 auto 16px",
                color: "var(--scan-ink)", fontSize: 22,
              }}>
                ✓
              </div>
              <div style={{ fontSize: 15, fontWeight: 500, marginBottom: 8 }}>重設信件已發送</div>
              <p style={{ fontSize: 13, color: "var(--ink-3)", lineHeight: 1.6, margin: "0 0 20px" }}>
                請至信箱查收重設密碼的連結。如果幾分鐘後仍未收到，請確認帳號或聯絡管理員。
              </p>
              <Link href="/login" className="btn btn--primary" style={{ textDecoration: "none", display: "inline-flex" }}>
                回到登入頁
              </Link>
            </div>
          ) : (
            <form onSubmit={handleSubmit} style={{ display: "flex", flexDirection: "column", gap: 16 }}>
              <p style={{ fontSize: 13, color: "var(--ink-3)", margin: 0, lineHeight: 1.6 }}>
                輸入你的帳號名稱或 Email，系統會發送重設密碼連結到你的信箱。
              </p>

              <div>
                <label className="field-label" htmlFor="identifier">帳號 / Email</label>
                <input
                  id="identifier"
                  type="text"
                  className="input input--lg"
                  placeholder="帳號名稱或 Email"
                  autoFocus
                  value={identifier}
                  onChange={(e) => { setIdentifier(e.target.value); setErrorMsg(""); }}
                  required
                />
              </div>

              {status === "error" && (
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
                {status === "loading" ? "發送中…" : "發送重設連結"}
              </button>
            </form>
          )}
        </div>

        <div style={{ textAlign: "center", marginTop: 16 }}>
          <Link href="/login" style={{ fontSize: 13, color: "var(--ink-3)", textDecoration: "none" }}>
            ← 返回登入
          </Link>
        </div>
      </div>
    </main>
  );
}
