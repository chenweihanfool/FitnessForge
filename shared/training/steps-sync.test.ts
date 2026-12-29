import test from "node:test";
import assert from "node:assert/strict";
import { resolveStepsWeek, type StepsWeek } from "./steps-sync";

const ok = (w: ReturnType<typeof resolveStepsWeek>) => {
  assert.ok(!("error" in w), JSON.stringify(w));
  return w as StepsWeek;
};
const tue = new Date("2026-12-29T09:00:00+08:00");

test("省略 weekStart 是本週，記錄日期用現在", () => {
  const w = ok(resolveStepsWeek(undefined, tue));
  assert.equal(w.weekStart, "2026-12-28");
  assert.equal(w.isPast, false);
  assert.equal(w.start.toISOString(), "2026-12-27T16:00:00.000Z");
  assert.equal(w.end.toISOString(), "2027-01-03T15:59:59.999Z");
  assert.equal(w.entryDate, tue);
});

test("上一週：記錄日期落在該週內", () => {
  const w = ok(resolveStepsWeek("2026-12-21", tue));
  assert.equal(w.isPast, true);
  assert.equal(w.entryDate.toISOString(), "2026-12-27T04:00:00.000Z");
  assert.ok(w.entryDate >= w.start && w.entryDate <= w.end);
});

test("週日深夜與週一凌晨以台北時間分週", () => {
  assert.equal(ok(resolveStepsWeek(undefined, new Date("2026-12-27T23:59:00+08:00"))).weekStart, "2026-12-21");
  assert.equal(ok(resolveStepsWeek(undefined, new Date("2026-12-28T00:01:00+08:00"))).weekStart, "2026-12-28");
});

test("不合法的 weekStart 要擋下", () => {
  for (const bad of ["2026-12-22", "2027-01-04", "2026-10-26", "2026-02-30", "20261221", "", 5]) {
    assert.ok("error" in resolveStepsWeek(bad, tue), String(bad));
  }
  assert.ok(!("error" in resolveStepsWeek("2026-11-02", tue)));
});
