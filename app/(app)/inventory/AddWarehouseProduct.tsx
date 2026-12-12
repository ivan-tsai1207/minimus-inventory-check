"use client";

import { useState } from "react";

export default function AddWarehouseProduct({ code = "", locked, onSave, onClose }: {
  code?: string;
  locked: boolean;
  onSave: (fields: Record<string, string>) => Promise<boolean>;
  onClose: () => void;
}) {
  const [saving, setSaving] = useState(false);
  return (
    <section className="panel attention" aria-label="新增至庫存清單">
      <h2>新增至庫存清單</h2>
      <form onSubmit={async (event) => {
        event.preventDefault();
        if (locked || saving) return;
        const fields = new FormData(event.currentTarget);
        const values = Object.fromEntries(
          ["sku", "name", "color", "size", "code"].map((key) => [key, String(fields.get(key) ?? "").trim()]),
        );
        if (!values.sku) return;
        setSaving(true);
        try {
          if (await onSave(values)) onClose();
        } finally {
          setSaving(false);
        }
      }}>
        <div className="field-grid">
          <label>商品 ID<input name="sku" defaultValue={code} maxLength={200} required autoCapitalize="none" /></label>
          <label>商品名<input name="name" maxLength={200} /></label>
          <label>顏色<input name="color" maxLength={80} /></label>
          <label>尺寸<input name="size" maxLength={80} /></label>
        </div>
        {!code && <label>條碼（若與商品 ID 不同）<input name="code" maxLength={200} autoCapitalize="none" /></label>}
        {code && <input type="hidden" name="code" value={code} />}
        <p className="muted">新品請填商品名。加入後顯示為未盤點。</p>
        <div className="actions">
          <button className="primary" disabled={locked || saving}>加入庫存清單</button>
          <button type="button" disabled={saving} onClick={onClose}>取消新增</button>
        </div>
      </form>
    </section>
  );
}
