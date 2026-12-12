"use client";
import Link from "next/link";
import { countLabel, taipei } from "@/lib/warehouse/model";
import type { Count } from "@/lib/warehouse/model";
import { CountRows, ExportCount } from "../../components/CountRows";
export default function HistoryDetailClient({
  session: s,
}: {
  session: Count;
}) {
  return (
    <main className="work">
      <Link href="/history">返回盤點紀錄</Link>
      <header className="page-head">
        <div>
          <p className="kicker">台灣倉庫 · {s.status === "active" ? "進行中" : countLabel[s.status]}</p>
          <h1>{s.title}</h1>
          <p>
            基準時間 {taipei(s.as_of)}{s.completed_at && <> · 結束時間 {taipei(s.completed_at)}</>}
          </p>
        </div>
      </header>
      <ExportCount s={s} />
      <CountRows rows={s.rows} sourceMapping={s.source_mapping} />
    </main>
  );
}
