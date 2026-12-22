// 5.0 的每週總分（草案，只用來跟現行公式比較，尚未套用到任何既有分數）。
//
// 現行總分是三類基準值乘權重再相加，三類的單位不同，活動量設 20% 實際只占約 4%。
// 新算法先把每一類換成「做到達標量的幾倍」，再套同一條遞減曲線：
//   剛好達標 → 拿滿該類權重；超過仍加分但越加越少（上限約 1.58 倍）。
// 全部從原始記錄重算，不讀 baselineValue，所以舊分數完全不受影響。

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

const weekStartOf = (day: number) => day - ((day + 3) % 7);

export function buildScoreComparison(entries: ScoreEntry[], weights: ScoreWeights, today: Date = new Date()): ScoreComparison {
  const todayIdx = taipeiDayIndex(today);
  const thisWeek = weekStartOf(todayIdx);
  type Acc = { sets: number; minutes: number; credit: number; km: number; estimated: boolean; old: ScoreWeights };
  const acc = new Map<number, Acc>();
  const runWalk: (RunWalkSession & { t: number })[] = [];
  const unscored = new Set<string>();
  const daily = new Map<number, number>();

  for (const e of entries) {
    const day = taipeiDayIndex(e.date);
    const week = weekStartOf(day);
    if (week > thisWeek) continue; // 日期填到未來週的不比
    let a = acc.get(week);
    if (!a) acc.set(week, (a = { sets: 0, minutes: 0, credit: 0, km: 0, estimated: false, old: { strength: 0, cardio: 0, activity: 0 } }));

    const share = splitBaselineByCategory(e.exercise, e.baselineValue ?? 0);
    a.old.strength += share.strength;
    a.old.cardio += share.cardio;
    a.old.activity += share.activity;

    const s = strengthSets(e);
    const c = cardioCredit(e);
    const load = fatigueLoad(s?.sets ?? 0, c?.credit ?? 0);
    if (load > 0) daily.set(day, (daily.get(day) ?? 0) + load);
    if (s) {
      a.sets += s.sets;
      a.estimated ||= s.estimated;
    } else if (c) {
      a.minutes += c.minutes;
      a.credit += c.credit;
      a.km += c.km;
      a.estimated ||= c.estimated;
      if (c.runShare !== null && !c.estimated) {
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
    } else if (e.exercise.category !== "活动量") {
      unscored.add(e.exercise.name);
    }
  }

  const empty: ScoreWeights = { strength: 0, cardio: 0, activity: 0 };
  const training = entries.filter((e) => countsAsTraining(e.exercise, e)).map((e) => ({ date: e.date, load: e.baselineValue ?? 0 }));
  const acwr = computeAcwr(training, today, 1);
  const oldFatigue = { ratio: acwr.ratio, zone: acwr.zone };
  const fatigue = computeFatigue(daily, today);
  if (acc.size === 0) return { weights, weeks: [], share: { old: empty, next: empty }, runWalk: [], fatigue, oldFatigue, unscored: [] };
  const allDays = new Map(computeFatigue(daily, today, Infinity).series.map((p) => [p.date, p.index]));
  const todayKey = dayIndexToKey(todayIdx);

  const stepsId = entries.find((e) => e.exercise.name === STEPS_NAME)?.exerciseId;
  const steps = stepsId ? weeklyDailySteps(entries, stepsId) : new Map<number, number>();

  const keys = Array.from(acc.keys());
  const weeks: ComparisonWeek[] = [];
  // 中間完全沒記錄的週也要列出來，跟現行排名的總週數一致
  for (let k = Math.min(...keys); k <= Math.max(...keys); k += 7) {
    const a = acc.get(k);
    const dailySteps = steps.get(k) ?? null;
    const otherSteps = dailySteps === null ? null : Math.max(0, dailySteps - ((a?.km ?? 0) * SCORE_RULES.stepsPerKm) / 7);
    const old = a?.old ?? empty;
    weeks.push({
      weekStart: dayIndexToKey(k),
      current: k === thisWeek,
      sets: a?.sets ?? 0,
      cardioMinutes: a?.minutes ?? 0,
      cardioCredit: a?.credit ?? 0,
      runKm: a?.km ?? 0,
      dailySteps,
      otherSteps,
      estimated: a?.estimated ?? false,
      fatigue: allDays.get(k === thisWeek ? todayKey : dayIndexToKey(k + 6)) ?? null,
      old: sumParts({
        strength: (old.strength * weights.strength) / 100,
        cardio: (old.cardio * weights.cardio) / 100,
        activity: (old.activity * weights.activity) / 100,
      }),
      next: newScore(a?.sets ?? 0, a?.credit ?? 0, otherSteps, weights),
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
