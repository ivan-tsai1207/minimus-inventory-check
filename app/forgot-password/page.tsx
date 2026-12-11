"use client";

import { FormEvent, useState } from "react";
import AuthPanel from "@/app/components/AuthPanel";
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
    <AuthPanel title="重設密碼" back>
      {status === "sent" ? (
        <p role="status">重設信件已發送。請至信箱查收重設密碼的連結。</p>
      ) : (
        <form onSubmit={handleSubmit} aria-busy={status === "loading"}>
          <p>輸入帳號或 Email，我們會將重設連結寄到你的信箱。</p>
          <div>
            <label className="field-label" htmlFor="identifier">帳號 / Email</label>
            <input id="identifier" className="input" value={identifier} autoCapitalize="none"
              autoComplete="username" spellCheck={false} required
              onChange={(e) => { setIdentifier(e.target.value); setErrorMsg(""); }} />
          </div>
          {errorMsg && <p role="alert" className="auth-error">{errorMsg}</p>}
          <button type="submit" className="btn btn--primary" disabled={status === "loading"}>
            {status === "loading" ? "發送中…" : "發送重設連結"}
          </button>
        </form>
      )}
    </AuthPanel>
  );
}
