import { effectiveLoad } from "./load";
import {
  computeExerciseStats,
  type ExerciseHistoryPoint,
  type ExerciseStats,
  type StatsEntryInput,
  type StatsExerciseInput,
} from "./exercise-stats";
import { dayIndexToKey, taipeiDayIndex } from "./time";

// 單項運動的完整詳細統計：在既有的 computeExerciseStats（上次記錄、最高紀錄、近 30 次軌跡）
// 之外，補上完整歷史的頻率、週分布與強度變化，供 /exercises/:id/stats 頁面使用。
// 所有區間都以台北日索引計算，不依賴執行環境的時區。

const DAY_MS = 24 * 60 * 60 * 1000;
const round1 = (n: number) => Math.round(n * 10) / 10;

/** 日期鍵（台北 YYYY-MM-DD）換回日索引，跟 dayIndexToKey 互逆 */
const keyToDayIndex = (key: string) => Math.floor(Date.parse(`${key}T00:00:00Z`) / DAY_MS);
/** 0＝週一 … 6＝週日 */
const weekdayIndex = (day: number) => (((day + 3) % 7) + 7) % 7;
/** 該日所屬那一週的週一（台北日索引），週一為一週起點 */
const weekStartIndex = (day: number) => day - weekdayIndex(day);

export interface ExerciseDetailEntry {
  id: string;
  /** ISO 時間字串 */
  date: string;
  value: number;
  sets: number;
  load: number | null;
  volume: number;
}

export interface ExerciseDetailSummary {
  firstDate: string | null;
  lastDate: string | null;
  sessionCount: number;
  daysSinceLast: number | null;
  /** 相鄰訓練日間隔平均；少於 2 個訓練日為 null */
  avgIntervalDays: number | null;
  /** 每週平均訓練日數：近 4 週 */
  freqLast4w: number;
  /** 每週平均訓練日數：前 4 週 */
  freqPrev4w: number;
  /** 每週平均訓練日數：近 12 週 */
  freqLast12w: number;
}

export interface ExerciseDetailWeek {
  weekStart: string;
  days: number;
  volume: number;
  /** 該週 metricValue 最大值，沒練為 null */
  bestMetric: number | null;
}

export interface ExerciseDetailIntensity {
  metricLast4w: number | null;
  metricPrev4w: number | null;
  /** 百分比四捨五入整數；前期為 0 或沒資料時 null */
  metricChangePct: number | null;
  volumeLast4w: number;
  volumePrev4w: number;
  volumeChangePct: number | null;
}

export interface ExerciseDetail {
  stats: ExerciseStats;
  summary: ExerciseDetailSummary;
  /** 從第一個訓練日那週到本週，沒練的週也有（days=0） */
  weekly: ExerciseDetailWeek[];
  /** 長度 7，index 0＝週一 … 6＝週日 */
  weekday: number[];
  intensity: ExerciseDetailIntensity;
  /** 原始紀錄，由新到舊 */
  entries: ExerciseDetailEntry[];
}

