import type { ScoreWeights } from "@shared/training/week-score";

const KEYS = ["strength", "cardio", "activity"] as const;
export const WEIGHT_STEP = 5;

/** 拉動其中一項，另外兩項照原本比例讓出來，合計永遠是 100，每項都是 5 的倍數 */
export function rebalance(w: ScoreWeights, key: keyof ScoreWeights, value: number): ScoreWeights {
  const v = Math.min(100, Math.max(0, Math.round(value / WEIGHT_STEP) * WEIGHT_STEP));
  const [a, b] = KEYS.filter((k) => k !== key);
  const rest = 100 - v;
  const sum = w[a] + w[b];
  const first = Math.round((sum > 0 ? (rest * w[a]) / sum : rest / 2) / WEIGHT_STEP) * WEIGHT_STEP;
  return { ...w, [key]: v, [a]: first, [b]: rest - first };
}
