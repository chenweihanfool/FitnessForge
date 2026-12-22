import { splitBaselineByCategory } from "../baseline";
import { displayLabel } from "../labels";
import {
  STEPS_EXERCISE_NAME,
  buildWeeklyReport,
  weekIndexOf,
  type ReportObservation,
  type ReportRecord,
  type WeeklyReport,
  type WeeklyReportInput,
} from "./weekly-report";
import { dayIndexToKey, taipeiDayIndex } from "./time";

// 月／季回顧：把一段期間內的各週疊起來。每週的分數、訓練日、組數等一律直接呼叫
// buildWeeklyReport 取得，不另寫第二套公式。
// 週的歸屬：一週（週一～週日）屬於「該週週四」所在的月／季，週不會被拆開也不會重複。

const DAY_MS = 24 * 60 * 60 * 1000;
const TOP_EXERCISES = 6;
const MAX_OBSERVATIONS = 4;
/** 平均週分數跟上一期差多少才算明顯變化 */
const SCORE_SHIFT = 0.15;

export type PeriodType = "month" | "quarter";

export interface PeriodWeek {
  weekStart: string;
  total: number;
  strength: number;
  cardio: number;
  activity: number;
  trainingDays: number;
  stars: number;
  isFuture: boolean;
}

export interface PeriodTotals {
  scoreSum: number;
  avgWeeklyScore: number;
  trainingDays: number;
  strengthSets: number;
  cardioMinutes: number;
  avgDailySteps: number | null;
  stars: number;
}

export interface PeriodChangePct {
  avgWeeklyScore: number | null;
  trainingDays: number | null;
  strengthSets: number | null;
  cardioMinutes: number | null;
}

export interface PeriodTopExercise {
  exerciseId: string;
  name: string;
  category: string | null;
  baseline: number;
  share: number;
  sessions: number;
}

export interface PeriodReport {
  type: PeriodType;
  key: string;
  label: string;
  start: string;
  end: string;
  isCurrent: boolean;
  hasData: boolean;
  prevKey: string | null;
  nextKey: string | null;
  weeks: PeriodWeek[];
  totals: PeriodTotals;
  prev: { key: string; label: string; totals: PeriodTotals; changePct: PeriodChangePct } | null;
  bestWeek: { weekStart: string; total: number } | null;
  records: ReportRecord[];
  topExercises: PeriodTopExercise[];
  observations: ReportObservation[];
}

export interface PeriodReportSummary {
  type: PeriodType;
  key: string;
  label: string;
  avgWeeklyScore: number;
  scoreChangePct: number | null;
  trainingDays: number;
  strengthSets: number;
  cardioMinutes: number;
  avgDailySteps: number | null;
  stars: number;
  records: string[];
  observations: ReportObservation[];
}

interface ParsedKey {
  year: number;
  /** 月：1..12；季：1..4 */
  n: number;
}

export function parsePeriodKey(type: PeriodType, key: string): ParsedKey | null {
  if (typeof key !== "string") return null;
  if (type === "month") {
    const m = /^(\d{4})-(\d{2})$/.exec(key);
    if (!m) return null;
    const n = Number(m[2]);
    return n >= 1 && n <= 12 ? { year: Number(m[1]), n } : null;
  }
  if (type === "quarter") {
    const m = /^(\d{4})-Q([1-4])$/.exec(key);
    return m ? { year: Number(m[1]), n: Number(m[2]) } : null;
  }
  return null;
}

const formatKey = (type: PeriodType, p: ParsedKey) =>
  type === "month" ? `${p.year}-${String(p.n).padStart(2, "0")}` : `${p.year}-Q${p.n}`;

const labelOf = (type: PeriodType, p: ParsedKey) =>
  type === "month" ? `${p.year} 年 ${p.n} 月` : `${p.year} 年第 ${p.n} 季`;

