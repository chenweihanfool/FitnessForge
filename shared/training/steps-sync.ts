// 步數自動同步要寫進哪一週（以台北週一～週日為一週）。純邏輯，供 /api/public/steps-auto-sync 使用。
const DAY = 86_400_000;
const TAIPEI_OFFSET = 8 * 60 * 60 * 1000;
/** 最多往回補幾週：只為了補算剛結束的週，不開放任意改歷史 */
export const MAX_PAST_WEEKS = 8;

export interface StepsWeek {
  /** 台北週一日期 YYYY-MM-DD */
  weekStart: string;
  start: Date;
  end: Date;
  isPast: boolean;
  /** 新增記錄時用的日期：本週＝現在；過去的週＝該週日中午（台北），才會落在那一週 */
  entryDate: Date;
}

/** weekStart 省略＝本週；不合法時回 { error } */
export function resolveStepsWeek(weekStart: unknown, now: Date): StepsWeek | { error: string } {
  const today = Math.floor((now.getTime() + TAIPEI_OFFSET) / DAY) * DAY;
  const thisMonday = today - ((new Date(today).getUTCDay() + 6) % 7) * DAY;

  let monday = thisMonday;
  if (weekStart !== undefined && weekStart !== null) {
    if (typeof weekStart !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(weekStart)) return { error: "weekStart 必須是 YYYY-MM-DD" };
    monday = Date.parse(`${weekStart}T00:00:00Z`);
    if (!Number.isFinite(monday) || new Date(monday).toISOString().slice(0, 10) !== weekStart) return { error: "weekStart 不是有效日期" };
    if (new Date(monday).getUTCDay() !== 1) return { error: "weekStart 必須是週一" };
    if (monday > thisMonday) return { error: "weekStart 不能是未來的週" };
    if (monday < thisMonday - MAX_PAST_WEEKS * 7 * DAY) return { error: `weekStart 最多往回 ${MAX_PAST_WEEKS} 週` };
  }

  const isPast = monday < thisMonday;
  const start = new Date(monday - TAIPEI_OFFSET);
  return {
    weekStart: new Date(monday).toISOString().slice(0, 10),
    start,
    end: new Date(start.getTime() + 7 * DAY - 1),
    isPast,
    entryDate: isPast ? new Date(start.getTime() + 6.5 * DAY) : now,
  };
}
