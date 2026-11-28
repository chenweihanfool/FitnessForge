import assert from "node:assert/strict";
import { test } from "node:test";
import type { StatsEntryInput, StatsExerciseInput } from "./exercise-stats";
import { computeExerciseDetail } from "./exercise-detail";

// 2026-11-01 是週日；這週從週一 2026-10-26 開始
const TODAY = new Date("2026-11-01T04:00:00Z");

const strength: StatsExerciseInput = { id: "bench", unit: "次", category: "力量", weightFactor: 10 };
const cardio: StatsExerciseInput = { id: "run", unit: "分鐘", category: "有氧", weightFactor: 1 };

let seq = 0;
function entry(iso: string, value = 10, sets = 3, weightFactor = 10): StatsEntryInput {
  return { id: `e${seq++}`, date: new Date(iso), value, sets, weightFactor, baselineValue: 300 };
}

test("weekly 從第一個訓練日那週到本週，沒練的週也補 0", () => {
  const detail = computeExerciseDetail(
    strength,
    [entry("2026-10-05T04:00:00Z"), entry("2026-10-20T04:00:00Z")],
    TODAY,
  );
  assert.deepEqual(detail.weekly.map((w) => w.weekStart), ["2026-10-05", "2026-10-12", "2026-10-19", "2026-10-26"]);
  assert.deepEqual(detail.weekly.map((w) => w.days), [1, 0, 1, 0]);
  assert.equal(detail.weekly[1].bestMetric, null);
  assert.equal(detail.weekly[1].volume, 0);
});

test("freqLast4w／freqPrev4w／freqLast12w 是每週平均訓練日數", () => {
  const last4w = ["2026-10-06", "2026-10-09", "2026-10-13", "2026-10-16", "2026-10-20", "2026-10-23", "2026-10-27", "2026-10-30"];
  const prev4w = ["2026-09-08", "2026-09-15"];
  const detail = computeExerciseDetail(
    strength,
    [...last4w, ...prev4w].map((d) => entry(`${d}T04:00:00Z`)),
    TODAY,
  );
  assert.equal(detail.summary.freqLast4w, 2); // 8 天 / 4 週
  assert.equal(detail.summary.freqPrev4w, 0.5); // 2 天 / 4 週
  assert.equal(detail.summary.freqLast12w, 0.8); // 10 天 / 12 週，四捨五入 1 位
  assert.equal(detail.summary.sessionCount, 10);
});

test("avgIntervalDays 是相鄰訓練日間隔平均，少於 2 天為 null", () => {
  const detail = computeExerciseDetail(
    strength,
    ["2026-10-06", "2026-10-09", "2026-10-13"].map((d) => entry(`${d}T04:00:00Z`)),
    TODAY,
  );
  assert.equal(detail.summary.avgIntervalDays, 3.5); // (3 + 4) / 2
  assert.equal(detail.summary.firstDate, "2026-10-06");
  assert.equal(detail.summary.lastDate, "2026-10-13");
  assert.equal(computeExerciseDetail(strength, [entry("2026-10-06T04:00:00Z")], TODAY).summary.avgIntervalDays, null);
});

test("weekday 以台北時間分星期，UTC 晚上 4 點後算隔天", () => {
  const detail = computeExerciseDetail(
    cardio,
    [
      entry("2026-10-26T15:59:00Z"), // 台北 10/26（週一）23:59
      entry("2026-10-26T16:00:00Z"), // 台北 10/27（週二）00:00
      entry("2026-10-31T16:00:00Z"), // 台北 11/01（週日）00:00
    ],
    TODAY,
  );
  // index 0＝週一 … 6＝週日
  assert.deepEqual(detail.weekday, [1, 1, 0, 0, 0, 0, 1]);
});

test("intensity changePct 前期為 0 或沒資料時是 null", () => {
  const detail = computeExerciseDetail(cardio, [entry("2026-10-30T04:00:00Z", 20)], TODAY);
  assert.equal(detail.intensity.metricLast4w, 20); // 有氧無負重 → metric 是單次數值
  assert.equal(detail.intensity.metricPrev4w, null);
  assert.equal(detail.intensity.metricChangePct, null);
  assert.equal(detail.intensity.volumePrev4w, 0);
  assert.equal(detail.intensity.volumeChangePct, null);
});

test("intensity 有前後期資料時算變化百分比", () => {
  const detail = computeExerciseDetail(
    cardio,
    [entry("2026-10-01T04:00:00Z", 10), entry("2026-10-30T04:00:00Z", 20)],
    TODAY,
  );
  assert.equal(detail.intensity.metricPrev4w, 10);
  assert.equal(detail.intensity.metricLast4w, 20);
  assert.equal(detail.intensity.metricChangePct, 100);
  assert.equal(detail.intensity.volumeChangePct, 0); // 兩期容量都是 300
});

test("entries 由新到舊", () => {
  const older = entry("2026-10-01T04:00:00Z", 10);
  const newer = entry("2026-10-10T04:00:00Z", 20);
  const detail = computeExerciseDetail(cardio, [older, newer], TODAY);
  assert.deepEqual(detail.entries.map((e) => e.id), [newer.id, older.id]);
});

test("沒有任何紀錄時不丟錯，回傳空結構", () => {
  const detail = computeExerciseDetail(strength, [], TODAY);
  assert.equal(detail.summary.sessionCount, 0);
  assert.equal(detail.summary.firstDate, null);
  assert.equal(detail.summary.lastDate, null);
  assert.equal(detail.summary.daysSinceLast, null);
  assert.equal(detail.summary.avgIntervalDays, null);
  assert.deepEqual(detail.weekly, []);
  assert.deepEqual(detail.weekday, [0, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual(detail.entries, []);
});
