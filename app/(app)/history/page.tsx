import { createClient } from "@/lib/supabase/server";
import Link from "next/link";

export default async function HistoryPage() {
  const supabase = await createClient();
  const { data: sessions } = await supabase
    .from("inventory_sessions")
    .select("id, title, sheet_name, status, completed_at, created_at, created_by")
    .eq("status", "completed")
    .order("completed_at", { ascending: false });

  // Get row counts separately
  const ids = (sessions ?? []).map((s) => s.id);
  const { data: rowCounts } = ids.length > 0
    ? await supabase.from("inventory_rows").select("session_id").in("session_id", ids)
    : { data: [] };

  const countMap: Record<string, number> = {};
  (rowCounts ?? []).forEach((r) => { countMap[r.session_id] = (countMap[r.session_id] ?? 0) + 1; });

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", background: "var(--bg)", overflow: "auto" }}>
      {/* Header */}
      <div style={{
        padding: "28px 32px 24px", background: "var(--surface)", borderBottom: "1px solid var(--border)",
        display: "flex", alignItems: "flex-end", gap: 24, flexShrink: 0,
      }}>
        <div style={{ flex: 1 }}>
          <div className="section-eyebrow" style={{ marginBottom: 8 }}>WORKSPACE · HISTORY</div>
          <h1 style={{ fontSize: 26, fontWeight: 500, letterSpacing: "-0.01em", margin: 0 }}>盤點紀錄</h1>
          <p style={{ fontSize: 13, color: "var(--ink-3)", margin: "6px 0 0", lineHeight: 1.55 }}>
            歷次已完成的盤點作業。點擊任一筆紀錄可查看明細。
          </p>
        </div>
      </div>

      {/* Table */}
      <div style={{ padding: 32 }}>
        <div style={{ background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 10, overflow: "hidden" }}>
          {(sessions ?? []).length === 0 ? (
            <div style={{ padding: 48, textAlign: "center", color: "var(--ink-4)" }}>
              <div style={{ fontSize: 14, marginBottom: 8 }}>尚無盤點紀錄</div>
              <div style={{ fontSize: 12 }}>完成盤點作業後，紀錄將會顯示在這裡。</div>
            </div>
          ) : (
            <table className="tbl" style={{ width: "100%" }}>
              <colgroup>
                <col style={{ width: 130 }} />
                <col />
                <col style={{ width: 200 }} />
                <col style={{ width: 80 }} />
                <col style={{ width: 130 }} />
              </colgroup>
              <thead>
                <tr>
                  <th>完成日期</th>
                  <th>作業名稱</th>
                  <th>工作表</th>
                  <th style={{ textAlign: "right" }}>品項數</th>
                  <th style={{ textAlign: "right" }}>操作</th>
                </tr>
              </thead>
              <tbody>
                {(sessions ?? []).map((s) => (
                  <tr key={s.id} style={{ cursor: "pointer" }}>
                    <td className="mono" style={{ fontSize: 12, color: "var(--ink-2)" }}>
                      {s.completed_at ? s.completed_at.slice(0, 10) : s.created_at.slice(0, 10)}
                    </td>
                    <td style={{ fontWeight: 500 }}>{s.title}</td>
                    <td className="mono" style={{ fontSize: 12, color: "var(--ink-3)" }}>{s.sheet_name ?? "—"}</td>
                    <td className="mono" style={{ textAlign: "right" }}>{countMap[s.id] ?? 0}</td>
                    <td style={{ textAlign: "right" }}>
                      <Link href={`/history/${s.id}`} className="btn btn--sm" style={{ textDecoration: "none" }}>
                        查看 →
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}
