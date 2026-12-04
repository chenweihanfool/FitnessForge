import assert from "node:assert/strict";
import { test } from "node:test";
import type { Exercise, WorkoutEntryWithExercise } from "../schema";
import { buildPeriodReport, parsePeriodKey, summarizePeriodReport } from "./period-report";
import { buildWeeklyReport } from "./weekly-report";

const NOW = new Date("2026-11-14T04:00:00Z"); // 週六，台北 12:00；本週週一 11-09
const WEIGHTS = { strength: 50, cardio: 30, activity: 20 };

function exercise(id: string, over: Partial<Exercise>): Exercise {
  return {
    id, name: id, unit: "次", weightFactor: 10, category: "力量", splitCategory: null, splitRatio: 0,
    muscleChest: 0, muscleBack: 0, muscleLegs: 0, muscleShoulders: 0, muscleArms: 0, muscleCore: 0,
    muscleGlutes: 0, muscleFullBody: 0, movementCoefficient: 1, intensityFactor: 1, ...over,
  };
}

let seq = 0;
function entry(ex: Exercise, iso: string, over: Partial<WorkoutEntryWithExercise> = {}): WorkoutEntryWithExercise {
  return {
    id: `e${seq++}`, exerciseId: ex.id, value: 10, sets: 3, weightFactor: ex.weightFactor, setDetails: null,
    loadKg: null, baselineValue: 30, date: new Date(iso), notes: null, source: "manual", sourceDays: null,
    exercise: ex, ...over,
  };
}

const bench = exercise("臥推", { muscleChest: 80, muscleFullBody: 20 });
const squat = exercise("深蹲", { muscleLegs: 80 });
const run = exercise("跑步", { unit: "分鐘", category: "有氧" });
const exercises = [bench, squat, run];

const base = { exercises, weights: WEIGHTS, now: NOW };

test("parsePeriodKey：合法與不合法", () => {
  assert.deepEqual(parsePeriodKey("month", "2026-11"), { year: 2026, n: 11 });
  assert.deepEqual(parsePeriodKey("quarter", "2026-Q4"), { year: 2026, n: 4 });
  assert.equal(parsePeriodKey("month", "2026-13"), null);
  assert.equal(parsePeriodKey("month", "2026-00"), null);
  assert.equal(parsePeriodKey("month", "2026-Q1"), null);
  assert.equal(parsePeriodKey("quarter", "2026-Q5"), null);
  assert.equal(parsePeriodKey("quarter", "2026-11"), null);
  assert.equal(parsePeriodKey("month", "abc"), null);
});

test("週四歸屬：2026-06-29 那週屬 7 月、2026-03-30 那週屬 Q2", () => {
  const july = buildPeriodReport({ entries: [], ...base, type: "month", key: "2026-07" });
  assert.equal(july.weeks[0].weekStart, "2026-06-29");
  const june = buildPeriodReport({ entries: [], ...base, type: "month", key: "2026-06" });
  assert.ok(!june.weeks.some((w) => w.weekStart === "2026-06-29"));
  assert.equal(june.end, "2026-06-28");
  const q2 = buildPeriodReport({ entries: [], ...base, type: "quarter", key: "2026-Q2" });
  assert.equal(q2.weeks[0].weekStart, "2026-03-30");
  const q1 = buildPeriodReport({ entries: [], ...base, type: "quarter", key: "2026-Q1" });
  assert.ok(!q1.weeks.some((w) => w.weekStart === "2026-03-30"));
});

test("月份週數 4 或 5、季 13 或 14，且相鄰期間不重複不遺漏", () => {
  const seen = new Set<string>();
  let prevEnd: string | null = null;
  for (let m = 1; m <= 12; m++) {
    const r = buildPeriodReport({ entries: [], ...base, type: "month", key: `2026-${String(m).padStart(2, "0")}` });
    assert.ok(r.weeks.length === 4 || r.weeks.length === 5, `2026-${m} 週數 ${r.weeks.length}`);
    for (const w of r.weeks) {
      assert.ok(!seen.has(w.weekStart));
      seen.add(w.weekStart);
    }
    if (prevEnd) {
      const gap = (Date.parse(`${r.start}T00:00:00Z`) - Date.parse(`${prevEnd}T00:00:00Z`)) / 86400000;
      assert.equal(gap, 1);
    }
    prevEnd = r.end;
  }
  for (let q = 1; q <= 4; q++) {
    const r = buildPeriodReport({ entries: [], ...base, type: "quarter", key: `2026-Q${q}` });
    assert.ok(r.weeks.length === 13 || r.weeks.length === 14, `Q${q} 週數 ${r.weeks.length}`);
  }
});

