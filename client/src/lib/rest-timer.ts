// 組間休息計時器的狀態。用「結束時間戳」而不是每秒遞減的計數器：
// 畫面關掉、切到背景、手機鎖屏回來，剩餘秒數一樣是 endAt − now，不會因為計時器被瀏覽器節流而變慢。
// 狀態放在模組層（不在元件裡），關掉新增記錄的對話框計時也不會中斷，頁面右下角的小計時條照樣顯示。

export const REST_SECONDS_KEY = "ff-rest-seconds";
export const REST_AUTO_START_KEY = "ff-rest-auto-start";
export const REST_PRESETS = [60, 90, 120, 180] as const;
export const MIN_REST_SECONDS = 5;
export const MAX_REST_SECONDS = 600;

export type RestTimerState =
  | { status: "idle" }
  | { status: "running"; endAt: number; total: number }
  | { status: "paused"; remainingMs: number; total: number }
  | { status: "done"; total: number };

export function clampRestSeconds(value: number): number {
  if (!Number.isFinite(value)) return 90;
  return Math.min(MAX_REST_SECONDS, Math.max(MIN_REST_SECONDS, Math.round(value)));
}

export function startTimer(seconds: number, now: number): RestTimerState {
  const total = clampRestSeconds(seconds);
  return { status: "running", endAt: now + total * 1000, total };
}

export function remainingMs(state: RestTimerState, now: number): number {
  if (state.status === "running") return Math.max(0, state.endAt - now);
  if (state.status === "paused") return state.remainingMs;
  return 0;
}

export function pauseTimer(state: RestTimerState, now: number): RestTimerState {
  if (state.status !== "running") return state;
  return { status: "paused", remainingMs: remainingMs(state, now), total: state.total };
}

export function resumeTimer(state: RestTimerState, now: number): RestTimerState {
  if (state.status !== "paused") return state;
  return { status: "running", endAt: now + state.remainingMs, total: state.total };
}

/** 加減秒數（例如 +15 秒）；不會減到 0 以下 */
export function adjustTimer(state: RestTimerState, deltaSeconds: number, now: number): RestTimerState {
  if (state.status === "running") {
    const endAt = Math.max(now, state.endAt + deltaSeconds * 1000);
    return { ...state, endAt, total: Math.max(1, state.total + deltaSeconds) };
  }
  if (state.status === "paused") {
    return { ...state, remainingMs: Math.max(0, state.remainingMs + deltaSeconds * 1000), total: Math.max(1, state.total + deltaSeconds) };
  }
  return state;
}

/** 時間到了就轉成 done；回傳 [新狀態, 是否剛剛結束] */
export function tick(state: RestTimerState, now: number): [RestTimerState, boolean] {
  if (state.status === "running" && now >= state.endAt) return [{ status: "done", total: state.total }, true];
  return [state, false];
}

/** 剩餘毫秒 → "1:05"（無條件進位到秒，0.2 秒顯示 0:01，避免提早顯示 0:00） */
export function formatRemaining(ms: number): string {
  const totalSec = Math.ceil(ms / 1000);
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}
