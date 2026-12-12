"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { boxesPath } from "@/lib/warehouse/boxes";
import type { Count, CountRow } from "@/lib/warehouse/model";
import { difference, pendingReview, taipei } from "@/lib/warehouse/model";
import type { UserRole } from "@/lib/types";
import { useWorkspace } from "@/lib/warehouse/useWorkspace";
import WorkIcon from "../components/WorkIcon";
import Camera from "../components/Camera";
import ImportList from "../components/ImportList";
import SaveState from "../components/SaveState";
import { CountRows, ExportCount, ProductTitle } from "../components/CountRows";
import { EditRow, Unknown } from "./Editors";
import { ProductPhotoDialog } from "../components/ProductPhoto";

export default function InventoryClient({
  initial,
  actor,
  role,
}: {
  initial: Count | null;
  actor: string;
  role: UserRole;
}) {
  const ws = useWorkspace("inventory", actor, initial),
    s = ws.data,
    manage = role === "admin" || role === "manager";
  const [camera, setCamera] = useState(false),
    [recent, setRecent] = useState(""),
    [unknown, setUnknown] = useState("");
  const [edit, setEdit] = useState<CountRow | null>(null),
    [closing, setClosing] = useState<"finish" | "cancel" | null>(null);
  const [photoRowId, setPhotoRowId] = useState<string | null>(null);
  const [notice, setNotice] = useState(""),
    editRef = useRef<HTMLDivElement>(null);
  const rows = s?.rows || [],
    counted = rows.filter((r) => r.counted).length,
    review = rows.filter(pendingReview).length;
  const diff = rows.filter((r) => (difference(r) ?? 0) !== 0).length,
    last = rows.find((r) => r.id === recent);
  const currentEdit = edit && rows.find((row) => row.id === edit.id);
  const photoRow =
    photoRowId &&
    rows.find((row) => row.id === photoRowId && row.photo_version);
  const canFinish = rows.length > 0 && counted === rows.length && review === 0;
  useEffect(() => {
    setCamera(false);
    setRecent("");
    setUnknown("");
    setEdit(null);
    setClosing(null);
    setPhotoRowId(null);
  }, [s?.id]);
  function editItem(row: CountRow) {
    setEdit(row);
    setNotice("");
    setClosing(null);
    requestAnimationFrame(() =>
      editRef.current?.scrollIntoView({ block: "start" }),
    );
  }
  function scan(code: string) {
    if (!s || unknown || edit || photoRow || ws.paused) return;
    const row = rows.find(
      (r) => r.product_id === code || r.codes.includes(code),
    );
    if (!row) {
      setUnknown(code);
      return;
    }
    setRecent(row.id);
    void ws.send("scan", { session: s.id, row: row.id, code });
  }
  async function close() {
    if (!s || !closing) return;
    if (await ws.send(closing, { session: s.id, version: s.revision })) {
      setNotice(
        closing === "finish"
          ? "盤點已完成，可在盤點紀錄查看。"
          : "盤點已取消，紀錄已保留。",
      );
      setClosing(null);
      setEdit(null);
      setUnknown("");
      setCamera(false);
      setRecent("");
    }
  }
  return (
    <main className="work">
      {!camera && (
        <header className="page-head">
          <div>
            <p className="kicker">台灣倉庫</p>
            <h1>{s ? s.title : "庫存盤點"}</h1>
          </div>
          {s ? <span className="tag live">盤點中</span> : <Link className="box-entry" href={boxesPath}>按箱盤點</Link>}
        </header>
      )}
      {notice && <p className="notice" role="status">{notice}</p>}
      {!camera && <SaveState {...ws} />}
      {!s ? (
        manage ? (
          <ImportList
            mode="inventory"
            locked={ws.locked}
            onStart={(b) => {
              setNotice("");
              return ws.send("start", b);
            }}
          />
        ) : (
          <p className="panel">
            目前沒有進行中的盤點。可由管理員或主管載入清單。
          </p>
        )
      ) : (
        <>
          {!camera && (
            <section className="panel summary">
              <div className="summary-heading">
                <h2>盤點進度</h2>
                <time dateTime={s.as_of}>基準 {taipei(s.as_of)}</time>
              </div>
              <div className="summary-count">
                <p className="progress-number">
                  {counted} <small>/ {rows.length} 個品項</small>
                </p>
                <progress
                  value={counted}
                  max={rows.length || 1}
                  aria-label="已盤品項"
                />
              </div>
              <dl className="summary-metrics">
                <div>
                  <dt>未盤</dt>
                  <dd>{rows.length - counted}</dd>
                </div>
                <div>
                  <dt>有差異</dt>
                  <dd>{diff}</dd>
                </div>
                <div>
                  <dt>待確認</dt>
                  <dd>{review}</dd>
                </div>
              </dl>
              {!closing && (
                <div className="summary-actions">
                  {role !== "viewer" && (
                    <button
                      className="primary scan-action"
                      disabled={ws.paused}
                      onClick={() => {
                        setCamera(true);
                        setClosing(null);
                      }}
                    >
                      <WorkIcon name="scan" />
                      開始掃碼
                    </button>
                  )}
                  <Link className="box-entry" href={boxesPath}>按箱盤點</Link>
                </div>
              )}
              {!closing && manage && canFinish && (
                <button
                  disabled={ws.locked || !!unknown || !!edit}
                  onClick={() => setClosing("finish")}
                >
                  完成盤點
                </button>
              )}
            </section>
          )}
          {camera && (
            <Camera
              paused={ws.paused || !!unknown || !!edit || !!photoRow}
              onCode={scan}
              onClose={() => setCamera(false)}
            >
              {last && (
                <div className="recent">
                  <span>最近辨識</span>
                  <ProductTitle
                    row={last}
                    eager
                    onPhotoOpen={(row) => setPhotoRowId(row.id)}
                  />
                  <strong>
                    {last.counted
                      ? "已儲存 " + last.qty + " 件"
                      : "尚無已儲存的實盤數量"}
                  </strong>
                  <button disabled={ws.locked} onClick={() => editItem(last)}>
                    修改總數
                  </button>
                </div>
              )}
              {(!last?.counted || ws.error || !ws.online || ws.pending > 0) && (
                <SaveState {...ws} />
              )}
            </Camera>
          )}
          {unknown && (
            <Unknown
              key={unknown}
              code={unknown}
              rows={rows}
              session={s.id}
              send={ws.send}
              locked={ws.locked}
              onClose={() => setUnknown("")}
            />
          )}
          <div ref={editRef}>
            {edit &&
              (currentEdit?.version === edit.version ? (
                <EditRow
                  key={edit.id + ":" + edit.version}
                  row={edit}
                  session={s.id}
                  send={ws.send}
                  locked={ws.locked}
                  onClose={() => setEdit(null)}
                  onRestored={() => {
                    setEdit(null);
                    setCamera(false);
                    setRecent("");
                    setNotice(edit.product_name + " 已恢復未盤點。");
                  }}
                />
              ) : (
                <section className="notice warning">
                  <p role="status">
                    {currentEdit
                      ? currentEdit.counted
                        ? `最新實盤數量已儲存 ${currentEdit.qty} 件。`
                        : "這個品項的最新狀態是未盤點。"
                      : "目前的盤點清單已找不到這個品項。"}
                  </p>
                  <div className="actions">
                    <button onClick={() => setEdit(null)}>回到盤點</button>
                    {currentEdit && (
                      <button onClick={() => setEdit(currentEdit)}>載入最新數量</button>
                    )}
                  </div>
                </section>
              ))}
          </div>
          {!camera && !closing && (
            <>
              <CountRows
                rows={rows}
                sourceMapping={s.source_mapping}
                onEdit={role === "viewer" ? undefined : editItem}
                onPhotoOpen={(row) => setPhotoRowId(row.id)}
                locked={ws.locked || !!unknown}
              />
              <details className="panel">
                <summary>其他盤點操作</summary>
                <div className="actions">
                  <ExportCount s={s} disabled={ws.locked} />
                  {role === "admin" && (
                    <button
                      disabled={ws.locked}
                      onClick={() => {
                        setCamera(false);
                        setClosing("cancel");
                      }}
                    >
                      取消這場盤點
                    </button>
                  )}
                </div>
              </details>
            </>
          )}
          {closing && (
            <section className="panel attention">
              <h2>
                {closing === "finish" ? "確認完成盤點" : "確認取消這場盤點"}
              </h2>
              <p>
                未盤 {rows.length - counted} · 有差異 {diff} · 待確認 {review}。
                {closing === "finish"
                  ? "確認後會保留實盤差異，並將明細存為唯讀紀錄。"
                  : "取消後會保留明細，可重新建立盤點。"}
              </p>
              <div className="actions">
                <button
                  className="primary"
                  disabled={ws.locked}
                  onClick={() => void close()}
                >
                  確認{closing === "finish" ? "完成" : "取消盤點"}
                </button>
                <button onClick={() => setClosing(null)}>繼續盤點</button>
              </div>
            </section>
          )}
        </>
      )}
      {photoRow && (
        <ProductPhotoDialog
          key={photoRow.product_id + ":" + photoRow.photo_version}
          row={photoRow}
          onClose={() => setPhotoRowId(null)}
        />
      )}
    </main>
  );
}
