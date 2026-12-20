import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { PAUSE, allClipNames, clipsFor } from "./voice-clips";
import { cueFor, spokenDuration } from "./voice-count";

const P = PAUSE;

test("跟練與休息會唸的句子都拆得出來", () => {
  assert.deepEqual(clipsFor(`第 3 組，開始，${spokenDuration(90)}`), ["di", "n3", "zu", P, "start", P, "n1", "fen", "n30", "sec"]);
  assert.deepEqual(clipsFor("第 2 組，12 次"), ["di", "n2", "zu", P, "n12", "ci"]);
  assert.deepEqual(clipsFor(`休息 ${spokenDuration(60)}`), ["rest", "n1", "min"]);
  assert.deepEqual(clipsFor("休息結束"), ["rest-end"]);
  assert.deepEqual(clipsFor("完成"), ["done"]);
  assert.deepEqual(clipsFor("開始"), ["start"]);
  assert.deepEqual(clipsFor("語音讀秒已開啟"), ["voice-on"]);
});

test("倒數提示", () => {
  assert.deepEqual(clipsFor(cueFor(5, 30, null)!), ["n5"]);
  assert.deepEqual(clipsFor(cueFor(20, 30, null)!), ["left", "n20", "sec"]);
  assert.deepEqual(clipsFor(cueFor(90, 120, null)!), ["left", "n1", "fen", "n30", "sec"]);
  assert.deepEqual(clipsFor(cueFor(60, 120, null)!), ["left", "n1", "min"]);
});

test("不認得的字與超過 100 的數字略過，逗號不留在頭尾", () => {
  assert.deepEqual(clipsFor("第 1 組，20 公斤"), ["di", "n1", "zu", P, "n20"]);
  assert.deepEqual(clipsFor("，，開始，，"), ["start"]);
  assert.deepEqual(clipsFor("250 下"), ["xia"]);
  assert.deepEqual(clipsFor("0"), []);
  assert.deepEqual(clipsFor("10 分钟"), ["n10", "min"]);
});

test("每個音檔名稱在 public/voice 都有檔案", () => {
  const dir = join(process.cwd(), "client", "public", "voice");
  const missing = allClipNames().filter((n) => !existsSync(join(dir, `${n}.mp3`)));
  assert.deepEqual(missing, []);
});
