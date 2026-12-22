import assert from "node:assert/strict";
import { test } from "node:test";
import { RUN_WALK_LEVELS, buildSegments, elapsedSeconds, endRun, nextProgress, pauseRun, positionAt, resumeRun, startingLevel, totalSeconds, type RunWalkState } from "./run-walk";

const T = 1_000_000;
const run = (level = 3, rounds = 2): RunWalkState => ({ id: "r", exerciseId: "x", level, segments: buildSegments(level, rounds), startedAt: T, pausedAt: null, pausedMs: 0, endedAt: null });
const at = (s: RunWalkState, sec: number) => positionAt(s, T + sec * 1000);

test("時間點落在正確的一段；跑滿就結束", () => {
  const s = run(); // 跑3走1 ×2
  assert.deepEqual([at(s, 0).index, at(s, 0).left], [0, 180]);
  assert.deepEqual([at(s, 180).index, at(s, 180).left], [1, 60]);
  assert.deepEqual([at(s, 250).index, at(s, 250).runSeconds, at(s, 250).walkSeconds], [2, 190, 60]);
  assert.equal(at(s, 480).finished, true);
  assert.equal(at(s, 9999).runSeconds, 360);
});

test("暫停不算時間；重複按不會壞", () => {
  let s = pauseRun(run(), T + 100_000);
  s = pauseRun(s, T + 200_000);
  assert.equal(elapsedSeconds(s, T + 500_000), 100);
  s = resumeRun(s, T + 400_000);
  s = resumeRun(s, T + 450_000);
  assert.equal(elapsedSeconds(s, T + 410_000), 110);
});

test("跑完後放著很久才回來：停在剛好跑完；提早結束與暫停中結束照實算", () => {
  assert.equal(elapsedSeconds(endRun(run(), T + 9_999_000), 0), 480);
  assert.equal(elapsedSeconds(endRun(run(), T + 90_000), 0), 90);
  assert.equal(elapsedSeconds(endRun(pauseRun(run(), T + 60_000), T + 900_000), 0), 60);
});

test("升階：三次且不累才升；沒跑完九成不算；最後一階不再升", () => {
  assert.deepEqual(nextProgress(3, 0, 1, false), { level: 3, done: 1, up: false });
  assert.deepEqual(nextProgress(3, 2, 0.95, false), { level: 4, done: 0, up: true });
  assert.deepEqual(nextProgress(3, 2, 1, true), { level: 3, done: 3, up: false });
  assert.deepEqual(nextProgress(3, 3, 1, false), { level: 4, done: 0, up: true });
  assert.deepEqual(nextProgress(3, 2, 0.5, false), { level: 3, done: 2, up: false });
  const last = RUN_WALK_LEVELS.length - 1;
  assert.equal(nextProgress(last, 2, 1, false).level, last);
});

test("起始階梯照最近跑的比例，不直接給最後一階", () => {
  assert.equal(startingLevel([]), 0);
  assert.equal(startingLevel([0.76, 0.74]), 3);
  assert.equal(startingLevel([1, 1]), RUN_WALK_LEVELS.length - 2);
  assert.equal(totalSeconds(buildSegments(8, 1)), 1800);
});
