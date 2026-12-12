import Link from "next/link";
import { snapshot, workspaceMember } from "@/lib/warehouse/server";
import { countLabel, taipei } from "@/lib/warehouse/model";
import type { Count } from "@/lib/warehouse/model";
import { boxesPath, boxPath, type BoxSnapshot } from "@/lib/warehouse/boxes";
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
  const closed = supabase
    .from("inventory_sessions")
    .select("id,title,status,as_of,completed_at,inventory_rows(count)")
    .in("status", ["completed", "cancelled"])
    .order("created_at", { ascending: false })
    .order("id")
    .range((p - 1) * 40, p * 40);
  const [closedResult, activeResult, boxData] = await Promise.all([
    closed,
    p === 1 ? supabase.from("inventory_sessions").select("id,title,as_of").eq("status", "active").maybeSingle() : null,
    p === 1 ? snapshot("boxes", undefined, supabase) as Promise<BoxSnapshot> : null,
  ]);
  if (closedResult.error || activeResult?.error) throw Error("無法讀取盤點紀錄。");
  const past = closedResult.data ?? [];
  const active = activeResult?.data;
  const boxes = boxData?.boxes ?? [];
  const completedBoxes = boxes.filter((box) => box.progress === "confirmed").length;
  const draftBoxes = boxes.filter((box) => box.progress === "draft").length;
  const names = new Map<string, number>();
  for (const box of boxes) names.set(box.label, (names.get(box.label) ?? 0) + 1);
  const recentBoxes = boxes.flatMap((box) => {
    if (box.progress !== "draft" && !box.confirmed_at) return [];
    const date = box.updated_at === undefined ? box.confirmed_at : box.updated_at;
    return [{ box, date }];
  }).sort((a, b) => (b.date ?? "").localeCompare(a.date ?? "") || a.box.label.localeCompare(b.box.label));
  return (
    <main className="work">
      <header className="page-head">
        <div>
          <p className="kicker">台灣倉庫</p>
          <h1>盤點紀錄</h1>
        </div>
      </header>
      {active && (
        <section className="panel" aria-labelledby="active-count-heading">
          <div className="bar">
            <h2 id="active-count-heading">本輪盤點</h2>
            <span className="tag live">進行中</span>
          </div>
          <p><strong>{active.title}</strong> · 基準 {taipei(active.as_of)}</p>
          <p>{completedBoxes} 箱已完成 · {draftBoxes} 箱盤點中</p>
          <div className="actions">
            <Link className="work-link" href={"/history/" + active.id}>查看本輪明細</Link>
            <Link className="work-link" href={boxesPath}>前往按箱盤點</Link>
          </div>
        </section>
      )}
      {p === 1 && (
        <section className="panel" aria-labelledby="box-history-heading">
          <div className="bar">
            <h2 id="box-history-heading">箱子紀錄</h2>
            <Link className="work-link" href={boxesPath}>查看所有箱子</Link>
          </div>
          {!recentBoxes.length && <p className="muted">掃碼儲存後，箱子紀錄會出現在這裡。</p>}
          {!!recentBoxes.length && (
            <ul className="box-list">
              {recentBoxes.slice(0, 10).map(({ box, date }) => (
                <li key={box.id}>
                  <Link href={boxPath(box.id)}>
                    <strong>{box.label}{(names.get(box.label) ?? 0) > 1 && box.location ? " · " + box.location : ""}</strong>
                    <span>{box.progress === "draft" ? "盤點中" : box.progress === "confirmed" ? "本輪已完成" : "已確認"}</span>
                    <div className="box-list-meta">
                      <span>{box.item_count ?? 0} 個品項 · {box.piece_count ?? 0} 件</span>
                      {date && <time dateTime={date}>更新 {taipei(date)}</time>}
                    </div>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
      <section className="panel" aria-labelledby="past-count-heading">
        <h2 id="past-count-heading">過往盤點</h2>
        {!past.length && <p className="muted">{p === 1 ? "整輪盤點結束後，可從這裡查看明細或匯出 Excel。" : "這一頁沒有過往盤點。"}</p>}
        {!!past.length && (
          <ul className="product-list">
            {past.slice(0, 40).map((s) => (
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
        )}
      </section>
      <div className="actions">
        {p > 1 && <Link href={"/history?page=" + (p - 1)}>上一頁</Link>}
        {past.length > 40 && (
          <Link href={"/history?page=" + (p + 1)}>下一頁</Link>
        )}
      </div>
    </main>
  );
}
