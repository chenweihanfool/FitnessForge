// 首頁與紀錄頁共用的「每週一列」資料，以及「再做一點會變幾名」的試算。
// 伺服器用 buildWeekBoard 算出整份；前端拿本週原始記錄加上還沒存的動作，用同一套公式即時重算。

import { calculateBaseline } from "../baseline";
import type { Exercise, InsertWorkoutEntry, WorkoutEntryWithExercise } from "../schema";
import { computeFatigue, type FatigueResult } from "./fatigue";
import { dayIndexToKey, keyToDayIndex, taipeiDayIndex } from "./time";
import {
  buildScoreComparison,
  cardioCredit,
  dailyLoads,
  measureEntries,
  scoreMeasured,
  strengthSets,
  weekStartOf,
  type RunWalkSession,
  type ScoreFormula,
  type ScoreParts,
  type ScoreWeights,
} from "./week-score";

export const STEPS_EXERCISE = "每周平均步数";

export interface BoardWeek {
  weekStart: string;
  current: boolean;
  sets: number;
  /** 有氧當量分鐘 */
  credit: number;
  runKm: number;
  dailySteps: number | null;
  otherSteps: number | null;
  parts: ScoreParts;
  total: number;
  /** 舊公式的各類基準值，調配分時前端重算用 */
  oldRaw: ScoreWeights;
  rank: number;
  fatigue: number | null;
  entryCount: number;
  /** 週一到週日 */
  days: { sets: number; credit: number }[];
}

export interface WeekBoard {
  today: string;
  formula: ScoreFormula;
  weights: ScoreWeights;
  /** 由舊到新，最後一個一定是這一週 */
  weeks: BoardWeek[];
  currentEntries: WorkoutEntryWithExercise[];
  /** [台北日索引, 負荷]；前端加上今天新做的就能重算疲勞 */
  loads: [number, number][];
  fatigue: FatigueResult;
  runWalk: RunWalkSession[];
}

export function buildWeekBoard(entries: WorkoutEntryWithExercise[], weights: ScoreWeights, formula: ScoreFormula, today: Date = new Date()): WeekBoard {
  const todayIdx = taipeiDayIndex(today);
  const thisWeek = weekStartOf(todayIdx);
  const byWeek = new Map<number, WorkoutEntryWithExercise[]>();
  for (const e of entries) {
    const w = weekStartOf(taipeiDayIndex(e.date));
    if (w > thisWeek) continue;
    byWeek.get(w)?.push(e) ?? byWeek.set(w, [e]);
  }
  const cmp = buildScoreComparison(entries, weights, today);
  const fatigueOf = new Map(cmp.weeks.map((w) => [w.weekStart, w.fatigue]));

  const weeks: BoardWeek[] = [];
  for (let k = Math.min(thisWeek, ...Array.from(byWeek.keys())); k <= thisWeek; k += 7) {
    const list = byWeek.get(k) ?? [];
    const m = measureEntries(list);
    const days = Array.from({ length: 7 }, () => ({ sets: 0, credit: 0 }));
    for (const e of list) {
      const d = days[taipeiDayIndex(e.date) - k];
      const s = strengthSets(e);
      if (s) d.sets += s.sets;
      else d.credit += cardioCredit(e)?.credit ?? 0;
    }
    const parts = scoreMeasured(m, weights, formula);
    const weekStart = dayIndexToKey(k);
    weeks.push({
      weekStart,
      current: k === thisWeek,
      sets: m.sets,
      credit: m.credit,
      runKm: m.km,
      dailySteps: m.dailySteps,
      otherSteps: m.otherSteps,
      parts,
      total: parts.total,
      oldRaw: m.old,
      rank: 0,
      fatigue: k === thisWeek ? cmp.fatigue.index : (fatigueOf.get(weekStart) ?? null),
      entryCount: list.length,
      days,
    });
  }
  for (const w of weeks) w.rank = 1 + weeks.filter((o) => o.total > w.total).length;

  return {
    today: dayIndexToKey(todayIdx),
    formula,
    weights,
    weeks,
    currentEntries: byWeek.get(thisWeek) ?? [],
    loads: Array.from(dailyLoads(entries)),
    fatigue: cmp.fatigue,
    runWalk: cmp.runWalk,
  };
}

