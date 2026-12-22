// 5.0 的每週總分（user_settings.scoreFormula = "new"，預設）。舊公式仍可換回。
//
// 舊總分是三類基準值乘權重再相加，三類的單位不同，活動量設 20% 實際只占約 4%。
// 新算法先把每一類換成「做到達標量的幾倍」，再套同一條遞減曲線：
//   剛好達標 → 拿滿該類權重；超過仍加分但越加越少（上限約 1.58 倍）。
// 全部從原始記錄重算，不讀 baselineValue，所以換公式不用改任何記錄。

import { splitBaselineByCategory } from "../baseline";
import type { WorkoutEntryWithExercise } from "../schema";
import { computeAcwr, type AcwrZone } from "./acwr";
import { computeFatigue, fatigueLoad, type FatigueResult } from "./fatigue";
import { isRepUnit } from "./load";
import { countsAsTraining } from "./recovery";
import { weeklyDailySteps } from "./steps-bonus";
import { dayIndexToKey, taipeiDayIndex } from "./time";

export const SCORE_RULES = {
  /** 達標量：一週練兩次、每次八組／WHO 每週 150 分鐘中等強度／運動以外每天 5,000 步 */
  strengthSets: 16,
  cardioMinutes: 150,
  stepsFloor: 1000,
  stepsTarget: 5000,
  /** 逐組明細裡低於最重一組這個比例的當熱身，不計 */
  warmupRatio: 0.7,
  /** 跑走交替：用平均時速推跑的比例 */
  walkKmh: 5.5,
  runKmh: 8,
  /** 跑走一公里大約幾步；這些步數已經算在有氧，要從活動量扣掉 */
  stepsPerKm: 1300,
  jacksPerMinute: 50,
} as const;

const RUN_NAMES = new Set(["跑步", "跑步機負重"]);
const STEPS_NAME = "每周平均步数";
/** 沒填公里時的預設配速（分鐘／公里），跟 shared/baseline.ts 一致 */
const defaultPace = (name: string) => (name === "跑步機負重" ? 20 : 12);
const isKmUnit = (unit: string) => /^(km|公里)$/i.test(unit.trim());
const isSecondUnit = (unit: string) => /秒|sec/i.test(unit);
const isMinuteUnit = (unit: string) => /分|min/i.test(unit);

/** 0 → 0、1 → 1、之後遞減，極限約 1.58 */
export function scoreCurve(x: number): number {
  return x > 0 ? (1 - Math.exp(-x)) / (1 - Math.exp(-1)) : 0;
}

export interface ScoreWeights {
  strength: number;
  cardio: number;
  activity: number;
}

export interface ScoreParts extends ScoreWeights {
  total: number;
}

const sumParts = (p: ScoreWeights): ScoreParts => ({ ...p, total: p.strength + p.cardio + p.activity });

export function newScore(sets: number, minutes: number, otherSteps: number | null, w: ScoreWeights): ScoreParts {
  const R = SCORE_RULES;
  return sumParts({
    strength: w.strength * scoreCurve(sets / R.strengthSets),
    cardio: w.cardio * scoreCurve(minutes / R.cardioMinutes),
    activity: otherSteps === null ? 0 : w.activity * scoreCurve((otherSteps - R.stepsFloor) / (R.stepsTarget - R.stepsFloor)),
  });
}

type ScoreEntry = WorkoutEntryWithExercise;

