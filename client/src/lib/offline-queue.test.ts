import assert from "node:assert/strict";
import { test } from "node:test";
import {
  OFFLINE_QUEUE_KEY,
  classifyStatus,
  enqueue,
  flushQueue,
  isNetworkError,
  newEntryId,
  readQueue,
  resetFailed,
  type KeyValueStore,
  type QueuedEntry,
  type SendResult,
} from "./offline-queue";

function memStore(): KeyValueStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
}

const payload = (value: number) => ({ exerciseId: "ex-1", value, sets: 3 });

test("enqueue：同一個 id 不會重複加入", () => {
  const store = memStore();
  enqueue(store, { id: "a", payload: payload(10), label: "深蹲" });
  enqueue(store, { id: "a", payload: payload(10), label: "深蹲" });
  assert.equal(readQueue(store).length, 1);
});

test("壞掉的 localStorage 內容讀成空佇列，不丟例外", () => {
  const store = memStore();
  store.setItem(OFFLINE_QUEUE_KEY, "{not json");
  assert.deepEqual(readQueue(store), []);
});

test("flush：全部成功就清空，依加入順序送出、帶同一個 id", async () => {
  const store = memStore();
  enqueue(store, { id: "a", payload: payload(1), label: "A" });
  enqueue(store, { id: "b", payload: payload(2), label: "B" });
  const sentIds: string[] = [];
  const result = await flushQueue(store, async (item) => {
    sentIds.push(item.id);
    return { kind: "ok" };
  });
  assert.deepEqual(sentIds, ["a", "b"]);
  assert.deepEqual(result, { sent: 2, failed: 0, remaining: 0, stoppedEarly: false });
  assert.equal(readQueue(store).length, 0);
});

test("flush：中途斷線就停，已送出的移除、沒送的保留（不遺失）", async () => {
  const store = memStore();
  ["a", "b", "c"].forEach((id, i) => enqueue(store, { id, payload: payload(i), label: id }));
  const result = await flushQueue(store, async (item): Promise<SendResult> => {
    if (item.id === "b") throw new TypeError("Failed to fetch");
    return { kind: "ok" };
  });
  assert.equal(result.sent, 1);
  assert.equal(result.stoppedEarly, true);
  assert.deepEqual(readQueue(store).map((q) => q.id), ["b", "c"]);
  assert.equal(readQueue(store)[0].attempts, 1);
  assert.equal(readQueue(store)[0].failedReason, undefined);
});

test("flush：伺服器拒收（400）標成失敗、保留在裝置上、繼續送下一筆；不再自動重送", async () => {
  const store = memStore();
  enqueue(store, { id: "bad", payload: payload(-1), label: "壞" });
  enqueue(store, { id: "good", payload: payload(5), label: "好" });
  const calls: string[] = [];
  const send = async (item: QueuedEntry): Promise<SendResult> => {
    calls.push(item.id);
    return item.id === "bad" ? { kind: "rejected", message: "400: 建立記錄失敗" } : { kind: "ok" };
  };
  const first = await flushQueue(store, send);
  assert.deepEqual(first, { sent: 1, failed: 1, remaining: 0, stoppedEarly: false });
  assert.deepEqual(readQueue(store).map((q) => [q.id, q.failedReason]), [["bad", "400: 建立記錄失敗"]]);
  await flushQueue(store, send);
  assert.deepEqual(calls, ["bad", "good"], "失敗的不會被自動重送");
  resetFailed(store, "bad");
  assert.equal(readQueue(store)[0].failedReason, undefined, "使用者按重試後回到待送");
});

test("flush：同一筆重送（伺服器回 200 既有那筆）也算完成，只移除一次", async () => {
  const store = memStore();
  enqueue(store, { id: "dup", payload: payload(3), label: "重送" });
  const result = await flushQueue(store, async () => ({ kind: "ok" }));
  assert.equal(result.sent, 1);
  assert.equal(readQueue(store).length, 0);
});

test("flush 期間新加入的記錄不會被覆蓋掉", async () => {
  const store = memStore();
  enqueue(store, { id: "a", payload: payload(1), label: "A" });
  await flushQueue(store, async () => {
    enqueue(store, { id: "new", payload: payload(9), label: "新" });
    return { kind: "ok" };
  });
  assert.deepEqual(readQueue(store).map((q) => q.id), ["new"]);
});

test("classifyStatus：200/201 完成；5xx、401、403、429 重試；其他 4xx 拒收", () => {
  assert.equal(classifyStatus(200), "ok");
  assert.equal(classifyStatus(201), "ok");
  for (const s of [500, 502, 503, 401, 403, 408, 429]) assert.equal(classifyStatus(s), "retry", String(s));
  for (const s of [400, 404, 409, 422]) assert.equal(classifyStatus(s), "rejected", String(s));
});

test("isNetworkError 只認 fetch 的 TypeError", () => {
  assert.equal(isNetworkError(new TypeError("Failed to fetch")), true);
  assert.equal(isNetworkError(new Error("400: bad")), false);
});

test("newEntryId 產生 v4 UUID 且不重複", () => {
  const re = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  const ids = new Set(Array.from({ length: 200 }, () => newEntryId()));
  assert.equal(ids.size, 200);
  ids.forEach((id) => assert.match(id, re));
});
