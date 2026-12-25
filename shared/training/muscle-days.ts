import { RADAR_AXIS_NAMES } from "../muscleGroupStats";
import { MUSCLE_FIELDS, PRIMARY_MUSCLE_PCT } from "./recovery";
import { dayIndexToKey, taipeiDayIndex } from "./time";
import { STEPS_EXERCISE_NAME } from "./weekly-report";

export const MUSCLE_DAYS_WINDOW = 60;

const CARDIO_NAME = "有氧";
const CARDIO_SPLIT_THRESHOLD = 0.3;
const REP_UNITS = new Set(["次", "下"]);
const AXIS_ORDER = new Map<string, number>(RADAR_AXIS_NAMES.map((name, idx) => [name, idx]));

export interface MuscleDay {
  date: string;
  muscle: string;
  exercises: string[];
}

export interface MuscleDayRow {
  date: Date;
  name: string;
  unit: string;
  category: string | null;
  source: string | null;
  value: number;
  sets: number | null;
  splitCategory: string | null;
  splitRatio: number | null;
  muscleChest: number | null;
  muscleBack: number | null;
  muscleLegs: number | null;
  muscleShoulders: number | null;
  muscleArms: number | null;
  muscleCore: number | null;
  muscleGlutes: number | null;
  muscleFullBody: number | null;
}

function formatExercise(row: Pick<MuscleDayRow, "name" | "unit" | "sets" | "value">): string {
  if (
    REP_UNITS.has(row.unit) &&
    row.sets !== null &&
    Number.isInteger(row.sets) &&
    row.sets > 0 &&
    Number.isInteger(row.value) &&
    row.value > 0
  ) {
    return `${row.name} ${row.sets}×${row.value}`;
  }
  return row.name;
}

/** 整理近 60 天（含今天，台北日曆日）每天每個部位練了哪些動作 */
export function buildMuscleDays(rows: MuscleDayRow[], now: Date = new Date()): MuscleDay[] {
  if (rows.length === 0) return [];

  const todayIdx = taipeiDayIndex(now);
  const minDayIdx = todayIdx - (MUSCLE_DAYS_WINDOW - 1);
  // dayIdx -> (muscle -> Set<exerciseLabel>)
  const byDay = new Map<number, Map<string, Set<string>>>();

  for (const row of rows) {
    if (row.source !== "manual" || row.name === STEPS_EXERCISE_NAME) continue;

    const dayIdx = taipeiDayIndex(row.date);
    if (dayIdx < minDayIdx || dayIdx > todayIdx) continue;

    const muscles: string[] = [];
    for (const { field, name } of MUSCLE_FIELDS) {
      if ((row[field] ?? 0) >= PRIMARY_MUSCLE_PCT) {
        muscles.push(name);
      }
    }
    if (row.category === CARDIO_NAME || (row.splitCategory === CARDIO_NAME && (row.splitRatio ?? 0) >= CARDIO_SPLIT_THRESHOLD)) {
      muscles.push(CARDIO_NAME);
    }
    if (muscles.length === 0) continue;

    let dayMap = byDay.get(dayIdx);
    if (!dayMap) {
      dayMap = new Map<string, Set<string>>();
      byDay.set(dayIdx, dayMap);
    }
    const label = formatExercise(row);
    for (const muscle of muscles) {
      let set = dayMap.get(muscle);
      if (!set) {
        set = new Set<string>();
        dayMap.set(muscle, set);
      }
      set.add(label);
    }
  }

  const result: MuscleDay[] = [];
  const sortedDays = Array.from(byDay.keys()).sort((a, b) => a - b);
  for (const dayIdx of sortedDays) {
    const date = dayIndexToKey(dayIdx);
    const dayMap = byDay.get(dayIdx)!;
    // 同一天依雷達圖軸序輸出，讓消費端順序一致
    const sortedMuscles = Array.from(dayMap.keys()).sort(
      (a, b) => (AXIS_ORDER.get(a) ?? Infinity) - (AXIS_ORDER.get(b) ?? Infinity),
    );
    for (const muscle of sortedMuscles) {
      result.push({
        date,
        muscle,
        exercises: Array.from(dayMap.get(muscle)!),
      });
    }
  }
  return result;
}
