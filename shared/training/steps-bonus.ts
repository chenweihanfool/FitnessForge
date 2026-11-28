// 步數（活動量）加成：用使用者自己近 12 週的日均步數決定門檻，
// 走得比平常少拿 0～5，跟平常持平約 +5，超越自己近期 80% 的週才拿滿 +10。
// 全部是純函式，伺服器與週報告共用。

import type { WorkoutEntryWithExercise } from "../schema";
import { taipeiDayIndex } from "./time";

const HISTORY_WEEKS = 12;
const MIN_PERSONAL_WEEKS = 4;
const DEFAULT_FLOOR = 5000;
const DEFAULT_TARGET = 7500;
const DEFAULT_FULL = 10000;
const TARGET_MIN = 4000;
const TARGET_MAX = 15000;

export interface StepThresholds {
  floor: number;
  target: number;
  full: number;
  mode: "personal" | "default";
  sampleWeeks: number;
}

export interface StepsBonusResult {
  points: number;
  dailyAvg: number | null;
  thresholds: StepThresholds;
}

export interface StepsBonusDetail {
  points: number;
  dailyAvg: number | null;
  floor: number;
  target: number;
  full: number;
  mode: "personal" | "default";
  sampleWeeks: number;
}

/** 台北週一的 dayIndex（跟 weekly-report 的 weekIndexOf 相同） */
function weekStartOf(dayIndex: number): number {
  return dayIndex - ((dayIndex + 3) % 7);
}

/**
 * 每週日均步數：key＝台北週一 dayIndex，value＝該週日均步數（value÷7）。
 * 同週有手動就用手動（多筆取最新 date），沒有才用 auto；value ≤ 0 略過。
 */
export function weeklyDailySteps(
  entries: Pick<WorkoutEntryWithExercise, "exerciseId" | "value" | "date" | "source">[],
  stepsExerciseId: string,
): Map<number, number> {
  const manual = new Map<number, { t: number; value: number }>();
  const auto = new Map<number, { t: number; value: number }>();
  for (const e of entries) {
    if (e.exerciseId !== stepsExerciseId) continue;
    if (!(e.value > 0)) continue;
    const t = new Date(e.date).getTime();
    const week = weekStartOf(taipeiDayIndex(e.date));
    const bucket = e.source === "auto" ? auto : manual;
    const prev = bucket.get(week);
    if (!prev || t > prev.t) bucket.set(week, { t, value: e.value });
  }
  const result = new Map<number, number>();
  auto.forEach((v, week) => result.set(week, v.value / 7));
  manual.forEach((v, week) => result.set(week, v.value / 7));
  return result;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 1) return sorted[0];
  const pos = (sorted.length - 1) * p;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

const roundTo100 = (n: number) => Math.round(n / 100) * 100;

export function computeStepThresholds(pastDailyAvgs: number[]): StepThresholds {
  const sample = pastDailyAvgs.filter((v) => Number.isFinite(v) && v > 0);
  if (sample.length < MIN_PERSONAL_WEEKS) {
    return {
      floor: DEFAULT_FLOOR,
      target: DEFAULT_TARGET,
      full: DEFAULT_FULL,
      mode: "default",
      sampleWeeks: sample.length,
    };
  }
  const sorted = [...sample].sort((a, b) => a - b);
  const target = Math.min(TARGET_MAX, Math.max(TARGET_MIN, percentile(sorted, 0.5)));
  const floor = Math.min(percentile(sorted, 0.25), target * 0.9);
  const full = Math.max(percentile(sorted, 0.8), target * 1.1);
  return {
    floor: roundTo100(floor),
    target: roundTo100(target),
    full: roundTo100(full),
    mode: "personal",
    sampleWeeks: sample.length,
  };
}

export function stepsBonusPoints(dailyAvg: number | null, t: StepThresholds): number {
  if (dailyAvg === null || !Number.isFinite(dailyAvg) || dailyAvg <= t.floor) return 0;
  if (dailyAvg >= t.full) return 10;
  let pts: number;
  if (dailyAvg < t.target) {
    pts = ((dailyAvg - t.floor) / Math.max(1, t.target - t.floor)) * 5;
  } else {
    pts = 5 + ((dailyAvg - t.target) / Math.max(1, t.full - t.target)) * 5;
  }
  return Math.max(0, Math.min(10, Math.round(pts)));
}

/** 取 weekStartIdx 那週當日均，門檻用它之前最近 12 個有值的週（不含本週）。 */
export function evaluateStepsBonus(series: Map<number, number>, weekStartIdx: number): StepsBonusResult {
  const dailyAvg = series.get(weekStartIdx) ?? null;
  const past = Array.from(series.keys())
    .filter((k) => k < weekStartIdx)
    .sort((a, b) => b - a)
    .slice(0, HISTORY_WEEKS)
    .map((k) => series.get(k) as number);
  const thresholds = computeStepThresholds(past);
  return { points: stepsBonusPoints(dailyAvg, thresholds), dailyAvg, thresholds };
}

/** 滾動窗口用：本週有步數就用本週；沒有就改用上週（門檻以上週之前的 12 週算）。 */
export function evaluateRollingStepsBonus(series: Map<number, number>, thisWeekIdx: number): StepsBonusResult {
  if (series.has(thisWeekIdx)) return evaluateStepsBonus(series, thisWeekIdx);
  return evaluateStepsBonus(series, thisWeekIdx - 7);
}

export function toStepsBonusDetail(r: StepsBonusResult): StepsBonusDetail {
  return {
    points: r.points,
    dailyAvg: r.dailyAvg === null ? null : Math.round(r.dailyAvg),
    floor: r.thresholds.floor,
    target: r.thresholds.target,
    full: r.thresholds.full,
    mode: r.thresholds.mode,
    sampleWeeks: r.thresholds.sampleWeeks,
  };
}
