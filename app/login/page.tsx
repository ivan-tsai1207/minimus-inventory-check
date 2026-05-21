"use client";

import { FormEvent, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import { lookupEmailByUsername } from "./actions";

export default function LoginPage() {
  const router = useRouter();
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError("");
    setLoading(true);

    try {
      let email = identifier.trim();

      // 如果不含 @ 就當作帳號名稱，查出對應 email
      if (!email.includes("@")) {
        const found = await lookupEmailByUsername(email);
        if (!found) {
          setError("找不到此帳號，請確認帳號名稱是否正確。");
          setLoading(false);
          return;
        }
        email = found;
      }

      const supabase = createClient();
      const { error: authError } = await supabase.auth.signInWithPassword({ email, password });

      if (authError) {
        setError("帳號或密碼錯誤，請重試。");
        setLoading(false);
        return;
      }

      router.replace("/inventory");
    } catch {
      setError("登入時發生錯誤，請稍後再試。");
      setLoading(false);
    }
  }

  return (
    <main style={{
      minHeight: "100vh",
      background: "var(--bg)",
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      padding: "24px",
    }}>
      <div style={{ width: "100%", maxWidth: 380 }}>
        {/* Brand */}
        <div style={{ textAlign: "center", marginBottom: 32 }}>
          <div style={{
            fontFamily: "var(--font-mono)",
            fontSize: 11, letterSpacing: "0.18em",
            textTransform: "uppercase", color: "var(--ink-4)", marginBottom: 8,
          }}>
            MINIMUS
          </div>
          <h1 style={{ fontSize: 22, fontWeight: 600, color: "var(--ink)", margin: 0 }}>
            庫存管理系統
          </h1>
          <p style={{ marginTop: 8, fontSize: 13, color: "var(--ink-3)" }}>
            請輸入帳號與密碼登入
          </p>
        </div>

        {/* Card */}
        <div style={{
          background: "var(--surface)", border: "1px solid var(--border)",
          borderRadius: "var(--r-3)", padding: "28px 24px", boxShadow: "var(--shadow-2)",
        }}>
          <form onSubmit={handleSubmit} style={{ display: "flex", flexDirection: "column", gap: 16 }}>
            <div>
              <label className="field-label" htmlFor="identifier">帳號 / Email</label>
              <input
                id="identifier"
                type="text"
                className="input input--lg"
                placeholder="帳號名稱或 Email"
                autoFocus
                autoComplete="username"
                value={identifier}
                onChange={(e) => { setIdentifier(e.target.value); setError(""); }}
                required
              />
            </div>

            <div>
              <label className="field-label" htmlFor="password">密碼</label>
              <input
                id="password"
                type="password"
                className="input input--lg"
                placeholder="••••••••"
                autoComplete="current-password"
                value={password}
                onChange={(e) => { setPassword(e.target.value); setError(""); }}
                required
              />
            </div>

            {error && (
              <p style={{
                fontSize: 13, color: "var(--danger-ink)",
                background: "var(--danger-bg)", border: "1px solid var(--danger-border)",
                borderRadius: "var(--r-2)", padding: "8px 12px", margin: 0,
              }}>
                {error}
              </p>
            )}

            <button
              type="submit"
              className="btn btn--primary btn--lg"
              disabled={loading}
              style={{ width: "100%", marginTop: 4 }}
            >
              {loading ? "登入中…" : "登入"}
            </button>
          </form>
        </div>

        {/* Forgot password */}
        <div style={{ textAlign: "center", marginTop: 16 }}>
          <Link
            href="/forgot-password"
            style={{ fontSize: 13, color: "var(--ink-3)", textDecoration: "none" }}
          >
            忘記密碼？
          </Link>
        </div>
      </div>
    </main>
  );
}