/** 期間涵蓋的日期索引範圍 [startDay, endDay)（以日曆日，不含週的延伸） */
function dayRange(type: PeriodType, p: ParsedKey): { startDay: number; endDay: number } {
  const firstMonth = type === "month" ? p.n - 1 : (p.n - 1) * 3;
  const months = type === "month" ? 1 : 3;
  return {
    startDay: Date.UTC(p.year, firstMonth, 1) / DAY_MS,
    endDay: Date.UTC(p.year, firstMonth + months, 1) / DAY_MS,
  };
}

/** 一天所屬的期間（以該天本身的台北日期判斷） */
function periodOfDay(type: PeriodType, dayIndex: number): ParsedKey {
  const d = new Date(dayIndex * DAY_MS);
  const month = d.getUTCMonth() + 1;
  return { year: d.getUTCFullYear(), n: type === "month" ? month : Math.floor((month - 1) / 3) + 1 };
}

/** 一週（以週一索引）所屬的期間：看週四 */
const periodOfWeek = (type: PeriodType, weekIdx: number) => periodOfDay(type, weekIdx + 3);

function shiftPeriod(type: PeriodType, p: ParsedKey, delta: number): ParsedKey {
  const perYear = type === "month" ? 12 : 4;
  const idx = p.year * perYear + (p.n - 1) + delta;
  return { year: Math.floor(idx / perYear), n: (idx % perYear) + 1 };
}

const comparePeriod = (a: ParsedKey, b: ParsedKey) => a.year - b.year || a.n - b.n;

/** 期間內所有週的週一索引（週四落在期間內者） */
function weeksOfPeriod(type: PeriodType, p: ParsedKey): number[] {
  const { startDay, endDay } = dayRange(type, p);
  const weeks: number[] = [];
  // 週四 ∈ [startDay, endDay) ⇔ 週一 ∈ [startDay-3, endDay-3)
  for (let w = weekIndexOf(startDay - 3); w < endDay - 3; w += 7) {
    if (w + 3 >= startDay) weeks.push(w);
  }
  return weeks;
}

const avg = (values: number[]) => (values.length ? values.reduce((s, v) => s + v, 0) / values.length : 0);
const round1 = (n: number) => Math.round(n * 10) / 10;
const pctChange = (cur: number, prev: number | null) =>
  prev === null || prev === 0 ? null : Math.round((cur / prev - 1) * 100);

interface Computed {
  weeks: PeriodWeek[];
  reports: (WeeklyReport | null)[];
  totals: PeriodTotals;
}

function computePeriod(
  input: WeeklyReportInput,
  type: PeriodType,
  p: ParsedKey,
  currentWeekIdx: number,
): Computed {
  const weekIdxs = weeksOfPeriod(type, p);
  const reports: (WeeklyReport | null)[] = [];
  const weeks: PeriodWeek[] = weekIdxs.map((w) => {
    const weekStart = dayIndexToKey(w);
    if (w > currentWeekIdx) {
      reports.push(null);
      return { weekStart, total: 0, strength: 0, cardio: 0, activity: 0, trainingDays: 0, stars: 0, isFuture: true };
    }
    const report = buildWeeklyReport({ ...input, weekStart });
    reports.push(report);
    return {
      weekStart,
      total: report.score.total,
      strength: report.score.strength,
      cardio: report.score.cardio,
      activity: report.score.activity,
      trainingDays: report.trainingDays,
      stars: report.milestones.achievedCount,
      isFuture: false,
    };
  });
  const elapsed = weeks.filter((w) => !w.isFuture);
  const scoreSum = elapsed.reduce((s, w) => s + w.total, 0);
  const steps = reports.flatMap((r) => (r && r.dailySteps !== null ? [r.dailySteps] : []));
  const totals: PeriodTotals = {
    scoreSum,
    avgWeeklyScore: elapsed.length ? scoreSum / elapsed.length : 0,
    trainingDays: elapsed.reduce((s, w) => s + w.trainingDays, 0),
    strengthSets: reports.reduce((s, r) => s + (r?.strengthSets ?? 0), 0),
    cardioMinutes: reports.reduce((s, r) => s + (r?.cardioMinutes ?? 0), 0),
    avgDailySteps: steps.length ? Math.round(avg(steps)) : null,
    stars: elapsed.reduce((s, w) => s + w.stars, 0),
  };
  return { weeks, reports, totals };
}

