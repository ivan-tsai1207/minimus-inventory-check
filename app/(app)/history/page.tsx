import Link from "next/link";
import { workspaceMember } from "@/lib/warehouse/server";
import { countLabel, taipei } from "@/lib/warehouse/model";
import type { Count } from "@/lib/warehouse/model";
export default async function HistoryPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string }>;
}) {
  const p = Math.max(
    1,
    Math.min(100000, parseInt((await searchParams).page || "1") || 1),
  );
  const { supabase } = await workspaceMember();
  const { data, error } = await supabase
    .from("inventory_sessions")
    .select("id,title,status,as_of,completed_at,inventory_rows(count)")
    .in("status", ["completed", "cancelled"])
    .order("created_at", { ascending: false })
    .order("id")
    .range((p - 1) * 40, p * 40);
  if (error) throw Error("無法讀取盤點紀錄。");
  return (
    <main className="work">
      <header className="page-head">
        <div>
          <p className="kicker">台灣倉庫</p>
          <h1>盤點紀錄</h1>
        </div>
      </header>
      <section className="panel">
        {!data?.length && <p>尚無這一頁的盤點紀錄。</p>}
        <ul className="product-list">
          {data?.slice(0, 40).map((s) => (
            <li key={s.id}>
              <div className="bar">
                <Link href={"/history/" + s.id}>
                  <strong>{s.title}</strong>
                </Link>
                <span className="tag">
                  {countLabel[s.status as Count["status"]]}
                </span>
              </div>
              <p>
                {taipei(s.completed_at || s.as_of)} ·{" "}
                {s.inventory_rows[0]?.count ?? 0} 個品項
              </p>
            </li>
          ))}
        </ul>
      </section>
      <div className="actions">
        {p > 1 && <Link href={"/history?page=" + (p - 1)}>上一頁</Link>}
        {(data?.length ?? 0) > 40 && (
          <Link href={"/history?page=" + (p + 1)}>下一頁</Link>
        )}
      </div>
    </main>
  );
}
