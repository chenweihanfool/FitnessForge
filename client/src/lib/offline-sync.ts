import { useEffect, useSyncExternalStore } from "react";
import type { InsertWorkoutEntry } from "@shared/schema";
import { invalidateWorkoutData } from "@/lib/queryClient";
import {
  classifyStatus,
  enqueue,
  flushQueue,
  isNetworkError,
  newEntryId,
  readQueue,
  removeFromQueue,
  resetFailed,
  type FlushResult,
  type QueuedEntry,
  type SendResult,
} from "@/lib/offline-queue";

// 瀏覽器端的離線同步：包裝 offline-queue 的純邏輯，接上 fetch、localStorage、online 事件與 React。

const listeners = new Set<() => void>();
let snapshot: QueuedEntry[] = typeof localStorage !== "undefined" ? readQueue(localStorage) : [];
let flushing = false;

function notify() {
  snapshot = readQueue(localStorage);
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** 佇列內容（含失敗的），給畫面顯示 */
export function useOfflineQueue(): QueuedEntry[] {
  return useSyncExternalStore(subscribe, () => snapshot, () => snapshot);
}

async function postEntry(id: string, payload: InsertWorkoutEntry): Promise<Response> {
  return fetch("/api/entries", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...payload, id }),
    credentials: "include",
  });
}

async function sendQueued(item: QueuedEntry): Promise<SendResult> {
  const res = await postEntry(item.id, item.payload);
  const kind = classifyStatus(res.status);
  if (kind === "ok") return { kind };
  const text = await res.text().catch(() => "");
  return { kind, message: `${res.status}: ${text || res.statusText}` };
}

export type SubmitOutcome = { status: "saved" } | { status: "queued" };

/**
 * 新增記錄：先產生 id 再送。送不出去（沒網路）就改存離線佇列，回傳 queued；
 * 伺服器有回應但拒收（4xx/5xx）就照常丟錯，讓表單顯示錯誤、使用者修正。
 */
export async function submitEntry(payload: InsertWorkoutEntry, label: string, id = newEntryId()): Promise<SubmitOutcome> {
  const queueIt = () => {
    enqueue(localStorage, { id, payload, label });
    notify();
    return { status: "queued" } as const;
  };
  if (typeof navigator !== "undefined" && navigator.onLine === false) return queueIt();
  let res: Response;
  try {
    res = await postEntry(id, payload);
  } catch (error) {
    if (isNetworkError(error)) return queueIt();
    throw error;
  }
  if (res.status >= 500) {
    // 伺服器暫時掛掉（例如部署重啟中）也先存起來，比要使用者重填好；同 id 重送不會重複
    return queueIt();
  }
  if (!res.ok) {
    const text = (await res.text()) || res.statusText;
    throw new Error(`${res.status}: ${text}`);
  }
  return { status: "saved" };
}

/**
 * 整場跟練用：不管什麼錯誤都不能讓做完的組消失。被拒收或登入過期時也先存進佇列
 * （之後重送仍被拒會標成失敗，留在頁首清單讓使用者決定）。
 */
export async function submitEntryKeep(payload: InsertWorkoutEntry, label: string, id: string): Promise<SubmitOutcome> {
  try {
    return await submitEntry(payload, label, id);
  } catch {
    enqueue(localStorage, { id, payload, label });
    notify();
    return { status: "queued" };
  }
}

/** 立刻嘗試同步；同時間只跑一個（同分頁用旗標，跨分頁用 Web Locks） */
export async function flushOfflineQueue(): Promise<FlushResult | null> {
  if (flushing || readQueue(localStorage).every((q) => q.failedReason)) return null;
  flushing = true;
  try {
    const run = () => flushQueue(localStorage, sendQueued);
    const locks = (navigator as Navigator & { locks?: LockManager }).locks;
    const result: FlushResult = locks
      ? await locks.request("ff-offline-flush", run)
      : await run();
    if (result.sent > 0) invalidateWorkoutData();
    return result;
  } finally {
    flushing = false;
    notify();
  }
}

export function discardQueued(id: string) {
  removeFromQueue(localStorage, id);
  notify();
}

export function retryQueued(id: string) {
  resetFailed(localStorage, id);
  notify();
  return flushOfflineQueue();
}

/**
 * 掛在 App 外層一次：開啟時、恢復連線時、回到前景時、以及佇列還有東西時每分鐘，各試一次同步。
 * onSynced 用來顯示「已同步 N 筆」提示。
 */
export function useOfflineSync(onSynced?: (result: FlushResult) => void) {
  useEffect(() => {
    let cancelled = false;
    const tryFlush = async () => {
      const result = await flushOfflineQueue();
      if (!cancelled && result && (result.sent > 0 || result.failed > 0)) onSynced?.(result);
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") tryFlush();
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key === null || e.key === "ff-offline-entries-v1") notify();
    };
    tryFlush();
    window.addEventListener("online", tryFlush);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("storage", onStorage);
    const timer = window.setInterval(() => {
      if (readQueue(localStorage).some((q) => !q.failedReason)) tryFlush();
    }, 60_000);
    return () => {
      cancelled = true;
      window.removeEventListener("online", tryFlush);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("storage", onStorage);
      window.clearInterval(timer);
    };
  }, []);
}
