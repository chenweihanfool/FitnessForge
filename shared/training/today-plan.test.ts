import assert from "node:assert/strict";
import { test } from "node:test";
import { computeRecoveryOverview } from "./recovery";
import { computeTodayPlan, type TodayEntry, type TodayExercise } from "./today-plan";

const NOW = new Date("2026-12-23T04:00:00Z"); // 週三中午（臺北）
const ago = (d: number) => new Date(NOW.getTime() - d * 86_400_000).toISOString();
const ex = (id: string, o: Partial<TodayExercise> = {}): TodayExercise => ({
  id, name: id, unit: "次", category: "力量", weightFactor: 60, splitCategory: null, splitRatio: 0, movementCoefficient: 1,
  muscleChest: 0, muscleBack: 0, muscleLegs: 0, muscleShoulders: 0, muscleArms: 0, muscleCore: 0, muscleGlutes: 0, muscleFullBody: 0, ...o,
});
let n = 0;
const entry = (exerciseId: string, days: number, o: Partial<TodayEntry> = {}): TodayEntry => ({
  id: String(n++), exerciseId, date: ago(days), value: 8, sets: 3, weightFactor: 70, loadKg: 10, setDetails: null, baselineValue: 168, ...o,
});
const run = (exs: TodayExercise[], es: TodayEntry[], zone: Parameters<typeof computeTodayPlan>[3] = "optimal") =>
  computeTodayPlan(exs, es, computeRecoveryOverview(exs, es, NOW), zone, NOW);
const one = (o: Partial<TodayExercise>, es: TodayEntry[], zone?: Parameters<typeof computeTodayPlan>[3]) => run([ex("a", { muscleChest: 100, ...o })], es, zone).catalog[0];

test("連續兩次做到：有外加負重就加 2.5 kg，動作強度不變", () => {
  const p = one({}, [entry("a", 9), entry("a", 6)]);
  assert.equal(p.advice.kind, "up");
  assert.equal(p.base, 60);
  assert.deepEqual(p.sets, [1, 2, 3].map(() => ({ weight: 12.5, reps: 8 })));
});
test("徒手加 1 下、計秒加 5 秒", () => {
  const bare = { weightFactor: 60, loadKg: null };
  assert.equal(one({}, [entry("a", 9, bare), entry("a", 6, bare)]).sets[0].reps, 9);
  assert.equal(one({ unit: "秒" }, [entry("a", 9, { ...bare, value: 60 }), entry("a", 6, { ...bare, value: 60 })]).sets[0].reps, 65);
});
test("只做到一次、或上次退步，都照上次的份量", () => {
  assert.equal(one({}, [entry("a", 6)]).advice.kind, "repeat");
  assert.equal(one({}, [entry("a", 9), entry("a", 6, { value: 6 })]).advice.kind, "repeat");
  assert.equal(one({}, [entry("a", 9), entry("a", 6, { value: 9 })]).advice.kind, "repeat", "剛加過量，要再做到一次才加");
});
test("上次提早收掉：組數補回前一次的，不會越練越少", () => {
  const p = one({}, [entry("a", 9), entry("a", 6, { sets: 1 })]);
  assert.deepEqual([p.advice.kind, p.sets.length], ["repeat", 3]);
});
test("隔太久先減量；負荷偏高不加", () => {
  const at = (kg: number) => one({}, [33, 30].map((d) => entry("a", d, { loadKg: kg, weightFactor: 60 + kg })));
  assert.equal(at(20).advice.kind, "ease");
  assert.deepEqual(at(20).sets[0], { weight: 17.5, reps: 8 });
  assert.deepEqual(at(5).sets[0], { weight: 5, reps: 7 }, "太輕減不動一格：改少 1 下，不會減半");
  const hold = one({}, [entry("a", 9), entry("a", 6)], "caution");
  assert.equal(hold.advice.kind, "hold");
  assert.equal(hold.sets[0].weight, 10);
});
test("逐組明細：新版照外加負重，舊版（存合計強度）換回外加負重", () => {
  const rows = [{ weight: 10, reps: 8 }, { weight: 15, reps: 8 }];
  const fresh = one({}, [entry("a", 6, { setDetails: JSON.stringify(rows), weightFactor: 72.5, sets: 2, loadKg: 12.5 })]);
  assert.equal(fresh.base, 60);
  assert.deepEqual(fresh.sets, rows);
  const old = one({}, [entry("a", 6, { setDetails: JSON.stringify([{ weight: 70, reps: 8 }, { weight: 75, reps: 8 }]), weightFactor: 72.5, sets: 2, loadKg: null })]);
  assert.equal(old.base, 60);
  assert.deepEqual(old.sets, rows);
});
test("跑步的組數是公里數，不當成組數展開", () => {
  const p = one({ name: "跑步", unit: "分鐘", category: "有氧" }, [entry("a", 6, { value: 30, sets: 4.5, weightFactor: 5, loadKg: null })]);
  assert.equal(p.mode, "distance");
  assert.deepEqual(p.sets, [{ weight: 4.5, reps: 30 }]);
});
test("建議：不含步數、今天練過的；沒資料也不會壞", () => {
  const exs = [ex("chest", { muscleChest: 100 }), ex("back", { muscleBack: 100 }), ex("steps", { category: "活动量", name: "每周平均步数" })];
  const plan = run(exs, [entry("chest", 0), entry("back", 6), entry("back", 9), entry("steps", 6)]);
  assert.deepEqual(plan.pickedIds, ["back"]);
  assert.deepEqual(plan.focus, ["背"]);
  assert.equal(plan.trainedToday, 1);
  assert.ok(!plan.catalog.some((c) => c.exerciseId === "steps"));
  const empty = run([], []);
  assert.deepEqual([empty.pickedIds, empty.catalog], [[], []]);
});
test("主要肌群疲勞的不建議；負荷過高時最多 2 個", () => {
  const exs = [ex("chest", { muscleChest: 100 })];
  const es = [entry("chest", 40), ...[25, 5, 4, 3, 2].map((d) => entry("chest", d, { baselineValue: d < 7 ? 900 : 100 }))];
  assert.deepEqual(run(exs, es).pickedIds, []);
  const many = ["muscleChest", "muscleBack", "muscleLegs", "muscleShoulders"].map((m) => ex(m, { [m]: 100 }));
  const me = many.flatMap((e) => [entry(e.id, 7), entry(e.id, 14)]);
  assert.equal(run(many, me).pickedIds.length, 4);
  assert.equal(run(many, me, "danger").pickedIds.length, 2);
});
test("本週組數從週一算起，依佔比加總", () => {
  const plan = run([ex("a", { muscleChest: 50 })], [entry("a", 1), entry("a", 3)]); // 週二、上週日
  assert.equal(plan.muscles.find((m) => m.name === "胸")!.weekSets, 1.5);
});
