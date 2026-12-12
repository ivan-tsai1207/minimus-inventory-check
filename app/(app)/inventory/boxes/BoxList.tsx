"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { boxPath, type BoxSnapshot } from "@/lib/warehouse/boxes";
import { stockLocations, taipei } from "@/lib/warehouse/model";
import { useWorkspace } from "@/lib/warehouse/useWorkspace";
import SaveState from "../../components/SaveState";

const status = { draft: "盤點中", confirmed: "本輪已完成", pending: "本輪未盤" };

export default function BoxList({ actor, initial, writable }: {
  actor: string;
  initial: BoxSnapshot;
  writable: boolean;
}) {
  const ws = useWorkspace("boxes", actor, initial);
  const router = useRouter();
  const [adding, setAdding] = useState(false);
  const [created, setCreated] = useState<{ label: string; location: string } | null>(null);
  const boxes = ws.data.boxes ?? [];

  useEffect(() => {
    if (!created) return;
    const box = ws.data.boxes?.find((entry) =>
      entry.label === created.label && entry.location === created.location);
    if (box) router.push(boxPath(box.id));
  }, [created, router, ws.data.boxes]);

  return (
    <main className="work">
      <Link className="work-link" href="/inventory">返回庫存盤點</Link>
      <header className="page-head">
        <h1>按箱盤點</h1>
        {writable && !adding && (
          <button className="primary" onClick={() => setAdding(true)}>新增箱子</button>
        )}
      </header>
      <SaveState {...ws} />
      {adding && (
        <section className="panel">
          <h2>新增箱子</h2>
          <form onSubmit={async (event) => {
            event.preventDefault();
            const fields = new FormData(event.currentTarget);
            const entry = {
              label: String(fields.get("label")).trim(),
              location: String(fields.get("location")),
            };
            if (await ws.send("create", entry)) setCreated(entry);
          }}>
            <div className="field-grid">
              <label>外箱名稱
                <input name="label" placeholder="BOX-001" maxLength={24} spellCheck={false} required />
              </label>
              <label>存放地點
                <select name="location">
                  {stockLocations.map((location) => <option key={location}>{location}</option>)}
                </select>
              </label>
            </div>
            <div className="actions">
              <button className="primary" disabled={ws.locked || !!created}>建立箱子</button>
              <button type="button" disabled={ws.locked} onClick={() => setAdding(false)}>取消</button>
            </div>
          </form>
        </section>
      )}
      <section className="panel">
        <h2>選擇箱子</h2>
        {!boxes.length && <p className="muted">目前還沒有箱子。</p>}
        {stockLocations.map((location) => {
          const stored = boxes.filter((box) => box.location === location);
          if (!stored.length) return null;
          return (
            <section className="box-location" key={location}>
              <h3>{location}</h3>
              <ul className="box-list">
                {stored.map((box) => (
                  <li key={box.id}>
                    <Link href={boxPath(box.id)}>
                      <strong>{box.label}</strong>
                      <span>{ws.data.session ? status[box.progress] : box.confirmed_at ? "已確認" : "待盤點"}</span>
                      <small>{box.confirmed_at ? "上次核對 " + taipei(box.confirmed_at) : "尚無箱內清單"}</small>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
      </section>
    </main>
  );
}
