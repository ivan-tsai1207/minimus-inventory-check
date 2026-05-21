"use client";

import { usePathname, useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { useState } from "react";
import type { User } from "@supabase/supabase-js";

interface Props {
  user: User;
}

function IconBarcode({ size = 14 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M3 5v14M7 5v14M11 5v14M15 5v7M15 16v3M19 5v4M19 14v5M3 9h1M3 17h4M19 11h1"/></svg>;
}
function IconInventory({ size = 18 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="4" width="18" height="6" rx="1"/><rect x="3" y="14" width="18" height="6" rx="1"/><path d="M7 7h.01M7 17h.01"/></svg>;
}
function IconHistory({ size = 18 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 4v5h5"/><path d="M12 7v5l3 2"/></svg>;
}
function IconMembers({ size = 18 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><circle cx="9" cy="8" r="3.2"/><path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6"/><circle cx="17" cy="10" r="2.4"/><path d="M21 20c0-2.4-1.8-4.4-4-4.9"/></svg>;
}
function IconSettings({ size = 18 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.6 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.6a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09A1.65 1.65 0 0 0 15 4.6a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9c.14.34.22.71.22 1.09 0 .76.43 1.45 1.11 1.78"/></svg>;
}
function IconLogout({ size = 14 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="M16 17l5-5-5-5"/><path d="M21 12H9"/></svg>;
}
function IconChevronLeft({ size = 14 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M11 18l-6-6 6-6M18 18l-6-6 6-6"/></svg>;
}

const NAV_WORKSPACE = [
  { href: "/inventory", label: "盤點作業", Icon: IconInventory },
  { href: "/history",   label: "盤點紀錄", Icon: IconHistory },
];
const NAV_ORG = [
  { href: "/members",  label: "成員管理", Icon: IconMembers },
  { href: "/settings", label: "系統設定", Icon: IconSettings },
];

export default function Sidebar({ user }: Props) {
  const pathname = usePathname();
  const router = useRouter();
  const [collapsed, setCollapsed] = useState(false);
  const W = collapsed ? 64 : 224;

  const initials = (user.email ?? "?").slice(0, 2).toUpperCase();

  async function handleLogout() {
    const supabase = createClient();
    await supabase.auth.signOut();
    router.replace("/login");
  }

  function NavItem({ href, label, Icon }: { href: string; label: string; Icon: (p: { size?: number }) => React.ReactNode }) {
    const active = pathname === href || pathname.startsWith(href + "/");
    return (
      <button
        onClick={() => router.push(href)}
        title={collapsed ? label : undefined}
        style={{
          display: "flex", alignItems: "center", gap: 10,
          padding: collapsed ? "0" : "0 12px",
          justifyContent: collapsed ? "center" : "flex-start",
          height: 36, width: "100%",
          background: active ? "rgba(255,255,255,0.10)" : "transparent",
          color: active ? "#fff" : "rgba(255,255,255,0.65)",
          border: 0, borderRadius: 6, cursor: "pointer",
          fontSize: 13, fontWeight: active ? 500 : 400,
          position: "relative",
          fontFamily: "inherit",
        }}
      >
        {active && (
          <span style={{
            position: "absolute", left: 0, top: 6, bottom: 6, width: 2,
            background: "var(--scan)", borderRadius: 2,
          }} />
        )}
        <Icon size={18} />
        {!collapsed && <span style={{ flex: 1, textAlign: "left" }}>{label}</span>}
        {!collapsed && active && (
          <span style={{ width: 4, height: 4, borderRadius: "50%", background: "var(--scan)" }} />
        )}
      </button>
    );
  }

  function NavGroup({ title, items }: { title: string; items: typeof NAV_WORKSPACE }) {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
        {!collapsed && (
          <div style={{
            fontFamily: "var(--font-mono)", fontSize: 10, color: "rgba(255,255,255,0.35)",
            letterSpacing: "0.12em", padding: "10px 12px 4px",
          }}>
            {title}
          </div>
        )}
        {collapsed && <div style={{ height: 12 }} />}
        {items.map((it) => <NavItem key={it.href} {...it} />)}
      </div>
    );
  }

  return (
    <aside style={{
      width: W, background: "#15120D", color: "#fff",
      display: "flex", flexDirection: "column",
      flexShrink: 0, transition: "width .18s ease",
      borderRight: "1px solid rgba(255,255,255,0.06)",
    }}>
      {/* Brand */}
      <div style={{
        height: 56, padding: collapsed ? 0 : "0 14px",
        display: "flex", alignItems: "center",
        justifyContent: collapsed ? "center" : "space-between",
        borderBottom: "1px solid rgba(255,255,255,0.06)",
        flexShrink: 0,
      }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <div style={{
            width: 26, height: 26, borderRadius: 6,
            background: "var(--scan)", color: "#fff",
            display: "grid", placeItems: "center",
          }}>
            <IconBarcode size={14} />
          </div>
          {!collapsed && (
            <div style={{ display: "flex", flexDirection: "column", lineHeight: 1.15 }}>
              <span style={{ fontSize: 13, fontWeight: 600 }}>MINIMUS</span>
              <span style={{ fontFamily: "var(--font-mono)", fontSize: 10, color: "rgba(255,255,255,0.45)" }}>
                INVENTORY · v2.0
              </span>
            </div>
          )}
        </div>
      </div>

      {/* Nav */}
      <nav style={{
        flex: 1, padding: "8px 8px 12px",
        display: "flex", flexDirection: "column", gap: 4, overflowY: "auto",
      }}>
        <NavGroup title="WORKSPACE" items={NAV_WORKSPACE} />
        <div style={{ height: 8 }} />
        <NavGroup title="ORGANIZATION" items={NAV_ORG} />
      </nav>

      {/* User + logout */}
      <div style={{ borderTop: "1px solid rgba(255,255,255,0.06)", padding: collapsed ? 8 : 10 }}>
        {!collapsed ? (
          <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "4px 4px" }}>
            <div style={{
              width: 30, height: 30, borderRadius: "50%",
              background: "var(--scan)", color: "#fff",
              display: "grid", placeItems: "center",
              fontSize: 11, fontWeight: 600, flexShrink: 0,
            }}>
              {initials}
            </div>
            <div style={{ minWidth: 0, flex: 1 }}>
              <div style={{
                fontSize: 11, fontWeight: 500, color: "#fff",
                whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis",
              }}>
                {user.email}
              </div>
            </div>
            <button
              onClick={handleLogout}
              title="登出"
              style={{
                width: 28, height: 28, border: 0, borderRadius: 6,
                background: "rgba(255,255,255,0.06)",
                color: "rgba(255,255,255,0.7)", cursor: "pointer",
                display: "grid", placeItems: "center", fontFamily: "inherit",
              }}
            >
              <IconLogout size={14} />
            </button>
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 6 }}>
            <div style={{
              width: 32, height: 32, borderRadius: "50%",
              background: "var(--scan)", color: "#fff",
              display: "grid", placeItems: "center", fontSize: 11, fontWeight: 600,
            }}>
              {initials}
            </div>
            <button
              onClick={handleLogout}
              title="登出"
              style={{
                width: 28, height: 28, border: 0, borderRadius: 6,
                background: "rgba(255,255,255,0.06)",
                color: "rgba(255,255,255,0.7)", cursor: "pointer",
                display: "grid", placeItems: "center", fontFamily: "inherit",
              }}
            >
              <IconLogout size={14} />
            </button>
          </div>
        )}

        <button
          onClick={() => setCollapsed((c) => !c)}
          style={{
            width: "100%", marginTop: 8, height: 26,
            background: "transparent", border: "1px solid rgba(255,255,255,0.08)", borderRadius: 6,
            color: "rgba(255,255,255,0.55)", display: "flex", alignItems: "center",
            justifyContent: "center", gap: 6, fontSize: 11, cursor: "pointer", fontFamily: "inherit",
          }}
        >
          <span style={{ display: "inline-flex", transform: collapsed ? "rotate(180deg)" : "none", transition: "transform .15s" }}>
            <IconChevronLeft size={14} />
          </span>
          {!collapsed && "收合選單"}
        </button>
      </div>
    </aside>
  );
}
