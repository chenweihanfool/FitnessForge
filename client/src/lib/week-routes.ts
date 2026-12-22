// 首頁的三條路：重訓、跑走、散步，各要做多少才會往前一名。純函式。
import type { Exercise, WorkoutEntryWithExercise } from "@shared/schema";
import type { PlanItem, TodayPlan } from "@shared/training/today-plan";
import { STEPS_EXERCISE, draftEntry, pastWeeks, rankAmong, thisWeekTotal, type BoardWeek, type WeekBoard } from "@shared/training/week-board";
import { dailyLoads } from "@shared/training/week-score";
import { RUN_WALK_LEVELS, buildSegments, estimateKm } from "@shared/training/run-walk";
import { planEntry } from "@/lib/plan-text";

export const RUN_EXERCISES = ["跑步", "跑步機負重"];
/** 疲勞餘裕剩不到這麼多（當量分鐘）就把跑走降一階 */
const LOW_ROOM = 30;
const MIN_SETS = 4;
const USUAL_SETS = 9;
const MIN_CARDIO = 18;
const MAX_CARDIO = 45;
const USUAL_CARDIO = 30;

export interface Choice {
  id: string;
  sets: number;
}

export interface RouteBase {
  total: number;
  gain: number;
  rank: number;
  /** 疲勞負荷（當量分鐘） */
  load: number;
  heavy: boolean;
}
export type StrengthRoute = RouteBase & { kind: "strength"; items: PlanItem[]; sets: number };
export type RunRoute = RouteBase & { kind: "run"; exercise: Exercise; level: number; rounds: number; minutes: number };
export type WalkRoute = RouteBase & { kind: "walk"; steps: number; known: boolean };
export type Route = StrengthRoute | RunRoute | WalkRoute;

export interface RouteResult {
  total: number;
  rank: number;
  past: BoardWeek[];
  /** 前一名那週；已經第一就沒有 */
  target: BoardWeek | null;
  routes: Route[];
}

/** 指定組數：少了從後面收，多了照最後一組補 */
export function withSetCount(p: PlanItem, n: number): PlanItem {
  if (n === p.sets.length) return p;
  const last = p.sets[p.sets.length - 1];
  return { ...p, sets: n < p.sets.length ? p.sets.slice(0, n) : [...p.sets, ...Array.from({ length: n - p.sets.length }, () => ({ ...last }))] };
}

/** 依序取滿 n 組；最後一個動作只剩一組時不排，併回前一個 */
export function trimPlan(items: PlanItem[], n: number): PlanItem[] {
  const out: PlanItem[] = [];
  let left = n;
  for (const p of items) {
    if (left <= 0) break;
    const take = Math.min(left, p.sets.length);
    if (take === 1 && p.sets.length > 1 && out.length) {
      const prev = out.pop()!;
      out.push(withSetCount(prev, prev.sets.length + 1));
    } else out.push(withSetCount(p, take));
    left -= take;
  }
  return out;
}

const loadOf = (entries: WorkoutEntryWithExercise[]) => Array.from(dailyLoads(entries).values()).reduce((a, b) => a + b, 0);

