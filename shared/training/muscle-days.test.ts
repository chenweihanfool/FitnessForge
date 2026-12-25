import assert from "node:assert/strict";
import { test } from "node:test";
import { buildMuscleDays, MUSCLE_DAYS_WINDOW, type MuscleDayRow } from "./muscle-days";
import { STEPS_EXERCISE_NAME } from "./weekly-report";

// 台北時間 2026-12-26 12:00:00（UTC 04:00）
const NOW = new Date("2026-12-26T04:00:00Z");

function makeRow(overrides: Partial<MuscleDayRow> = {}): MuscleDayRow {
  return {
    date: NOW,
    name: "臥推",
    unit: "次",
    category: "力量",
    source: "manual",
    value: 10,
    sets: 3,
    splitCategory: null,
    splitRatio: 0,
    muscleChest: 0,
    muscleBack: 0,
    muscleLegs: 0,
    muscleShoulders: 0,
    muscleArms: 0,
    muscleCore: 0,
    muscleGlutes: 0,
    muscleFullBody: 0,
    ...overrides,
  };
}

test("空陣列回傳空陣列", () => {
  assert.deepEqual(buildMuscleDays([], NOW), []);
  assert.equal(MUSCLE_DAYS_WINDOW, 60);
});

test("台北跨日：UTC 16:00 前後分屬不同台北日曆日", () => {
  const rows = [
    makeRow({ date: new Date("2026-12-25T15:59:59Z"), name: "臥推", muscleChest: 100 }),
    makeRow({ date: new Date("2026-12-25T16:00:00Z"), name: "飛鳥", muscleChest: 100 }),
  ];
  assert.deepEqual(buildMuscleDays(rows, NOW), [
    { date: "2026-12-25", muscle: "胸", exercises: ["臥推 3×10"] },
    { date: "2026-12-26", muscle: "胸", exercises: ["飛鳥 3×10"] },
  ]);
});

test("60 天邊界內外與未來日期：含今天共 60 天，超過或未來不列", () => {
  // 2026-12-26 往回第 59 天為 2026-10-28（含今天共 60 天），第 60 天 2026-10-27 落在窗外
  const rows = [
    makeRow({ date: new Date("2026-10-27T15:59:59Z"), name: "過期", muscleChest: 100 }),
    makeRow({ date: new Date("2026-10-27T16:00:00Z"), name: "邊界內", muscleChest: 100 }),
    makeRow({ date: new Date("2026-12-26T15:59:59Z"), name: "今天", muscleChest: 100 }),
    makeRow({ date: new Date("2026-12-26T16:00:00Z"), name: "明天未來", muscleChest: 100 }),
  ];
  assert.deepEqual(buildMuscleDays(rows, NOW), [
    { date: "2026-10-28", muscle: "胸", exercises: ["邊界內 3×10"] },
    { date: "2026-12-26", muscle: "胸", exercises: ["今天 3×10"] },
  ]);
});

test("肌群占比門檻：29% 不列、30% 列入，且一個動作可對應多部位", () => {
  const rows = [
    makeRow({
      name: "上斜臥推",
      muscleChest: 50,
      muscleShoulders: 29,
      muscleFullBody: 30,
      muscleArms: 30,
    }),
  ];
  assert.deepEqual(buildMuscleDays(rows, NOW), [
    { date: "2026-12-26", muscle: "胸", exercises: ["上斜臥推 3×10"] },
    { date: "2026-12-26", muscle: "二头肌", exercises: ["上斜臥推 3×10"] },
    { date: "2026-12-26", muscle: "三头肌", exercises: ["上斜臥推 3×10"] },
  ]);
});

test("排除 auto 來源與步數項目", () => {
  const rows = [
    makeRow({ source: "auto", name: "自動臥推", muscleChest: 100 }),
    makeRow({ source: "manual", name: STEPS_EXERCISE_NAME, category: "有氧", muscleLegs: 100 }),
    makeRow({ source: "manual", name: "正常深蹲", muscleLegs: 100 }),
  ];
  assert.deepEqual(buildMuscleDays(rows, NOW), [
    { date: "2026-12-26", muscle: "腿", exercises: ["正常深蹲 3×10"] },
  ]);
});

