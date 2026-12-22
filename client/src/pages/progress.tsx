import { useMemo, useState } from "react";
import { Link, useLocation } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { displayLabel } from "@shared/labels";
import type { WorkoutEntryWithExercise } from "@shared/schema";
import { estimateOneRepMax, isRepUnit, isStrengthExercise } from "@shared/training/load";
import { RUN_WALK_LEVELS, SESSIONS_PER_LEVEL, startingLevel } from "@shared/training/run-walk";
import { taipeiDayIndex } from "@shared/training/time";
import type { TodayMuscle } from "@shared/training/today-plan";
import { Loading, Split } from "@/components/v5/frame";
import { BodyMap } from "@/components/training/body-map";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { useBoard, useSettings } from "@/hooks/use-board";
import { useToast } from "@/hooks/use-toast";
import { useTodayPlan } from "@/hooks/use-training";
import { apiRequest, queryClient } from "@/lib/queryClient";

const HISTORY_DAYS = 168;

interface Move {
  id: string;
  name: string;
  last: string;
  daysAgo: number;
  points: number[];
  change: number;
}

/** 每個動作近 24 週的力量走勢：次數類用推估最大重量，其他用單組最好成績 */
function buildMoves(entries: WorkoutEntryWithExercise[], today: number): Move[] {
  const byEx = new Map<string, Map<number, { v: number; e: WorkoutEntryWithExercise }>>();
  for (const e of entries) {
    if (!isStrengthExercise(e.exercise) && e.exercise.category !== "核心") continue;
    const d = taipeiDayIndex(e.date);
    if (d <= today - HISTORY_DAYS || d > today || !(e.value > 0)) continue;
    const load = e.weightFactor ?? e.exercise.weightFactor;
    const v = isStrengthExercise(e.exercise) && isRepUnit(e.exercise.unit) ? estimateOneRepMax(load, e.value) : e.value;
    if (v === null) continue;
    const days = byEx.get(e.exerciseId) ?? new Map();
    const prev = days.get(d);
    if (!prev || v > prev.v) days.set(d, { v, e });
    byEx.set(e.exerciseId, days);
  }
  return Array.from(byEx.entries())
    .map(([id, days]) => {
      const keys = Array.from(days.keys()).sort((a, b) => a - b);
      const points = keys.map((k) => days.get(k)!.v);
      const { e } = days.get(keys[keys.length - 1])!;
      return {
        id,
        name: displayLabel(e.exercise.name),
        last: `${e.loadKg ? `${e.loadKg} kg × ` : ""}${Number(e.value.toFixed(1))} ${displayLabel(e.exercise.unit)}`,
        daysAgo: today - keys[keys.length - 1],
        points,
        change: points[0] > 0 ? Math.round((points[points.length - 1] / points[0] - 1) * 100) : 0,
      };
    })
    .sort((a, b) => a.daysAgo - b.daysAgo || b.points.length - a.points.length);
}

function Spark({ points }: { points: number[] }) {
  const [W, H] = [88, 36];
  const lo = Math.min(...points);
  const hi = Math.max(...points);
  const xy = points.map((v, i) => [points.length > 1 ? (i / (points.length - 1)) * W : W, H - 4 - (hi > lo ? (v - lo) / (hi - lo) : 0.5) * (H - 8)]);
  const [x, y] = xy[xy.length - 1];
  return (
    <svg viewBox={`0 0 ${W} ${H}`} aria-hidden="true">
      <polyline points={xy.map((p) => p.map((n) => n.toFixed(1)).join()).join(" ")} fill="none" stroke="var(--s)" strokeWidth="2.5" strokeLinejoin="round" />
      <circle cx={x} cy={y} r="4" fill="var(--s)" />
    </svg>
  );
}

function muscleText(m: TodayMuscle): string {
  const when = m.daysSince === null ? "很久沒練" : m.daysSince === 0 ? "今天練過" : `${m.daysSince} 天前練過`;
  const what = m.status === "fatigued" ? "最近練得多，先休息" : m.status === "due" ? "該練了" : "恢復中，可以練";
  return `${displayLabel(m.name)}：${when}，${what}`;
}