/** 這筆記錄算幾個正式組；estimated = 沒填組數，用總次數推估 */
export function strengthSets(e: ScoreEntry): { sets: number; estimated: boolean } | null {
  const { category, unit, movementCoefficient, weightFactor } = e.exercise;
  if (category !== "力量" && category !== "核心") return null;
  if (!(e.value > 0)) return { sets: 0, estimated: false };
  const timed = isSecondUnit(unit) || isMinuteUnit(unit);
  const credit = timed || (movementCoefficient ?? 1) < 1 ? 0.5 : 1;

  const details = parseDetails(e.setDetails);
  if (details) {
    // 這筆的動作強度 = 合計強度 − 明細平均；相減約為 0 是舊格式（明細直接存合計強度），不能再加一次
    // （同 today-plan.ts 的相容判斷）
    const reps = details.reduce((t, d) => t + d.reps, 0);
    const avg = details.reduce((t, d) => t + d.weight * d.reps, 0) / reps;
    const base = e.weightFactor != null ? Math.max(0, e.weightFactor - avg) : weightFactor || 0;
    const loads = details.map((d) => base + d.weight);
    const top = Math.max(...loads);
    const working = loads.filter((l) => l >= top * SCORE_RULES.warmupRatio).length;
    return { sets: working * credit, estimated: false };
  }
  if (e.sets != null && e.sets > 0) return { sets: e.sets * credit, estimated: false };

  // 早期匯入的是「整週總量」，沒有組數
  let sets = 1;
  if (isRepUnit(unit)) sets = e.value > 20 ? e.value / 10 : 1;
  else if (isSecondUnit(unit)) sets = e.value > 90 ? e.value / 45 : 1;
  else if (/^(kg|公斤)$/i.test(unit.trim())) sets = e.value / 350;
  return { sets: sets * credit, estimated: sets !== 1 };
}

function parseDetails(raw: string | null): { weight: number; reps: number }[] | null {
  if (!raw) return null;
  try {
    const rows = JSON.parse(raw);
    if (!Array.isArray(rows)) return null;
    const ok = rows.filter((r) => r && Number.isFinite(r.weight) && r.weight >= 0 && r.reps > 0);
    return ok.length ? ok : null;
  } catch {
    return null;
  }
}

export interface CardioCredit {
  /** 實際分鐘 */
  minutes: number;
  /** 換算成中等強度的分鐘 */
  credit: number;
  /** 跑走公里數（要從步數扣掉的部分）；不是跑走類為 0 */
  km: number;
  /** 跑的比例 0～1；不是跑走類為 null */
  runShare: number | null;
  /** 公里或時間是推估的 */
  estimated: boolean;
}

export function cardioCredit(e: ScoreEntry): CardioCredit | null {
  const { name, category, unit, intensityFactor } = e.exercise;
  if (category !== "有氧") return null;
  if (!(e.value > 0)) return { minutes: 0, credit: 0, km: 0, runShare: null, estimated: false };

  if (RUN_NAMES.has(name)) {
    const pace = defaultPace(name);
    let minutes = e.value;
    let km = e.sets && e.sets > 0 ? e.sets : 0; // 跑步類的「組數」欄位存的是公里
    let estimated = false;
    if (isKmUnit(unit)) {
      km = e.value;
      minutes = km * pace;
      estimated = true;
    } else if (!km) {
      km = minutes / pace;
      estimated = true;
    }
    const { walkKmh, runKmh } = SCORE_RULES;
    const kmh = km / (minutes / 60);
    const runShare = estimated ? 0 : Math.min(1, Math.max(0, (kmh - walkKmh) / (runKmh - walkKmh)));
    return { minutes, credit: minutes * (1 + runShare), km, runShare, estimated };
  }

  const amount = e.value * (e.sets && e.sets > 0 ? e.sets : 1);
  const jacks = name === "開合跳";
  let minutes = amount;
  let estimated = false;
  if (isRepUnit(unit)) minutes = amount / SCORE_RULES.jacksPerMinute;
  else if (isSecondUnit(unit)) minutes = amount / 60;
  else if (isKmUnit(unit)) {
    minutes = amount * 12;
    estimated = true;
  }
  const factor = jacks ? 2 : Math.min(2, Math.max(1, intensityFactor ?? 1));
  return { minutes, credit: minutes * factor, km: 0, runShare: null, estimated };
}

export interface Measured {
  sets: number;
  /** 有氧實際分鐘／換算後的當量分鐘 */
  minutes: number;
  credit: number;
  km: number;
  estimated: boolean;
  /** 日均總步數／扣掉跑走之後；沒有步數記錄為 null */
  dailySteps: number | null;
  otherSteps: number | null;
  /** 舊公式的各類基準值（未乘配分） */
  old: ScoreWeights;
}

