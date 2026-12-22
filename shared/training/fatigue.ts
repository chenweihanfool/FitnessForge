// 5.0 疲勞指數：首頁底色、今天還能練多少、跑走要不要升級都看它。
//
// 50 = 最近的負荷跟平常一樣；數字越高代表最近練得比身體習慣的多。
// 跟舊的 ACWR（分析頁仍保留）的差別：
//   1. 負荷用正式組與有氧當量分鐘，不用舊基準值（開合跳灌水、跑走失真都會跟著進到疲勞）。
//   2. 用指數加權平均：越近的訓練影響越大，休息就逐日下降，不會第 8 天突然歸零。
//   3. 平常量設保底，久停後的小量訓練不會被判成過量。
// 這是訓練量的提醒，不是受傷預測。

import { dayIndexToKey, taipeiDayIndex } from "./time";

export const FATIGUE_RULES = {
  acuteDays: 7,
  chronicDays: 28,
  /** 一個正式組（含組間休息）約當幾分鐘中等強度 */
  minutesPerSet: 4,
  /** 平常量的保底：每週 60 分鐘 */
  minWeeklyLoad: 60,
  low: 40,
  high: 65,
  over: 75,
} as const;

export type FatigueZone = "insufficient" | "low" | "normal" | "high" | "over";

export interface FatiguePoint {
  date: string;
  /** 0～100；記錄不足 28 天為 null */
  index: number | null;
}

export interface FatigueResult {
  index: number | null;
  zone: FatigueZone;
  historyDays: number;
  /** 完全休息幾天會回到「偏累」以下；本來就在以下是 0 */
  restDays: number;
  /** 今天在進入「偏累」以前還能加的負荷（當量分鐘）；資料不足為 null */
  roomToday: number | null;
  series: FatiguePoint[];
}

export const fatigueLoad = (sets: number, cardioCredit: number) => sets * FATIGUE_RULES.minutesPerSet + cardioCredit;

export function fatigueZone(index: number | null): FatigueZone {
  if (index === null) return "insufficient";
  if (index < FATIGUE_RULES.low) return "low";
  if (index < FATIGUE_RULES.high) return "normal";
  return index < FATIGUE_RULES.over ? "high" : "over";
}

const LA = 2 / (FATIGUE_RULES.acuteDays + 1);
const LC = 2 / (FATIGUE_RULES.chronicDays + 1);
const FLOOR = FATIGUE_RULES.minWeeklyLoad / 7;

interface State {
  acute: number;
  chronic: number;
  /** 起步不足的修正（還沒累積滿的權重） */
  wa: number;
  wc: number;
}
const step = (s: State, load: number): State => ({
  acute: s.acute + LA * (load - s.acute),
  chronic: s.chronic + LC * (load - s.chronic),
  wa: s.wa + LA * (1 - s.wa),
  wc: s.wc + LC * (1 - s.wc),
});
const indexOf = (s: State) => Math.min(100, (s.acute / s.wa / Math.max(FLOOR, s.chronic / s.wc)) * 50);

/** @param daily key = 台北日索引，value = 當天負荷 */
export function computeFatigue(daily: Map<number, number>, today: Date = new Date(), seriesDays = 84): FatigueResult {
  const end = taipeiDayIndex(today);
  const days = Array.from(daily).filter(([d, load]) => d <= end && load > 0).map(([d]) => d);
  if (days.length === 0) return { index: null, zone: "insufficient", historyDays: 0, restDays: 0, roomToday: null, series: [] };

  const first = Math.min(...days);
  let state: State = { acute: 0, chronic: 0, wa: 0, wc: 0 };
  let before = state;
  const series: FatiguePoint[] = [];
  for (let d = first; d <= end; d++) {
    before = state;
    state = step(state, daily.get(d) ?? 0);
    if (d > end - seriesDays) {
      series.push({ date: dayIndexToKey(d), index: d - first + 1 < FATIGUE_RULES.chronicDays ? null : Math.round(indexOf(state)) });
    }
  }
  const historyDays = end - first + 1;
  const index = series[series.length - 1].index;
  if (index === null) return { index, zone: "insufficient", historyDays, restDays: 0, roomToday: null, series };

  let restDays = 0;
  for (let s = state; Math.round(indexOf(s)) >= FATIGUE_RULES.high && restDays < 30; restDays++) s = step(s, 0);

  const done = daily.get(end) ?? 0;
  let roomToday = 0;
  while (roomToday < 300 && Math.round(indexOf(step(before, done + roomToday + 5))) < FATIGUE_RULES.high) roomToday += 5;
  return { index, zone: fatigueZone(index), historyDays, restDays, roomToday, series };
}
