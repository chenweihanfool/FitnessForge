import type { AcwrZone } from "./acwr";
import { computeExerciseDetail } from "./exercise-detail";
import { computeExerciseStats, type StatsEntryInput } from "./exercise-stats";
import { isRepUnit, isStrengthExercise } from "./load";
import { MUSCLE_FIELDS, countsAsTraining, type MuscleStatusKind, type RecoveryExercise, type RecoveryOverview } from "./recovery";
import { taipeiDayIndex } from "./time";
import { accumulateMuscleTotals, getMuscleSetsMaintenance } from "../muscleGroupStats";
import { displayLabel } from "../labels";

// 「今天練什麼」：依肌群恢復狀態與每個動作平常的間隔挑幾個動作，並給重量／次數建議。
// 全部是固定規則、不接 AI，也不排死課表——使用者可以在首頁自由換、加、移除。

const PRIMARY_PCT = 30;
const MAX_STRENGTH = 4;
const MAX_WHEN_DANGER = 2;
/** 該練的不到這個數量時，用已經恢復的動作補足 */
const FILL_TO = 3;
/** 超過這麼多天沒練，先減量再開始 */
export const LAYOFF_DAYS = 21;
const WEIGHT_STEP = 2.5;
/** 這兩個有氧項目的「組數」欄位存的是公里數（見 shared/baseline.ts） */
const DISTANCE_EXERCISES = ["跑步", "跑步機負重"];

export type PlanMode = "strength" | "sets" | "distance";
export type AdviceKind = "first" | "up" | "repeat" | "change" | "ease" | "hold";

export interface PlanSet {
  /** strength：外加負重 kg；distance：公里；sets：0 */
  weight: number;
  reps: number;
}

export interface PlanItem {
  exerciseId: string;
  name: string;
  unit: string;
  category: string | null;
  mode: PlanMode;
  /** 力量：動作強度（合計強度 = base + 外加）；其他 0 */
  base: number;
  /** 非力量項目沿用上次的負重（例如負重背心） */
  loadKg: number | null;
  /** 上次有沒有填組數；沒填過就不送 sets，計分才跟原本一致 */
  logsSets: boolean;
  sets: PlanSet[];
  advice: { kind: AdviceKind; text: string };
  reason: string;
  daysSince: number | null;
  bestE1rm: number | null;
  bestValue: number | null;
  /** 各肌群佔比（%） */
  muscles: { name: string; pct: number }[];
}

export interface TodayMuscle {
  name: string;
  status: MuscleStatusKind;
  daysSince: number | null;
  weekSets: number;
  weekTarget: number;
}

export interface TodayPlan {
  focus: string[];
  pickedIds: string[];
  /** 所有可選的動作（含沒被建議的），換動作時直接用，離線也能換 */
  catalog: PlanItem[];
  muscles: TodayMuscle[];
  trainedToday: number;
  loadZone: AcwrZone;
}

export interface TodayExercise extends RecoveryExercise {
  unit: string;
  weightFactor: number;
  splitCategory: string | null;
  splitRatio: number | null;
  movementCoefficient: number | null;
}

export interface TodayEntry extends StatsEntryInput {
  exerciseId: string;
  source?: string | null;
}

const round2 = (n: number) => Math.round(n * 100) / 100;
const isTimed = (unit: string) => /秒|sec/i.test(unit);
const clampSets = (n: number | null | undefined) => (n && Number.isFinite(n) ? Math.min(10, Math.max(1, Math.round(n))) : 1);

interface LastDays {
  /** 最近兩個訓練日負重與次數都相同、組數沒退步（剛加過量的那次不算，要再做到一次） */
  heldTwice: boolean;
  /** 再前一個訓練日的組數（沒有就 0） */
  prevSets: number;
}

