import type { InsertWorkoutEntry } from "@shared/schema";
import type { PlanItem, TodayMuscle } from "@shared/training/today-plan";
import { estimateOneRepMax, isRepUnit } from "@shared/training/load";
import { completedRows, finishRest, startSession, type GuidedState } from "@/lib/guided-session";
import { computeCustomSets } from "@/lib/set-template";

// 整場跟練的流程（純函式；畫面在 components/training/workout-overlay.tsx，存檔與保存在 lib/workout-store.ts）。
// 每個動作內部沿用單項跟練 guided-session 的狀態，這裡只管「動作與動作之間」。
//
//   work ──最後一組完成──▶ between（休息）──▶ work（下一個動作）… ──▶ done

export type ItemStatus = "todo" | "done" | "skipped";
export type SaveState = "saving" | "saved" | "queued";

export interface SessionItem {
  /** 這筆記錄的 UUID，開始訓練時就決定；重送同一筆伺服器只會寫一次 */
  entryId: string;
  plan: PlanItem;
  guided: GuidedState;
  status: ItemStatus;
  doneAt: string | null;
  /** 最後一組完成的時間；隔天才回來結束，記錄仍算在實際練的那天 */
  lastSetAt: number | null;
  save: SaveState | null;
}

export interface WorkoutSession {
  id: string;
  startedAt: number;
  endedAt: number | null;
  items: SessionItem[];
  index: number;
  phase: "work" | "between" | "done";
  /** 開始前本週各肌群組數，完成畫面用來比較前後 */
  before: TodayMuscle[];
}

export function createWorkout(plans: PlanItem[], before: TodayMuscle[], now: number, newId: () => string): WorkoutSession {
  return {
    id: newId(),
    startedAt: now,
    endedAt: null,
    items: plans.map((plan) => ({
      entryId: newId(),
      plan,
      guided: startSession(plan.sets.map((s) => ({ weight: s.weight, target: s.reps, actual: null }))),
      status: "todo",
      doneAt: null,
      lastSetAt: null,
      save: null,
    })),
    index: 0,
    phase: plans.length ? "work" : "done",
    before,
  };
}

export const currentItem = (s: WorkoutSession): SessionItem | undefined => s.items[s.index];
export const nextTodoIndex = (s: WorkoutSession): number => s.items.findIndex((i, n) => i.status === "todo" && n !== s.index);

const replaceCurrent = (s: WorkoutSession, item: SessionItem): WorkoutSession => ({
  ...s,
  items: s.items.map((x, i) => (i === s.index ? item : x)),
});

/** 收掉目前動作：有完成的組就是 done（要存檔），一組都沒做就是 skipped */
function settleCurrent(s: WorkoutSession, now: number): WorkoutSession {
  const item = currentItem(s);
  if (!item || item.status !== "todo") return s;
  const has = completedRows(item.guided).length > 0;
  return replaceCurrent(s, { ...item, status: has ? "done" : "skipped", doneAt: has ? new Date(item.lastSetAt ?? now).toISOString() : null });
}

const finishAll = (s: WorkoutSession, now: number): WorkoutSession => {
  const last = Math.max(0, ...s.items.map((i) => i.lastSetAt ?? 0));
  return { ...s, phase: "done", endedAt: last || now };
};

/** 更新目前動作的組別狀態；最後一組完成就收掉這個動作，進動作間休息或結束 */
export function updateGuided(s: WorkoutSession, fn: (g: GuidedState) => GuidedState, now: number): WorkoutSession {
  const item = currentItem(s);
  if (s.phase !== "work" || !item || item.status !== "todo") return s;
  const guided = fn(item.guided);
  if (guided === item.guided) return s;
  const progressed = completedRows(guided).length > completedRows(item.guided).length;
  const next = replaceCurrent(s, { ...item, guided, lastSetAt: progressed ? now : item.lastSetAt });
  if (guided.phase !== "finished") return next;
  const settled = settleCurrent(next, now);
  return nextTodoIndex(settled) >= 0 ? { ...settled, phase: "between" } : finishAll(settled, now);
}

/** 動作間休息結束 → 下一個動作（停在 ready：換器材需要時間，計秒動作也要自己按開始） */
export function startNext(s: WorkoutSession, now: number): WorkoutSession {
  const i = nextTodoIndex(s);
  if (i < 0) return finishAll(s, now);
  return { ...s, index: i, phase: "work" };
}

/** 調整這一組，還沒做的後面幾組跟著加減同樣的量（遞增菜單的間距不變），不用每組重調 */
export function adjustFromCurrent(g: GuidedState, field: "weight" | "target", delta: number): GuidedState {
  if (g.phase !== "ready") return g;
  const min = field === "weight" ? 0 : 1;
  return { ...g, sets: g.sets.map((s, i) => (i < g.index ? s : { ...s, [field]: Math.max(min, Math.round((s[field] + delta) * 100) / 100) })) };
}

/** 跳過目前動作：已完成的組照樣留下來存檔 */
export function skipCurrent(s: WorkoutSession, now: number): WorkoutSession {
  return s.phase === "work" ? startNext(settleCurrent(s, now), now) : s;
}

