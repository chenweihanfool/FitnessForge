import assert from "node:assert/strict";
import { test } from "node:test";
import type { Exercise, WorkoutEntryWithExercise } from "../schema";
import { STEPS_EXERCISE, buildWeekBoard, draftEntry, fatigueWith, fatigueWithout, pastWeeks, rankAmong, thisWeekTotal, withDrafts } from "./week-board";

const W = { strength: 50, cardio: 30, activity: 20 };
const TODAY = new Date("2026-12-22T04:00:00Z"); // 週二
const ex = (o: Record<string, unknown>) => ({ id: o.name, unit: "次", category: "力量", splitCategory: null, splitRatio: 0, weightFactor: 40, movementCoefficient: 1, intensityFactor: 1, ...o }) as unknown as Exercise;
const SQUAT = ex({ name: "深蹲" });
const RUN = ex({ name: "跑步", unit: "分鐘", category: "有氧" });
const STEPS = ex({ name: STEPS_EXERCISE, unit: "步", category: "活动量" });
let n = 0;
const make = (e: Exercise, date: string, value: number, sets?: number): WorkoutEntryWithExercise =>
  draftEntry(e, { exerciseId: e.id, value, sets, date: `${date}T04:00:00Z` } as never, `e${n++}`);
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≠ ${b}`);

const history = () => {
  const out: WorkoutEntryWithExercise[] = [];
  for (let w = 1; w <= 6; w++) {
    const day = (d: number) => new Date(Date.UTC(2026, 11, 21 - w * 7 + d)).toISOString().slice(0, 10);
    out.push(make(SQUAT, day(0), 8, 2 * w), make(RUN, day(2), 30, 3), make(STEPS, day(6), 5000 * 7));
  }
  return [...out, make(SQUAT, "2026-12-21", 8, 4)];
};

test("沒有任何記錄也有這一週，名次是第 1", () => {
  const b = buildWeekBoard([], W, "new", TODAY);
  assert.equal(b.weeks.length, 1);
  assert.equal(b.weeks[0].weekStart, "2026-12-21");
  assert.equal(b.weeks[0].rank, 1);
});

test("每天的量落在正確的星期；名次跟總分一致", () => {
  const b = buildWeekBoard(history(), W, "new", TODAY);
  assert.equal(b.weeks.length, 7);
  const last = b.weeks[6];
  assert.equal(last.days[0].sets, 4);
  assert.equal(last.rank, rankAmong(last.total, pastWeeks(b)));
  near(thisWeekTotal(b), last.total);
});

test("試算的分數等於真的存進去之後的分數（新舊公式都一樣）", () => {
  for (const f of ["new", "old"] as const) {
    const before = history();
    const more = [make(RUN, "2026-12-22", 30, 3.5), make(SQUAT, "2026-12-22", 8, 3)];
    const b = buildWeekBoard(before, W, f, TODAY);
    const real = buildWeekBoard([...before, ...more], W, f, TODAY);
    near(thisWeekTotal(b, { entries: more }), real.weeks[6].total);
    const merged = withDrafts(b, more);
    near(merged.weeks[6].total, real.weeks[6].total);
    assert.equal(merged.weeks[6].rank, real.weeks[6].rank);
    assert.equal(merged.fatigue.index, real.fatigue.index);
    assert.equal(fatigueWith(b, more).index, real.fatigue.index);
    assert.equal(fatigueWithout(real, more).index, b.fatigue.index);
  }
});

test("已經存進去的那筆不會重複算；排除後回到開始前", () => {
  const e = make(SQUAT, "2026-12-22", 8, 3);
  const b = buildWeekBoard([...history(), e], W, "new", TODAY);
  near(thisWeekTotal(b, { entries: [e] }), b.weeks[6].total);
  assert.equal(withDrafts(b, [e]), b);
  assert.ok(thisWeekTotal(b, { exclude: new Set([e.id]) }) < b.weeks[6].total);
});

test("多走幾步：加在每週步數那筆上", () => {
  const list = [...history(), make(STEPS, "2026-12-22", 4000 * 7)];
  const b = buildWeekBoard(list, W, "new", TODAY);
  assert.ok(thisWeekTotal(b, { steps: 3000 }) > thisWeekTotal(b));
  const none = buildWeekBoard(history(), W, "new", TODAY);
  near(thisWeekTotal(none, { steps: 3000 }), thisWeekTotal(none)); // 還沒有步數就不憑空給分
});

test("上週的草稿不併進這週", () => {
  const b = buildWeekBoard(history(), W, "new", TODAY);
  assert.equal(withDrafts(b, [make(SQUAT, "2026-12-20", 8, 3)]), b);
});
