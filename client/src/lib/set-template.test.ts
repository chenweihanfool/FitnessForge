import assert from "node:assert/strict";
import { test } from "node:test";
import { clampSetCount, computeProgressiveSets, detectProgression, initialCustomRows, nextSetRow } from "./set-template";

test("次數被夾到 1 的遞增樣板仍認得出來（8→6→4→2→1）", () => {
  const rows = computeProgressiveSets(20, 10, 5, 8, 2);
  assert.deepEqual(rows.map((r) => r.reps), [8, 6, 4, 2, 1]);
  assert.deepEqual(detectProgression(rows), { startWeight: 20, increment: 10, numSets: 5, repsPerSet: 8, repsDecrement: 2 });
});

test("夾到 1 之後連續多組 1 下也認得出來", () => {
  const params = { startWeight: 0, increment: 5, numSets: 6, repsPerSet: 5, repsDecrement: 2 };
  const rows = computeProgressiveSets(params.startWeight, params.increment, params.numSets, params.repsPerSet, params.repsDecrement);
  assert.deepEqual(rows.map((r) => r.reps), [5, 3, 1, 1, 1, 1]);
  const detected = detectProgression(rows)!;
  assert.deepEqual(computeProgressiveSets(detected.startWeight, detected.increment, detected.numSets, detected.repsPerSet, detected.repsDecrement), rows);
});

test("一般等差與次數不變照舊", () => {
  assert.deepEqual(detectProgression(computeProgressiveSets(40, 2.5, 4, 5, 0)), { startWeight: 40, increment: 2.5, numSets: 4, repsPerSet: 5, repsDecrement: 0 });
  assert.deepEqual(detectProgression(computeProgressiveSets(10, 10, 3, 10, 2))?.repsDecrement, 2);
});

test("不是遞增樣板的明細回傳 null", () => {
  assert.equal(detectProgression([{ weight: 20, reps: 8 }]), null);
  assert.equal(detectProgression([{ weight: 20, reps: 8 }, { weight: 30, reps: 6 }, { weight: 45, reps: 4 }]), null); // 重量不等差
  assert.equal(detectProgression([{ weight: 20, reps: 8 }, { weight: 30, reps: 6 }, { weight: 40, reps: 5 }]), null); // 次數不等差
  assert.equal(detectProgression([{ weight: 20, reps: 8 }, { weight: 30, reps: 6 }, { weight: 40, reps: 1 }]), null); // 還沒減到 1 就跳到 1
  assert.equal(detectProgression([{ weight: 20, reps: 5 }, { weight: 30, reps: 6 }]), null); // 次數遞增
});

test("新增一組：上次有第 N 組明細就照上次第 N 組帶入", () => {
  const last = { setDetails: [{ weight: 10, reps: 8 }, { weight: 12.5, reps: 6 }, { weight: 15, reps: 4 }], reps: 6, externalLoad: null };
  assert.deepEqual(nextSetRow([{ weight: 10, reps: 8 }], last), { weight: 12.5, reps: 6 });
  assert.deepEqual(nextSetRow([{ weight: 10, reps: 8 }, { weight: 12, reps: 6 }], last), { weight: 15, reps: 4 });
});

test("新增一組：超過上次組數就沿用這次上一組的重量與次數", () => {
  const last = { setDetails: [{ weight: 10, reps: 8 }], reps: 8, externalLoad: null };
  assert.deepEqual(nextSetRow([{ weight: 10, reps: 8 }, { weight: 20, reps: 5 }], last), { weight: 20, reps: 5 });
});

test("新增一組：上次是一般記錄 → 上次外加負重 × 每組次數；什麼都沒有就空白", () => {
  assert.deepEqual(nextSetRow([], { setDetails: null, reps: 10, externalLoad: 5 }), { weight: 5, reps: 10 });
  assert.deepEqual(nextSetRow([{ weight: "", reps: "" }], { setDetails: null, reps: 10, externalLoad: null }), { weight: 0, reps: 10 });
  assert.deepEqual(nextSetRow([], null), { weight: "", reps: "" });
});

test("切到逐組自訂：上次有明細就整份帶入，否則帶一組", () => {
  assert.deepEqual(initialCustomRows({ setDetails: [{ weight: 1, reps: 2 }, { weight: 3, reps: 4 }], reps: 2, externalLoad: null }), [
    { weight: 1, reps: 2 },
    { weight: 3, reps: 4 },
  ]);
  assert.deepEqual(initialCustomRows({ setDetails: null, reps: 8, externalLoad: 2.5 }), [{ weight: 2.5, reps: 8 }]);
  assert.deepEqual(initialCustomRows(null), [{ weight: "", reps: "" }]);
});

test("上次是一般記錄（7 下 × 3 組）→ 展開成 3 列，不是只有 1 列", () => {
  assert.deepEqual(initialCustomRows({ setDetails: null, reps: 7, externalLoad: null, sets: 3 }), [
    { weight: 0, reps: 7 },
    { weight: 0, reps: 7 },
    { weight: 0, reps: 7 },
  ]);
  assert.equal(initialCustomRows({ setDetails: null, reps: 7, externalLoad: 0, sets: 99 }).length, 10);
  assert.equal(initialCustomRows({ setDetails: null, reps: 7, externalLoad: 0, sets: null }).length, 1);
  assert.deepEqual(initialCustomRows({ setDetails: null, reps: null, externalLoad: null, sets: 3 }), [{ weight: "", reps: "" }]);
});

test("clampSetCount：1～10，沒填當 1", () => {
  assert.deepEqual([clampSetCount(undefined), clampSetCount(0), clampSetCount(2.6), clampSetCount(20)], [1, 1, 3, 10]);
});