function lastTwoDays(entries: TodayEntry[], defaultLoad: number): LastDays {
  const byDay = new Map<number, TodayEntry>();
  for (const e of [...entries].sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime())) {
    byDay.set(taipeiDayIndex(e.date), e);
  }
  const days = Array.from(byDay.values());
  if (days.length < 2) return { heldTwice: false, prevSets: 0 };
  const [prev, last] = days.slice(-2);
  const sameLoad = Math.abs((last.weightFactor ?? defaultLoad) - (prev.weightFactor ?? defaultLoad)) < 0.01;
  return { prevSets: prev.sets ?? 1, heldTwice: sameLoad && Math.abs(last.value - prev.value) < 0.01 && (last.sets ?? 1) >= (prev.sets ?? 1) };
}

/** 單一動作的菜單與建議 */
export function buildPlanItem(
  exercise: TodayExercise,
  entries: TodayEntry[],
  today: Date,
  highLoad: boolean,
): Omit<PlanItem, "reason"> {
  const strength = isStrengthExercise(exercise);
  const timed = isTimed(exercise.unit);
  const mode: PlanMode = strength ? "strength" : DISTANCE_EXERCISES.includes(exercise.name) ? "distance" : "sets";
  const stats = computeExerciseStats(exercise, entries, today);
  const last = stats.last;
  const common = {
    exerciseId: exercise.id,
    name: displayLabel(exercise.name),
    unit: exercise.unit,
    category: exercise.category,
    mode,
    daysSince: last?.daysAgo ?? null,
    bestE1rm: isRepUnit(exercise.unit) ? (stats.records.bestE1rm?.amount ?? null) : null,
    bestValue: stats.records.maxValue?.amount ?? null,
    muscles: [
      ...MUSCLE_FIELDS.map(({ field, name }) => ({ name: name as string, pct: exercise[field] ?? 0 })).filter((m) => m.pct > 0),
      ...(exercise.category === "有氧" ? [{ name: "有氧", pct: 100 }] : []),
    ],
  };

  if (!last) {
    const reps = timed ? 30 : /分/.test(exercise.unit) ? 20 : 10;
    const count = strength ? 3 : 1;
    return {
      ...common,
      base: strength ? exercise.weightFactor : 0,
      loadKg: null,
      logsSets: strength,
      sets: Array.from({ length: count }, () => ({ weight: 0, reps })),
      advice: { kind: "first", text: "第一次做，先找到合適的強度" },
    };
  }

  if (!strength) {
    const reps = Math.max(1, Math.round(last.value));
    const logsSets = last.loggedSets != null;
    const sets =
      mode === "distance"
        ? [{ weight: round2(last.loggedSets ?? 0), reps }]
        : Array.from({ length: clampSets(last.loggedSets) }, () => ({ weight: 0, reps }));
    return { ...common, base: 0, loadKg: last.load, logsSets, sets, advice: { kind: "repeat", text: "照上次的份量" } };
  }

  // 力量：拆成動作強度＋外加負重（與記錄表單的預填同一套規則）
  const load = last.load ?? exercise.weightFactor;
  let base: number;
  let sets: PlanSet[];
  if (last.setDetails?.length) {
    const reps = last.setDetails.reduce((s, r) => s + r.reps, 0);
    const avg = reps > 0 ? last.setDetails.reduce((s, r) => s + r.weight * r.reps, 0) / reps : 0;
    base = round2(load - avg);
    // 舊版明細存的是合計強度（相減約為 0）：換回外加負重
    const legacy = base < 0.01;
    if (legacy) base = exercise.weightFactor;
    sets = last.setDetails
      .filter((r) => r.reps > 0)
      .map((r) => ({ weight: legacy ? Math.max(0, round2(r.weight - base)) : r.weight, reps: Math.max(1, Math.round(r.reps)) }));
  } else {
    const external = last.externalLoad ?? Math.max(0, round2(load - exercise.weightFactor));
    base = round2(load - external);
    sets = Array.from({ length: clampSets(last.loggedSets) }, () => ({ weight: external, reps: Math.max(1, Math.round(last.value)) }));
  }

  // 上次提早收掉、組數比前一次少：補回前一次的組數，免得越練越少
  const { heldTwice, prevSets } = lastTwoDays(entries, exercise.weightFactor);
  const short = clampSets(prevSets) - sets.length;
  if (short > 0) sets = [...sets, ...Array.from({ length: short }, () => ({ ...sets[sets.length - 1] }))];

  const loaded = sets.some((s) => s.weight > 0);
  const addReps = (n: number) => sets.map((s) => ({ ...s, reps: Math.max(1, s.reps + n) }));
  // 減約 10%，取最接近的 2.5 kg 倍數；重量太輕、減不動一格的就維持原重量（只會往下，不會變 0 或變重）
  const lighter = sets.map((s) => {
    const w = Math.round((s.weight * 0.9) / WEIGHT_STEP) * WEIGHT_STEP;
    return { ...s, weight: w > 0 && w < s.weight ? w : s.weight };
  });
  const canLighten = lighter.some((s, i) => s.weight < sets[i].weight);
  const plateau = computeExerciseDetail(exercise, entries, today).plateau;

  let advice: PlanItem["advice"];
  if (last.daysAgo > LAYOFF_DAYS) {
    advice = { kind: "ease", text: `隔了 ${last.daysAgo} 天，先減一點找回手感` };
    sets = canLighten ? lighter : addReps(timed ? -5 : -1);
  } else if (highLoad) {
    advice = { kind: "hold", text: "最近負荷偏高，先維持不加" };
  } else if (heldTwice) {
    if (timed) {
      advice = { kind: "up", text: "連續兩次做到，每組多 5 秒" };
      sets = addReps(5);
    } else if (loaded) {
      advice = { kind: "up", text: `連續兩次做到，加 ${WEIGHT_STEP} kg` };
      sets = sets.map((s) => ({ ...s, weight: round2(s.weight + WEIGHT_STEP) }));
    } else {
      advice = { kind: "up", text: "連續兩次做到，每組多 1 下" };
      sets = addReps(1);
    }
  } else if (plateau.status === "plateau" && loaded) {
    advice = { kind: "change", text: canLighten ? "停滯一陣子了，重量減一點、每組多 2 下" : "停滯一陣子了，重量不變、每組多 2 下" };
    sets = lighter.map((s) => ({ ...s, reps: s.reps + 2 }));
  } else {
    advice = { kind: "repeat", text: short > 0 ? `上次少做 ${short} 組，這次補回來` : "照上次的份量再做一次" };
  }
  return { ...common, base, loadKg: null, logsSets: true, sets, advice };
}

