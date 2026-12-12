"use client";

import { useId, useRef, useState } from "react";
import Camera from "./Camera";

export async function resolveWorkspaceBarcode(path: string, code: string) {
  const url = new URL(path, window.location.origin);
  url.searchParams.set("barcode", code);
  const response = await fetch(url, { cache: "no-store" });
  return response.ok ? (await response.json()).sku as string : code;
}

export default function ProductSearch({ label, placeholder, value, onChange, resolveCode, onOpenChange, disabled }: {
  label: string;
  placeholder: string;
  value: string;
  onChange: (value: string) => void;
  resolveCode?: (code: string) => string | Promise<string>;
  onOpenChange?: (open: boolean) => void;
  disabled?: boolean;
}) {
  const inputId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [reading, setReading] = useState(false);
  const scan = useRef({ version: 0, reading: false });
  function toggle(next: boolean) {
    scan.current = { version: scan.current.version + 1, reading: false };
    setReading(false);
    setOpen(next);
    onOpenChange?.(next);
  }
  return (
    <div className="product-search">
      <div className="product-search-controls">
        <div className="product-search-field">
          <label htmlFor={inputId}>{label}</label>
          <div className="product-search-input">
            <input ref={input} id={inputId} type="search" placeholder={placeholder} value={value} disabled={disabled}
              onChange={(event) => onChange(event.target.value)} />
            {value && (
              <button type="button" className="product-search-clear" aria-label="清除搜尋" disabled={disabled} onClick={() => {
                if (open) toggle(false);
                onChange("");
                input.current?.focus();
              }}>×</button>
            )}
          </div>
        </div>
        {!open && <button type="button" disabled={disabled} onClick={() => toggle(true)}>掃碼搜尋</button>}
      </div>
      {open && <Camera searchOnly paused={!!disabled || reading} onClose={() => toggle(false)} onCode={async (code) => {
        if (scan.current.reading) return;
        scan.current.reading = true;
        const { version } = scan.current;
        setReading(true);
        let query = code;
        try {
          query = await resolveCode?.(code) ?? code;
        } catch {
          // A raw product ID can still be searched if alias lookup is unavailable.
        }
        if (version !== scan.current.version) return;
        onChange(query);
        toggle(false);
      }} />}
    </div>
  );
}