export function buildPeriodReport(input: WeeklyReportInput & { type: PeriodType; key?: string }): PeriodReport {
  const { type } = input;
  const now = input.now ?? new Date();
  const todayIdx = taipeiDayIndex(now);
  const currentWeekIdx = weekIndexOf(todayIdx);
  const base: WeeklyReportInput = { entries: input.entries, exercises: input.exercises, weights: input.weights, formula: input.formula, now };

  // 預設：最近一個「已結束」的期間（最後一週週日早於今天）
  let p = input.key ? parsePeriodKey(type, input.key) : null;
  if (!p) {
    p = periodOfWeek(type, currentWeekIdx);
    for (let i = 0; i < 6; i++) {
      const ws = weeksOfPeriod(type, p);
      if (ws[ws.length - 1] + 6 < todayIdx) break;
      p = shiftPeriod(type, p, -1);
    }
  }
  const key = formatKey(type, p);

  const earliestWeek = input.entries.reduce<number | null>((min, e) => {
    if (!e.exercise) return min;
    const w = weekIndexOf(taipeiDayIndex(e.date));
    return min === null || w < min ? w : min;
  }, null);

  const cur = computePeriod(base, type, p, currentWeekIdx);
  const weekIdxs = weeksOfPeriod(type, p);

  const prevP = shiftPeriod(type, p, -1);
  const nextP = shiftPeriod(type, p, 1);
  const nextFirstWeek = weeksOfPeriod(type, nextP)[0];
  const nextKey = nextFirstWeek > currentWeekIdx ? null : formatKey(type, nextP);
  const prevKey =
    earliestWeek === null || comparePeriod(prevP, periodOfWeek(type, earliestWeek)) < 0 ? null : formatKey(type, prevP);

  const hasData = cur.reports.some((r) => r?.hasData);

  // 上一期
  let prev: PeriodReport["prev"] = null;
  if (prevKey) {
    const pc = computePeriod(base, type, prevP, currentWeekIdx);
    if (pc.reports.some((r) => r?.hasData)) {
      const t = pc.totals;
      prev = {
        key: prevKey,
        label: labelOf(type, prevP),
        totals: t,
        changePct: {
          avgWeeklyScore: pctChange(cur.totals.avgWeeklyScore, t.avgWeeklyScore),
          trainingDays: pctChange(cur.totals.trainingDays, t.trainingDays),
          strengthSets: pctChange(cur.totals.strengthSets, t.strengthSets),
          cardioMinutes: pctChange(cur.totals.cardioMinutes, t.cardioMinutes),
        },
      };
    }
  }

  // 最佳週
  let bestWeek: PeriodReport["bestWeek"] = null;
  if (hasData) {
    for (const w of cur.weeks) {
      if (!w.isFuture && (bestWeek === null || w.total > bestWeek.total)) bestWeek = { weekStart: w.weekStart, total: w.total };
    }
  }

  // 破紀錄：同一項目只留最大值
  const recordMap = new Map<string, ReportRecord>();
  for (const r of cur.reports) {
    for (const rec of r?.records ?? []) {
      const old = recordMap.get(rec.exerciseId);
      if (!old || rec.value > old.value) recordMap.set(rec.exerciseId, rec);
    }
  }
  const records = Array.from(recordMap.values());

  // 主力項目：週報告的 topExercises 只留前 6 名，期間加總會不完整，
  // 所以直接從 entries 依同一規則（排除步數、baseline 總和、sessions＝練的天數）算期間值。
  const weekSet = new Set(weekIdxs);
  const perEx = new Map<string, { name: string; category: string | null; baseline: number; days: Set<number> }>();
  for (const e of input.entries) {
    if (!e.exercise || e.exercise.name === STEPS_EXERCISE_NAME) continue;
    const day = taipeiDayIndex(e.date);
    if (!weekSet.has(weekIndexOf(day))) continue;
    const item = perEx.get(e.exerciseId) ?? { name: e.exercise.name, category: e.exercise.category, baseline: 0, days: new Set<number>() };
    item.baseline += e.baselineValue ?? 0;
    item.days.add(day);
    perEx.set(e.exerciseId, item);
  }
  const baselineSum = Array.from(perEx.values()).reduce((s, v) => s + v.baseline, 0);
  const topExercises: PeriodTopExercise[] = Array.from(perEx.entries())
    .sort((a, b) => b[1].baseline - a[1].baseline)
    .slice(0, TOP_EXERCISES)
    .map(([exerciseId, v]) => ({
      exerciseId,
      name: v.name,
      category: v.category,
      baseline: round1(v.baseline),
      share: baselineSum > 0 ? v.baseline / baselineSum : 0,
      sessions: v.days.size,
    }));

  // 文字觀察
  const observations: ReportObservation[] = [];
  if (hasData) {
    if (prev && prev.totals.avgWeeklyScore > 0) {
      const shift = cur.totals.avgWeeklyScore / prev.totals.avgWeeklyScore - 1;
      const pct = Math.abs(Math.round(shift * 100));
      if (shift >= SCORE_SHIFT) observations.push({ tone: "good", text: `平均週分數比上一期高 ${pct}%。` });
      else if (shift <= -SCORE_SHIFT) observations.push({ tone: "warn", text: `平均週分數比上一期低 ${pct}%。` });
    }
    if (prev) {
      const diff = cur.totals.trainingDays - prev.totals.trainingDays;
      if (diff > 0) observations.push({ tone: "info", text: `訓練日比上一期多 ${diff} 天。` });
      else if (diff < 0) observations.push({ tone: "info", text: `訓練日比上一期少 ${-diff} 天。` });
    }
    if (records.length > 0) {
      const names = records.slice(0, 3).map((r) => displayLabel(r.name)).join("、");
      observations.push({ tone: "good", text: `期間內破了 ${records.length} 項個人紀錄：${names}${records.length > 3 ? " 等" : ""}。` });
    }
    // 只算已結束、且不早於最早資料週的週
    const emptyWeeks = cur.weeks.filter(
      (w, i) => !w.isFuture && weekIdxs[i] < currentWeekIdx && earliestWeek !== null && weekIdxs[i] >= earliestWeek && w.trainingDays === 0,
    ).length;
    if (emptyWeeks > 0) observations.push({ tone: "info", text: `有 ${emptyWeeks} 週完全沒有訓練。` });
  }

  return {
    type,
    key,
    label: labelOf(type, p),
    start: dayIndexToKey(weekIdxs[0]),
    end: dayIndexToKey(weekIdxs[weekIdxs.length - 1] + 6),
    isCurrent: weekSet.has(currentWeekIdx),
    hasData,
    prevKey,
    nextKey,
    weeks: cur.weeks,
    totals: cur.totals,
    prev,
    bestWeek,
    records,
    topExercises,
    observations: observations.slice(0, MAX_OBSERVATIONS),
  };
}

/** 月／季回顧的精簡版，透過 /api/public/summary 給入口網的身體頁 */
export function summarizePeriodReport(r: PeriodReport): PeriodReportSummary {
  return {
    type: r.type,
    key: r.key,
    label: r.label,
    avgWeeklyScore: Math.round(r.totals.avgWeeklyScore),
    scoreChangePct: r.prev?.changePct.avgWeeklyScore ?? null,
    trainingDays: r.totals.trainingDays,
    strengthSets: Math.round(r.totals.strengthSets),
    cardioMinutes: Math.round(r.totals.cardioMinutes),
    avgDailySteps: r.totals.avgDailySteps,
    stars: r.totals.stars,
    records: r.records.map((x) => displayLabel(x.name)),
    observations: r.observations,
  };
}
