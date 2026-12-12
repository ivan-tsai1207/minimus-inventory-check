"use client";

import { FormEvent, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import AuthPanel from "@/app/components/AuthPanel";
import { createClient } from "@/lib/supabase/client";
import { lookupEmailByUsername } from "./actions";
import { boxLoginDestination } from "@/lib/warehouse/boxes";

export default function LoginPage() {
  const router = useRouter();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fields = new FormData(e.currentTarget);
    const password = String(fields.get("password") ?? "");
    setError("");
    setLoading(true);

    try {
      let email = String(fields.get("identifier") ?? "").trim();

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

      router.replace(boxLoginDestination(new URLSearchParams(window.location.search).get("next")));
    } catch {
      setError("登入時發生錯誤，請稍後再試。");
      setLoading(false);
    }
  }

  return (
    <AuthPanel title="庫存管理系統">
      <form onSubmit={handleSubmit} aria-busy={loading} method="post">
        <div>
          <label className="field-label" htmlFor="identifier">帳號 / Email</label>
          <input className="input" id="identifier" name="identifier" required autoCapitalize="none"
            autoComplete="username" spellCheck={false} placeholder="帳號名稱或 Email" onChange={() => setError("")} />
        </div>
        <div>
          <label className="field-label" htmlFor="password">密碼</label>
          <input className="input" id="password" name="password" type="password" autoComplete="current-password"
            required onChange={() => setError("")} />
        </div>
        {error && <p className="auth-error" role="alert">{error}</p>}
        <button className="btn btn--primary" type="submit" disabled={loading}>
          {loading ? "登入中…" : "登入"}
        </button>
      </form>
      <Link className="auth-link" href="/forgot-password">忘記密碼？</Link>
    </AuthPanel>
  );
}