test("weeks 的 total 等於直接呼叫 buildWeeklyReport 的 score.total", () => {
  const entries = [
    entry(bench, "2026-10-06T04:00:00Z", { baselineValue: 100 }),
    entry(run, "2026-10-14T04:00:00Z", { baselineValue: 200, value: 30 }),
    entry(squat, "2026-10-22T04:00:00Z", { baselineValue: 80 }),
  ];
  const r = buildPeriodReport({ entries, ...base, type: "month", key: "2026-10" });
  assert.equal(r.hasData, true);
  for (const w of r.weeks) {
    const direct = buildWeeklyReport({ entries, ...base, weekStart: w.weekStart });
    assert.equal(w.total, direct.score.total);
    assert.equal(w.trainingDays, direct.trainingDays);
    assert.equal(w.stars, direct.milestones.achievedCount);
  }
  assert.equal(r.totals.scoreSum, r.weeks.reduce((s, w) => s + w.total, 0));
  assert.equal(r.totals.trainingDays, 3);
  assert.equal(r.bestWeek?.weekStart, "2026-10-12");
});

test("prev 比較與 changePct", () => {
  const entries = [
    entry(bench, "2026-09-15T04:00:00Z", { baselineValue: 100 }), // 9 月
    entry(bench, "2026-10-13T04:00:00Z", { baselineValue: 200 }), // 10 月
  ];
  const r = buildPeriodReport({ entries, ...base, type: "month", key: "2026-10" });
  assert.equal(r.prevKey, "2026-09");
  assert.ok(r.prev);
  assert.equal(r.prev!.key, "2026-09");
  const sep = buildPeriodReport({ entries, ...base, type: "month", key: "2026-09" });
  const expected = Math.round((r.totals.avgWeeklyScore / sep.totals.avgWeeklyScore - 1) * 100);
  assert.equal(r.prev!.changePct.avgWeeklyScore, expected);
  assert.equal(r.prev!.changePct.trainingDays, Math.round((r.totals.trainingDays / sep.totals.trainingDays - 1) * 100));
  // 最早資料之前沒有上一期
  assert.equal(sep.prevKey, null);
  assert.equal(sep.prev, null);
});

test("沒給 key 預設為最近已結束的期間，nextKey 在未來時為 null", () => {
  const entries = [entry(bench, "2026-10-13T04:00:00Z")];
  const month = buildPeriodReport({ entries, ...base, type: "month" });
  // 11 月最後一週（11-23~11-29）還沒結束 → 預設 10 月
  assert.equal(month.key, "2026-10");
  assert.equal(month.isCurrent, false);
  assert.equal(month.nextKey, "2026-11");
  const nov = buildPeriodReport({ entries, ...base, type: "month", key: "2026-11" });
  assert.equal(nov.isCurrent, true);
  assert.equal(nov.nextKey, null);
  const quarter = buildPeriodReport({ entries, ...base, type: "quarter" });
  assert.equal(quarter.key, "2026-Q3");
});

test("records 同項目只留最大值", () => {
  const entries = [
    entry(bench, "2026-09-01T04:00:00Z", { value: 5, sets: 1 }),
    entry(bench, "2026-10-06T04:00:00Z", { value: 8, sets: 1 }),
    entry(bench, "2026-10-20T04:00:00Z", { value: 12, sets: 1 }),
  ];
  const r = buildPeriodReport({ entries, ...base, type: "month", key: "2026-10" });
  const benchRecords = r.records.filter((x) => x.exerciseId === "臥推");
  const direct = [
    ...buildWeeklyReport({ entries, ...base, weekStart: "2026-10-05" }).records,
    ...buildWeeklyReport({ entries, ...base, weekStart: "2026-10-19" }).records,
  ].filter((x) => x.exerciseId === "臥推");
  assert.ok(direct.length >= 2, "前提：兩週各有破紀錄");
  assert.equal(benchRecords.length, 1);
  assert.equal(benchRecords[0].value, Math.max(...direct.map((x) => x.value)));
});

test("未來週 isFuture、數值為 0；進行中的期間標 isCurrent", () => {
  const entries = [entry(bench, "2026-11-10T04:00:00Z", { baselineValue: 100 })];
  const r = buildPeriodReport({ entries, ...base, type: "month", key: "2026-11" });
  const future = r.weeks.filter((w) => w.isFuture);
  assert.deepEqual(future.map((w) => w.weekStart), ["2026-11-16", "2026-11-23"]);
  for (const w of future) {
    assert.equal(w.total, 0);
    assert.equal(w.trainingDays, 0);
  }
  assert.equal(r.weeks.filter((w) => !w.isFuture).length, 2);
  assert.equal(r.isCurrent, true);
});

test("topExercises 依 baseline 排序並重算 share，summarize 取整", () => {
  const entries = [
    entry(bench, "2026-10-06T04:00:00Z", { baselineValue: 300 }),
    entry(squat, "2026-10-07T04:00:00Z", { baselineValue: 100 }),
  ];
  const r = buildPeriodReport({ entries, ...base, type: "month", key: "2026-10" });
  assert.equal(r.topExercises[0].exerciseId, "臥推");
  assert.equal(r.topExercises[0].share, 0.75);
  const s = summarizePeriodReport(r);
  assert.equal(s.key, "2026-10");
  assert.equal(s.label, "2026 年 10 月");
  assert.equal(s.avgWeeklyScore, Math.round(r.totals.avgWeeklyScore));
});
