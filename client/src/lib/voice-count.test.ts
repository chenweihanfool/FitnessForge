import assert from "node:assert/strict";
import { test } from "node:test";
import { cueFor, displaySeconds, spokenDuration } from "./voice-count";

/** 模擬計時器每 250ms 跑一次，回傳整段倒數唸過的內容 */
function simulate(total: number, stepMs = 250): string[] {
  const said: string[] = [];
  let last: number | null = null;
  for (let t = 0; t < total * 1000; t += stepMs) {
    const sec = displaySeconds(total * 1000 - t);
    const cue = cueFor(sec, total, last);
    last = sec;
    if (cue) said.push(cue);
  }
  return said;
}

test("30 秒：每 10 秒報剩餘、最後 5 秒逐秒，開頭與 0 不唸、不重複", () => {
  assert.deepEqual(simulate(30), ["剩 20 秒", "剩 10 秒", "5", "4", "3", "2", "1"]);
});

test("90 秒休息：滿一分鐘的念法", () => {
  assert.deepEqual(simulate(90).slice(0, 3), ["剩 1 分 20 秒", "剩 1 分 10 秒", "剩 1 分鐘"]);
});

test("短於 5 秒：只倒數不報剩餘", () => {
  assert.deepEqual(simulate(4), ["3", "2", "1"]);
});

test("節流跳秒時只唸最新那一秒，不補唸", () => {
  // 從 12 秒直接跳到 4 秒（例如分頁被節流）
  assert.equal(cueFor(4, 30, 12), "4");
  assert.equal(cueFor(4, 30, 4), null);
});

test("spokenDuration", () => {
  assert.equal(spokenDuration(45), "45 秒");
  assert.equal(spokenDuration(60), "1 分鐘");
  assert.equal(spokenDuration(150), "2 分 30 秒");
});