test("有氧判定：category 為有氧，或 splitCategory 為有氧且 splitRatio >= 0.3", () => {
  const rows = [
    makeRow({ name: "慢跑", unit: "分鐘", category: "有氧", value: 30, sets: 1 }),
    makeRow({
      name: "農夫走路",
      unit: "分鐘",
      category: "力量",
      value: 20,
      sets: 1,
      muscleLegs: 50,
      splitCategory: "有氧",
      splitRatio: 0.3,
    }),
    makeRow({
      name: "壺鈴擺盪",
      unit: "次",
      category: "力量",
      value: 15,
      sets: 3,
      muscleGlutes: 60,
      splitCategory: "有氧",
      splitRatio: 0.29,
    }),
  ];
  assert.deepEqual(buildMuscleDays(rows, NOW), [
    { date: "2026-12-26", muscle: "腿", exercises: ["農夫走路"] },
    { date: "2026-12-26", muscle: "臀", exercises: ["壺鈴擺盪 3×15"] },
    { date: "2026-12-26", muscle: "有氧", exercises: ["慢跑", "農夫走路"] },
  ]);
});

test("動作文字格式：次／下且正整數才帶組數×次數，其餘只列動作名", () => {
  const rows = [
    makeRow({ name: "臥推", unit: "次", sets: 3, value: 10, muscleChest: 100 }),
    makeRow({ name: "伏地挺身", unit: "下", sets: 4, value: 15, muscleChest: 100 }),
    makeRow({ name: "飛鳥", unit: "次", sets: null, value: 12, muscleChest: 100 }),
    makeRow({ name: "半組臥推", unit: "次", sets: 2.5, value: 10, muscleChest: 100 }),
    makeRow({ name: "小數次臥推", unit: "次", sets: 3, value: 8.5, muscleChest: 100 }),
    makeRow({ name: "零組臥推", unit: "次", sets: 0, value: 10, muscleChest: 100 }),
    makeRow({ name: "棒式", unit: "分鐘", sets: 3, value: 2, muscleCore: 100 }),
  ];
  assert.deepEqual(buildMuscleDays(rows, NOW), [
    {
      date: "2026-12-26",
      muscle: "胸",
      exercises: ["臥推 3×10", "伏地挺身 4×15", "飛鳥", "半組臥推", "小數次臥推", "零組臥推"],
    },
    {
      date: "2026-12-26",
      muscle: "核心",
      exercises: ["棒式"],
    },
  ]);
});

test("去重與排序：同日同部位相同文字去重、日期由舊到新、同日依 RADAR_AXIS_NAMES 順序", () => {
  const rows = [
    // 故意亂序輸入日期與部位
    makeRow({ date: new Date("2026-12-26T04:00:00Z"), name: "慢跑", unit: "分鐘", category: "有氧", value: 30, sets: 1 }),
    makeRow({ date: new Date("2026-12-26T04:00:00Z"), name: "三頭下壓", muscleFullBody: 100 }),
    makeRow({ date: new Date("2026-12-26T04:00:00Z"), name: "臀推", muscleGlutes: 100 }),
    makeRow({ date: new Date("2026-12-26T04:00:00Z"), name: "捲腹", muscleCore: 100 }),
    makeRow({ date: new Date("2026-12-26T04:00:00Z"), name: "二頭彎舉", muscleArms: 100 }),
    makeRow({ date: new Date("2026-12-26T04:00:00Z"), name: "肩推", muscleShoulders: 100 }),
    makeRow({ date: new Date("2026-12-26T04:00:00Z"), name: "深蹲", muscleLegs: 100 }),
    makeRow({ date: new Date("2026-12-26T04:00:00Z"), name: "划船", muscleBack: 100 }),
    makeRow({ date: new Date("2026-12-26T04:00:00Z"), name: "臥推", muscleChest: 100 }),
    // 重複同日同部位同文字
    makeRow({ date: new Date("2026-12-26T05:00:00Z"), name: "臥推", muscleChest: 100 }),
    // 同日同部位不同組數×次數不合併
    makeRow({ date: new Date("2026-12-26T06:00:00Z"), name: "臥推", sets: 4, value: 8, muscleChest: 100 }),
    // 較早日期排前面
    makeRow({ date: new Date("2026-12-20T04:00:00Z"), name: "引體向上", muscleBack: 100 }),
  ];

  const out = buildMuscleDays(rows, NOW);
  assert.equal(out[0].date, "2026-12-20");
  assert.deepEqual(out[0], { date: "2026-12-20", muscle: "背", exercises: ["引體向上 3×10"] });

  const dec26 = out.filter((d) => d.date === "2026-12-26");
  assert.deepEqual(
    dec26.map((d) => d.muscle),
    ["胸", "背", "腿", "肩", "二头肌", "核心", "臀", "三头肌", "有氧"],
  );
  assert.deepEqual(dec26[0].exercises, ["臥推 3×10", "臥推 4×8"]);
});
