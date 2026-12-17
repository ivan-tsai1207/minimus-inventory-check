"use client";
import Link, { useLinkStatus } from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState } from "react";
import { createClient } from "@/lib/supabase/client";
import WorkIcon from "./WorkIcon";

const entries = [
  ["/inventory", "庫存盤點", "scan"],
  ["/history", "盤點紀錄", "history"],
  ["/event", "活動用貨", "event"],
  ["/sales", "銷售出庫", "sales"],
] as const;

function NavLabel({
  label,
  icon,
}: {
  label: string;
  icon: (typeof entries)[number][2];
}) {
  const { pending } = useLinkStatus();
  return (
    <span className="nav-label" aria-busy={pending}>
      <span className="nav-icon">
        <WorkIcon name={icon} />
      </span>
      {label}
    </span>
  );
}

export default function Sidebar({
  email,
  active = true,
}: {
  email: string;
  active?: boolean;
}) {
  const path = usePathname(),
    router = useRouter();
  const [error, setError] = useState(""),
    [signingOut, setSigningOut] = useState(false);

  async function signOut() {
    setSigningOut(true);
    setError("");
    try {
      const { error } = await createClient().auth.signOut();
      if (error) throw error;
      router.replace("/login");
      router.refresh();
    } catch {
      setSigningOut(false);
      setError("登出失敗，請再試一次。");
    }
  }

  return (
    <header className="app-header">
      <div className="app-header-inner">
        <div className="brand">MINIMUS</div>
        {active && (
          <nav aria-label="主要導覽">
            {entries.map(([href, label, icon]) => (
              <Link
                key={href}
                href={href}
                aria-current={
                  path === href || path.startsWith(href + "/")
                    ? "page"
                    : undefined
                }
              >
                <NavLabel label={label} icon={icon} />
              </Link>
            ))}
          </nav>
        )}
        <div className="account-actions">
          <button
            title={email}
            disabled={signingOut}
            onClick={() => void signOut()}
          >
            <WorkIcon name="exit" />
            {signingOut ? "登出中…" : "登出"}
          </button>
          {error && <p role="alert">{error}</p>}
        </div>
      </div>
    </header>
  );
}