export function buildRoutes(input: {
  board: WeekBoard;
  plan: TodayPlan;
  exercises: Map<string, Exercise>;
  /** 使用者今天自己改過的清單；null = 用建議 */
  choice: Choice[] | null;
  level: number;
  runExerciseId?: string | null;
}): RouteResult {
  const { board, plan, exercises, choice } = input;
  const past = pastWeeks(board);
  const total = thisWeekTotal(board);
  const rank = rankAmong(total, past);
  const target = rank > 1 ? past[rank - 2] : null;
  const goal = target ? target.total : total + 5;
  const room = board.fatigue.roomToday ?? 120; // 記錄不足 28 天時不限制，只給一般的量
  const base = (entries: WorkoutEntryWithExercise[], steps = 0): RouteBase => {
    const t = thisWeekTotal(board, { entries, steps });
    const load = loadOf(entries);
    return { total: t, gain: t - total, rank: rankAmong(t, past), load, heavy: load > room };
  };
  const routes: Route[] = [];

  // 重訓：建議的動作取到「往前一名」或平常的量，不超過今天的疲勞餘裕
  const catalog = new Map(plan.catalog.map((p) => [p.exerciseId, p]));
  const entriesOf = (items: PlanItem[]) => items.flatMap((p) => planEntry(exercises.get(p.exerciseId)!, p) ?? []);
  const strength = (items: PlanItem[]): StrengthRoute => ({ kind: "strength", items, sets: items.reduce((n, p) => n + p.sets.length, 0), ...base(entriesOf(items)) });
  if (choice) {
    const items = choice.filter((c) => catalog.has(c.id) && exercises.has(c.id)).map((c) => withSetCount(catalog.get(c.id)!, c.sets));
    routes.push(strength(items));
  } else {
    const items = plan.pickedIds.flatMap((id) => catalog.get(id) ?? []).filter((p) => p.category !== "有氧" && exercises.has(p.exerciseId));
    const max = items.reduce((n, p) => n + p.sets.length, 0);
    if (max > 0) {
      let n = Math.min(max, MIN_SETS);
      while (n < max && (n < USUAL_SETS || strength(trimPlan(items, n)).total <= goal)) n++;
      let r = strength(trimPlan(items, n));
      while (r.heavy && n > MIN_SETS) r = strength(trimPlan(items, --n));
      routes.push(r);
    } else routes.push(strength([]));
  }

  // 跑走
  const runner = pickRunExercise(exercises, input.runExerciseId);
  if (runner) {
    const level = Math.max(0, Math.min(RUN_WALK_LEVELS.length - 1, input.level - (room < LOW_ROOM ? 1 : 0)));
    const [run, walk] = RUN_WALK_LEVELS[level];
    const make = (rounds: number): RunRoute => {
      const minutes = rounds * (run + walk);
      const entry = draftEntry(runner, runPayload(runner, minutes, estimateKm(rounds * run * 60, rounds * walk * 60)));
      return { kind: "run", exercise: runner, level, rounds, minutes, ...base([entry]) };
    };
    const lo = Math.max(1, Math.ceil(MIN_CARDIO / (run + walk)));
    const hi = Math.max(lo, Math.floor(MAX_CARDIO / (run + walk)));
    let n = lo;
    let r = make(n);
    while (n < hi && (r.total <= goal || r.minutes < 24)) {
      const next = make(n + 1);
      if (next.heavy) break;
      n++;
      r = next;
    }
    // 練到上限也追不上前一名，就只排平常的量
    if (r.total <= goal && r.minutes > USUAL_CARDIO) r = make(Math.max(lo, Math.floor(USUAL_CARDIO / (run + walk))));
    routes.push(r);
  }

  // 散步：不增加疲勞
  const known = board.currentEntries.some((e) => e.exercise.name === STEPS_EXERCISE);
  let steps = 2000;
  while (known && steps < 6000 && thisWeekTotal(board, { steps }) <= goal) steps += 500;
  if (known && thisWeekTotal(board, { steps }) <= goal) steps = 3000; // 走再多也追不上就給平常的量
  routes.push({ kind: "walk", steps, known, ...base([], known ? steps : 0) });

  return { total, rank, past, target, routes: routes.sort((a, b) => Number(a.heavy) - Number(b.heavy)) };
}

/** 上次用哪個跑步項目就用哪個，沒有就先找「跑步」 */
export function pickRunExercise(exercises: Map<string, Exercise>, preferred?: string | null): Exercise | null {
  const list = Array.from(exercises.values()).filter((e) => RUN_EXERCISES.includes(e.name));
  return list.find((e) => e.id === preferred) ?? list.find((e) => e.name === RUN_EXERCISES[0]) ?? list[0] ?? null;
}

/** 跑步的欄位：value＝分鐘（項目單位是公里時＝公里），sets＝公里 */
export function runPayload(exercise: Exercise, minutes: number, km: number) {
  const round = (n: number) => Math.round(n * 100) / 100;
  const byKm = /^(km|公里)$/i.test(exercise.unit.trim());
  return { exerciseId: exercise.id, value: round(byKm ? km : minutes), ...(!byKm && km > 0 ? { sets: round(km) } : {}), notes: "" };
}

export { buildSegments };
