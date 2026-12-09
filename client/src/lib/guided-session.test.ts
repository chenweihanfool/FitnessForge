import assert from "node:assert/strict";
import { test } from "node:test";
import {
  addSet,
  adjustCurrent,
  completeCurrent,
  completedRows,
  finishRest,
  finishRestAndGo,
  isTimedUnit,
  planFromRows,
  startSession,
  startTimed,
  stopTimed,
  timedRemainingMs,
} from "./guided-session";

test("planFromRows：目標沒填的列略過，重量沒填當 0", () => {
  assert.deepEqual(planFromRows([{ weight: 10, reps: 8 }, { weight: "", reps: 6 }, { weight: 5, reps: "" }, { weight: 5, reps: 0 }]), [
    { weight: 10, target: 8, actual: null },
    { weight: 0, target: 6, actual: null },
  ]);
});

test("次數動作：完成 → 休息 → 下一組 → 最後一組完成就 finished", () => {
  let s = startSession(planFromRows([{ weight: 10, reps: 8 }, { weight: 12, reps: 6 }]));
  assert.equal(s.phase, "ready");
  s = completeCurrent(s, 7);
  assert.equal(s.phase, "rest");
  assert.equal(s.sets[0].actual, 7);
  s = finishRest(s);
  assert.deepEqual([s.index, s.phase], [1, "ready"]);
  s = completeCurrent(s);
  assert.equal(s.phase, "finished");
  assert.deepEqual(completedRows(s), [{ weight: 10, reps: 7 }, { weight: 12, reps: 6 }]);
});

test("開始前可以調整重量與目標，不會小於 0／1；開始後不能調", () => {
  let s = startSession(planFromRows([{ weight: 2.5, reps: 2 }]));
  s = adjustCurrent(s, "weight", -5);
  s = adjustCurrent(s, "target", -5);
  assert.deepEqual([s.sets[0].weight, s.sets[0].target], [0, 1]);
  s = adjustCurrent(s, "weight", 2.5);
  assert.equal(s.sets[0].weight, 2.5);
  const running = startTimed(s, 0);
  assert.equal(adjustCurrent(running, "target", 10), running);
});

test("秒數動作：倒數、提早停記實際秒數、時間到記目標", () => {
  let s = startSession(planFromRows([{ weight: 0, reps: 30 }, { weight: 0, reps: 30 }]));
  s = startTimed(s, 1_000);
  assert.equal(s.phase, "running");
  assert.equal(timedRemainingMs(s, 11_000), 20_000);
  const early = stopTimed(s, 19_400); // 18.4 秒 → 18
  assert.equal(early.sets[0].actual, 18);
  assert.equal(early.phase, "rest");
  const late = stopTimed(s, 99_000); // 超過目標 → 記目標
  assert.equal(late.sets[0].actual, 30);
  const instant = stopTimed(s, 1_100); // 不到 1 秒 → 1
  assert.equal(instant.sets[0].actual, 1);
});

test("加一組：進行中接在後面；全部做完時直接切到新的那組", () => {
  let s = startSession(planFromRows([{ weight: 10, reps: 5 }]));
  s = addSet(s, { weight: 10, target: 5 });
  assert.equal(s.sets.length, 2);
  assert.equal(s.index, 0);
  s = completeCurrent(s);
  assert.equal(s.phase, "rest");
  s = finishRest(s);
  s = completeCurrent(s);
  assert.equal(s.phase, "finished");
  s = addSet(s, { weight: 12, target: 4 });
  // 剛做完一組 → 先休息，休息完才到新的那組
  assert.deepEqual([s.index, s.phase, s.sets.length], [1, "rest", 3]);
  s = finishRest(s);
  assert.deepEqual([s.index, s.phase], [2, "ready"]);
  assert.deepEqual(completedRows(s), [{ weight: 10, reps: 5 }, { weight: 10, reps: 5 }]);
});

test("沒有任何組就是 finished；沒完成的組不寫回", () => {
  assert.equal(startSession([]).phase, "finished");
  const s = startSession(planFromRows([{ weight: 1, reps: 1 }, { weight: 1, reps: 1 }]));
  assert.deepEqual(completedRows(completeCurrent(s)), [{ weight: 1, reps: 1 }]);
});

test("只有秒數單位倒數計時", () => {
  assert.equal(isTimedUnit("秒"), true);
  assert.equal(isTimedUnit("下"), false);
  assert.equal(isTimedUnit("分鐘"), false);
});

test("只有 1 組的菜單：做完後再加一組也要先休息（伏地起身回報的情境）", () => {
  let s = startSession(planFromRows([{ weight: 0, reps: 7 }]));
  s = completeCurrent(s);
  assert.equal(s.phase, "finished");
  s = addSet(s, { weight: 0, target: 7 });
  assert.equal(s.phase, "rest");
  s = finishRest(s);
  assert.deepEqual([s.index, s.phase], [1, "ready"]);
});

test("一組都沒做過就加一組：直接切到新的那組，不休息", () => {
  let s = startSession([]);
  s = addSet(s, { weight: 0, target: 10 });
  assert.deepEqual([s.index, s.phase], [0, "ready"]);
});

test("休息結束自動接下一組：秒數動作直接開始倒數，次數動作停在 ready", () => {
  let s = startSession(planFromRows([{ weight: 0, reps: 30 }, { weight: 0, reps: 45 }]));
  s = startTimed(s, 0);
  s = stopTimed(s, 30_000);
  assert.equal(s.phase, "rest");
  const go = finishRestAndGo(s, true, 100_000);
  assert.deepEqual([go.index, go.phase, go.startedAt], [1, "running", 100_000]);
  assert.equal(timedRemainingMs(go, 110_000), 35_000);

  let r = startSession(planFromRows([{ weight: 10, reps: 8 }, { weight: 10, reps: 8 }]));
  r = completeCurrent(r);
  const goReps = finishRestAndGo(r, false, 5);
  assert.deepEqual([goReps.index, goReps.phase, goReps.startedAt], [1, "ready", null]);
});

test("finishRestAndGo：不在休息時不動", () => {
  const s = startSession(planFromRows([{ weight: 0, reps: 30 }]));
  assert.equal(finishRestAndGo(s, true, 1), s);
});
