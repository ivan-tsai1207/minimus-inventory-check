"use client";

import Image from "next/image";
import { useEffect, useState } from "react";
import { boxPath, type WarehouseBox } from "@/lib/warehouse/boxes";

export default function BoxLabel({ box, onClose }: { box: WarehouseBox; onClose: () => void }) {
  const [image, setImage] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let current = true;
    const url = new URL(boxPath(box.id), window.location.origin).href;
    void import("qrcode")
      .then(({ toDataURL }) => toDataURL(url, {
        width: 720,
        margin: 4,
        errorCorrectionLevel: "M",
      }))
      .then((source) => { if (current) setImage(source); })
      .catch(() => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [box.id]);

  return (
    <section className="panel box-print-label" aria-label="QR 標籤預覽">
      <div className="box-label-actions bar">
        <h2>QR 標籤預覽</h2>
        <div className="actions">
          <button className="primary" disabled={!loaded || failed} onClick={() => window.print()}>列印</button>
          <button onClick={onClose}>關閉預覽</button>
        </div>
      </div>
      {failed && <p role="alert">無法產生箱標，請關閉預覽後再試。</p>}
      <figure className="box-label">
        {image && (
          <Image unoptimized src={image} width={160} height={160} alt="開啟箱內清單的 QR Code"
            onLoad={() => setLoaded(true)} onError={() => setFailed(true)} />
        )}
        <figcaption>
          <strong>{box.label}</strong>
          <span>{box.location}</span>
        </figcaption>
      </figure>
    </section>
  );
}
