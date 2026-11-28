import assert from "node:assert/strict";
import { test } from "node:test";
import {
  computeStepThresholds,
  evaluateRollingStepsBonus,
  evaluateStepsBonus,
  stepsBonusPoints,
  weeklyDailySteps,
} from "./steps-bonus";
import { taipeiDayIndex } from "./time";

const T = { floor: 6000, target: 8000, full: 10000, mode: "personal" as const, sampleWeeks: 12 };

test("樣本不足 4 週用預設門檻", () => {
  const t = computeStepThresholds([9000, 9000, 9000]);
  assert.deepEqual(t, { floor: 5000, target: 7500, full: 10000, mode: "default", sampleWeeks: 3 });
});

test("百分位：8 週已知值", () => {
  // 排序後 [4000..11000] 每 1000；P25 pos=1.75→5750；P50 pos=3.5→7500；P80 pos=5.6→9600
  const t = computeStepThresholds([4000, 11000, 5000, 10000, 6000, 9000, 7000, 8000]);
  assert.equal(t.mode, "personal");
  assert.equal(t.sampleWeeks, 8);
  assert.equal(t.floor, 5800);
  assert.equal(t.target, 7500);
  assert.equal(t.full, 9600);
});

test("target 夾在 4000～15000", () => {
  const low = computeStepThresholds([1000, 1000, 1000, 1000]);
  assert.equal(low.target, 4000);
  const high = computeStepThresholds([20000, 20000, 20000, 20000]);
  assert.equal(high.target, 15000);
});

test("floor／full 與 target 的間距修正", () => {
  const t = computeStepThresholds([8000, 8000, 8000, 8000, 8000]);
  assert.equal(t.floor, 6400); // 8000*0.8
  assert.equal(t.target, 8000);
  assert.equal(t.full, 9600); // 8000*1.2
});

test("points 邊界與中點", () => {
  assert.equal(stepsBonusPoints(null, T), 0);
  assert.equal(stepsBonusPoints(6000, T), 0);
  assert.equal(stepsBonusPoints(3000, T), 0);
  assert.equal(stepsBonusPoints(8000, T), 5);
  assert.equal(stepsBonusPoints(10000, T), 10);
  assert.equal(stepsBonusPoints(15000, T), 10);
  const lowMid = stepsBonusPoints(7000, T);
  assert.ok(lowMid >= 2 && lowMid <= 3, String(lowMid));
  const highMid = stepsBonusPoints(9000, T);
  assert.ok(highMid >= 7 && highMid <= 8, String(highMid));
});

// 2026-10-26 為週一（台北）
const MON = taipeiDayIndex("2026-10-26T04:00:00Z");
const iso = (weekOffset: number, dayOffset = 0, hour = 4) =>
  new Date((MON + weekOffset * 7 + dayOffset) * 86400000 + (hour - 8) * 3600000 + 8 * 3600000 - 8 * 3600000);

function stepEntry(over: { value: number; date: Date; source?: string }) {
  return { exerciseId: "steps", source: "manual", ...over } as any;
}

test("手動優先於 auto；同週取最新手動；value≤0 略過", () => {
  const entries = [
    stepEntry({ value: 70000, date: iso(0, 1), source: "auto" }),
    stepEntry({ value: 35000, date: iso(0, 2), source: "manual" }),
    stepEntry({ value: 56000, date: iso(0, 3), source: "manual" }),
    stepEntry({ value: 0, date: iso(-1, 1), source: "manual" }),
    { exerciseId: "other", value: 99999, date: iso(0, 1), source: "manual" } as any,
  ];
  const m = weeklyDailySteps(entries, "steps");
  assert.equal(m.size, 1);
  assert.equal(m.get(MON), 8000);
});

test("只有 auto 時採用 auto", () => {
  const m = weeklyDailySteps([stepEntry({ value: 49000, date: iso(-2, 0), source: "auto" })], "steps");
  assert.equal(m.get(MON - 14), 7000);
});

test("被評估週本身不進門檻樣本", () => {
  const series = new Map<number, number>();
  for (let i = 1; i <= 5; i++) series.set(MON - i * 7, 8000);
  series.set(MON, 20000);
  const r = evaluateStepsBonus(series, MON);
  assert.equal(r.thresholds.sampleWeeks, 5);
  assert.equal(r.thresholds.target, 8000);
  assert.equal(r.dailyAvg, 20000);
  assert.equal(r.points, 10);
});

test("只取之前最近 12 週", () => {
  const series = new Map<number, number>();
  for (let i = 1; i <= 15; i++) series.set(MON - i * 7, 8000);
  assert.equal(evaluateStepsBonus(series, MON).thresholds.sampleWeeks, 12);
});

test("跟自己平常持平不再拿滿分", () => {
  const series = new Map<number, number>();
  for (let i = 0; i <= 12; i++) series.set(MON - i * 7, 8000);
  const r = evaluateStepsBonus(series, MON);
  assert.equal(r.points, 5);
});

test("本週沒有步數時，無步數紀錄為 0 分", () => {
  const r = evaluateStepsBonus(new Map(), MON);
  assert.equal(r.points, 0);
  assert.equal(r.dailyAvg, null);
  assert.equal(r.thresholds.mode, "default");
});

test("滾動窗口：本週沒紀錄改用上週", () => {
  const series = new Map<number, number>();
  for (let i = 1; i <= 8; i++) series.set(MON - i * 7, 8000);
  series.set(MON - 7, 12000);
  const r = evaluateRollingStepsBonus(series, MON);
  assert.equal(r.dailyAvg, 12000);
  assert.equal(r.thresholds.sampleWeeks, 7);
  assert.equal(r.points, 10);
});
