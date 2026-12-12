"use client";
import { useState, useEffect, useRef } from "react";
import { pendingReview, matches } from "@/lib/warehouse/model";
import type { CountRow } from "@/lib/warehouse/model";
import type { Send } from "@/lib/warehouse/useWorkspace";
import { ProductTitle } from "../components/CountRows";
import RestoreUncounted from "../components/RestoreUncounted";

export function EditRow({
  row,
  session,
  send,
  locked,
  onClose,
  onRestored,
}: {
  row: CountRow;
  session: string;
  send: Send;
  locked: boolean;
  onClose: () => void;
  onRestored: () => void;
}) {
  const [qty, setQty] = useState(row.counted ? String(row.qty) : ""),
    [note, setNote] = useState(row.note);
  const [name, setName] = useState(
      row.product_name === "待確認商品" ? "" : row.product_name,
    ),
    [color, setColor] = useState(row.color),
    [size, setSize] = useState(row.size);
  const [saving, setSaving] = useState(false);
  const reviewing = pendingReview(row),
    boxed = row.box_qty ?? 0,
    valid =
      /^\d+$/.test(qty) &&
      Number(qty) >= boxed &&
      Number(qty) <= 2147483647 &&
      (!reviewing || !!name.trim());
  async function save() {
    if (!valid || locked || saving) return;
    setSaving(true);
    try {
      const saved = await send(reviewing ? "review" : "set", {
        session, row: row.id, version: row.version, qty: Number(qty),
        note, name, color, size,
      });
      if (saved) onClose();
    } finally {
      setSaving(false);
    }
  }
  return (
    <section className="panel attention" aria-label="修改盤點品項">
      <h2>{reviewing ? "核對清單外商品" : "修改盤點品項"}</h2>
      <ProductTitle row={row} />
      <form
        aria-busy={saving}
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        {reviewing && (
          <div className="field-grid">
            <label>
              核對後的商品名
              <input
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <label>
              顏色
              <input value={color} onChange={(e) => setColor(e.target.value)} />
            </label>
            <label>
              尺寸
              <input value={size} onChange={(e) => setSize(e.target.value)} />
            </label>
          </div>
        )}
        {!reviewing && (!row.color || !row.size) && (
          <fieldset className="field-grid">
            <legend>核對吊牌後可補填缺少的規格</legend>
            {!row.color && (
              <label>
                實物顏色
                <input
                  value={color}
                  onChange={(e) => setColor(e.target.value)}
                />
              </label>
            )}
            {!row.size && (
              <label>
                實物尺寸
                <input value={size} onChange={(e) => setSize(e.target.value)} />
              </label>
            )}
          </fieldset>
        )}
        <label>
          實盤總數
          <input
            inputMode="numeric"
            pattern="[0-9]+"
            required
            value={qty}
            onChange={(e) => setQty(e.target.value)}
          />
        </label>
        <div className="actions">
          <button
            type="button"
            disabled={locked || Number(qty) <= boxed}
            onClick={() => setQty(String(Math.max(boxed, Number(qty) - 1)))}
          >
            減 1
          </button>
          <button
            type="button"
            disabled={locked}
            onClick={() => setQty(String(Number(qty || 0) + 1))}
          >
            加 1
          </button>
          <button type="button" disabled={locked || boxed > 0} onClick={() => setQty("0")}>
            確認為零
          </button>
        </div>
        <label>
          備註
          <input value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
        <div className="actions">
          <button className="primary" disabled={!valid || locked || saving}>
            {saving ? "正在儲存…" : valid ? "儲存 " + qty + " 件" : "儲存"}
          </button>
          <button type="button" disabled={saving} onClick={onClose}>
            關閉
          </button>
        </div>
      </form>
      {boxed > 0 && <p className="muted">其中 {boxed} 件已確認在箱內。要更正箱內件數，請從「按箱盤點」更新該箱。</p>}
      {row.counted && boxed === 0 && (
        <RestoreUncounted
          disabled={locked || saving}
          onRestore={async () => {
            setSaving(true);
            try {
              if (await send("restore", { session, row: row.id, version: row.version })) {
                onRestored();
              }
            } finally {
              setSaving(false);
            }
          }}
        />
      )}
    </section>
  );
}
export function Unknown({
  code,
  rows,
  session,
  send,
  locked,
  onClose,
}: {
  code: string;
  rows: CountRow[];
  session: string;
  send: Send;
  locked: boolean;
  onClose: () => void;
}) {
  const [query, setQuery] = useState(""),
    [match, setMatch] = useState(""),
    [sku, setSku] = useState(code),
    [name, setName] = useState("");
  const [color, setColor] = useState(""),
    [size, setSize] = useState(""),
    [qty, setQty] = useState("1"),
    [note, setNote] = useState("");
  const choices = rows
      .filter((r) => !pendingReview(r) && matches(r, query))
      .slice(0, 40),
    target = choices.find((r) => r.id === match);
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    panel.current?.scrollIntoView({ block: "start" });
  }, []);
  return (
    <section ref={panel} className="panel attention">
      <h2>清單外商品</h2>
      <p className="mono">{code}</p>
      <fieldset disabled={locked}>
        <label>
          尋找對應商品
          <input
            placeholder="輸入品名或完整商品 ID"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setMatch("");
            }}
          />
        </label>
        <label>
          選擇已核對的品項
          <select value={match} onChange={(e) => setMatch(e.target.value)}>
            <option value="">選擇品項</option>
            {choices.map((r) => (
              <option key={r.id} value={r.id}>
                {r.product_name} · {r.color}/{r.size} · {r.product_id}
              </option>
            ))}
          </select>
        </label>
        <button
          disabled={!target}
          onClick={async () => {
            if (
              target &&
              (await send("link", {
                session,
                row: target.id,
                code,
                version: target.version,
              }))
            )
              onClose();
          }}
        >
          確認條碼對應並加 1 件
        </button>
        <details>
          <summary>登記為清單外的新商品</summary>
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (
                await send("unknown", {
                  session,
                  code,
                  sku,
                  name,
                  color,
                  size,
                  qty: Number(qty),
                  note,
                })
              )
                onClose();
            }}
          >
            <label>
              商品 ID
              <input
                required
                value={sku}
                onChange={(e) => setSku(e.target.value)}
              />
            </label>
            <label>
              商品名
              <input value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            <div className="field-grid">
              <label>
                顏色
                <input
                  value={color}
                  onChange={(e) => setColor(e.target.value)}
                />
              </label>
              <label>
                尺寸
                <input value={size} onChange={(e) => setSize(e.target.value)} />
              </label>
            </div>
            <label>
              件數
              <input
                required
                inputMode="numeric"
                pattern="[0-9]+"
                value={qty}
                onChange={(e) => setQty(e.target.value)}
              />
            </label>
            <label>
              備註
              <input value={note} onChange={(e) => setNote(e.target.value)} />
            </label>
            <button>儲存為待確認品項</button>
          </form>
        </details>
      </fieldset>
      <button onClick={onClose}>略過這次辨識</button>
    </section>
  );
}