/** 器材被占用：還沒開始做的動作移到最後 */
export function canPostpone(s: WorkoutSession): boolean {
  const item = currentItem(s);
  return s.phase === "work" && !!item && item.guided.phase === "ready" && completedRows(item.guided).length === 0 && nextTodoIndex(s) >= 0;
}
export function postponeCurrent(s: WorkoutSession): WorkoutSession {
  if (!canPostpone(s)) return s;
  const items = s.items.filter((_, i) => i !== s.index).concat(s.items[s.index]);
  return { ...s, items, index: items.findIndex((i) => i.status === "todo") };
}

/** 提早結束整場 */
export function endWorkout(s: WorkoutSession, now: number): WorkoutSession {
  if (s.phase === "done") return s;
  const settled = settleCurrent(s, now);
  return finishAll({ ...settled, items: settled.items.map((i) => (i.status === "todo" ? { ...i, status: "skipped" as const } : i)) }, now);
}

/**
 * 重新打開（重新整理或先離開再回來）：計秒倒數中斷就重做那組；休息已經結束就直接到下一組。
 */
export function resumeWorkout(s: WorkoutSession, restActive: boolean): WorkoutSession {
  const item = currentItem(s);
  if (s.phase !== "work" || !item) return s;
  let guided = item.guided;
  if (guided.phase === "running") guided = { ...guided, phase: "ready", startedAt: null };
  if (guided.phase === "rest" && !restActive) guided = finishRest(guided);
  return guided === item.guided ? s : replaceCurrent(s, { ...item, guided });
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** 完成的動作 → 一筆運動記錄，欄位語意跟新增記錄表單相同 */
export function toWorkoutPayload(item: SessionItem): InsertWorkoutEntry | null {
  const rows = completedRows(item.guided);
  const avg = computeCustomSets(rows);
  if (!avg) return null;
  const payload: InsertWorkoutEntry = {
    exerciseId: item.plan.exerciseId,
    value: round2(avg.avgReps),
    date: item.doneAt ?? undefined,
    notes: "",
  };
  if (item.plan.mode === "strength") {
    const added = round2(avg.avgWeight);
    payload.sets = avg.count;
    payload.weightFactor = round2(item.plan.base + avg.avgWeight);
    payload.loadKg = added > 0 ? added : null;
    payload.setDetails = rows;
  } else {
    if (item.plan.loadKg) payload.loadKg = item.plan.loadKg;
    if (item.plan.mode === "distance") {
      if (rows[0].weight > 0) payload.sets = rows[0].weight; // 跑步的「組數」欄位是公里數
    } else if (item.plan.logsSets || rows.length > 1) {
      payload.sets = avg.count;
    }
  }
  return payload;
}

export interface PersonalRecord {
  name: string;
  label: string;
  amount: number;
  delta: number;
  unit: string;
}

/** 破紀錄：要有舊紀錄、而且嚴格超過才算（第一次做不算） */
export function personalRecord(item: SessionItem): PersonalRecord | null {
  if (item.status !== "done") return null;
  const p = toWorkoutPayload(item);
  if (!p) return null;
  const make = (label: string, amount: number, best: number | null, unit: string): PersonalRecord | null => {
    if (!best || amount - best < 0.05) return null;
    return { name: item.plan.name, label, amount: Math.round(amount * 10) / 10, delta: Math.round((amount - best) * 10) / 10, unit };
  };
  if (item.plan.mode === "strength" && isRepUnit(item.plan.unit)) {
    const e1rm = estimateOneRepMax(p.weightFactor ?? 0, p.value);
    return e1rm == null ? null : make("預估 1RM", e1rm, item.plan.bestE1rm, "");
  }
  return make("最佳紀錄", p.value, item.plan.bestValue, item.plan.unit);
}

export interface WorkoutSummary {
  exercises: number;
  sets: number;
  minutes: number;
  records: PersonalRecord[];
  muscles: { name: string; before: number; after: number; target: number }[];
}

export function summarize(s: WorkoutSession): WorkoutSummary {
  const done = s.items.filter((i) => i.status === "done");
  const added = new Map<string, number>();
  let sets = 0;
  for (const item of done) {
    const rows = completedRows(item.guided);
    sets += rows.length;
    for (const m of item.plan.muscles) {
      // 有氧看分鐘數，其他肌群看組數 × 佔比（跟雷達圖同一套算法）
      const amount = m.name === "有氧" ? (item.plan.unit === "分鐘" ? rows.reduce((a, r) => a + r.reps, 0) / rows.length : 0) : rows.length * (m.pct / 100);
      added.set(m.name, (added.get(m.name) ?? 0) + amount);
    }
  }
  return {
    exercises: done.length,
    sets,
    minutes: Math.max(1, Math.round(((s.endedAt ?? s.startedAt) - s.startedAt) / 60_000)),
    records: done.map(personalRecord).filter((r): r is PersonalRecord => r !== null),
    muscles: s.before
      .filter((m) => (added.get(m.name) ?? 0) > 0)
      .map((m) => ({ name: m.name, before: m.weekSets, after: Math.round((m.weekSets + added.get(m.name)!) * 10) / 10, target: m.weekTarget }))
      .sort((a, b) => (b.after - b.before) / b.target - (a.after - a.before) / a.target),
  };
}
