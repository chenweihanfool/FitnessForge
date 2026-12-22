import { useSyncExternalStore } from "react";
import type { PlanItem, TodayMuscle } from "@shared/training/today-plan";
import { invalidateWorkoutData } from "@/lib/queryClient";
import { newEntryId } from "@/lib/offline-queue";
import { submitEntryKeep } from "@/lib/offline-sync";
import { getRestState, startRest, stopRest } from "@/components/training/rest-timer";
import { createWorkout, resumeWorkout, toWorkoutPayload, type SaveState, type WorkoutSession } from "@/lib/workout-session";

// 整場跟練的保存與自動存檔。狀態放模組層＋localStorage：
//  - 每次變動都寫回 localStorage，重新整理、關掉分頁後都能從同一組接續
//  - 動作一收掉就送出記錄；entryId 在開始時就固定，中途重開再送一次也只會有一筆

const KEY = "ff-workout-session-v1";

interface StoreState {
  session: WorkoutSession | null;
  open: boolean;
}

function read(): WorkoutSession | null {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? "null") as WorkoutSession | null;
    if (!s || !Array.isArray(s.items) || !s.items.length) return null;
    // 上次「儲存中」就關掉頁面：不確定有沒有寫進去，重送一次（同 id 不會重複）
    return { ...s, items: s.items.map((i) => (i.save === "saving" ? { ...i, save: null } : i)) };
  } catch {
    return null;
  }
}

let state: StoreState = { session: typeof localStorage === "undefined" ? null : read(), open: false };
const listeners = new Set<() => void>();

function set(next: StoreState) {
  state = next;
  try {
    if (next.session) localStorage.setItem(KEY, JSON.stringify(next.session));
    else localStorage.removeItem(KEY);
  } catch {
    /* 空間不足：這次開著的畫面仍可繼續 */
  }
  listeners.forEach((l) => l());
}

export function useWorkout(): StoreState {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state,
    () => state,
  );
}

function markSave(entryId: string, save: SaveState) {
  const s = state.session;
  if (!s) return;
  const next = { ...s, items: s.items.map((i) => (i.entryId === entryId ? { ...i, save } : i)) };
  // 結果頁已經關掉、只是在等最後的存檔：都有著落就收掉
  set({ ...state, session: !state.open && isSettled(next) ? null : next });
}

/** 整場結束，而且每個完成的動作都已寫入或進了離線佇列 */
export function isSettled(s: WorkoutSession): boolean {
  return s.phase === "done" && s.items.every((i) => i.status !== "done" || i.save === "saved" || i.save === "queued");
}

/** 送出所有已完成但還沒存的動作 */
function commit() {
  for (const item of state.session?.items ?? []) {
    if (item.status !== "done" || item.save !== null) continue;
    const payload = toWorkoutPayload(item);
    if (!payload) continue;
    markSave(item.entryId, "saving");
    submitEntryKeep(payload, item.plan.name, item.entryId).then((r) => {
      markSave(item.entryId, r.status);
      if (r.status === "saved") invalidateWorkoutData();
    });
  }
}

export function dispatchWorkout(fn: (s: WorkoutSession) => WorkoutSession) {
  const prev = state.session;
  if (!prev) return;
  const next = fn(prev);
  if (next === prev) return;
  // 休息計時器要在畫面更新前就位，跟練畫面才不會誤判成「休息已經結束」
  if (next.phase === "between" && prev.phase !== "between") startRest();
  else if (next.phase !== prev.phase || next.index !== prev.index) stopRest();
  // 一組都沒做就結束（取消或全部跳過）：沒有結果可看，直接收掉
  if (next.phase === "done" && next.items.every((i) => i.status !== "done")) {
    set({ session: null, open: false });
    return;
  }
  set({ ...state, session: next });
  commit();
}

export function startWorkout(plans: PlanItem[], muscles: TodayMuscle[]) {
  if (!plans.length) return;
  stopRest();
  set({ session: createWorkout(plans, muscles, Date.now(), newEntryId), open: true });
}

export function openWorkout() {
  if (!state.session) return;
  const rest = getRestState().status;
  set({ session: resumeWorkout(state.session, rest === "running" || rest === "paused"), open: true });
  commit();
}

/** 先離開：進度留著，首頁可以繼續 */
export function minimizeWorkout() {
  set({ ...state, open: false });
}

/** 看完結果就收掉；還有動作在存檔就先只關畫面，存好了再清（中途關分頁，下次開啟會補送） */
export function closeWorkout() {
  stopRest();
  set({ session: state.session && !isSettled(state.session) ? state.session : null, open: false });
}

// 同時開兩個分頁：跟著另一個分頁的進度走，免得舊進度蓋掉新做完的組
if (typeof window !== "undefined") {
  window.addEventListener("storage", (e) => {
    if (e.key !== KEY && e.key !== null) return;
    const session = read();
    state = { session, open: state.open && session !== null };
    listeners.forEach((l) => l());
  });
}

// 開啟 App 時補送上次沒確認寫入的動作
if (state.session) {
  if (isSettled(state.session)) set({ session: null, open: false });
  else commit();
}
