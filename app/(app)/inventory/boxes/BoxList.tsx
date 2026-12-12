"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { boxPath, type BoxSnapshot } from "@/lib/warehouse/boxes";
import { stockLocations, taipei } from "@/lib/warehouse/model";
import { useWorkspace } from "@/lib/warehouse/useWorkspace";
import SaveState from "../../components/SaveState";
import BoxLabel, { type LabelBox } from "./BoxLabel";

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
  const [selecting, setSelecting] = useState(false);
  const [checked, setChecked] = useState(new Set<string>());
  const [printing, setPrinting] = useState<LabelBox[] | null>(null);
  const boxes = ws.data.boxes ?? [];
  const printable = boxes.filter((box) => box.confirmed_at);
  const selected = printable.filter((box) => checked.has(box.id));
  const allSelected = printable.length > 0 && selected.length === printable.length;

  useEffect(() => {
    if (!created) return;
    const box = ws.data.boxes?.find((entry) =>
      entry.label === created.label && entry.location === created.location);
    if (box) router.push(boxPath(box.id));
  }, [created, router, ws.data.boxes]);

  if (printing) {
    return (
      <main className="work box-print-view">
        <BoxLabel boxes={printing} batch onClose={() => setPrinting(null)} />
      </main>
    );
  }

  return (
    <main className="work">
      <Link className="work-link" href="/inventory">返回庫存盤點</Link>
      <header className="page-head">
        <h1>按箱盤點</h1>
        {writable && !adding && !selecting && (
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
        <div className="bar">
          <h2>選擇箱子</h2>
          {!selecting && !adding && printable.length > 0 && (
            <button onClick={() => setSelecting(true)}>批次列印 QR 標籤</button>
          )}
        </div>
        {selecting && (
          <div className="box-select-bar bar">
            <strong role="status">已選 {selected.length} 箱</strong>
            <div className="actions">
              <button onClick={() => setChecked(new Set(allSelected ? [] : printable.map((box) => box.id)))}>
                {allSelected ? "取消全選" : "全選已確認的箱子"}
              </button>
              <button className="primary" disabled={!selected.length} onClick={() => setPrinting(selected)}>
                預覽列印
              </button>
              <button onClick={() => { setChecked(new Set()); setSelecting(false); }}>取消</button>
            </div>
          </div>
        )}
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
                    {selecting ? (
                      <label className="box-check">
                        <input type="checkbox" aria-label={box.label + " · " + box.location}
                          disabled={!box.confirmed_at} checked={!!box.confirmed_at && checked.has(box.id)}
                          onChange={(event) => {
                            const isChecked = event.currentTarget.checked;
                            setChecked((previous) => {
                              const next = new Set(previous);
                              if (isChecked) next.add(box.id);
                              else next.delete(box.id);
                              return next;
                            });
                          }} />
                        <strong>{box.label}</strong>
                        {!box.confirmed_at && <small>尚無箱內清單</small>}
                      </label>
                    ) : (
                      <Link href={boxPath(box.id)}>
                        <strong>{box.label}</strong>
                        <span>{ws.data.session ? status[box.progress] : box.confirmed_at ? "已確認" : "待盤點"}</span>
                        <small>{box.confirmed_at ? "上次核對 " + taipei(box.confirmed_at) : "尚無箱內清單"}</small>
                      </Link>
                    )}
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
