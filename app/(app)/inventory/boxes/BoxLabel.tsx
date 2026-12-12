"use client";

import Image from "next/image";
import { useEffect, useRef, useState } from "react";
import { boxPath, type WarehouseBox } from "@/lib/warehouse/boxes";

export type LabelBox = Pick<WarehouseBox, "id" | "label">;
type Label = LabelBox & { image: string };
const labelsPerPage = 12;

export default function BoxLabel({ boxes, batch = false, eventId, onClose }: {
  boxes: LabelBox[];
  batch?: boolean;
  eventId?: number;
  onClose: () => void;
}) {
  const title = useRef<HTMLHeadingElement>(null);
  const [labels, setLabels] = useState<Label[]>([]);
  const [failed, setFailed] = useState(false);
  const pageSize = batch ? labelsPerPage : 1;
  const pageCount = Math.ceil(boxes.length / pageSize);

  useEffect(() => {
    title.current?.focus();
  }, []);

  useEffect(() => {
    let current = true;
    const origin = window.location.origin;
    void import("qrcode")
      .then(({ toDataURL }) => Promise.all(boxes.map(async (box) => {
        const url = new URL(boxPath(box.id, eventId), origin).href;
        const image = await toDataURL(url, { scale: 12, margin: 4, errorCorrectionLevel: "M" });
        const preload = new window.Image();
        preload.src = image;
        await preload.decode();
        return { ...box, image };
      })))
      .then((result) => { if (current) setLabels(result); })
      .catch(() => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [boxes, eventId]);

  return (
    <section className="panel box-print-label" aria-label="QR 標籤預覽">
      {batch && <style>{"@page { size: A4 portrait; margin: 10mm; }"}</style>}
      <div className="box-label-actions bar">
        <div>
          <h2 ref={title} tabIndex={-1}>QR 標籤預覽</h2>
          {batch && <p className="muted">{boxes.length} 張標籤 · A4 {pageCount} 頁</p>}
        </div>
        <div className="actions">
          <button className="primary" disabled={labels.length !== boxes.length || failed} onClick={() => window.print()}>
            列印
          </button>
          <button onClick={onClose}>關閉預覽</button>
        </div>
      </div>
      {failed ? <p role="alert">無法產生箱標，請關閉預覽後再試。</p>
        : labels.length !== boxes.length && <p role="status">正在產生 QR 標籤…</p>}
      {Array.from({ length: Math.ceil(labels.length / pageSize) }, (_, page) => (
        <div key={page} className={batch ? "box-sheet box-sheet-batch" : "box-sheet"}>
          {labels.slice(page * pageSize, (page + 1) * pageSize).map((label) => (
            <figure className="box-label" key={label.id}>
              <Image unoptimized src={label.image} width={160} height={160} loading="eager"
                alt="開啟箱內清單的 QR Code" onError={() => setFailed(true)} />
              <figcaption><strong>{label.label}</strong></figcaption>
            </figure>
          ))}
        </div>
      ))}
    </section>
  );
}