export function computeTodayPlan(
  exercises: TodayExercise[],
  entries: TodayEntry[],
  recovery: RecoveryOverview,
  loadZone: AcwrZone,
  today: Date = new Date(),
): TodayPlan {
  const todayIdx = taipeiDayIndex(today);
  const past = entries.filter((e) => taipeiDayIndex(e.date) <= todayIdx);
  const highLoad = loadZone === "caution" || loadZone === "danger";
  const usable = exercises.filter((e) => countsAsTraining(e));
  const usableById = new Map(usable.map((e) => [e.id, e]));
  const status = new Map(recovery.muscles.map((m) => [m.name, m]));
  const recency = new Map(recovery.exerciseRecency.map((r) => [r.exerciseId, r]));
  const byExercise = new Map<string, TodayEntry[]>();
  for (const e of past) {
    const list = byExercise.get(e.exerciseId) ?? [];
    list.push(e);
    byExercise.set(e.exerciseId, list);
  }

  const catalog: PlanItem[] = usable.map((ex) => {
    const item = buildPlanItem(ex, byExercise.get(ex.id) ?? [], today, highLoad);
    const due = item.muscles
      .filter((m) => m.pct >= PRIMARY_PCT && status.get(m.name)?.status === "due")
      .map((m) => status.get(m.name)!)
      .sort((a, b) => (b.daysSince ?? 999) - (a.daysSince ?? 999))[0];
    const r = recency.get(ex.id);
    const reason = due
      ? due.daysSince === null
        ? `${displayLabel(due.name)}很久沒練了`
        : `${displayLabel(due.name)} ${due.daysSince} 天沒練`
      : r
        ? `${r.daysSince === 0 ? "今天練過" : `${r.daysSince} 天沒練`}，平常每 ${r.typicalIntervalDays} 天一次`
        : item.daysSince === null
          ? "還沒做過"
          : `${item.daysSince} 天沒練`;
    return { ...item, reason };
  });

  // 挑動作：主要肌群疲勞或今天練過的不挑；該練的肌群與逾期越久的優先；同肌群不重複堆疊
  const primary = (item: PlanItem) => item.muscles.filter((m) => m.pct >= PRIMARY_PCT).map((m) => m.name);
  const candidates = catalog.filter((item) => {
    const r = recency.get(item.exerciseId);
    if (!r || r.daysSince === 0) return false;
    return !primary(item).some((m) => status.get(m)?.status === "fatigued");
  });
  const picked: PlanItem[] = [];
  const covered = new Map<string, number>();
  const score = (item: PlanItem) => {
    const names = primary(item);
    let s = Math.min(3, recency.get(item.exerciseId)!.overdueRatio);
    for (const m of names) {
      const st = status.get(m);
      if (st?.status === "due") s += covered.has(m) ? 0.25 : 1;
      if (st?.daysSince != null && st.daysSince <= 1) s -= 1.5; // 昨天或今天才練過
      s -= 0.75 * (covered.get(m) ?? 0);
    }
    return s;
  };
  const takeBest = (pool: PlanItem[], limit: number, minScore = 1) => {
    for (let n = 0; n < limit; n++) {
      const best = pool
        .filter((i) => !picked.includes(i))
        .map((i) => ({ i, s: score(i) }))
        .sort((a, b) => b.s - a.s || a.i.name.localeCompare(b.i.name, "zh-Hant"))[0];
      if (!best || best.s < minScore) return;
      picked.push(best.i);
      primary(best.i).forEach((m) => covered.set(m, (covered.get(m) ?? 0) + 1));
    }
  };
  const max = loadZone === "danger" ? MAX_WHEN_DANGER : MAX_STRENGTH;
  takeBest(candidates.filter((i) => i.category !== "有氧"), max);
  if (!highLoad) takeBest(candidates.filter((i) => i.category !== "有氧"), FILL_TO - picked.length, 0);
  if (loadZone !== "danger") takeBest(candidates.filter((i) => i.category === "有氧"), 1);

  // 順序：多關節在前、計秒（棒式等）在後、有氧最後
  const coef = (i: PlanItem) => usableById.get(i.exerciseId)?.movementCoefficient ?? 1;
  const tier = (i: PlanItem) => (i.category === "有氧" ? 2 : isTimed(i.unit) ? 1 : 0);
  picked.sort((a, b) => tier(a) - tier(b) || coef(b) - coef(a));

  // 本週（週一起，臺北時間）各肌群組數
  const monday = todayIdx - ((todayIdx + 3) % 7);
  const weekTotals = accumulateMuscleTotals(
    past
      .filter((e) => taipeiDayIndex(e.date) >= monday && usableById.has(e.exerciseId) && e.source !== "auto")
      .map((e) => {
        const ex = usableById.get(e.exerciseId)!;
        return { ...ex, value: e.value, sets: e.sets, baselineValue: e.baselineValue };
      }),
  );
  const muscles: TodayMuscle[] = [...MUSCLE_FIELDS.map((m) => m.name as string), "有氧"].map((name) => {
    const st = status.get(name);
    return {
      name,
      status: st?.status ?? "due",
      daysSince: st?.daysSince ?? null,
      weekSets: Math.round((weekTotals.get(name)?.totalSets ?? 0) * 10) / 10,
      weekTarget: getMuscleSetsMaintenance(name),
    };
  });

  const share = new Map<string, number>();
  for (const i of picked) for (const m of i.muscles) if (m.pct >= PRIMARY_PCT) share.set(m.name, (share.get(m.name) ?? 0) + m.pct);
  const focus = Array.from(share.entries()).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([n]) => displayLabel(n));

  return {
    focus,
    pickedIds: picked.map((i) => i.exerciseId),
    catalog,
    muscles,
    trainedToday: new Set(past.filter((e) => taipeiDayIndex(e.date) === todayIdx && usableById.has(e.exerciseId) && e.source !== "auto").map((e) => e.exerciseId)).size,
    loadZone,
  };
}
