import assert from "node:assert/strict";
import { test } from "node:test";
import { computeFatigue, fatigueLoad, fatigueZone } from "./fatigue";
import { taipeiDayIndex } from "./time";

const NOW = new Date("2026-12-23T04:00:00Z");
const T = taipeiDayIndex(NOW);
const daily = (f: (ago: number) => number, days = 90) => new Map(Array.from({ length: days }, (_, i) => [T - i, f(i)] as [number, number]));

test("天天一樣就是 50；組數與有氧換成同一種負荷", () => {
  const r = computeFatigue(daily(() => 30), NOW);
  assert.deepEqual([r.index, r.zone, r.restDays], [50, "normal", 0]);
  assert.equal(fatigueLoad(10, 45), 85);
  assert.equal(r.series.length, 84);
});
test("最近一週加倍會升到偏累以上，休息幾天可以回來", () => {
  const load = daily((i) => (i < 7 ? 70 : 30));
  const r = computeFatigue(load, NOW);
  assert.ok(r.index! >= 65, String(r.index));
  assert.equal(r.roomToday, 0);
  assert.ok(r.restDays >= 1 && r.restDays <= 5, String(r.restDays));
  const later = computeFatigue(load, new Date(NOW.getTime() + r.restDays * 864e5));
  assert.ok(later.index! < 65, "真的休那幾天就會降到偏累以下");
});
test("休息時逐日下降，不會突然歸零", () => {
  const s = computeFatigue(daily((i) => (i < 12 ? 0 : 40)), NOW).series.slice(-12).map((p) => p.index!);
  for (let i = 1; i < s.length; i++) assert.ok(s[i] <= s[i - 1] && s[i - 1] - s[i] < 15, s.join());
});
test("今天還能加的量：照著加不會進偏累，再多 5 就會", () => {
  const base = daily((i) => (i === 0 ? 0 : 30));
  const room = computeFatigue(base, NOW).roomToday!;
  assert.ok(room > 0);
  const withRoom = (x: number) => computeFatigue(new Map(base).set(T, x), NOW).index!;
  assert.ok(withRoom(room) < 65);
  assert.ok(withRoom(room + 5) >= 65);
});
test("久停之後走 20 分鐘不算過量", () => {
  const r = computeFatigue(daily((i) => (i === 0 ? 20 : i > 60 ? 40 : 0), 120), NOW);
  assert.ok(r.index! < 65, String(r.index));
});
test("不足 28 天、沒資料、未來日期", () => {
  assert.deepEqual([computeFatigue(daily(() => 30, 27), NOW).index, computeFatigue(daily(() => 30, 28), NOW).index], [null, 50]);
  assert.equal(computeFatigue(new Map(), NOW).zone, "insufficient");
  assert.equal(computeFatigue(new Map([[T + 3, 99]]), NOW).zone, "insufficient");
});
test("分區邊界", () => {
  assert.deepEqual([39, 40, 64, 65, 74, 75].map(fatigueZone), ["low", "normal", "normal", "high", "high", "over"]);
});
