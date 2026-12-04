import assert from "node:assert/strict";
import { test } from "node:test";
import { adjustTimer, clampRestSeconds, formatRemaining, pauseTimer, remainingMs, resumeTimer, startTimer, tick } from "./rest-timer";

test("用結束時間計算剩餘，背景節流不影響", () => {
  const s = startTimer(90, 1_000);
  assert.equal(remainingMs(s, 1_000), 90_000);
  assert.equal(remainingMs(s, 61_000), 30_000);
  assert.equal(remainingMs(s, 200_000), 0);
});

test("時間到 tick 回報剛結束一次，之後不再重複", () => {
  const s = startTimer(10, 0);
  const [still, f1] = tick(s, 9_999);
  assert.equal(f1, false);
  assert.equal(still.status, "running");
  const [done, f2] = tick(s, 10_000);
  assert.equal(f2, true);
  assert.equal(done.status, "done");
  assert.equal(tick(done, 20_000)[1], false);
});

test("暫停後時間不走，繼續後接著倒數", () => {
  const paused = pauseTimer(startTimer(60, 0), 20_000);
  assert.equal(remainingMs(paused, 999_999), 40_000);
  const resumed = resumeTimer(paused, 100_000);
  assert.equal(remainingMs(resumed, 110_000), 30_000);
});

test("+15 秒與秒數範圍限制", () => {
  const s = adjustTimer(startTimer(60, 0), 15, 0);
  assert.equal(remainingMs(s, 0), 75_000);
  assert.equal(remainingMs(adjustTimer(startTimer(10, 0), -60, 5_000), 5_000), 0);
  assert.equal(clampRestSeconds(1), 5);
  assert.equal(clampRestSeconds(9999), 600);
  assert.equal(clampRestSeconds(Number.NaN), 90);
});

test("剩餘時間顯示無條件進位到秒", () => {
  assert.equal(formatRemaining(90_000), "1:30");
  assert.equal(formatRemaining(200), "0:01");
  assert.equal(formatRemaining(0), "0:00");
  assert.equal(formatRemaining(605_000), "10:05");
});
