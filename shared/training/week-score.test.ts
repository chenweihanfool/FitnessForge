import assert from "node:assert/strict";
import { test } from "node:test";
import type { WorkoutEntryWithExercise } from "../schema";
import { buildScoreComparison, cardioCredit, newScore, scoreCurve, strengthSets } from "./week-score";

const W = { strength: 50, cardio: 30, activity: 20 };
let n = 0;
const entry = (ex: Record<string, unknown>, o: Record<string, unknown> = {}) =>
  ({
    id: `e${n++}`, exerciseId: ex.name, value: 8, sets: 3, weightFactor: null, setDetails: null, loadKg: null, baselineValue: 100,
    date: new Date("2026-12-15T04:00:00Z"), notes: null, source: "manual", sourceDays: null, ...o,
    exercise: { id: ex.name, unit: "次", category: "力量", splitCategory: null, splitRatio: 0, weightFactor: 40, movementCoefficient: 1, intensityFactor: 1, ...ex },
  }) as unknown as WorkoutEntryWithExercise;
const near = (a: number, b: number, eps = 0.01) => assert.ok(Math.abs(a - b) < eps, `${a} ≠ ${b}`);
const RUN = { name: "跑步", unit: "分鐘", category: "有氧" };
const STEPS = { name: "每周平均步数", unit: "步", category: "活动量" };

