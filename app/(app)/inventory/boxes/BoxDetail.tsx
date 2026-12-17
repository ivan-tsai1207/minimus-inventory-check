"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { boxesPath, boxTotal, eventBoxesPath, type BoxSnapshot } from "@/lib/warehouse/boxes";
import { matches, taipei, type Count, type ProductIdentity } from "@/lib/warehouse/model";
import { useWorkspace } from "@/lib/warehouse/useWorkspace";
import { prepareScanSound } from "@/lib/warehouse/scanSound";
import Camera from "../../components/Camera";
import { ProductTitle } from "../../components/CountRows";
import { ProductPhotoDialog } from "../../components/ProductPhoto";
import SaveState from "../../components/SaveState";
import ProductSearch, { resolveWorkspaceBarcode } from "../../components/ProductSearch";
import AddWarehouseProduct from "../AddWarehouseProduct";
import BoxLabel from "./BoxLabel";
import BoxItemHistory from "./BoxItemHistory";
import { BoxSettings, MoveBoxItem } from "./BoxManagement";
import ActivityPickup, { type PickupSelection } from "./ActivityPickup";
import { ReceiveJapan, TransferActivity } from "./ActivitySupplyForms";

export default function BoxDetail({ id, actor, initial, inventory, writable }: {
  id: string;
  actor: string;
  initial: BoxSnapshot;
  inventory: Count | null;
  writable: boolean;
}) {
  const eventId = initial.event?.id;
  const router = useRouter();
  const ws = useWorkspace(eventId ? "packing" : "boxes", actor, initial, eventId ?? id, eventId ? id : undefined);
  const data = ws.data ?? initial;
  const { box, session, draft, confirmed } = data;
  const back = eventId ? eventBoxesPath(eventId) : boxesPath;
  const [counting, setCounting] = useState(false);
  const [returning, setReturning] = useState(false);
  const [camera, setCamera] = useState(false);
  const [last, setLast] = useState("");
  const [unknown, setUnknown] = useState("");
  const [notice, setNotice] = useState("");
  const [confirmation, setConfirmation] = useState<"finish" | "discard" | null>(null);
  const [label, setLabel] = useState(false);
  const [settings, setSettings] = useState(false);
  const [moving, setMoving] = useState<string | null>(null);
  const [photo, setPhoto] = useState<ProductIdentity | null>(null);
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [clearBeforeCount, setClearBeforeCount] = useState(false);
  const [adding, setAdding] = useState(false);
  const [updatedInventory, setUpdatedInventory] = useState<Count | null>(null);
  const [picking, setPicking] = useState(false);
  const [pickupNotice, setPickupNotice] = useState("");
  const [supply, setSupply] = useState<{ kind: "transfer"; item?: string } | { kind: "japan" } | null>(null);
  const boxLabel = useMemo(() => box ? [box] : [], [box]);

  const catalog = useMemo(() => {
    const result = new Map<string, { id: string; product_id: string }>();
    for (const row of data.catalog ?? (updatedInventory?.id === session ? updatedInventory?.rows : inventory?.rows) ?? []) {
      result.set(row.product_id, row);
      for (const code of row.codes) result.set(code, row);
    }
    return result;
  }, [inventory, updatedInventory, data.catalog, session]);
  const readyToCount = !!session && writable && (eventId || inventory?.id === session);
  const canResume = !eventId && box?.progress === "confirmed";
  const canManage = writable && !data.event?.archived_at;
  const targets = data.targets ?? [];
  const active = counting && draft && readyToCount ? draft : null;
  const recent = active?.items.find((item) => item.id === last);
  const items = (active ?? confirmed)?.items;
  const visibleItems = items?.filter((item) => matches(item, query)) ?? [];
  const searchField = !!items?.length && (
    <>
      <ProductSearch label="搜尋箱內商品" placeholder="品名、商品 ID、顏色或尺寸" value={query}
        disabled={!!moving || !!confirmation || adding || settings}
        onChange={setQuery}
        resolveCode={(code) => catalog.get(code)?.product_id ??
          resolveWorkspaceBarcode(eventId ? "/api/workspace/packing?eventId=" + eventId : "/api/workspace/boxes", code)}
        onOpenChange={(open) => {
          setSearching(open);
          if (open) {
            setCamera(false);
            setUnknown("");
            setPicking(false);
            setClearBeforeCount(true);
          }
        }} />
      {!visibleItems.length && <p className="muted" role="status">箱內沒有符合的商品。</p>}
    </>
  );
  useEffect(() => {
    if (!returning) return;
    if (ws.error) setReturning(false);
    else if (!ws.locked) router.push(back);
  }, [back, returning, router, ws.error, ws.locked]);

  async function start() {
    prepareScanSound();
    setNotice("");
    if (draft || await ws.send(canResume ? "resume" : "begin", {
      session,
      box: id,
      ...(canResume && box ? { version: box.revision } : {}),
    })) {
      setLabel(false);
      setSettings(false);
      setMoving(null);
      setCounting(true);
      setCamera(true);
    }
  }

  async function manage(action: string, data: Record<string, unknown>) {
    setNotice("");
    const saved = await ws.send(action, { box: id, ...data });
    if (saved) {
      if (action === "remove") router.replace(back);
      else setNotice(action === "rename" ? "外箱名稱已更新。" : "商品已移到目標箱。");
    }
    return saved;
  }

  async function modify(action: string, fields: Record<string, unknown>) {
    if (!active) return false;
    return ws.send(action, { session, box: id, count: active.id, ...fields });
  }

  async function undoScan(sku: string, operation: string, version: number, draftId?: string) {
    setNotice("");
    const saved = await ws.send("undo_scan", { box: id, sku, operation, version, draft: draftId });
    if (saved) setNotice("已取消這筆掃碼，扣回 1 件。");
    return saved;
  }

  function scan(code: string) {
    if (ws.paused || !active || unknown || photo || confirmation || picking || returning || searching || adding) return;
    const row = catalog.get(code);
    if (!row) {
      setUnknown(code);
      return;
    }
    setLast(row.id);
    setPickupNotice("");
    return modify("scan", { row: row.id, code });
  }

  async function pickup({ label, ...destination }: PickupSelection) {
    if (!active || !recent || eventId) return false;
    const saved = await modify("pickup_activity", { ...destination, row: recent.id, version: active.revision });
    if (saved) setPickupNotice("已移入「" + label + "」1 件。");
    return saved;
  }

  async function finish() {
    if (!active || !confirmation) return;
    const empty = active.items.length === 0;
    if (await modify(confirmation, { version: active.revision, empty })) {
      setNotice(confirmation === "finish" ? "這箱已完成，可以列印 QR 標籤。" : "這箱的盤點暫存已放棄。");
      setCounting(false);
      setCamera(false);
      setLast("");
      setUnknown("");
      setPicking(false);
      setPickupNotice("");
      setConfirmation(null);
    }
  }

  if (!ws.data || !box) return <main className="work"><h1>找不到這個箱子</h1><Link href={eventId ? "/event" : back}>返回清單</Link></main>;
  return (
    <main className="work box-print-view">
      <Link className="work-link" href={back} prefetch={false} onNavigate={(event) => {
        if (!eventId && ws.online && !ws.error && (ws.busy || ws.pending > 0)) {
          event.preventDefault();
          setReturning(true);
        }
      }}>{returning ? "儲存後返回清單…" : "返回箱子清單"}</Link>
      <header className="page-head">
        <div><p className="kicker">{ws.data.event?.name ?? box.location}</p><h1>{box.label}</h1></div>
        {active && <span className="tag live">盤點中</span>}
      </header>
      {notice && <p className="notice" role="status">{notice}</p>}
      <SaveState {...ws} />
      {!active && !settings && !moving && !supply && (
        <div className="actions">
          {readyToCount && <button className="primary" disabled={ws.locked || searching} onClick={() => void start()}>
            {draft || canResume ? "繼續盤點" : eventId && confirmed ? "重新盤這箱" : "開始盤這箱"}
          </button>}
          {confirmed && !label && <button disabled={searching} onClick={() => setLabel(true)}>列印 QR 標籤</button>}
          {canManage && <button disabled={ws.locked || searching} onClick={() => { setLabel(false); setSettings(true); }}>箱子設定</button>}
          {canManage && !draft && eventId && <button disabled={ws.locked || searching}
            onClick={() => { setLabel(false); setSupply({ kind: "japan" }); }}>登記日本來貨</button>}
          {canManage && !draft && !eventId && !!confirmed?.items.length && <button disabled={ws.locked || searching}
            onClick={() => { setLabel(false); setSupply({ kind: "transfer" }); }}>整箱移入活動</button>}
        </div>
      )}
      {supply?.kind === "transfer" && !eventId && !draft && confirmed && canManage &&
        (!supply.item || confirmed.items.some((item) => item.id === supply.item)) && (
        <TransferActivity source={box} item={confirmed.items.find((item) => item.id === supply.item)}
          total={boxTotal(confirmed)} locked={ws.locked} onClose={() => setSupply(null)}
          save={async (fields) => {
            const saved = await ws.send("transfer", { box: id, ...fields });
            if (saved) {
              setSupply(null);
              setNotice("已移入活動箱，活動明細會顯示台灣取用。");
            }
            return saved;
          }} />
      )}
      {supply?.kind === "japan" && eventId && !draft && canManage && (
        <ReceiveJapan eventId={eventId} target={box} locked={ws.locked} onClose={() => setSupply(null)}
          save={async (fields) => {
            const saved = await ws.send("receive_japan", { box: id, ...fields });
            if (saved) {
              setSupply(null);
              setNotice("已登記日本來貨，商品已加入這個活動箱。");
            }
            return saved;
          }} />
      )}
      {label && <BoxLabel boxes={boxLabel} eventId={eventId} onClose={() => setLabel(false)} />}
      {settings && canManage && (
        <BoxSettings box={box} hasItems={!!confirmed?.items.length} hasDraft={!!draft}
          locked={ws.locked} send={manage} onClose={() => setSettings(false)} />
      )}
      {!active && !supply && searchField && <section className="panel">{searchField}</section>}
      {active ? (
        <>
          {confirmation ? (
            <div className="notice warning">
              <p>{confirmation === "discard" ? "放棄這次已掃的件數，保留上次確認的箱內清單。"
                : active.items.length ? "將商品放回這箱後，確認更新箱內清單。" : "請確認這箱目前是空箱。"}</p>
              <div className="actions">
                <button className="primary" disabled={ws.locked} onClick={() => void finish()}>
                  {confirmation === "discard" ? "確認放棄" : active.items.length ? "確認完成這箱" : "確認空箱"}</button>
                <button disabled={ws.locked} onClick={() => setConfirmation(null)}>繼續盤點</button>
              </div>
            </div>
          ) : (
            <div className="actions">
              {!camera && <button disabled={ws.locked || searching || adding} onClick={() => {
                prepareScanSound();
                setCamera(true);
              }}>掃吊牌</button>}
              <button className="primary" disabled={ws.locked || !!unknown || searching || adding} onClick={() => {
                setCamera(false);
                setConfirmation("finish");
              }}>完成這箱</button>
              <button disabled={ws.locked || searching || adding} onClick={() => {
                setCamera(false);
                setUnknown("");
                setConfirmation("discard");
              }}>放棄暫存</button>
            </div>
          )}
          {searchField && <section className="panel">{searchField}</section>}
          {camera && (
            <Camera requireClear waitForClearOnOpen={clearBeforeCount || (!eventId && (active.items.length > 0 || !!last))}
              paused={ws.paused || !!unknown || !!photo || !!confirmation || picking || returning || adding}
              onCode={scan} onClose={() => { setCamera(false); setUnknown(""); setPicking(false); }}>
              {pickupNotice && <p className="notice" role="status">{pickupNotice}</p>}
              {recent && (
                <div className="recent" aria-live="polite">
                  <span>最近辨識 · {box.label}</span>
                  <ProductTitle row={recent} eager onPhotoOpen={setPhoto} />
                  <strong>本箱已儲存 {recent.qty} 件</strong>
                  {!eventId && <ActivityPickup key={recent.id} sku={recent.product_id} open={picking}
                    locked={ws.locked} onOpenChange={setPicking} onPickup={pickup} />}
                </div>
              )}
            </Camera>
          )}
          {unknown && !adding && (
            <section className="notice warning">
              <p role="status">{eventId ? "備貨清單" : "本輪清單"}找不到條碼 {unknown}。請核對吊牌，或手動輸入已有的完整商品 ID。</p>
              <button onClick={() => setUnknown("")}>繼續掃碼</button>
              {!eventId && <button disabled={ws.locked} onClick={() => { setCamera(false); setAdding(true); }}>
                新增商品
              </button>}
            </section>
          )}
          {adding && <AddWarehouseProduct code={unknown} locked={ws.locked}
            onClose={() => { setAdding(false); setUnknown(""); }}
            onSave={async (fields) => {
              const saved = await ws.send("add_product", { ...fields, session, box: id });
              if (saved) {
                setNotice(fields.sku + " 已加入庫存清單，請重新掃描吊牌盤點。");
                setClearBeforeCount(true);
                try {
                  const response = await fetch("/api/workspace/inventory", { cache: "no-store" });
                  if (!response.ok) throw Error();
                  setUpdatedInventory((await response.json()).data);
                } catch {
                  setUpdatedInventory(null);
                  router.refresh();
                }
              }
              return saved;
            }} />}
          <section className="panel">
            <div className="bar">
              <h2>這箱的實盤清單</h2>
              <strong>{active.items.length} 個品項 · {boxTotal(active)} 件</strong>
            </div>
            {!active.items.length && <p className="muted">逐件掃描吊牌，商品會出現在這裡。</p>}
            <ul className="box-items">
              {visibleItems.map((item) => (
                <li key={item.id}>
                  <ProductTitle row={item} onPhotoOpen={setPhoto} />
                  <div className="box-item-qty">
                    <strong>{item.qty} 件</strong>
                    <button disabled={ws.locked || !!confirmation}
                      aria-label={"減 1 件 · " + item.product_name + " · " + item.product_id}
                      onClick={() => void modify("subtract", { row: item.id, version: active.revision })}>減 1</button>
                  </div>
                  <BoxItemHistory key={active.id} box={id} eventId={eventId} sku={item.product_id}
                    draft={active.id} revision={active.revision} locked={ws.locked || !!confirmation || searching}
                    onUndo={(operation) => undoScan(item.product_id, operation, active.revision, active.id)}
                    onOpen={() => {
                      if (camera) setClearBeforeCount(true);
                      setCamera(false);
                      setUnknown("");
                      setPicking(false);
                    }} />
                </li>
              ))}
            </ul>
          </section>
        </>
      ) : (
        <section className="panel">
          <div className="bar">
            <h2>箱內清單</h2>
            {confirmed && <strong>{confirmed.items.length} 個品項 · {boxTotal(confirmed)} 件</strong>}
          </div>
          {confirmed ? (
            <>
              <p className="muted">更新 {taipei(confirmed.confirmed_at)}</p>
              {!confirmed.items.length && <p>這箱目前是空箱。</p>}
              <ul className="box-items">
                {visibleItems.map((item) => (
                  <li key={item.id}>
                    <ProductTitle row={item} onPhotoOpen={setPhoto} />
                    <div className="box-item-controls">
                      <strong>{item.qty} 件</strong>
                      {canManage && !draft && !settings && !supply && targets.length > 0 && moving !== item.id && (
                        <button disabled={ws.locked || !!moving}
                          aria-label={"移到其他箱 · " + item.product_name + " · " + item.product_id}
                          onClick={() => { setLabel(false); setMoving(item.id); }}>
                          移到其他箱
                        </button>
                      )}
                      {canManage && !eventId && !draft && !settings && !supply && !moving && (
                        <>
                          <button disabled={ws.locked || searching}
                            aria-label={"移入活動 · " + item.product_name + " · " + item.product_id}
                            onClick={() => {
                              setLabel(false);
                              setSupply({ kind: "transfer", item: item.id });
                              window.scrollTo(0, 0);
                            }}>移入活動</button>
                          <Link className="box-entry" href={"/sales?" + new URLSearchParams({ box: id, sku: item.product_id })}>
                            銷售出庫
                          </Link>
                        </>
                      )}
                    </div>
                    <BoxItemHistory box={id} eventId={eventId} sku={item.product_id} revision={confirmed.revision}
                      preload={item.id === items?.[0]?.id && !query}
                      locked={ws.locked || !!moving || settings || searching || !!draft || !!supply}
                      onUndo={canManage && !draft ? (operation) => undoScan(item.product_id, operation, confirmed.revision) : undefined} />
                    {moving === item.id && canManage && !draft && (
                      <MoveBoxItem item={item} box={box} targets={targets} locked={ws.locked}
                        send={manage} onClose={() => setMoving(null)} />
                    )}
                  </li>
                ))}
              </ul>
              {canManage && !draft && confirmed.items.length > 0 && !targets.length && (
                <p className="muted">新增另一個箱子，或完成目標箱暫存後，即可移箱。</p>
              )}
            </>
          ) : <p className="muted">完成第一次盤點後，這裡會顯示箱內商品。</p>}
          {writable && !session && !ws.data.event?.archived_at && (
            <p className="muted">{eventId ? "可先登記日本來貨，或匯入活動備貨清單後掃碼裝箱。" : "開始一輪日常庫存盤點後，就能掃描這箱。"}</p>
          )}
          {writable && session && !readyToCount && <p className="notice">盤點清單已更新，請重新整理後開始掃碼。</p>}
        </section>
      )}
      {photo && <ProductPhotoDialog key={photo.product_id} row={photo} onClose={() => setPhoto(null)} />}
    </main>
  );
}
