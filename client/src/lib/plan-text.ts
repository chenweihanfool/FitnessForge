import type { PlanItem, PlanSet } from "@shared/training/today-plan";
import { isTimedUnit, startSession } from "@/lib/guided-session";
import { toWorkoutPayload } from "@/lib/workout-session";
import { draftEntry } from "@shared/training/week-board";
import type { Exercise, WorkoutEntryWithExercise } from "@shared/schema";

/** 「60 kg × 8 下」；各組不同時列範圍 */
export function planText(p: PlanItem, withSets = true): string {
  const unit = isTimedUnit(p.unit) ? "秒" : p.unit;
  const [first] = p.sets;
  if (!first) return "";
  if (p.mode === "distance") return `${first.reps} ${unit}${first.weight > 0 ? `・${first.weight} 公里` : ""}`;
  const weights = p.sets.map((s) => s.weight);
  const [lo, hi] = [Math.min(...weights), Math.max(...weights)];
  const sameReps = p.sets.every((s) => s.reps === first.reps);
  const reps = sameReps ? `${first.reps} ${unit}` : `${p.sets.map((s) => s.reps).join("、")} ${unit}`;
  const weight = hi > 0 ? `${lo === hi ? hi : `${lo}～${hi}`} kg × ` : "";
  return `${weight}${reps}${withSets && sameReps ? ` × ${p.sets.length} 組` : ""}`;
}

/** 菜單照做完會是哪一筆記錄，拿來試算分數 */
export function planEntry(exercise: Exercise, plan: PlanItem, sets: PlanSet[] = plan.sets): WorkoutEntryWithExercise | null {
  const guided = startSession(sets.map((s) => ({ weight: s.weight, target: s.reps, actual: s.reps })));
  const payload = toWorkoutPayload({ entryId: "draft", plan: { ...plan, sets }, guided, status: "done", doneAt: null, lastSetAt: null, save: null });
  return payload && draftEntry(exercise, payload);
}