test("曲線：0 為 0、達標為 1、超過遞減有上限、負值不倒扣", () => {
  assert.equal(scoreCurve(0), 0);
  assert.equal(scoreCurve(-3), 0);
  near(scoreCurve(1), 1);
  assert.ok(scoreCurve(2) - scoreCurve(1) < scoreCurve(1) - scoreCurve(0));
  assert.ok(scoreCurve(100) < 1.59);
});
test("三類都剛好達標是 100 分；沒有步數只是少活動量", () => {
  near(newScore(16, 150, 5000, W).total, 100);
  near(newScore(16, 150, null, W).total, 80);
  assert.equal(newScore(0, 0, 900, W).total, 0);
});
test("正式組：複合 1 組、單關節與計時半組、核心類別也算、其他類別不算", () => {
  assert.equal(strengthSets(entry({ name: "深蹲" }))?.sets, 3);
  assert.equal(strengthSets(entry({ name: "二頭彎舉", movementCoefficient: 0.8 }))?.sets, 1.5);
  assert.equal(strengthSets(entry({ name: "棒式", unit: "秒" }, { value: 60 }))?.sets, 1.5);
  assert.equal(strengthSets(entry({ name: "死蟲", category: "核心" }))?.sets, 3);
  assert.equal(strengthSets(entry({ name: "伸展", category: "柔韧性" })), null);
});
test("熱身組：動作強度加外加負重低於最重一組七成就不算", () => {
  const d = (rows: number[]) => JSON.stringify(rows.map((weight) => ({ weight, reps: 8 })));
  assert.equal(strengthSets(entry({ name: "臥推", weightFactor: 0 }, { setDetails: d([20, 40, 60, 60]) }))?.sets, 2);
  assert.equal(strengthSets(entry({ name: "深蹲", weightFactor: 60 }, { setDetails: d([0, 10, 20]) }))?.sets, 3);
  assert.equal(strengthSets(entry({ name: "壞資料" }, { setDetails: "{oops" }))?.sets, 3);
});
test("舊格式明細存的是合計強度，不能再加一次動作強度", () => {
  const setDetails = JSON.stringify([{ weight: 65, reps: 8 }, { weight: 100, reps: 8 }]);
  assert.equal(strengthSets(entry({ name: "深蹲", weightFactor: 60 }, { weightFactor: 82.5, setDetails }))?.sets, 1);
  const added = JSON.stringify([{ weight: 5, reps: 8 }, { weight: 40, reps: 8 }]); // 65 / 100
  assert.equal(strengthSets(entry({ name: "深蹲", weightFactor: 60 }, { weightFactor: 82.5, setDetails: added }))?.sets, 1);
});
test("日期填到未來週的記錄不列入", () => {
  const now = new Date("2026-12-23T04:00:00Z");
  const r = buildScoreComparison([entry({ name: "深蹲" }, { date: now }), entry({ name: "深蹲" }, { date: new Date("2027-01-20T04:00:00Z") })], W, now);
  assert.deepEqual(r.weeks.map((w) => w.weekStart), ["2026-12-21"]);
});
test("沒填組數：總次數很大就推估並標示，一般一組照算一組", () => {
  assert.deepEqual(strengthSets(entry({ name: "伏地挺身" }, { value: 85, sets: null })), { sets: 8.5, estimated: true });
  assert.deepEqual(strengthSets(entry({ name: "伏地挺身" }, { value: 12, sets: null })), { sets: 1, estimated: false });
});
test("跑走：用距離和時間推跑的比例", () => {
  const c = cardioCredit(entry(RUN, { value: 30, sets: 3.375 }))!; // 6.75 km/h
  near(c.runShare!, 0.5);
  near(c.credit, 45);
  near(cardioCredit(entry(RUN, { value: 30, sets: 2.5 }))!.credit, 30);
  near(cardioCredit(entry(RUN, { value: 30, sets: 5 }))!.credit, 60);
});
test("跑步沒填公里當快走並標示推估；舊的 KM 單位也算得出時間", () => {
  const c = cardioCredit(entry(RUN, { value: 30, sets: null }))!;
  assert.deepEqual([c.credit, c.km, c.estimated], [30, 2.5, true]);
  const k = cardioCredit(entry({ ...RUN, unit: "KM" }, { value: 5, sets: null }))!;
  assert.deepEqual([k.minutes, k.km, k.estimated], [60, 5, true]);
});
test("開合跳 100 下約 2 分鐘、算 4 分；其他有氧用強度因子且限 1～2", () => {
  near(cardioCredit(entry({ name: "開合跳", category: "有氧" }, { value: 100, sets: null }))!.credit, 4);
  const bike = { name: "飛輪", unit: "分鐘", category: "有氧" };
  near(cardioCredit(entry({ ...bike, intensityFactor: 1.5 }, { value: 30, sets: null }))!.credit, 45);
  near(cardioCredit(entry({ ...bike, intensityFactor: 5 }, { value: 30, sets: null }))!.credit, 60);
});
test("步數：手動優先、扣掉同週跑走、不會扣成負的", () => {
  const steps = (value: number, source: string) => entry(STEPS, { value: value * 7, sets: null, source });
  const w = buildScoreComparison([steps(9000, "auto"), steps(5000, "manual"), entry(RUN, { value: 60, sets: 7 })], W).weeks[0];
  near(w.dailySteps!, 5000);
  near(w.otherSteps!, 3700);
  assert.equal(buildScoreComparison([steps(500, "auto"), entry(RUN, { value: 300, sets: 40 })], W).weeks[0].otherSteps, 0);
});
test("整體：空週也列入、名次同分並列、這週有標記、舊總分照現行權重", () => {
  const at = (d: string) => ({ date: new Date(d) });
  const r = buildScoreComparison(
    [entry({ name: "深蹲" }, { ...at("2026-12-01T04:00:00Z"), baselineValue: 200 }), entry({ name: "深蹲" }, at("2026-12-22T04:00:00Z")), entry({ name: "伸展", category: "柔韧性" }, at("2026-12-22T04:00:00Z"))],
    W, new Date("2026-12-23T04:00:00Z"),
  );
  assert.deepEqual(r.weeks.map((w) => w.weekStart), ["2026-11-30", "2026-12-07", "2026-12-14", "2026-12-21"]);
  assert.deepEqual(r.weeks.map((w) => w.oldRank), [1, 3, 3, 2]);
  assert.deepEqual(r.weeks.map((w) => w.nextRank), [1, 3, 3, 1]);
  assert.deepEqual(r.weeks.map((w) => w.current), [false, false, false, true]);
  assert.equal(r.weeks[0].old.total, 100);
  assert.deepEqual(r.unscored, ["伸展"]);
  near(r.share.next.strength, 100);
});
test("疲勞：重訓和跑走一起算，步數不算；每週帶當週結束時的指數", () => {
  const now = new Date("2026-12-23T04:00:00Z");
  const es = Array.from({ length: 60 }, (_, i) => entry(RUN, { value: 30, sets: 3.375, date: new Date(now.getTime() - i * 864e5) }));
  const steps = entry(STEPS, { value: 70000, sets: null, date: now });
  const r = buildScoreComparison([...es, steps], W, now);
  assert.equal(r.fatigue.index, 50);
  assert.equal(r.weeks.at(-1)!.fatigue, 50);
  const heavy = Array.from({ length: 5 }, (_, i) => entry({ name: "深蹲" }, { sets: 20, date: new Date(now.getTime() - i * 864e5) }));
  assert.ok(buildScoreComparison([...es, ...heavy], W, now).fatigue.index! > 65);
});
test("沒有任何記錄", () => {
  const r = buildScoreComparison([], W);
  assert.deepEqual([r.weeks, r.runWalk, r.unscored], [[], [], []]);
});