export function computeExerciseDetail(
  exercise: StatsExerciseInput,
  entries: StatsEntryInput[],
  today: Date = new Date(),
): ExerciseDetail {
  // 完整歷史（不截 30），stats 的輸出維持原樣
  const stats = computeExerciseStats(exercise, entries, today, Infinity);
  const todayIdx = taipeiDayIndex(today);

  const history: Array<ExerciseHistoryPoint & { day: number }> = stats.history.map((h) => ({
    ...h,
    day: keyToDayIndex(h.date),
  }));
  const dayIndices = history.map((h) => h.day);
  const first = dayIndices.length ? dayIndices[0] : null;
  const last = dayIndices.length ? dayIndices[dayIndices.length - 1] : null;

  const countDays = (from: number, to: number) => dayIndices.filter((d) => d >= from && d <= to).length;
  // 含今天往回 28 天；前 4 週是再往前 28 天；近 12 週往回 84 天
  const LAST4W_FROM = todayIdx - 27;
  const PREV4W_FROM = todayIdx - 55;
  const LAST12W_FROM = todayIdx - 83;

  const avgIntervalDays =
    dayIndices.length >= 2 ? round1((last! - first!) / (dayIndices.length - 1)) : null;

  // 每週訓練日數、容量與最佳指標；從第一個訓練日那週到本週，沒練的週補 0
  const weekly: ExerciseDetailWeek[] = [];
  if (first !== null) {
    const currentWeek = weekStartIndex(todayIdx);
    const byWeek = new Map<number, typeof history>();
    for (const h of history) {
      const week = weekStartIndex(h.day);
      if (week > currentWeek) continue; // 未來日期的記錄不算
      const list: typeof history = byWeek.get(week) ?? [];
      list.push(h);
      byWeek.set(week, list);
    }
    for (let week = weekStartIndex(first); week <= currentWeek; week += 7) {
      const list = byWeek.get(week) ?? [];
      weekly.push({
        weekStart: dayIndexToKey(week),
        days: list.length,
        volume: round1(list.reduce((sum, h) => sum + h.volume, 0)),
        bestMetric: list.length ? Math.max(...list.map((h) => h.metricValue)) : null,
      });
    }
  }

  // 各星期幾的訓練日數（台北時間）
  const weekday = [0, 0, 0, 0, 0, 0, 0];
  for (const day of dayIndices) weekday[weekdayIndex(day)] += 1;

  const inRange = (from: number, to: number) => history.filter((h) => h.day >= from && h.day <= to);
  const avgMetric = (list: ExerciseHistoryPoint[]) =>
    list.length ? round1(list.reduce((sum, h) => sum + h.metricValue, 0) / list.length) : null;
  const sumVolume = (list: ExerciseHistoryPoint[]) => round1(list.reduce((sum, h) => sum + h.volume, 0));
  const changePct = (current: number | null, previous: number | null) =>
    current !== null && previous !== null && previous !== 0
      ? Math.round((current / previous - 1) * 100)
      : null;

  const last4w = inRange(LAST4W_FROM, todayIdx);
  const prev4w = inRange(PREV4W_FROM, LAST4W_FROM - 1);
  const metricLast4w = avgMetric(last4w);
  const metricPrev4w = avgMetric(prev4w);
  const volumeLast4w = sumVolume(last4w);
  const volumePrev4w = sumVolume(prev4w);

  // 原始紀錄：load／volume 算法跟 exercise-stats 一致（sets 正規化、沒負重改用基準值）
  const detailEntries: ExerciseDetailEntry[] = entries
    .map((e) => {
      const sets = e.sets && e.sets > 0 ? e.sets : 1;
      const load = effectiveLoad(e, exercise);
      const volume = load != null ? load * e.value * sets : (e.baselineValue ?? 0);
      return {
        time: new Date(e.date).getTime(),
        id: e.id,
        date: new Date(e.date).toISOString(),
        value: e.value,
        sets,
        load,
        volume,
      };
    })
    .sort((a, b) => b.time - a.time)
    .map(({ time: _time, ...rest }) => rest);

  return {
    stats,
    summary: {
      firstDate: first !== null ? dayIndexToKey(first) : null,
      lastDate: last !== null ? dayIndexToKey(last) : null,
      sessionCount: stats.sessionCount,
      daysSinceLast: last !== null ? Math.max(0, todayIdx - last) : null,
      avgIntervalDays,
      freqLast4w: round1(countDays(LAST4W_FROM, todayIdx) / 4),
      freqPrev4w: round1(countDays(PREV4W_FROM, LAST4W_FROM - 1) / 4),
      freqLast12w: round1(countDays(LAST12W_FROM, todayIdx) / 12),
    },
    weekly,
    weekday,
    intensity: {
      metricLast4w,
      metricPrev4w,
      metricChangePct: changePct(metricLast4w, metricPrev4w),
      volumeLast4w,
      volumePrev4w,
      volumeChangePct: changePct(volumeLast4w, volumePrev4w),
    },
    entries: detailEntries,
  };
}