/** 還沒存的一筆 → 跟資料庫讀回來一樣的形狀，才能用同一套公式試算 */
export function draftEntry(exercise: Exercise, payload: InsertWorkoutEntry, id = "draft"): WorkoutEntryWithExercise {
  const weightFactor = payload.weightFactor ?? exercise.weightFactor;
  return {
    id,
    exerciseId: exercise.id,
    value: payload.value,
    sets: payload.sets ?? null,
    weightFactor,
    loadKg: payload.loadKg ?? null,
    setDetails: payload.setDetails ? JSON.stringify(payload.setDetails) : null,
    baselineValue: calculateBaseline(payload.value, payload.sets || 1, weightFactor, exercise.category, exercise.movementCoefficient ?? 1, exercise.intensityFactor ?? 1, exercise.name),
    date: payload.date ? new Date(payload.date) : new Date(),
    notes: payload.notes ?? null,
    source: payload.source ?? "manual",
    sourceDays: payload.sourceDays ?? null,
    exercise,
  } as unknown as WorkoutEntryWithExercise;
}

export interface Extra {
  entries?: WorkoutEntryWithExercise[];
  /** 今天再多走幾步 */
  steps?: number;
  /** 這些 id 的已存記錄不算（跟練時算「開始前」的分數） */
  exclude?: Set<string>;
}

/** 本週的分數，可以加上還沒存的動作或步數試算 */
export function thisWeekTotal(board: WeekBoard, extra: Extra = {}): number {
  const saved = board.currentEntries.filter((e) => !extra.exclude?.has(e.id));
  const ids = new Set(saved.map((e) => e.id));
  let list = [...saved, ...(extra.entries ?? []).filter((e) => e.id === "draft" || !ids.has(e.id))];
  if (extra.steps) list = list.map((e) => (e.exercise.name === STEPS_EXERCISE ? addSteps(e, extra.steps!) : e));
  return scoreMeasured(measureEntries(list), board.weights, board.formula).total;
}

function addSteps(e: WorkoutEntryWithExercise, steps: number): WorkoutEntryWithExercise {
  const value = e.value + steps; // 存的是整週總步數
  return { ...e, value, baselineValue: calculateBaseline(value, 1, 1, e.exercise.category, 1, 1, STEPS_EXERCISE) };
}

/** 過去的週，分數高的在前 */
export const pastWeeks = (board: WeekBoard): BoardWeek[] => board.weeks.filter((w) => !w.current).sort((a, b) => b.total - a.total);
export const rankAmong = (total: number, past: BoardWeek[]): number => 1 + past.filter((w) => w.total > total).length;

/** 當天中午（台北），避免裝置時區把日期推到隔天 */
const noon = (board: WeekBoard) => new Date(keyToDayIndex(board.today) * 86_400_000 + 4 * 3_600_000);

/** 今天再加這些負荷之後的疲勞 */
export function fatigueWith(board: WeekBoard, entries: WorkoutEntryWithExercise[]): FatigueResult {
  const loads = new Map(board.loads);
  const saved = new Set(board.currentEntries.map((e) => e.id));
  dailyLoads(entries.filter((e) => !saved.has(e.id))).forEach((load, day) => loads.set(day, (loads.get(day) ?? 0) + load));
  return computeFatigue(loads, noon(board));
}

/** 扣掉這幾筆已存的記錄之後的疲勞（完成畫面顯示「開始前」） */
export function fatigueWithout(board: WeekBoard, entries: WorkoutEntryWithExercise[]): FatigueResult {
  const loads = new Map(board.loads);
  dailyLoads(entries).forEach((load, day) => loads.set(day, Math.max(0, (loads.get(day) ?? 0) - load)));
  return computeFatigue(loads, noon(board));
}

/** 把還沒寫進伺服器的記錄（離線佇列、記一筆的預覽）併進來，名次與疲勞一起重算 */
export function withDrafts(board: WeekBoard, drafts: WorkoutEntryWithExercise[]): WeekBoard {
  const saved = new Set(board.currentEntries.map((e) => e.id));
  const monday = keyToDayIndex(board.weeks[board.weeks.length - 1].weekStart);
  const fresh = drafts.filter((e) => !saved.has(e.id) && taipeiDayIndex(e.date) >= monday && taipeiDayIndex(e.date) <= monday + 6);
  if (!fresh.length) return board;
  const currentEntries = [...board.currentEntries, ...fresh];
  const last = buildWeekBoard(currentEntries, board.weights, board.formula, noon(board)).weeks.slice(-1)[0];
  const fatigue = fatigueWith(board, fresh);
  const weeks = [...board.weeks.slice(0, -1), { ...last, fatigue: fatigue.index }];
  const loads = new Map(board.loads);
  dailyLoads(fresh).forEach((load, day) => loads.set(day, (loads.get(day) ?? 0) + load));
  return {
    ...board,
    currentEntries,
    loads: Array.from(loads),
    fatigue,
    weeks: weeks.map((w) => ({ ...w, rank: 1 + weeks.filter((o) => o.total > w.total).length })),
  };
}
