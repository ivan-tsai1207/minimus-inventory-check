"use client";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState } from "react";
import { createClient } from "@/lib/supabase/client";
const entries = [
  ["/inventory", "庫存盤點"],
  ["/history", "盤點紀錄"],
  ["/event", "本次活動用貨"],
];
export default function Sidebar({
  email,
  active = true,
}: {
  email: string;
  active?: boolean;
}) {
  const path = usePathname(),
    router = useRouter(),
    [error, setError] = useState("");
  return (
    <header className="app-header">
      <div className="app-header-inner">
        <div className="brand">MINIMUS</div>
        {active && (
          <nav aria-label="主要導覽">
            {entries.map(([href, label]) => (
              <Link
                key={href}
                href={href}
                aria-current={
                  path === href || path.startsWith(href + "/")
                    ? "page"
                    : undefined
                }
              >
                {label}
              </Link>
            ))}
          </nav>
        )}
        <button
          title={email}
          onClick={async () => {
            const { error } = await createClient().auth.signOut();
            if (error) setError("登出失敗，請再試一次。");
            else {
              router.replace("/login");
              router.refresh();
            }
          }}
        >
          登出
        </button>
        {error && <p role="alert">{error}</p>}
      </div>
    </header>
  );
}
