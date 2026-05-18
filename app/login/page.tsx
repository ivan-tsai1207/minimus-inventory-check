"use client";

import { FormEvent, useEffect, useState } from "react";
import { useRouter } from "next/navigation";

const OPERATOR_STORAGE_KEY = "operator";

export default function LoginPage() {
  const router = useRouter();
  const [operator, setOperator] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    const savedOperator = localStorage.getItem(OPERATOR_STORAGE_KEY);
    if (savedOperator) {
      router.replace("/inventory-check");
      return;
    }
    setLoading(false);
  }, [router]);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = operator.trim();

    if (!trimmed) {
      setError("請輸入操作人名稱");
      return;
    }

    localStorage.setItem(OPERATOR_STORAGE_KEY, trimmed);
    router.replace("/inventory-check");
  };

  if (loading) {
    return (
      <main className="flex min-h-screen items-center justify-center p-6">
        <p className="text-sm text-slate-500">載入中...</p>
      </main>
    );
  }

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-md items-center px-6 py-10">
      <section className="w-full rounded-lg border border-slate-200 bg-white p-6 shadow-sm">
        <h1 className="text-xl font-semibold">服飾條碼入庫 / 盤點系統</h1>
        <p className="mt-2 text-sm text-slate-600">請先登入再進入掃描頁面。</p>

        <form className="mt-6 space-y-4" onSubmit={handleSubmit}>
          <div className="space-y-1">
            <label className="block text-sm font-medium text-slate-700" htmlFor="operator">
              操作人
            </label>
            <input
              id="operator"
              autoFocus
              className="w-full rounded-md border border-slate-300 px-3 py-2 text-base outline-none ring-0 transition focus:border-slate-500"
              placeholder="例如：admin"
              value={operator}
              onChange={(event) => {
                setOperator(event.target.value);
                setError("");
              }}
            />
          </div>

          {error ? <p className="text-sm text-rose-600">{error}</p> : null}

          <button
            type="submit"
            className="w-full rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white transition hover:bg-slate-800"
          >
            登入
          </button>
        </form>
      </section>
    </main>
  );
}
