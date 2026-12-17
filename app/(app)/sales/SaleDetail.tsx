"use client";

import Link from "next/link";
import { useState } from "react";
import { boxPath } from "@/lib/warehouse/boxes";
import { taipei } from "@/lib/warehouse/model";
import { saleState, type SaleLog, type SaleOrder, type SalesSnapshot } from "@/lib/warehouse/sales";
import { playScanSound, prepareScanSound } from "@/lib/warehouse/scanSound";
import type { Send } from "@/lib/warehouse/useWorkspace";
import Camera from "../components/Camera";
import { ProductTitle } from "../components/CountRows";

const logLabels = { create: "保留庫存", pick: "掃碼揀貨", deliver: "確認交付", cancel: "取消出庫單", return: "放回庫存" };

export default function SaleDetail({ order, boxes, locked, writable, send, loadHistory, onClose }: {
  order: SaleOrder;
  boxes: SalesSnapshot["boxes"];
  locked: boolean;
  writable: boolean;
  send: Send;
  loadHistory: () => Promise<SaleLog[]>;
  onClose: () => void;
}) {
  const [picking, setPicking] = useState("");
  const [returning, setReturning] = useState("");
  const [box, setBox] = useState("");
  const [qty, setQty] = useState("1");
  const [confirm, setConfirm] = useState<"deliver" | "cancel" | "">("");
  const [log, setLog] = useState<SaleLog[] | null>(null);
  const [logError, setLogError] = useState("");
  const [notice, setNotice] = useState("");
  const open = order.status === "open";
  const picked = order.lines.reduce((sum, line) => sum + line.picked, 0);
  const total = order.lines.reduce((sum, line) => sum + line.qty, 0);
  const returned = order.lines.reduce((sum, line) => sum + line.returned, 0);
  const active = order.lines.find((line) => line.id === picking && line.picked < line.qty);
  const back = order.lines.find((line) => line.id === returning);
  const backQty = Number(qty);

  async function write(action: string, fields: Record<string, unknown>) {
    setNotice("");
    const saved = await send(action, fields);
    if (saved) setLog(null);
    return saved;
  }
  async function showHistory() {
    setLogError("");
    try { setLog(await loadHistory()); }
    catch { setLogError("無法讀取操作紀錄，請重試。"); }
  }

  return <section className="panel" aria-labelledby="sale-detail">
    <div className="bar">
      <div>
        <h2 id="sale-detail">SO-{order.number}{order.reference && " · " + order.reference}</h2>
        <p className="muted">建立 {taipei(order.created_at)}{order.closed_at && " · 結案 " + taipei(order.closed_at)}</p>
      </div>
      <span className="tag">{saleState(order)}</span>
    </div>
    {notice && <p className="notice" role="status">{notice}</p>}
    <p><strong>{open ? "已揀 " : "已交付 "}{order.status === "cancelled" ? 0 : picked}／{total} 件</strong>
      {returned > 0 && " · 已退回 " + returned + " 件"}</p>
    <div className="actions">
      <button onClick={onClose}>返回出庫單清單</button>
      {writable && open && picked === total && !confirm &&
        <button className="primary" disabled={locked} onClick={() => { setPicking(""); setReturning(""); setConfirm("deliver"); }}>確認交付</button>}
      {writable && open && picked === 0 && !confirm &&
        <button disabled={locked} onClick={() => { setPicking(""); setConfirm("cancel"); }}>取消出庫單</button>}
      <button aria-expanded={!!log} onClick={() => log ? setLog(null) : void showHistory()}>操作紀錄</button>
    </div>
    {confirm && open && <div className="notice warning">
      <p>{confirm === "deliver" ? "確認已將這張單的 " + total + " 件商品交給客人或交寄。"
        : "取消後，這張單保留的商品會重新開放使用。"}</p>
      <div className="actions">
        <button className="primary" disabled={locked} onClick={async () => {
          if (await write(confirm, {})) {
            setNotice(confirm === "deliver" ? "已完成出庫。" : "已取消並釋放保留庫存。");
            setConfirm("");
          }
        }}>{confirm === "deliver" ? "確認交付 " + total + " 件" : "確認取消這張單"}</button>
        <button onClick={() => setConfirm("")}>返回</button>
      </div>
    </div>}
    {logError && <p role="alert">{logError}</p>}
    {log && <ul className="product-list" aria-label="出庫操作紀錄">
      {log.map((entry) => <li key={entry.id}>
        <strong>{logLabels[entry.action]} · {entry.qty} 件</strong>
        {entry.line_id && <span>{order.lines.find((line) => line.id === entry.line_id)?.product_name}</span>}
        <small>{[entry.box_label, taipei(entry.created_at), entry.operator].filter(Boolean).join(" · ")}</small>
      </li>)}
    </ul>}
    {active && open && <Camera key={active.id} requireClear paused={locked}
      onClose={() => setPicking("")} onCode={async (code) => {
        if (locked) return false;
        if (!active.codes.includes(code)) {
          setNotice("這張吊牌不是本次要揀的品項。請核對「" + active.product_name + "」的商品 ID 與尺寸。");
          return false;
        }
        const saved = await write("pick", { line: active.id, box: active.box_id, code });
        if (saved) {
          playScanSound();
          setNotice(active.current_box_label + " · 已揀 " + (active.picked + 1) + "／" + active.qty + " 件");
          if (active.picked + 1 === active.qty) setPicking("");
        }
      }}>
      <p>來源箱 <strong>{active.current_box_label}</strong> · {active.product_name}</p>
      <p>這個品項已揀 {active.picked}／{active.qty} 件</p>
    </Camera>}
    {back && <form aria-label="放回庫存" onSubmit={async (event) => {
      event.preventDefault();
      if (!box || !Number.isInteger(backQty) || backQty < 1 || backQty > back.picked - back.returned) return;
      if (await write("return", { line: back.id, box, qty: backQty })) {
        setReturning("");
        setNotice("已放回庫存 " + backQty + " 件。");
      }
    }}>
      <h3>放回庫存 · {back.product_name}</h3>
      <div className="field-grid">
        <label>放回箱子
          <select required value={box} onChange={(event) => setBox(event.target.value)}>
            <option value="">選擇箱子</option>
            {boxes.filter((target) => !open || target.id === back.box_id || !boxes.some((b) => b.id === back.box_id))
              .map((target) => <option key={target.id} value={target.id}>{target.location} · {target.label}</option>)}
          </select>
        </label>
        <label>放回件數
          <input type="number" inputMode="numeric" min={1} max={back.picked - back.returned} required
            value={qty} onChange={(e) => setQty(e.target.value)} />
        </label>
      </div>
      <div className="actions">
        <button className="primary" disabled={locked || !box || !Number.isInteger(backQty) || backQty < 1 || backQty > back.picked - back.returned}>確認放回</button>
        <button type="button" onClick={() => setReturning("")}>關閉</button>
      </div>
    </form>}
    <ul className="box-items">
      {order.lines.map((line) => <li key={line.id}>
        <div>
          <ProductTitle row={line} />
          <p className="muted">{line.location} · <Link href={boxPath(line.box_id)}> {line.current_box_label}</Link></p>
        </div>
        <div className="sale-line-actions">
          <strong>{line.picked}／{line.qty} 件{line.returned > 0 && " · 已退回 " + line.returned + " 件"}</strong>
          {writable && !confirm && <div className="actions">
            {open && line.picked < line.qty && picking !== line.id &&
              <button disabled={locked} onClick={() => {
                setReturning(""); setNotice(""); prepareScanSound(); setPicking(line.id);
              }}>掃碼揀貨</button>}
            {order.status !== "cancelled" && line.picked > line.returned &&
              <button disabled={locked} onClick={() => {
                setPicking(""); setNotice(""); setReturning(line.id); setQty("1");
                setBox(boxes.some((target) => target.id === line.box_id) ? line.box_id : "");
              }}>{open ? "放回庫存" : "退貨放回"}</button>}
          </div>}
        </div>
      </li>)}
    </ul>
  </section>;
}
