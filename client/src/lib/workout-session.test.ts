import assert from "node:assert/strict";
import { test } from "node:test";
import { insertWorkoutEntrySchema } from "@shared/schema";
import type { PlanItem } from "@shared/training/today-plan";
import { adjustCurrent, completeCurrent, finishRestAndGo, startTimed } from "./guided-session";
import { adjustFromCurrent, canPostpone, createWorkout, currentItem, endWorkout, personalRecord, postponeCurrent, resumeWorkout, skipCurrent, startNext, summarize, toWorkoutPayload, updateGuided, type WorkoutSession } from "./workout-session";

const plan = (id: string, o: Partial<PlanItem> = {}): PlanItem => ({
  exerciseId: id, name: id, unit: "次", category: "力量", mode: "strength", base: 60, loadKg: null, logsSets: true,
  sets: [{ weight: 10, reps: 8 }, { weight: 10, reps: 8 }], advice: { kind: "repeat", text: "" }, reason: "", daysSince: 5,
  bestE1rm: 80, bestValue: 8, muscles: [{ name: "胸", pct: 100 }], ...o,
});
const before = [{ name: "胸", status: "due" as const, daysSince: 5, weekSets: 1, weekTarget: 6 }, { name: "有氧", status: "due" as const, daysSince: 5, weekSets: 10, weekTarget: 60 }];
let id = 0;
const make = (...p: PlanItem[]) => createWorkout(p, before, 1000, () => `id${id++}`);
const T = 61_000;
const done = (s: WorkoutSession) => updateGuided(s, completeCurrent, T);
const rest = (s: WorkoutSession) => updateGuided(s, (g) => finishRestAndGo(g, false, T), T);

test("兩個動作接續到完成，跟練結束會有時間", () => {
  let s = done(rest(done(make(plan("a"), plan("b")))));
  assert.equal(s.phase, "between");
  assert.equal(s.items[0].status, "done");
  s = startNext(s, T);
  assert.equal(currentItem(s)!.plan.exerciseId, "b");
  s = done(rest(done(s)));
  assert.equal(s.phase, "done");
  const sum = summarize(s);
  assert.deepEqual([sum.exercises, sum.sets, sum.minutes], [2, 4, 1]);
  assert.deepEqual(sum.muscles, [{ name: "胸", before: 1, after: 5, target: 6 }]);
});
test("存檔內容符合 API 的格式，強度＝動作強度＋次數加權平均外加", () => {
  let s = done(make(plan("a")));
  s = updateGuided(rest(s), (g) => adjustCurrent(adjustCurrent(g, "weight", 5), "target", -4), T);
  const p = toWorkoutPayload(done(s).items[0])!;
  insertWorkoutEntrySchema.parse(p);
  assert.equal(p.value, 6);
  assert.equal(p.sets, 2);
  assert.equal(p.weightFactor, 71.67);
  assert.equal(p.loadKg, 11.67);
  assert.deepEqual(p.setDetails, [{ weight: 10, reps: 8 }, { weight: 15, reps: 4 }]);
});
test("跑步把距離存進組數欄位；沒填過組數的有氧不送組數", () => {
  const run = done(make(plan("r", { mode: "distance", category: "有氧", unit: "分鐘", sets: [{ weight: 4.5, reps: 30 }] }))).items[0];
  const p = toWorkoutPayload(run)!;
  assert.deepEqual([p.value, p.sets, p.weightFactor, p.setDetails], [30, 4.5, undefined, undefined]);
  const bike = done(make(plan("b", { mode: "sets", category: "有氧", unit: "分鐘", logsSets: false, sets: [{ weight: 0, reps: 20 }] }))).items[0];
  assert.equal(toWorkoutPayload(bike)!.sets, undefined);
});
test("做一半跳過或結束：做完的組留下來，沒做的標跳過", () => {
  const s = skipCurrent(done(make(plan("a"), plan("b"))), T);
  assert.equal(s.items[0].status, "done");
  assert.equal(toWorkoutPayload(s.items[0])!.sets, 1);
  assert.equal(s.phase, "work");
  const e = endWorkout(s, T);
  assert.deepEqual([e.phase, e.items[1].status], ["done", "skipped"]);
});
test("調整重量會帶到後面還沒做的組，做完的不動", () => {
  const s = rest(done(make(plan("a", { sets: [10, 15, 20].map((weight) => ({ weight, reps: 8 })) }))));
  const g = adjustFromCurrent(currentItem(s)!.guided, "weight", 2.5);
  assert.deepEqual(g.sets.map((x) => x.weight), [10, 17.5, 22.5]);
  assert.deepEqual(adjustFromCurrent(g, "weight", -100).sets.map((x) => x.weight), [10, 0, 0]);
});
test("隔天才結束：記錄時間與總時間算到最後一組", () => {
  const s = endWorkout(done(make(plan("a"))), T + 86_400_000);
  assert.equal(toWorkoutPayload(s.items[0])!.date, new Date(T).toISOString());
  assert.equal(summarize(s).minutes, 1);
});
test("延後：移到最後；已經做過一組就不能延後", () => {
  const s = make(plan("a"), plan("b"));
  assert.deepEqual(postponeCurrent(s).items.map((i) => i.plan.exerciseId), ["b", "a"]);
  assert.equal(canPostpone(rest(done(s))), false);
  assert.equal(canPostpone(make(plan("a"))), false);
});
test("重新打開：計秒中斷重做那組、休息已過就到下一組", () => {
  const timed = updateGuided(make(plan("a", { unit: "秒" })), (g) => startTimed(g, T), T);
  assert.equal(currentItem(resumeWorkout(timed, false))!.guided.phase, "ready");
  const resting = done(make(plan("a")));
  assert.equal(resumeWorkout(resting, true), resting);
  assert.deepEqual([currentItem(resumeWorkout(resting, false))!.guided.phase, currentItem(resumeWorkout(resting, false))!.guided.index], ["ready", 1]);
});
test("破紀錄：要有舊紀錄而且嚴格超過", () => {
  const finish = (o: Partial<PlanItem>) => personalRecord(done(rest(done(make(plan("a", o))))).items[0]);
  assert.equal(finish({ bestE1rm: 80 })!.amount, 88.7);
  assert.equal(finish({ bestE1rm: 70 * (1 + 8 / 30) }), null);
  assert.equal(finish({ bestE1rm: null }), null);
  const plank = done(make(plan("p", { unit: "秒", sets: [{ weight: 0, reps: 65 }], bestE1rm: null, bestValue: 60 }))).items[0];
  assert.deepEqual([personalRecord(plank)!.amount, personalRecord(plank)!.delta], [65, 5]);
});
