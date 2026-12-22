import type { BoardWeek } from "@shared/training/week-board";
import type { FatigueZone } from "@shared/training/fatigue";

export const ZONE_TEXT: Record<FatigueZone, string> = { insufficient: "資料還不夠", low: "恢復充足", normal: "正常", high: "偏累", over: "過量" };
export const WEEKDAYS = "一二三四五六日";

/** 2026-12-21 → 12/21；不是今年就帶年份 */
export function shortDate(key: string, thisYear = new Date().getFullYear()): string {
  const [y, m, d] = key.split("-").map(Number);
  return `${y === thisYear ? "" : `${y}/`}${m}/${d}`;
}
export const weekName = (w: BoardWeek) => `${shortDate(w.weekStart)} 那週`;
/** 分數：小的留一位小數，舊公式的大數字取整數 */
export const score = (n: number) => (Math.abs(n) >= 1000 ? Math.round(n).toLocaleString("en-US") : (Math.round(n * 10) / 10).toString());
export const signed = (n: number) => `${n >= 0.05 ? "+" : ""}${score(n)}`;
export const int = (n: number) => Math.round(n).toLocaleString("en-US");
/** 組數：有半組就留一位小數 */
export const setsText = (n: number) => (Math.round(n * 10) / 10).toString();
