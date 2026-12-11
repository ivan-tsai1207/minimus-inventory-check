"use client";
import Link from "next/link";
import { useState } from "react";
import type { ActivitySummary } from "@/lib/warehouse/activity";
import type { UserRole } from "@/lib/types";
import { useWorkspace } from "@/lib/warehouse/useWorkspace";
import EventMetadataForm from "./EventMetadataForm";
import SaveState from "../components/SaveState";

const groups = [
  { key: "active", heading: "進行中", empty: "目前沒有進行中的活動。" },
  { key: "archived", heading: "已封存", empty: "尚無已封存的活動。" },
] as const;

export default function EventList({
  initial,
  actor,
  role,
}: {
  initial: ActivitySummary[];
  actor: string;
  role: UserRole;
}) {
  const ws = useWorkspace("events", actor, initial);
  const [creating, setCreating] = useState(false);
  const manage = role === "admin" || role === "manager";
  return (
    <main className="work event-list-page">
      <header className="page-head">
        <h1>活動用貨</h1>
        {manage && !creating && (
          <button className="primary" onClick={() => setCreating(true)}>
            新增活動
          </button>
        )}
      </header>
      <SaveState {...ws} />
      {creating && (
        <section className="panel" aria-labelledby="create-event-heading">
          <h2 id="create-event-heading">新增活動</h2>
          <EventMetadataForm
            locked={ws.locked}
            submitLabel="建立活動"
            onSave={(name, date) => ws.send("create", { name, date })}
            onClose={() => setCreating(false)}
          />
        </section>
      )}
      <div className="event-groups">
        {groups.map((group) => {
          const events = ws.data.filter((event) =>
            group.key === "active" ? !event.archived_at : !!event.archived_at,
          );
          return (
            <section
              className="panel event-group"
              key={group.key}
              aria-labelledby={"events-" + group.key}
            >
              <div className="bar">
                <h2 id={"events-" + group.key}>{group.heading}</h2>
                <span className="muted">{events.length} 場</span>
              </div>
              {events.length ? (
                <ul className="event-links">
                  {events.map((event) => (
                    <li key={event.id}>
                      <Link href={"/event/" + event.id}>
                        <span>
                          <strong>{event.name}</strong>
                          {event.event_date ? (
                            <time dateTime={event.event_date}>
                              {event.event_date}
                            </time>
                          ) : (
                            <small>日期待補</small>
                          )}
                        </span>
                        <span aria-hidden="true">›</span>
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="muted">{group.empty}</p>
              )}
            </section>
          );
        })}
      </div>
    </main>
  );
}