/** 一段期間（通常是一週）的記錄 → 兩種公式要用的量 */
export function measureEntries(entries: ScoreEntry[]): Measured {
  const m: Measured = { sets: 0, minutes: 0, credit: 0, km: 0, estimated: false, dailySteps: null, otherSteps: null, old: { strength: 0, cardio: 0, activity: 0 } };
  for (const e of entries) {
    const share = splitBaselineByCategory(e.exercise, e.baselineValue ?? 0);
    m.old.strength += share.strength;
    m.old.cardio += share.cardio;
    m.old.activity += share.activity;
    const s = strengthSets(e);
    const c = s ? null : cardioCredit(e);
    if (s) {
      m.sets += s.sets;
      m.estimated ||= s.estimated;
    } else if (c) {
      m.minutes += c.minutes;
      m.credit += c.credit;
      m.km += c.km;
      m.estimated ||= c.estimated;
    }
  }
  const stepsId = entries.find((e) => e.exercise.name === STEPS_NAME)?.exerciseId;
  const steps = stepsId ? Array.from(weeklyDailySteps(entries, stepsId).values()) : [];
  if (steps.length) {
    m.dailySteps = steps.reduce((a, b) => a + b, 0) / steps.length;
    m.otherSteps = Math.max(0, m.dailySteps - (m.km * SCORE_RULES.stepsPerKm) / 7);
  }
  return m;
}

export const oldScore = (old: ScoreWeights, w: ScoreWeights): ScoreParts =>
  sumParts({ strength: (old.strength * w.strength) / 100, cardio: (old.cardio * w.cardio) / 100, activity: (old.activity * w.activity) / 100 });

export type ScoreFormula = "new" | "old";

/** 一段期間的得分（各類都已含配分，相加就是總分） */
export function scoreMeasured(m: Measured, w: ScoreWeights, formula: ScoreFormula): ScoreParts {
  return formula === "old" ? oldScore(m.old, w) : newScore(m.sets, m.credit, m.otherSteps, w);
}

export interface ComparisonWeek {
  weekStart: string;
  /** 還沒結束的這一週 */
  current: boolean;
  sets: number;
  cardioMinutes: number;
  cardioCredit: number;
  runKm: number;
  /** 日均總步數／扣掉跑走之後；沒有步數記錄為 null */
  dailySteps: number | null;
  otherSteps: number | null;
  estimated: boolean;
  /** 當週結束時（這週是今天）的疲勞指數 */
  fatigue: number | null;
  old: ScoreParts;
  next: ScoreParts;
  oldRank: number;
  nextRank: number;
}

export interface RunWalkSession {
  date: string;
  name: string;
  minutes: number;
  km: number;
  kmh: number;
  runShare: number;
  credit: number;
}

export interface ScoreComparison {
  weights: ScoreWeights;
  weeks: ComparisonWeek[]; // 由舊到新
  /** 各類占總分的平均比例（%），只算有分數的週 */
  share: { old: ScoreWeights; next: ScoreWeights };
  runWalk: RunWalkSession[]; // 最近的在前，最多 8 次，只列有填公里的
  fatigue: FatigueResult;
  /** 現行的疲勞判定（ACWR） */
  oldFatigue: { ratio: number | null; zone: AcwrZone };
  /** 有記錄但兩種算法都不計分的運動名稱 */
  unscored: string[];
}

/** 每天的疲勞負荷；key = 台北日索引 */
export function dailyLoads(entries: ScoreEntry[]): Map<number, number> {
  const daily = new Map<number, number>();
  for (const e of entries) {
    const s = strengthSets(e);
    const load = fatigueLoad(s?.sets ?? 0, s ? 0 : (cardioCredit(e)?.credit ?? 0));
    const day = taipeiDayIndex(e.date);
    if (load > 0) daily.set(day, (daily.get(day) ?? 0) + load);
  }
  return daily;
}

export const weekStartOf = (day: number) => day - ((day + 3) % 7);

