// 逐組跟練的流程狀態（純函式，畫面在 components/training/guided-workout.tsx）。
//
//   ready ──開始/完成──▶ (秒數動作: running ──到時/停──▶) rest ──休息完/跳過──▶ 下一組（秒數動作直接 running）
//                                                        └ 最後一組完成 ──▶ finished ──加一組──▶ ready
//
//   休息結束會自動接下一組（finishRestAndGo）：秒數動作直接開始倒數，不用再按「開始」。
//
// 每組的 target 是「預計」的次數或秒數，actual 是實際完成的；寫回表格時用 actual。
// 休息倒數沿用組間休息計時器（rest-timer），這裡只記「現在在休息」。

export interface GuidedSet {
  weight: number;
  target: number;
  actual: number | null;
}

export type GuidedPhase = "ready" | "running" | "rest" | "finished";

export interface GuidedState {
  sets: GuidedSet[];
  index: number;
  phase: GuidedPhase;
  /** 秒數動作計時中：開始的時間戳 */
  startedAt: number | null;
}

export interface PlanRow {
  weight: number | "";
  reps: number | "";
}

/** 表格的列 → 跟練菜單；目標沒填（或 ≤0）的列略過，重量沒填當 0 */
export function planFromRows(rows: PlanRow[]): GuidedSet[] {
  return rows
    .filter((r) => typeof r.reps === "number" && r.reps > 0)
    .map((r) => ({ weight: typeof r.weight === "number" && r.weight >= 0 ? r.weight : 0, target: r.reps as number, actual: null }));
}

export function startSession(sets: GuidedSet[]): GuidedState {
  return { sets, index: 0, phase: sets.length ? "ready" : "finished", startedAt: null };
}

export const currentSet = (s: GuidedState): GuidedSet | undefined => s.sets[s.index];

/** 開始前調整目前這組的重量或目標（不會小於 0／1） */
export function adjustCurrent(s: GuidedState, field: "weight" | "target", delta: number): GuidedState {
  if (s.phase !== "ready") return s;
  const sets = s.sets.map((set, i) => {
    if (i !== s.index) return set;
    if (field === "weight") return { ...set, weight: Math.max(0, Math.round((set.weight + delta) * 100) / 100) };
    return { ...set, target: Math.max(1, set.target + delta) };
  });
  return { ...s, sets };
}

/** 秒數動作：開始倒數 */
export function startTimed(s: GuidedState, now: number): GuidedState {
  if (s.phase !== "ready" || !currentSet(s)) return s;
  return { ...s, phase: "running", startedAt: now };
}

/** 秒數動作：目前剩幾毫秒 */
export function timedRemainingMs(s: GuidedState, now: number): number {
  const set = currentSet(s);
  if (s.phase !== "running" || s.startedAt === null || !set) return 0;
  return Math.max(0, set.target * 1000 - (now - s.startedAt));
}

/** 秒數動作：按「停」或時間到，記實際秒數（四捨五入、至少 1 秒、不超過目標） */
export function stopTimed(s: GuidedState, now: number): GuidedState {
  const set = currentSet(s);
  if (s.phase !== "running" || s.startedAt === null || !set) return s;
  const elapsed = Math.min(set.target, Math.max(1, Math.round((now - s.startedAt) / 1000)));
  return completeCurrent({ ...s, phase: "ready", startedAt: null }, elapsed);
}

/** 完成目前這組：還有下一組就進休息，否則 finished */
export function completeCurrent(s: GuidedState, actual?: number): GuidedState {
  const set = currentSet(s);
  if (!set || (s.phase !== "ready" && s.phase !== "running")) return s;
  const sets = s.sets.map((x, i) => (i === s.index ? { ...x, actual: Math.max(1, Math.round(actual ?? x.target)) } : x));
  const hasNext = s.index + 1 < sets.length;
  return { ...s, sets, phase: hasNext ? "rest" : "finished", startedAt: null };
}

/** 休息結束或跳過 → 下一組 */
export function finishRest(s: GuidedState): GuidedState {
  if (s.phase !== "rest") return s;
  return { ...s, index: s.index + 1, phase: "ready" };
}

/**
 * 休息結束（時間到或按跳過）→ 自動接下一組，不用再按「開始」：
 * 秒數動作直接開始倒數；次數動作停在 ready（就是「正在做這組」，做完按完成）。
 */
export function finishRestAndGo(s: GuidedState, timed: boolean, now: number): GuidedState {
  const next = finishRest(s);
  if (next === s) return s;
  return timed ? startTimed(next, now) : next;
}

/**
 * 加一組（接在最後）。已經全部做完時：剛做完一組，先進休息、休息完才到新的那組
 * （跟一般組間一樣）；一組都還沒做過才直接切到新的那組。
 */
export function addSet(s: GuidedState, row: { weight: number; target: number }): GuidedState {
  const sets = [...s.sets, { weight: Math.max(0, row.weight), target: Math.max(1, row.target), actual: null }];
  if (s.phase === "finished") {
    const justDidOne = s.sets[s.index]?.actual != null;
    if (justDidOne) return { ...s, sets, phase: "rest", startedAt: null };
    return { ...s, sets, index: sets.length - 1, phase: "ready", startedAt: null };
  }
  return { ...s, sets };
}

/** 已完成的組 → 寫回逐組表格的列（只取 actual 有值的） */
export function completedRows(s: GuidedState): { weight: number; reps: number }[] {
  return s.sets.filter((x) => x.actual !== null).map((x) => ({ weight: x.weight, reps: x.actual as number }));
}

/** 單位是秒數的動作才倒數計時（棒式、吊掛…）；「分鐘」等其他單位當一般次數輸入 */
export function isTimedUnit(unit: string): boolean {
  return /秒|sec/i.test(unit);
}
