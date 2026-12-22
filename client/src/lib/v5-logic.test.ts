import assert from "node:assert/strict";
import { test } from "node:test";
import type { Exercise, WorkoutEntryWithExercise } from "@shared/schema";
import type { PlanItem, TodayPlan } from "@shared/training/today-plan";
import { STEPS_EXERCISE, buildWeekBoard, draftEntry } from "@shared/training/week-board";
import { parseNote, type Note } from "./note-parse";
import { buildRoutes, runPayload, trimPlan } from "./week-routes";
import { rebalance } from "./weights";

const ex = (name: string, o: Record<string, unknown> = {}) => ({ id: name, name, unit: "次", category: "力量", splitCategory: null, splitRatio: 0, weightFactor: 40, movementCoefficient: 1, intensityFactor: 1, ...o }) as unknown as Exercise;
const list = [ex("臥推"), ex("啞鈴臥推"), ex("深蹲"), ex("伏地挺身"), ex("棒式", { unit: "秒", category: "核心" }), ex("跑步", { unit: "分鐘", category: "有氧" }), ex("飛輪", { unit: "分鐘", category: "有氧" }), ex(STEPS_EXERCISE, { unit: "步", category: "活动量" })];
const item = (id: string, weight: number, reps: number, n = 3): PlanItem =>
  ({ exerciseId: id, name: id, category: "力量", unit: "次", mode: "strength", base: 40, sets: Array.from({ length: n }, () => ({ weight, reps, target: reps })), muscles: [], advice: { kind: "repeat", text: "" }, reason: "", daysSince: 3 }) as unknown as PlanItem;
const catalog = [item("臥推", 50, 8), item("深蹲", 60, 5, 4), item("伏地挺身", 0, 15)];
const NOW = new Date("2026-12-22T04:00:00Z");
const parse = (s: string) => parseNote(s, list, catalog, null, NOW);
const entry = (s: string) => {
  const r = parse(s) as Extract<Note, { kind: "entry" }>;
  assert.equal(r?.kind, "entry", `${s} → ${r?.kind}`);
  return r;
};

test("記一筆：重訓的各種寫法", () => {
  for (const s of ["臥推 60 8 3", "臥推60kg 8下 3組", "臥推 3組 8下 60公斤", "臥推60x8x3", "臥推　６０ ８ ３"]) {
    const { payload } = entry(s);
    assert.deepEqual([payload.value, payload.sets, payload.loadKg, payload.weightFactor], [8, 3, 60, 100], s);
  }
  const push = entry("伏地挺身 15 3").payload; // 平常不加重的動作：兩個數字是次數、組數
  assert.deepEqual([push.value, push.sets, push.loadKg], [15, 3, null]);
  assert.equal(entry("棒式 1分 3組").payload.value, 60);
});

test("記一筆：跑走、日期、步數", () => {
  const run = entry("跑走 30分 3.6公里");
  assert.deepEqual([run.exercise.name, run.payload.value, run.payload.sets], ["跑步", 30, 3.6]);
  assert.deepEqual(entry("跑步 3.6公里 30分").payload.value, 30);
  assert.equal(new Date(entry("昨天 臥推 60 8 3").payload.date as string).toISOString().slice(0, 10), "2026-12-21");
  const steps = parse("步數 8,500步") as Extract<Note, { kind: "steps" }>;
  assert.deepEqual([steps.kind, steps.daily], ["steps", 8500]);
});

test("記一筆：認不出來就問，不硬猜", () => {
  assert.equal(parse("   "), null);
  assert.equal(parse("臥推")?.kind, "incomplete");
  assert.equal(parse("跑步 3分 5公里")?.kind, "incomplete"); // 時速 100
  assert.equal(parse("外星人 3")?.kind, "unknown");
  const near = parse("推 60 8 3") as Extract<Note, { kind: "unknown" }>;
  assert.deepEqual([near.kind, near.near.length > 1], ["unknown", true]);
});

test("清單取前幾組：最後不留孤單的一組", () => {
  assert.deepEqual(trimPlan(catalog, 4).map((p) => p.sets.length), [4]);
  assert.deepEqual(trimPlan(catalog, 5).map((p) => p.sets.length), [3, 2]);
});

test("跑步項目單位是公里時，數值存公里", () => {
  assert.deepEqual(runPayload(ex("跑步", { unit: "公里" }), 30, 3.6), { exerciseId: "跑步", value: 3.6, notes: "" });
});

test("三條路：超過疲勞餘裕的標示並排最後；散步永遠不累；沒步數不給分", () => {
  const entries: WorkoutEntryWithExercise[] = [];
  for (let w = 0; w < 8; w++) for (const d of [0, 2, 4]) entries.push(draftEntry(list[0], { exerciseId: "臥推", value: 8, sets: 4, date: new Date(NOW.getTime() - (w * 7 + d + 1) * 86_400_000).toISOString() } as never, `h${w}-${d}`));
  const board = buildWeekBoard(entries, { strength: 50, cardio: 30, activity: 20 }, "new", NOW);
  const plan = { catalog, pickedIds: ["臥推", "深蹲"], muscles: [] } as unknown as TodayPlan;
  const exercises = new Map(list.map((e) => [e.id, e]));
  const go = (roomToday: number | null, choice: { id: string; sets: number }[] | null = null) =>
    buildRoutes({ board: { ...board, fatigue: { ...board.fatigue, roomToday } }, plan, exercises, choice, level: 3 });
  const tired = go(0);
  assert.equal(tired.routes[0].kind, "walk");
  assert.ok(tired.routes.slice(1).every((r) => r.heavy));
  const walk = tired.routes[0];
  assert.ok(walk.kind === "walk" && !walk.known && walk.gain === 0 && walk.load === 0);
  const fresh = go(300);
  assert.ok(fresh.routes.every((r) => !r.heavy));
  const chosen = go(300, [{ id: "深蹲", sets: 6 }]).routes.find((r) => r.kind === "strength")!;
  assert.ok(chosen.kind === "strength" && chosen.sets === 6 && chosen.gain > 0);
});

test("配分：拉哪一項，合計都是 100、都是 5 的倍數", () => {
  let w = { strength: 50, cardio: 30, activity: 20 };
  for (const [k, v] of [["strength", 100], ["cardio", 35], ["activity", 0], ["strength", 5], ["cardio", 0], ["activity", 65]] as const) {
    w = rebalance(w, k, v);
    assert.equal(w[k], v);
    assert.equal(w.strength + w.cardio + w.activity, 100);
    for (const x of Object.values(w)) assert.ok(x >= 0 && x % 5 === 0, JSON.stringify(w));
  }
});
