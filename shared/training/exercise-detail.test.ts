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

// 力量項目、1 下 1 組：e1rm 就等於 weightFactor，方便直接指定每週估算 1RM
function strengthEntry(day: string, e1rm: number): StatsEntryInput {
  return entry(`${day}T04:00:00Z`, 1, 1, e1rm);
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

test("非 e1rm 指標：e1rmTrend 為空、plateau 為 not-applicable", () => {
  const detail = computeExerciseDetail(cardio, [entry("2026-10-27T04:00:00Z", 20)], TODAY);
  assert.equal(detail.stats.metric, "value");
  assert.deepEqual(detail.e1rmTrend, []);
  assert.deepEqual(detail.plateau, {
    status: "not-applicable",
    stalledWeeks: 0,
    referenceBest: null,
    recentBest: null,
    lastImprovedWeek: null,
  });
});

test("某週沒練時 e1rmTrend 的 best 為 null，rollingBest 帶入前幾週最佳", () => {
  const detail = computeExerciseDetail(
    strength,
    [
      strengthEntry("2026-10-12", 100), // w-2
      strengthEntry("2026-10-26", 90), // w0；w-1 沒練
    ],
    TODAY,
  );
  assert.deepEqual(detail.e1rmTrend.map((w) => w.weekStart), ["2026-10-12", "2026-10-19", "2026-10-26"]);
  assert.deepEqual(detail.e1rmTrend.map((w) => w.best), [100, null, 90]);
  assert.deepEqual(detail.e1rmTrend.map((w) => w.rollingBest), [100, 100, 100]);
});

test("連續 4 個有練的週沒超過先前最佳 → plateau", () => {
  const detail = computeExerciseDetail(
    strength,
    [
      strengthEntry("2026-09-28", 100),
      strengthEntry("2026-10-05", 99),
      strengthEntry("2026-10-12", 98),
      strengthEntry("2026-10-19", 97),
      strengthEntry("2026-10-26", 96),
    ],
    TODAY,
  );
  assert.equal(detail.plateau.status, "plateau");
  assert.equal(detail.plateau.stalledWeeks, 4);
  assert.equal(detail.plateau.referenceBest, 100);
  assert.equal(detail.plateau.lastImprovedWeek, "2026-09-28");
  assert.equal(detail.plateau.recentBest, 99);
});

test("第 4 週剛好打平（等於）仍算沒進步", () => {
  const detail = computeExerciseDetail(
    strength,
    [
      strengthEntry("2026-09-28", 100),
      strengthEntry("2026-10-05", 100),
      strengthEntry("2026-10-12", 100),
      strengthEntry("2026-10-19", 100),
      strengthEntry("2026-10-26", 100),
    ],
    TODAY,
  );
  assert.equal(detail.plateau.stalledWeeks, 4);
  assert.equal(detail.plateau.status, "plateau");
  assert.equal(detail.plateau.lastImprovedWeek, "2026-09-28");
});

test("中途破紀錄後 stalledWeeks 從那週之後重算", () => {
  const detail = computeExerciseDetail(
    strength,
    [
      strengthEntry("2026-09-28", 100),
      strengthEntry("2026-10-05", 100),
      strengthEntry("2026-10-12", 110),
      strengthEntry("2026-10-19", 105),
      strengthEntry("2026-10-26", 104),
    ],
    TODAY,
  );
  assert.equal(detail.plateau.stalledWeeks, 2);
  assert.equal(detail.plateau.status, "progressing");
  assert.equal(detail.plateau.lastImprovedWeek, "2026-10-12");
  assert.equal(detail.plateau.referenceBest, 110);
  assert.equal(detail.plateau.recentBest, 105);
});

test("有練的週少於 5 週 → insufficient（停滯欄位仍照算）", () => {
  const detail = computeExerciseDetail(
    strength,
    [
      strengthEntry("2026-10-05", 100),
      strengthEntry("2026-10-12", 100),
      strengthEntry("2026-10-19", 100),
      strengthEntry("2026-10-26", 100),
    ],
    TODAY,
  );
  assert.equal(detail.plateau.status, "insufficient");
  assert.equal(detail.plateau.stalledWeeks, 3);
});

test("最近一次訓練超過 8 週前 → insufficient", () => {
  const detail = computeExerciseDetail(
    strength,
    [
      strengthEntry("2026-07-27", 100),
      strengthEntry("2026-08-03", 100),
      strengthEntry("2026-08-10", 100),
      strengthEntry("2026-08-17", 100),
      strengthEntry("2026-08-24", 100), // 距本週 63 天
    ],
    TODAY,
  );
  assert.equal(detail.plateau.status, "insufficient");
  assert.equal(detail.plateau.stalledWeeks, 4);
});

test("超過 12 週以前的舊紀錄不計入 prior", () => {
  const detail = computeExerciseDetail(
    strength,
    [
      strengthEntry("2026-06-08", 200), // 20 週前
      strengthEntry("2026-10-19", 100), // w-1：12 週內沒有其他紀錄 → 進步
      strengthEntry("2026-10-26", 105), // w0：超過 w-1 → 進步
    ],
    TODAY,
  );
  assert.equal(detail.plateau.stalledWeeks, 0);
  assert.equal(detail.plateau.lastImprovedWeek, "2026-10-26");
  assert.equal(detail.plateau.referenceBest, 105);
  // 滾動 12 週也不含 20 週前的高點
  assert.equal(detail.e1rmTrend[detail.e1rmTrend.length - 1].rollingBest, 105);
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
