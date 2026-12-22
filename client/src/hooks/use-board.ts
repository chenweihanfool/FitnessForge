import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import type { Exercise } from "@shared/schema";
import { draftEntry, withDrafts, type WeekBoard } from "@shared/training/week-board";
import { useOfflineQueue } from "@/lib/offline-sync";

export interface AppSettings {
  strengthWeight: number;
  cardioWeight: number;
  activityWeight: number;
  scoreFormula: "new" | "old";
  runWalkLevel: number | null;
  runWalkDone: number;
}

export const useSettings = () => useQuery<AppSettings>({ queryKey: ["/api/settings"] });

export function useExerciseMap(): Map<string, Exercise> {
  const { data } = useQuery<Exercise[]>({ queryKey: ["/api/exercises"] });
  return useMemo(() => new Map((data ?? []).map((e) => [e.id, e])), [data]);
}

/** 每週資料；離線佇列裡還沒送出的記錄也算進這一週 */
export function useBoard() {
  const query = useQuery<WeekBoard>({ queryKey: ["/api/training/board"] });
  const exercises = useExerciseMap();
  const queue = useOfflineQueue();
  const board = useMemo(() => {
    if (!query.data) return undefined;
    const drafts = queue.flatMap((q) => {
      const ex = exercises.get(q.payload.exerciseId);
      return ex ? [draftEntry(ex, { ...q.payload, date: q.payload.date ?? q.queuedAt }, q.id)] : [];
    });
    return withDrafts(query.data, drafts);
  }, [query.data, queue, exercises]);
  return { ...query, board, exercises };
}