export function buildScoreComparison(entries: ScoreEntry[], weights: ScoreWeights, today: Date = new Date()): ScoreComparison {
  const todayIdx = taipeiDayIndex(today);
  const thisWeek = weekStartOf(todayIdx);
  const byWeek = new Map<number, ScoreEntry[]>();
  const runWalk: (RunWalkSession & { t: number })[] = [];
  const unscored = new Set<string>();
  const daily = dailyLoads(entries);

  for (const e of entries) {
    const week = weekStartOf(taipeiDayIndex(e.date));
    if (week > thisWeek) continue; // 日期填到未來週的不比
    byWeek.get(week)?.push(e) ?? byWeek.set(week, [e]);
    if (strengthSets(e)) continue;
    const c = cardioCredit(e);
    if (!c) {
      if (e.exercise.category !== "活动量") unscored.add(e.exercise.name);
    } else if (c.runShare !== null && !c.estimated) {
      runWalk.push({
        t: new Date(e.date).getTime(),
        date: dayIndexToKey(taipeiDayIndex(e.date)),
        name: e.exercise.name,
        minutes: c.minutes,
        km: c.km,
        kmh: c.km / (c.minutes / 60),
        runShare: c.runShare,
        credit: c.credit,
      });
    }
  }

  const empty: ScoreWeights = { strength: 0, cardio: 0, activity: 0 };
  const training = entries.filter((e) => countsAsTraining(e.exercise, e)).map((e) => ({ date: e.date, load: e.baselineValue ?? 0 }));
  const acwr = computeAcwr(training, today, 1);
  const oldFatigue = { ratio: acwr.ratio, zone: acwr.zone };
  const fatigue = computeFatigue(daily, today);
  if (byWeek.size === 0) return { weights, weeks: [], share: { old: empty, next: empty }, runWalk: [], fatigue, oldFatigue, unscored: [] };
  const allDays = new Map(computeFatigue(daily, today, Infinity).series.map((p) => [p.date, p.index]));
  const todayKey = dayIndexToKey(todayIdx);

  const keys = Array.from(byWeek.keys());
  const weeks: ComparisonWeek[] = [];
  // 中間完全沒記錄的週也要列出來，跟現行排名的總週數一致
  for (let k = Math.min(...keys); k <= Math.max(...keys); k += 7) {
    const m = measureEntries(byWeek.get(k) ?? []);
    weeks.push({
      weekStart: dayIndexToKey(k),
      current: k === thisWeek,
      sets: m.sets,
      cardioMinutes: m.minutes,
      cardioCredit: m.credit,
      runKm: m.km,
      dailySteps: m.dailySteps,
      otherSteps: m.otherSteps,
      estimated: m.estimated,
      fatigue: allDays.get(k === thisWeek ? todayKey : dayIndexToKey(k + 6)) ?? null,
      old: oldScore(m.old, weights),
      next: scoreMeasured(m, weights, "new"),
      oldRank: 0,
      nextRank: 0,
    });
  }
  for (const w of weeks) {
    w.oldRank = 1 + weeks.filter((o) => o.old.total > w.old.total).length;
    w.nextRank = 1 + weeks.filter((o) => o.next.total > w.next.total).length;
  }

  const shareOf = (pick: (w: ComparisonWeek) => ScoreParts): ScoreWeights => {
    const rows = weeks.map(pick).filter((p) => p.total > 0);
    const avg = (key: keyof ScoreWeights) =>
      rows.length ? (rows.reduce((s, p) => s + p[key] / p.total, 0) / rows.length) * 100 : 0;
    return { strength: avg("strength"), cardio: avg("cardio"), activity: avg("activity") };
  };

  return {
    weights,
    weeks,
    share: { old: shareOf((w) => w.old), next: shareOf((w) => w.next) },
    runWalk: runWalk.sort((x, y) => y.t - x.t).slice(0, 8).map(({ t: _t, ...r }) => r),
    fatigue,
    oldFatigue,
    unscored: Array.from(unscored),
  };
}
