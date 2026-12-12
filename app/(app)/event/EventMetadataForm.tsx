"use client";
import { useState } from "react";
import type { FormEvent } from "react";

export default function EventMetadataForm({
  name = "",
  date = "",
  allowMissingDate = false,
  locked,
  submitLabel,
  onSave,
  onClose,
}: {
  name?: string;
  date?: string;
  allowMissingDate?: boolean;
  locked: boolean;
  submitLabel: string;
  onSave: (name: string, date: string) => Promise<boolean>;
  onClose: () => void;
}) {
  const [title, setTitle] = useState(name);
  const [eventDate, setEventDate] = useState(date);
  const [saving, setSaving] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (saving || locked || !title.trim() || (!eventDate && !allowMissingDate)) return;
    setSaving(true);
    try {
      if (await onSave(title.trim(), eventDate)) onClose();
    } finally {
      setSaving(false);
    }
  }
  return (
    <form onSubmit={submit} aria-busy={saving}>
      <fieldset disabled={locked || saving}>
        <div className="field-grid">
          <label>
            活動名稱
            <input
              required
              maxLength={120}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </label>
          <label>
            活動日期
            <input
              type="date"
              required={!allowMissingDate}
              value={eventDate}
              onChange={(e) => setEventDate(e.target.value)}
            />
          </label>
        </div>
        <div className="actions">
          <button className="primary" disabled={!title.trim() || (!eventDate && !allowMissingDate)}>
            {saving ? "正在儲存…" : submitLabel}
          </button>
          <button type="button" onClick={onClose}>
            取消
          </button>
        </div>
      </fieldset>
    </form>
  );
}
