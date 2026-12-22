import { useSyncExternalStore } from "react";
import type { RunWalkState } from "@shared/training/run-walk";

// 跑走教練的狀態：只有時間戳，存 localStorage。重新整理、被系統關掉再打開都接得回來；存檔或放棄才清掉。
const KEY = "ff-run-walk-v1";

interface Store {
  run: RunWalkState | null;
  open: boolean;
}

function read(): RunWalkState | null {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? "null");
    return s && Array.isArray(s.segments) && s.segments.length && Number.isFinite(s.startedAt) ? s : null;
  } catch {
    return null;
  }
}

let state: Store = { run: typeof localStorage === "undefined" ? null : read(), open: false };
const listeners = new Set<() => void>();

export function setRunWalk(run: RunWalkState | null, open = state.open) {
  state = { run, open: run ? open : false };
  try {
    if (run) localStorage.setItem(KEY, JSON.stringify(run));
    else localStorage.removeItem(KEY);
  } catch {
    /* 存不下來就只在這次開著時有效 */
  }
  listeners.forEach((l) => l());
}

export function useRunWalk(): Store {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state,
    () => state,
  );
}

if (typeof window !== "undefined") {
  window.addEventListener("storage", (e) => {
    if (e.key !== KEY && e.key !== null) return;
    const run = read();
    state = { run, open: state.open && run !== null };
    listeners.forEach((l) => l());
  });
}
