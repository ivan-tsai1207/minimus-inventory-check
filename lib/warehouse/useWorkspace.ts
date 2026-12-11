"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Domain } from "./server";

type Command = {
  key: string;
  action: string;
  data: Record<string, unknown>;
  order: number;
};
export type Send = (
  action: string,
  data: Record<string, unknown>,
) => Promise<boolean>;
export function useWorkspace<T>(domain: Domain, actor: string, initial: T) {
  const url = "/api/workspace/" + domain,
    prefix = "minimus:pending:v1:" + actor + ":" + domain + ":";
  const [data, setData] = useState(initial),
    [message, setMessage] = useState(""),
    [error, setError] = useState("");
  const [pending, setPending] = useState(0),
    [online, setOnline] = useState(true),
    [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);
  const queue = useRef<Command[]>([]),
    running = useRef(false),
    blocked = useRef(false),
    live = useRef(false);
  const listeners = useRef(new Map<string, (ok: boolean) => void>()),
    generation = useRef(0);
  const endpoint = useCallback(
    async (suffix: string, init?: RequestInit) => {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 25000);
      try {
        const res = await fetch(url + suffix, {
          cache: "no-store",
          signal: controller.signal,
          ...init,
        });
        const json = await res.json();
        if (!res.ok)
          throw Object.assign(new Error(json.error || "無法確認這次操作。"), {
            status: res.status,
          });
        return json;
      } finally {
        clearTimeout(timeout);
      }
    },
    [url],
  );
  const refresh = useCallback(async () => {
    const ticket = ++generation.current;
    const json = await endpoint("");
    if (live.current && ticket === generation.current) setData(json.data as T);
    return json.data as T;
  }, [endpoint]);
  const drain = useCallback(
    async (checkReceipt = false) => {
      if (running.current || !live.current) return;
      running.current = true;
      blocked.current = false;
      setBusy(true);
      setError("");
      try {
        if (checkReceipt && !queue.current.length) {
          await refresh();
          if (live.current) setMessage("");
        }
        while (queue.current.length && live.current) {
          const item = queue.current[0];
          if (!navigator.onLine)
            throw Error("網路已中斷。連線後請核對待儲存的操作。");
          const receipt = checkReceipt
            ? (await endpoint("?receipt=" + item.key)).receipt
            : null;
          if (!receipt) {
            try {
              await endpoint("", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(item),
              });
            } catch (err) {
              const status = (err as { status?: number }).status;
              if (status && [400, 403, 409, 415, 422].includes(status)) {
                localStorage.removeItem(prefix + item.key);
                queue.current.shift();
                setPending(queue.current.length);
                try {
                  await refresh();
                } catch {
                  /* Keep the error visible until refresh succeeds. */
                }
              }
              throw err;
            }
          }
          // If readback fails, leave the receipt key on disk for the next reconciliation.
          await refresh();
          localStorage.removeItem(prefix + item.key);
          queue.current.shift();
          setPending(queue.current.length);
          listeners.current.get(item.key)?.(true);
          listeners.current.delete(item.key);
          setMessage("已儲存");
        }
      } catch (err) {
        blocked.current = true;
        setError(
          err instanceof TypeError
            ? "連線中斷，請重新核對儲存結果。"
            : (err as Error).message || "請重新核對儲存結果。",
        );
        listeners.current.forEach((fn) => fn(false));
        listeners.current.clear();
      } finally {
        running.current = false;
        setBusy(false);
      }
    },
    [endpoint, prefix, refresh],
  );
  useEffect(() => {
    live.current = true;
    function connection() {
      setOnline(navigator.onLine);
    }
    function recover() {
      if (document.hidden || running.current) return;
      connection();
      try {
        queue.current = Object.keys(localStorage)
          .filter((k) => k.startsWith(prefix))
          .map((k) => JSON.parse(localStorage.getItem(k)!))
          .sort((a: Command, b: Command) => a.order - b.order);
        setPending(queue.current.length);
        setReady(true);
        void drain(true);
      } catch {
        blocked.current = true;
        setError("無法讀取待儲存紀錄，請允許瀏覽器使用網站儲存空間。");
      }
    }
    recover();
    window.addEventListener("online", recover);
    window.addEventListener("offline", connection);
    document.addEventListener("visibilitychange", recover);
    window.addEventListener("pageshow", recover);
    return () => {
      live.current = false;
      window.removeEventListener("online", recover);
      window.removeEventListener("offline", connection);
      document.removeEventListener("visibilitychange", recover);
      window.removeEventListener("pageshow", recover);
    };
  }, [prefix, drain]);
  const send: Send = useCallback(
    (action, data) => {
      if (!ready || blocked.current || !navigator.onLine)
        return Promise.resolve(false);
      const item = {
        key: crypto.randomUUID(),
        action,
        data,
        order: performance.timeOrigin + performance.now(),
      };
      try {
        localStorage.setItem(prefix + item.key, JSON.stringify(item));
      } catch {
        blocked.current = true;
        setError("網站儲存空間不足，這次操作尚未送出。");
        return Promise.resolve(false);
      }
      queue.current.push(item);
      setPending(queue.current.length);
      setMessage("儲存中…");
      return new Promise((resolve) => {
        listeners.current.set(item.key, resolve);
        void drain();
      });
    },
    [prefix, drain, ready],
  );
  return {
    data,
    send,
    refresh,
    ready,
    online,
    busy,
    pending,
    error,
    message,
    retry: () => void drain(true),
    paused: !ready || !online || !!error,
    locked: !ready || !online || busy || pending > 0 || !!error,
  };
}
