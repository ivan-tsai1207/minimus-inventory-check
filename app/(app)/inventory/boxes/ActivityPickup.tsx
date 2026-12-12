"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { eventBoxesPath } from "@/lib/warehouse/boxes";

type Target = { id: string; label: string; revision: number };
type Need = { event_id: number; event_name: string; needed: number; plan_version: number; boxes: Target[] };
export type PickupSelection = { eventId: number; planVersion: number; target: string; targetVersion: number; label: string };

export default function ActivityPickup({ sku, open, locked, onOpenChange, onPickup }: {
  sku: string;
  open: boolean;
  locked: boolean;
  onOpenChange: (open: boolean) => void;
  onPickup: (selection: PickupSelection) => Promise<boolean>;
}) {
  const [needs, setNeeds] = useState<Need[]>([]);
  const [selection, setSelection] = useState("");
  const [reload, setReload] = useState(0);
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        setUnavailable(false);
        const result = await fetch("/api/workspace/inventory?activityPickup=" + encodeURIComponent(sku),
          { cache: "no-store", signal: controller.signal });
        if (!result.ok) throw Error();
        const { data } = await result.json();
        if (!controller.signal.aborted) setNeeds(data);
      } catch {
        if (!controller.signal.aborted) {
          setNeeds([]);
          setUnavailable(true);
        }
      }
    }
    void load();
    return () => controller.abort();
  }, [sku, reload]);

  if (unavailable) return <div className="pickup-hint">
    <span>目前無法核對活動備貨。</span>
    <button onClick={() => setReload((value) => value + 1)}>重試</button>
  </div>;
  if (!needs.length) return null;
  const targets = needs.flatMap((need) => need.boxes);
  const selectedNeed = needs.find((need) => need.boxes.some((box) => box.id === selection));
  const box = selectedNeed?.boxes.find((entry) => entry.id === selection);

  return (
    <div className="pickup-hint">
      {needs.map((need) => (
        <div key={need.event_id}>
          <strong>{need.event_name} · 台灣帶出還差 {need.needed} 件</strong>
          {!need.boxes.length && <Link className="work-link" href={eventBoxesPath(need.event_id)}>查看活動箱</Link>}
        </div>
      ))}
      {open ? (
        <>
          <label>活動箱
            <select aria-label="活動箱" disabled={locked} value={selection}
              onChange={(event) => setSelection(event.target.value)}>
              <option value="">選擇活動箱</option>
              {needs.filter((need) => need.boxes.length > 0).map((need) => (
                <optgroup key={need.event_id} label={need.event_name}>
                  {need.boxes.map((entry) => <option key={entry.id} value={entry.id}>{entry.label}</option>)}
                </optgroup>
              ))}
            </select>
          </label>
          <div className="actions">
            <button className="primary" disabled={!box || locked} onClick={async () => {
              if (!selectedNeed || !box) return;
              await onPickup({ eventId: selectedNeed.event_id, planVersion: selectedNeed.plan_version,
                target: box.id, targetVersion: box.revision, label: box.label });
              onOpenChange(false);
              setSelection("");
              setReload((value) => value + 1);
            }}>確認移入 1 件</button>
            <button disabled={locked} onClick={() => onOpenChange(false)}>取消</button>
          </div>
        </>
      ) : targets.length > 0 && (
        <button disabled={locked} onClick={() => {
          setSelection(targets.length === 1 ? targets[0].id : "");
          onOpenChange(true);
        }}>移入活動箱</button>
      )}
    </div>
  );
}
