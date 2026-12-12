"use client";
import Image from "next/image";
import { useEffect, useRef, useState } from "react";
import type { ProductIdentity } from "@/lib/warehouse/model";

function photoUrl(row: ProductIdentity) {
  return (
    "/api/product-photo?" +
    new URLSearchParams({
      sku: row.product_id,
      v: row.photo_version!,
    })
  );
}

export function ProductPhotoButton({
  row,
  eager,
  onOpen,
}: {
  row: ProductIdentity;
  eager: boolean;
  onOpen: () => void;
}) {
  const [failed, setFailed] = useState(false);
  return (
    <button
      className="product-photo-button"
      type="button"
      aria-label={"查看商品照片 · " + row.product_name + " · " + row.product_id}
      aria-haspopup="dialog"
      onClick={onOpen}
    >
      {failed ? (
        <small>查看照片</small>
      ) : (
        <Image
          unoptimized
          src={photoUrl(row)}
          width={96}
          height={96}
          loading={eager ? "eager" : "lazy"}
          alt=""
          onError={() => setFailed(true)}
        />
      )}
    </button>
  );
}

export function ProductPhotoDialog({
  row,
  onClose,
}: {
  row: ProductIdentity;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  return (
    <dialog
      ref={dialog}
      className="product-photo-dialog"
      aria-labelledby="product-photo-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <div className="bar">
        <h2 id="product-photo-title">{row.product_name}</h2>
        <button type="button" onClick={onClose}>
          關閉照片
        </button>
      </div>
      {failed ? (
        <p role="status">照片暫時無法顯示，請稍後再試。</p>
      ) : (
        <Image
          unoptimized
          src={photoUrl(row)}
          width={640}
          height={640}
          loading="eager"
          alt={row.product_name + " 正面照"}
          onError={() => setFailed(true)}
        />
      )}
      <p>
        {row.color || "顏色未提供"} ／ {row.size || "尺寸未提供"}　
        <small className="mono">{row.product_id}</small>
      </p>
    </dialog>
  );
}
