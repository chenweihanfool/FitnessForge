import type { InsertWorkoutEntry } from "@shared/schema";

// 離線記錄佇列：沒網路時新增的記錄先存在這台裝置（localStorage），恢復連線後依序重送。
//
// 不重複、不遺失的做法：
//  - 每筆記錄在「第一次送出之前」就產生 UUID，重送時帶同一個 id；伺服器（POST /api/entries）
//    遇到已存在的 id 只回既有那筆，不會再寫一筆。所以就算第一次其實寫進去了、只是回應沒收到，
//    重送也只會有一筆。
//  - 只有伺服器明確回 200／201 才從佇列移除。網路錯誤、5xx、401/403（登入過期）都留著下次再送；
//    400/404/422 這類「資料本身被拒」的才標成失敗，仍然留在裝置上讓使用者決定重試或捨棄，
//    不會默默丟掉。
//  - 同一時間只跑一個同步（flushing 旗標＋Web Locks），避免兩個分頁或兩次觸發同時重送。

export const OFFLINE_QUEUE_KEY = "ff-offline-entries-v1";

export interface QueuedEntry {
  id: string;
  payload: InsertWorkoutEntry;
  /** 顯示用（佇列清單），不送伺服器 */
  label: string;
  queuedAt: string;
  attempts: number;
  /** 伺服器拒收（4xx 資料錯誤）時的訊息；有值代表不再自動重送 */
  failedReason?: string;
}

export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export type SendResult =
  | { kind: "ok" } // 200/201：已寫入（或先前已寫入）
  | { kind: "retry"; message: string } // 網路錯誤、5xx、401/403：留著下次再送
  | { kind: "rejected"; message: string }; // 其他 4xx：資料被拒，標成失敗

export function readQueue(store: KeyValueStore): QueuedEntry[] {
  try {
    const raw = store.getItem(OFFLINE_QUEUE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((q) => q && typeof q.id === "string" && q.payload) : [];
  } catch {
    return [];
  }
}

export function writeQueue(store: KeyValueStore, queue: QueuedEntry[]) {
  store.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(queue));
}

/** 加入佇列；同一個 id 已在佇列就不重複加 */
export function enqueue(store: KeyValueStore, item: Omit<QueuedEntry, "attempts" | "queuedAt"> & { queuedAt?: string }) {
  const queue = readQueue(store);
  if (queue.some((q) => q.id === item.id)) return queue;
  const next = [...queue, { ...item, queuedAt: item.queuedAt ?? new Date().toISOString(), attempts: 0 }];
  writeQueue(store, next);
  return next;
}

export function removeFromQueue(store: KeyValueStore, id: string) {
  writeQueue(store, readQueue(store).filter((q) => q.id !== id));
}

/** 失敗的記錄改回待送（使用者按「重試」） */
export function resetFailed(store: KeyValueStore, id: string) {
  writeQueue(
    store,
    readQueue(store).map((q) => (q.id === id ? { ...q, failedReason: undefined } : q)),
  );
}

/** HTTP 狀態碼 → 佇列該怎麼處理 */
export function classifyStatus(status: number): SendResult["kind"] {
  if (status === 200 || status === 201) return "ok";
  if (status >= 500 || status === 401 || status === 403 || status === 408 || status === 429) return "retry";
  return "rejected";
}

export interface FlushResult {
  sent: number;
  failed: number;
  remaining: number;
  /** 碰到要重試的錯誤就停（通常是又斷線），後面的下次再送 */
  stoppedEarly: boolean;
}

/**
 * 依佇列順序逐筆重送（不平行，記錄的先後順序維持）。每送完一筆就寫回 store，
 * 中途關掉頁面也不會重送已確認寫入的那筆（就算重送，伺服器也會依 id 去重）。
 */
export async function flushQueue(
  store: KeyValueStore,
  send: (item: QueuedEntry) => Promise<SendResult>,
): Promise<FlushResult> {
  let sent = 0;
  let failed = 0;
  let stoppedEarly = false;
  for (const item of readQueue(store)) {
    if (item.failedReason) continue;
    let result: SendResult;
    try {
      result = await send(item);
    } catch (error) {
      result = { kind: "retry", message: error instanceof Error ? error.message : String(error) };
    }
    // 重新讀一次：同步期間使用者可能新增或捨棄了別筆
    const current = readQueue(store);
    if (result.kind === "ok") {
      writeQueue(store, current.filter((q) => q.id !== item.id));
      sent += 1;
    } else if (result.kind === "rejected") {
      writeQueue(
        store,
        current.map((q) => (q.id === item.id ? { ...q, attempts: q.attempts + 1, failedReason: result.message } : q)),
      );
      failed += 1;
    } else {
      writeQueue(store, current.map((q) => (q.id === item.id ? { ...q, attempts: q.attempts + 1 } : q)));
      stoppedEarly = true;
      break;
    }
  }
  return { sent, failed, remaining: readQueue(store).filter((q) => !q.failedReason).length, stoppedEarly };
}

/** fetch 丟出的錯誤（TypeError: Failed to fetch）＝沒送到伺服器，可以安全地改存離線佇列 */
export function isNetworkError(error: unknown): boolean {
  return error instanceof TypeError;
}

export function newEntryId(): string {
  const c = globalThis.crypto as Crypto | undefined;
  if (c?.randomUUID) return c.randomUUID();
  // 非安全環境（http 區網）沒有 randomUUID：用 getRandomValues 組 v4 UUID
  const bytes = new Uint8Array(16);
  if (c?.getRandomValues) c.getRandomValues(bytes);
  else for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