export default function ProgressPage() {
  const { board, isError, refetch } = useBoard();
  const { data: settings } = useSettings();
  const { data: plan } = useTodayPlan();
  const { data: entries } = useQuery<WorkoutEntryWithExercise[]>({ queryKey: ["/api/entries"] });
  const [, go] = useLocation();
  const { toast } = useToast();
  const [ask, setAsk] = useState<number | null>(null);
  const [all, setAll] = useState(false);
  const [muscle, setMuscle] = useState<string | null>(null);
  const moves = useMemo(() => buildMoves(entries ?? [], taipeiDayIndex(new Date())), [entries]);
  if (!board) return <Loading error={isError} onRetry={refetch} />;

  const level = settings?.runWalkLevel ?? startingLevel(board.runWalk.map((r) => r.runShare));
  const done = settings?.runWalkDone ?? 0;
  const [run, walk] = RUN_WALK_LEVELS[level];
  const next = RUN_WALK_LEVELS[level + 1];
  const tired = board.fatigue.zone === "high" || board.fatigue.zone === "over";
  const setLevel = async (n: number) => {
    try {
      await apiRequest("POST", "/api/settings/run-walk", { level: n, done: 0 });
      queryClient.invalidateQueries({ queryKey: ["/api/settings"] });
    } catch (e) {
      toast({ title: "沒改成功", description: (e as Error).message, variant: "destructive" });
    }
  };
  const levelText = (n: number) => (RUN_WALK_LEVELS[n][1] ? `跑 ${RUN_WALK_LEVELS[n][0]} 分、走 ${RUN_WALK_LEVELS[n][1]} 分` : `不停跑 ${RUN_WALK_LEVELS[n][0]} 分`);
  const shown = all ? moves : moves.slice(0, 8);
  const muscles = plan?.muscles ?? [];
  const byMuscle = new Map(muscles.map((m) => [m.name, m]));

  return (
    <>
      <Split
        flood={
          <>
            <h1 className="f-title">{next ? <>從跑 {run} 走 {walk}<br />到連續跑 30 分</> : "已經能連續跑 30 分"}</h1>
            <p className="mt-2">
              {!next ? "維持就很好，想更快就慢慢加速度" : tired ? "這幾天偏累，先不加量，維持這一階" : done >= SESSIONS_PER_LEVEL ? "次數夠了，下次完成就升階" : `再完成 ${SESSIONS_PER_LEVEL - done} 次，就升到${levelText(level + 1)}`}
            </p>
            <div className="f-stair">
              {RUN_WALK_LEVELS.map(([r, w], i) => (
                <button key={i} type="button" className={i < level ? "done" : i === level ? "cur" : ""} style={{ height: `${32 + i * 8.5}%` }} onClick={() => i !== level && setAsk(i)} aria-label={levelText(i)} aria-current={i === level ? "step" : undefined} data-testid={`stair-${i}`}>
                  <span className="f-num">{r}</span>{w ? `走${w}` : "不停"}
                </button>
              ))}
            </div>
            <p className="mt-2 text-[13px]">大字是每輪跑幾分鐘，點一階可以改進度</p>
          </>
        }
      >
        <h2>每個動作的力量</h2>
        <p className="f-mut">線是近 24 週的推估最大重量，點進去看完整統計</p>
        {shown.map((m) => (
          <button key={m.id} type="button" className="f-mv text-left" onClick={() => go(`/exercises/${m.id}/stats`)} data-testid={`move-${m.id}`}>
            <span className="min-w-0"><strong>{m.name}</strong><span className="f-mut">{m.daysAgo === 0 ? "今天" : `${m.daysAgo} 天前`} {m.last}</span></span>
            <Spark points={m.points} />
            <span className="f-num">{m.points.length > 1 ? `${m.change > 0 ? "+" : ""}${m.change}%` : "–"}</span>
          </button>
        ))}
        {entries && !moves.length && <p className="f-mut py-4">近 24 週沒有重訓紀錄</p>}
        {moves.length > 8 && !all && <button type="button" className="f-link" onClick={() => setAll(true)}>全部 {moves.length} 個動作</button>}

        <h2>這週練到哪</h2>
        <p className="f-mut">直線是每個部位的維持量，點人體看上次什麼時候練</p>
        <div className="mt-4 grid items-center gap-6 sm:grid-cols-[180px_1fr]">
          <div>
            <BodyMap className="mx-auto h-56 w-auto" classFor={(m) => `muscle-${byMuscle.get(m)?.status ?? "due"}`} labelFor={(m) => (byMuscle.has(m) ? muscleText(byMuscle.get(m)!) : m)} selected={muscle} onSelect={(m) => setMuscle(m === muscle ? null : m)} />
            <p className="f-mut mt-2 min-h-10 text-center" aria-live="polite">
              {muscle && byMuscle.has(muscle) ? muscleText(byMuscle.get(muscle)!) : (
                <span className="flex justify-center gap-3">
                  {[["muscle-due", "該練"], ["muscle-ok", "恢復中"], ["muscle-fatigued", "先休息"]].map(([c, t]) => (
                    <span key={c} className="flex items-center gap-1"><svg width="10" height="10" aria-hidden="true"><circle cx="5" cy="5" r="5" className={c} /></svg>{t}</span>
                  ))}
                </span>
              )}
            </p>
          </div>
          <div className="f-cmp">
            {muscles.map((m) => (
              <MuscleRow key={m.name} m={m} />
            ))}
          </div>
        </div>
        <h2>動作</h2>
        <div className="f-chips"><Link href="/exercises">動作清單</Link><Link href="/analysis">完整分析</Link></div>
      </Split>
      <AlertDialog open={ask !== null} onOpenChange={(o) => !o && setAsk(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>改到{ask !== null && levelText(ask)}？</AlertDialogTitle>
            <AlertDialogDescription>下次跑走就照這一階，完成次數從 0 開始算。</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>先不要</AlertDialogCancel>
            <AlertDialogAction onClick={() => ask !== null && setLevel(ask)} data-testid="stair-confirm">改過去</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

function MuscleRow({ m }: { m: TodayMuscle }) {
  return (
    <>
      <span>{displayLabel(m.name)}</span>
      <div><i className={m.name === "有氧" ? "f-C" : "f-S"} style={{ width: `${Math.min(100, (m.weekSets / m.weekTarget) * 50)}%` }} /><b /></div>
      <span>{m.weekSets}／{m.weekTarget} {m.name === "有氧" ? "分" : "組"}</span>
    </>
  );
}
