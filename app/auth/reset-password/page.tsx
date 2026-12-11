"use client";

import { FormEvent, useState } from "react";
import { useRouter } from "next/navigation";
import AuthPanel from "@/app/components/AuthPanel";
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
    try {
      const { error } = await createClient().auth.updateUser({ password });
      if (error) {
        setErrorMsg("重設失敗，連結可能已過期，請重新申請。");
        setStatus("error");
        return;
      }
      setStatus("done");
      router.replace("/inventory");
    } catch {
      setErrorMsg("暫時無法確認密碼是否已更新，請檢查網路後再試。");
      setStatus("error");
    }
  }

  return (
    <AuthPanel title="設定新密碼">
      {status === "done" ? (
        <p role="status">密碼已更新，正在開啟盤點頁…</p>
      ) : (
        <form onSubmit={handleSubmit} aria-busy={status === "loading"} method="post">
          <div>
            <label className="field-label" htmlFor="password">新密碼</label>
            <input id="password" type="password" className="input" placeholder="至少 8 個字元"
              autoComplete="new-password" value={password} required
              onChange={(e) => { setPassword(e.target.value); setErrorMsg(""); }} />
          </div>
          <div>
            <label className="field-label" htmlFor="confirm">確認新密碼</label>
            <input id="confirm" type="password" className="input" autoComplete="new-password"
              value={confirm} required onChange={(e) => { setConfirm(e.target.value); setErrorMsg(""); }} />
          </div>
          {errorMsg && <p className="auth-error" role="alert">{errorMsg}</p>}
          <button type="submit" className="btn btn--primary" disabled={status === "loading"}>
            {status === "loading" ? "更新中…" : "確認更新密碼"}
          </button>
        </form>
      )}
    </AuthPanel>
  );
}
