"use client";

import { useState } from "react";
import type { BoxItem, WarehouseBox } from "@/lib/warehouse/boxes";
import type { Send } from "@/lib/warehouse/useWorkspace";

export function BoxSettings({ box, hasItems, hasDraft, locked, send, onClose }: {
  box: WarehouseBox;
  hasItems: boolean;
  hasDraft: boolean;
  locked: boolean;
  send: Send;
  onClose: () => void;
}) {
  const [name, setName] = useState(box.label);
  const [version] = useState(box.revision);
  const [removing, setRemoving] = useState(false);
  const stale = version !== box.revision;

  return (
    <section className="panel" aria-label="箱子設定">
      <div className="bar"><h2>箱子設定</h2><button onClick={onClose}>關閉箱子設定</button></div>
      {stale && <p role="status">這箱已更新。請關閉並重新開啟設定。</p>}
      <form onSubmit={async (event) => {
        event.preventDefault();
        if (name.trim() && !stale && await send("rename", { version, label: name.trim() })) onClose();
      }}>
        <label>編輯外箱名稱<input value={name} onChange={(event) => setName(event.target.value)}
          maxLength={24} required /></label>
        <div className="actions">
          <button className="primary" disabled={locked || stale || !name.trim() || name.trim() === box.label}>儲存名稱</button>
        </div>
      </form>
      {removing ? (
        <div className="notice warning">
          <p>刪除「{box.label}」後，原本的 QR 標籤會失效。</p>
          <div className="actions">
            <button disabled={locked || stale || hasItems || hasDraft} onClick={() => void send("remove", { version })}>確認刪除</button>
            <button disabled={locked} onClick={() => setRemoving(false)}>取消刪除</button>
          </div>
        </div>
      ) : (
        <div className="actions">
          <button disabled={locked || stale || hasItems || hasDraft} onClick={() => setRemoving(true)}>刪除箱子</button>
          {hasItems ? <span className="muted">先移走箱內商品，再刪除這箱。</span>
            : hasDraft && <span className="muted">請先完成或放棄這箱的盤點暫存。</span>}
        </div>
      )}
    </section>
  );
}

export function MoveBoxItem({ item, box, targets, locked, send, onClose }: {
  item: BoxItem;
  box: WarehouseBox;
  targets: WarehouseBox[];
  locked: boolean;
  send: Send;
  onClose: () => void;
}) {
  const [targetId, setTargetId] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [version] = useState(box.revision);
  const target = targets.find((candidate) => candidate.id === targetId);
  const pieces = Number(quantity);
  const stale = version !== box.revision;

  return (
    <form className="box-move-form" aria-label={"移箱 · " + item.product_name} onSubmit={async (event) => {
      event.preventDefault();
      if (stale || !target || !Number.isInteger(pieces) || pieces < 1 || pieces > item.qty) return;
      if (await send("move", { version, target: target.id, targetVersion: target.revision, sku: item.product_id, qty: pieces })) onClose();
    }}>
      {stale && <p role="status">這箱已更新。請取消後重新選擇要移動的商品。</p>}
      <div className="field-grid">
        <label>移入箱子
          <select required value={targetId} onChange={(event) => setTargetId(event.target.value)}>
            <option value="">選擇目標箱</option>
            {targets.map((candidate) => (
              <option key={candidate.id} value={candidate.id}>
                {candidate.label}{candidate.location ? " · " + candidate.location : ""}
              </option>
            ))}
          </select>
        </label>
        <label>移動件數
          <input type="number" inputMode="numeric" min={1} max={item.qty} required
            value={quantity} onChange={(event) => setQuantity(event.target.value)} />
        </label>
      </div>
      <div className="actions">
        <button className="primary" disabled={locked || stale || !target || !Number.isInteger(pieces) || pieces < 1 || pieces > item.qty}>
          確認移箱
        </button>
        <button type="button" disabled={locked} onClick={onClose}>取消移箱</button>
      </div>
    </form>
  );
}
