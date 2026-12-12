"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { activityTables, remaining } from "@/lib/warehouse/activity";
import type { Activity } from "@/lib/warehouse/activity";
import { saveWorkbook } from "@/lib/warehouse/export";
import { taipei } from "@/lib/warehouse/model";
import { eventBoxesPath } from "@/lib/warehouse/boxes";
import { useWorkspace } from "@/lib/warehouse/useWorkspace";
import type { UserRole } from "@/lib/types";
import Camera from "../components/Camera";
import ImportList from "../components/ImportList";
import SaveState from "../components/SaveState";
import EventMetadataForm from "./EventMetadataForm";
import EventStockCount from "./EventStockCount";
import {
  AddItem,
  ArchiveForm,
  MovementForm,
  MoveHistory,
  PlanForm,
} from "./EventForms";

export default function EventClient({
  initial,
  actor,
  role,
  canManageActivity,
}: {
  initial: Activity;
  actor: string;
  role: UserRole;
  canManageActivity: boolean;
}) {
  const ws = useWorkspace("event", actor, initial, initial.id),
    event = ws.data ?? initial,
    manage = role === "admin" || role === "manager",
    write = role !== "viewer" && !event.archived_at;
  const [query, setQuery] = useState(""),
    [sku, setSku] = useState(""),
    [lookupOpen, setLookupOpen] = useState(false),
    [notice, setNotice] = useState("");
  const [exporting, setExporting] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [management, setManagement] = useState<{ action: "edit" | "archive" | "delete"; version: number } | null>(null);
  const router = useRouter();
  const [limit, setLimit] = useState(30),
    editor = useRef<HTMLDivElement>(null),
    item = event.items.find((i) => i.sku === sku);
  const found = event.items.filter((i) =>
    [i.sku, i.name, i.color, i.size, ...i.codes].some((v) =>
      v.toLowerCase().includes(query.trim().toLowerCase()),
    ),
  );
  const japan = event.items.reduce((n, i) => n + i.japan, 0),
    tw = event.items.reduce((n, i) => n + i.taiwan, 0),
    sent = event.items.reduce((n, i) => n + i.returned, 0);
  function select(id: string) {
    setSku(id);
    setLookupOpen(false);
    setNotice("");
    requestAnimationFrame(() =>
      editor.current?.scrollIntoView({ block: "start" }),
    );
  }
  async function download() {
    if (exporting) return;
    setExporting(true);
    try {
      const latest = await ws.refresh();
      await saveWorkbook(
        [latest.event_date || "日期待補", latest.name, "活動用貨與歸還"].join(
          "-",
        ),
        activityTables(latest),
      );
    } catch {
      setNotice("無法取得活動紀錄，請重新匯出。");
    } finally {
      setExporting(false);
    }
  }
  function choose(action: "edit" | "archive" | "delete") {
    setManagement({ action, version: event.revision });
  }
  const countActive = event.stock_count?.status === "active";
  if (!ws.data) return <main className="work"><h1>活動已刪除</h1><Link href="/event">返回活動用貨</Link></main>;
  return (
    <main className="work">
      <Link href="/event" className="event-back">
        返回活動用貨
      </Link>
      <header className="page-head">
        <div>
          <h1>{event.name}</h1>
          {event.event_date ? (
            <time dateTime={event.event_date}>{event.event_date}</time>
          ) : (
            <p className="muted">日期待補</p>
          )}
        </div>
        <div className="actions event-header-actions">
          <span className={event.archived_at ? "tag" : "tag live"}>
            {event.archived_at ? "已封存" : "進行中"}
          </span>
          {canManageActivity && <button aria-expanded={settingsOpen} aria-controls={settingsOpen ? "event-settings" : undefined}
            onClick={() => { setSettingsOpen(!settingsOpen); setManagement(null); }}>
            活動設定
          </button>}
        </div>
      </header>
      <SaveState {...ws} />
      {canManageActivity && settingsOpen && (
        <section id="event-settings" className="panel" aria-label="活動設定">
          {management === null && (
            <>
              <div className="actions">
                {write && <button onClick={() => choose("edit")}>變更活動名稱或日期</button>}
                {write && <button disabled={countActive} onClick={() => choose("archive")}>封存活動</button>}
                <button disabled={countActive} onClick={() => choose("delete")}>刪除活動</button>
              </div>
              {countActive && <p className="muted">請先完成或取消本輪活動盤點，再封存或刪除活動。</p>}
            </>
          )}
          {write && management?.action === "edit" && (
            <>
              <h2>變更活動名稱或日期</h2>
              {management.version !== event.revision ? (
                <div className="notice" role="status">
                  <p>活動有新紀錄，請先載入最新資料。</p>
                  <div className="actions">
                    <button onClick={() => choose("edit")}>載入最新資料</button>
                    <button onClick={() => setManagement(null)}>取消</button>
                  </div>
                </div>
              ) : (
                <EventMetadataForm name={event.name} date={event.event_date ?? ""}
                  allowMissingDate={event.event_date === null} locked={ws.locked}
                  submitLabel="儲存活動資料"
                  onSave={(name, date) => ws.send("update", { name, date, version: management.version })}
                  onClose={() => setManagement(null)} />
              )}
            </>
          )}
          {write && management?.action === "archive" && !countActive && (
            <><h2>封存活動</h2><ArchiveForm event={event} send={ws.send} locked={ws.locked}
              onClose={() => setManagement(null)} /></>
          )}
          {management?.action === "delete" && (
            <>
              <h2>刪除活動</h2>
              <p>確認將「{event.name}」及其備貨、箱子和盤點資料從活動清單移除？</p>
              <div className="actions">
                <button disabled={ws.locked || countActive} onClick={async () => {
                  if (await ws.send("delete_event", { version: management.version, confirmed: true }))
                    router.replace("/event");
                }}>確認刪除活動</button>
                <button disabled={ws.locked} onClick={() => setManagement(null)}>取消</button>
              </div>
            </>
          )}
        </section>
      )}
      {write || event.stock_count ? (
        <EventStockCount
          boxesHref={eventBoxesPath(event.id)}
          pickingItems={event.picking_count_items ?? 0}
          ledgerItems={event.items.length}
          count={event.stock_count}
          write={write}
          send={ws.send}
          locked={ws.locked}
          paused={ws.paused}
          saveStatus={ws}
          onStart={() => setLookupOpen(false)}
        />
      ) : (
        <div className="actions"><Link className="box-entry" href={eventBoxesPath(event.id)}>備貨清單與裝箱</Link></div>
      )}
      <section className="panel">
        <h2>用貨總數</h2>
        <dl className="quantities">
          <div>
            <dt>日本來貨</dt>
            <dd>
              {japan}
              {event.expected_japan !== null && "／" + event.expected_japan}
            </dd>
          </div>
          <div>
            <dt>台灣取用</dt>
            <dd>{tw}</dd>
          </div>
          <div>
            <dt>已寄還</dt>
            <dd>{sent}</dd>
          </div>
        </dl>
        {event.expected_japan !== null && japan !== event.expected_japan && (
          <p className="muted">請依來貨明細核對，目前登記 {japan} 件。</p>
        )}
        <div className="actions">
          <button
            onClick={() => void download()}
            disabled={ws.locked || exporting}
            aria-busy={exporting}
          >
            {exporting ? "正在匯出…" : "匯出活動及歸還 Excel"}
          </button>
          {!!event.items.length && !lookupOpen && event.stock_count?.status !== "active" && (
            <button onClick={() => setLookupOpen(true)}>掃碼找活動商品</button>
          )}
        </div>
      </section>
      {event.archived_at && (
        <p className="notice">
          已於 {taipei(event.archived_at)} 封存 · {event.archived_by}　
          {event.archive_note}
        </p>
      )}
      {lookupOpen && event.stock_count?.status !== "active" && (
        <Camera
          paused={false}
          onClose={() => setLookupOpen(false)}
          onCode={(code) => {
            const match = event.items.find((i) => i.sku === code || i.codes.includes(code));
            if (match) select(match.sku);
            else setNotice("活動清單中找不到條碼 " + code + "，請核對商品 ID。");
          }}
        />
      )}
      {notice && (
        <p className="notice warning" role="status">
          {notice}
        </p>
      )}
      {write && manage && (
        <details className="panel" open={event.items.length ? undefined : true}>
          <summary>從試算表加入活動品項</summary>
          <ImportList
            mode="event"
            locked={ws.locked}
            onStart={(b) => ws.send("import", b)}
          />
        </details>
      )}
      {write && <AddItem send={ws.send} locked={ws.locked} />}
      <div ref={editor}>
        {item && (
          <section className="panel attention">
            <div className="bar">
              <h2>{item.name}</h2>
              <button onClick={() => setSku("")}>收起品項</button>
            </div>
            <p>
              {item.color || "顏色未提供"} ／ {item.size || "尺寸未提供"}　
              <span className="mono">{item.sku}</span>
            </p>
            <dl className="quantities">
              <div>
                <dt>台灣倉庫</dt>
                <dd>{item.warehouse}</dd>
              </div>
              <div>
                <dt>活動現場</dt>
                <dd>{item.site}</dd>
              </div>
              <div>
                <dt>尚待歸還</dt>
                <dd>{remaining(item) ?? "待確認"}</dd>
              </div>
            </dl>
            <p>
              日本來貨 {item.japan}　台灣取用 {item.taiwan}　預計歸還{" "}
              {item.planned ?? "待確認"}　實際歸還 {item.returned}
            </p>
            {item.note && <p>備註 · {item.note}</p>}
            {event.resolutions[item.sku] && (
              <p>結案處理 · {event.resolutions[item.sku]}</p>
            )}
            {write && (
              <>
                <MovementForm
                  key={item.sku}
                  item={item}
                  send={ws.send}
                  locked={ws.locked}
                />
                <PlanForm
                  key={item.sku + ":" + item.version}
                  item={item}
                  send={ws.send}
                  locked={ws.locked}
                />
              </>
            )}
            <MoveHistory
              key={"history" + item.sku}
              event={event}
              item={item}
              manage={manage}
              send={ws.send}
              locked={ws.locked}
            />
          </section>
        )}
      </div>
      <section className="panel">
        <h2>活動品項 · {event.items.length}</h2>
        <label>
          搜尋商品
          <input
            type="search"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setLimit(30);
            }}
            placeholder="商品 ID、品名或規格"
          />
        </label>
        <ul className="product-list event-items">
          {found.slice(0, limit).map((i) => (
            <li key={i.sku}>
              <div className="bar">
                <strong>{i.name}</strong>
                <button onClick={() => select(i.sku)}>查看品項</button>
              </div>
              <p>
                {i.color || "顏色未提供"} ／ {i.size || "尺寸未提供"}　
                <small>{i.sku}</small>
              </p>
              <p>
                日本 {i.japan} · 台灣 {i.taiwan} · 待還{" "}
                {remaining(i) ?? "待確認"}
              </p>
            </li>
          ))}
        </ul>
        {!found.length && <p>沒有符合的活動品項。</p>}
        {found.length > limit && (
          <button onClick={() => setLimit(limit + 30)}>顯示更多</button>
        )}
      </section>
    </main>
  );
}
