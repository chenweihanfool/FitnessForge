import { useEffect, useMemo, useState } from "react";
import { useLocation } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { displayLabel } from "@shared/labels";
import type { Exercise, InsertWorkoutEntry } from "@shared/schema";
import { STEPS_EXERCISE, draftEntry, pastWeeks, rankAmong, thisWeekTotal, withDrafts } from "@shared/training/week-board";
import { keyToDayIndex, taipeiDayIndex } from "@shared/training/time";
import { cardioCredit } from "@shared/training/week-score";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ToastAction } from "@/components/ui/toast";
import { useBoard } from "@/hooks/use-board";
import { useToast } from "@/hooks/use-toast";
import { useTodayPlan } from "@/hooks/use-training";
import { parseNote } from "@/lib/note-parse";
import { newEntryId } from "@/lib/offline-queue";
import { discardQueued, submitEntry } from "@/lib/offline-sync";
import { planText } from "@/lib/plan-text";
import { apiRequest, invalidateWorkoutData } from "@/lib/queryClient";
import { signed } from "@/lib/week-text";

type StepsData = { id: string; exerciseId: string; value: number; source: "manual" | "auto" } | null;

/** 記一筆：打一句話，先看懂成什麼、名次會怎麼變，再存 */
export function NoteDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const [line, setLine] = useState("");
  const [saving, setSaving] = useState(false);
  const [, go] = useLocation();
  const { toast } = useToast();
  const { board, exercises } = useBoard();
  const { data: plan } = useTodayPlan();
  const { data: steps } = useQuery<StepsData>({ queryKey: ["/api/entries/current-week-steps"], enabled: open });
  useEffect(() => {
    if (open) setLine("");
  }, [open]);

  const list = useMemo(() => Array.from(exercises.values()), [exercises]);
  const lastRun = useMemo(() => list.find((e) => displayLabel(e.name) === displayLabel(board?.runWalk[0]?.name ?? ""))?.id, [list, board]);
  const note = useMemo(() => parseNote(line, list, plan?.catalog ?? [], lastRun), [line, list, plan, lastRun]);

  // 範例用自己最近做過的動作
  const samples = useMemo(() => {
    const recent = [...(plan?.catalog ?? [])].filter((p) => p.daysSince !== null && p.mode === "strength").sort((a, b) => a.daysSince! - b.daysSince!).slice(0, 2);
    const out = recent.map((p) => `${p.name} ${p.sets[0].weight > 0 ? `${p.sets[0].weight} ` : ""}${p.sets[0].reps} ${p.sets.length}`);
    if (list.some((e) => /^跑步/.test(e.name))) out.push("跑走 30分 3.6公里");
    if (list.some((e) => e.name === STEPS_EXERCISE)) out.push("步數 8000步");
    return out;
  }, [plan, list]);

  const effect = useMemo(() => {
    if (!board || !note || (note.kind !== "entry" && note.kind !== "steps")) return null;
    const before = thisWeekTotal(board);
    const past = pastWeeks(board);
    let after = before;
    let extra = "";
    if (note.kind === "entry") {
      const entry = draftEntry(note.exercise, note.payload as InsertWorkoutEntry);
      if (taipeiDayIndex(entry.date) < keyToDayIndex(board.weeks[board.weeks.length - 1].weekStart)) return "記在上週，不影響這週的名次";
      after = thisWeekTotal(withDrafts(board, [entry]));
      const c = cardioCredit(entry);
      if (c?.runShare != null && !c.estimated) extra = `跑的比例約 ${Math.round(c.runShare * 100)}%，算 ${Math.round(c.credit)} 分鐘有氧。`;
    } else {
      const others = board.currentEntries.filter((e) => e.exercise.name !== STEPS_EXERCISE);
      after = thisWeekTotal({ ...board, currentEntries: [...others, draftEntry(note.exercise, { exerciseId: note.exercise.id, value: note.daily * 7, weightFactor: 1 }, "steps")] });
    }
    const [r0, r1] = [rankAmong(before, past), rankAmong(after, past)];
    return `${extra}${signed(after - before)} 分，${r1 !== r0 ? `第 ${r0} 名變第 ${r1} 名` : `維持第 ${r1} 名`}`;
  }, [board, note]);

  const ready = note?.kind === "entry" || note?.kind === "steps";
  const save = async () => {
    if (!ready || saving) return;
    setSaving(true);
    try {
      if (note.kind === "steps") {
        const body = { exerciseId: note.exercise.id, value: note.daily * 7, weightFactor: 1, source: "manual" };
        // 已有手動值就改那一筆；目前是自動同步的就另存一筆，手動優先
        if (steps?.source === "manual") await apiRequest("PUT", `/api/entries/${steps.id}`, body);
        else await apiRequest("POST", "/api/entries", body);
        invalidateWorkoutData();
        toast({ title: "這週步數更新了", description: note.text });
      } else {
        const id = newEntryId();
        const { status } = await submitEntry(note.payload, displayLabel(note.exercise.name), id);
        if (status === "saved") invalidateWorkoutData();
        const undo = async () => {
          if (status === "queued") discardQueued(id);
          // 離線時記的可能已經同步上去，兩邊都清
          await apiRequest("DELETE", `/api/entries/${id}`).catch((e: Error) => {
            if (status === "saved") toast({ title: "復原失敗", description: e.message, variant: "destructive" });
          });
          invalidateWorkoutData();
        };
        toast({
          title: status === "saved" ? "記好了" : "先存在這台裝置，連線後自動同步",
          description: note.text,
          action: <ToastAction altText="復原" onClick={undo} data-testid="note-undo">復原</ToastAction>,
        });
      }
      onOpenChange(false);
    } catch (e) {
      toast({ title: "沒存成功", description: (e as Error).message, variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  const fullForm = (e: Exercise) => {
    onOpenChange(false);
    go(`/entries?addExercise=${e.id}`);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-testid="dialog-note">
        <DialogHeader>
          <DialogTitle>做了什麼，打一句話</DialogTitle>
          <DialogDescription>重訓打「動作 重量 次數 組數」，跑走打「分鐘 公里」。前面加「昨天」就記到昨天。</DialogDescription>
        </DialogHeader>
        <input
          className="f-field text-xl font-bold"
          value={line}
          onChange={(e) => setLine(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              save();
            }
          }}
          placeholder={samples[0] ?? "臥推 60 8 3"}
          aria-label="運動內容"
          autoFocus
          enterKeyHint="done"
          data-testid="note-input"
        />
        <div className="f-chips !mt-0">
          {samples.map((s) => (
            <button key={s} type="button" onClick={() => setLine(s)}>{s}</button>
          ))}
        </div>
        <div className="f-out" aria-live="polite" data-testid="note-out">
          {!note && <span className="f-mut">也可以用手機鍵盤的語音輸入</span>}
          {ready && (
            <>
              <strong>{note.text}</strong>
              <span className="f-mut">{effect}{note.kind === "entry" && note.hint ? `。${note.hint}` : ""}</span>
            </>
          )}
          {note?.kind === "incomplete" && (
            <>
              <strong>{displayLabel(note.exercise.name)}</strong>
              <span className="f-mut">{note.text}。上次是 {lastText(plan?.catalog, note.exercise.id)}</span>
            </>
          )}
          {note?.kind === "unknown" && (
            <>
              <strong>{note.near.length ? "是哪一個？" : `找不到「${note.name}」`}</strong>
              {note.near.length ? (
                <div className="f-chips">
                  {note.near.map((e) => (
                    <button key={e.id} type="button" className="!bg-[var(--sheet)]" onClick={() => setLine(line.replace(note.name, `${displayLabel(e.name)} `))}>{displayLabel(e.name)}</button>
                  ))}
                </div>
              ) : (
                <span className="f-mut">到「進步 › 動作清單」新增這個動作，或換個名字試試</span>
              )}
            </>
          )}
        </div>
        <button type="button" className="f-big !mt-0" disabled={!ready || saving} onClick={save} data-testid="note-save">{saving ? "存檔中" : "記下來"}</button>
        <button
          type="button"
          className="f-link justify-center"
          onClick={() => {
            if (note && "exercise" in note) fullForm(note.exercise);
            else {
              onOpenChange(false);
              go("/entries?new=1");
            }
          }}
          data-testid="note-full-form"
        >
          要記遞增組、備註或改時間，用完整表單
        </button>
      </DialogContent>
    </Dialog>
  );
}

function lastText(catalog: { exerciseId: string }[] | undefined, id: string): string {
  const p = (catalog as Parameters<typeof planText>[0][] | undefined)?.find((x) => x.exerciseId === id);
  return p?.daysSince != null ? planText(p) : "還沒做過";
}
