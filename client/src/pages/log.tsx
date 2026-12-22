import { useMemo, useState } from "react";
import { Link } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { displayLabel } from "@shared/labels";
import type { WorkoutEntryWithExercise } from "@shared/schema";
import { dayIndexToKey, keyToDayIndex, taipeiDayIndex } from "@shared/training/time";
import { STEPS_EXERCISE, type BoardWeek } from "@shared/training/week-board";
import { weekStartOf } from "@shared/training/week-score";
import { MUSCLE_FIELDS } from "@shared/training/recovery";
import { Loading, Split } from "@/components/v5/frame";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { useBoard } from "@/hooks/use-board";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, invalidateWorkoutData } from "@/lib/queryClient";
import { RUN_EXERCISES } from "@/lib/week-routes";
import { WEEKDAYS, int, score, setsText, shortDate, weekName } from "@/lib/week-text";

type Span = "week" | "month" | "quarter";
type Kind = "all" | "s" | "c" | "a";
const SPANS: [Span, string][] = [["week", "週"], ["month", "月"], ["quarter", "季"]];
const KINDS: [Kind, string][] = [["all", "總分"], ["s", "重訓"], ["c", "有氧"], ["a", "步數"]];

interface Group {
  key: string;
  name: string;
  weeks: BoardWeek[];
  total: number;
  sets: number;
  credit: number;
  steps: number | null;
  rank: number;
  /** 月／季回顧頁的參數 */
  period?: string;
}

const mean = (list: number[]) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : 0);
const stepsMean = (weeks: BoardWeek[]) => {
  const v = weeks.flatMap((w) => (w.dailySteps === null ? [] : [w.dailySteps]));
  return v.length ? mean(v) : null;
};

/** 週歸到它的星期四所在的月、季（跟月／季回顧同一個規則） */
function group(weeks: BoardWeek[], span: Span): Group[] {
  const map = new Map<string, Group>();
  for (const w of [...weeks].reverse()) {
    let key = w.weekStart;
    let name = shortDate(w.weekStart);
    let period: string | undefined;
    if (span !== "week") {
      const [y, m] = dayIndexToKey(keyToDayIndex(w.weekStart) + 3).split("-").map(Number);
      const q = Math.floor((m - 1) / 3) + 1;
      key = period = span === "month" ? `${y}-${String(m).padStart(2, "0")}` : `${y}-Q${q}`;
      name = `${y === new Date().getFullYear() ? "" : `${y}/`}${span === "month" ? `${m} 月` : `第${q}季`}`;
    }
    const g = map.get(key);
    if (g) g.weeks.push(w);
    else map.set(key, { key, name, period, weeks: [w], total: 0, sets: 0, credit: 0, steps: null, rank: 0 });
  }
  const out = Array.from(map.values()).map((g) => ({
    ...g,
    total: mean(g.weeks.map((w) => w.total)),
    sets: mean(g.weeks.map((w) => w.sets)),
    credit: mean(g.weeks.map((w) => w.credit)),
    steps: stepsMean(g.weeks),
  }));
  const value = (g: Group) => g.total;
  out.forEach((g) => (g.rank = 1 + out.filter((o) => value(o) > value(g)).length));
  return out;
}

export function entryText(e: WorkoutEntryWithExercise): string {
  const name = displayLabel(e.exercise.name);
  if (e.exercise.name === STEPS_EXERCISE) return `每天平均 ${int(e.value / 7)} 步${e.source === "auto" ? "（自動）" : ""}`;
  const unit = displayLabel(e.exercise.unit);
  const amount = Number(e.value.toFixed(1));
  if (RUN_EXERCISES.includes(e.exercise.name)) return `${name} ${amount} ${unit}${e.sets ? `・${e.sets} 公里` : ""}`;
  return `${name} ${e.loadKg ? `${e.loadKg} kg × ` : ""}${amount} ${unit}${e.sets ? ` × ${e.sets} 組` : ""}`;
}

export default function LogPage() {
  const { board, isError, refetch } = useBoard();
  const { data: entries } = useQuery<WorkoutEntryWithExercise[]>({ queryKey: ["/api/entries"] });
  const [span, setSpan] = useState<Span>("week");
  const [kind, setKind] = useState<Kind>("all");
  const [open, setOpen] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [limit, setLimit] = useState(26);

  const byWeek = useMemo(() => {
    const map = new Map<string, WorkoutEntryWithExercise[]>();
    for (const e of entries ?? []) {
      const k = dayIndexToKey(weekStartOf(taipeiDayIndex(e.date)));
      map.get(k)?.push(e) ?? map.set(k, [e]);
    }
    return map;
  }, [entries]);
  const groups = useMemo(() => (board ? group(board.weeks, span) : []), [board, span]);
  if (!board) return <Loading error={isError} onRetry={refetch} />;

  const word = q.trim();
  const hit = (e: WorkoutEntryWithExercise) =>
    displayLabel(e.exercise.name).includes(word) || e.exercise.name.includes(word) || (e.notes ?? "").includes(word) || MUSCLE_FIELDS.some((m) => (e.exercise[m.field] ?? 0) >= 20 && displayLabel(m.name).includes(word));
  const rows = groups.filter((g) => !word || g.weeks.some((w) => (byWeek.get(w.weekStart) ?? []).some(hit)));
  const max = {
    all: Math.max(1, ...board.weeks.flatMap((w) => w.days.map((d) => d.sets * 4 + d.credit))),
    s: Math.max(1, ...board.weeks.flatMap((w) => w.days.map((d) => d.sets))),
    c: Math.max(1, ...board.weeks.flatMap((w) => w.days.map((d) => d.credit))),
    a: Math.max(1, ...board.weeks.map((w) => w.dailySteps ?? 0)),
  };
  const avg = { sets: mean(board.weeks.map((w) => w.sets)), credit: mean(board.weeks.map((w) => w.credit)), steps: stepsMean(board.weeks) ?? 0 };

  const cell = (key: string | number, sets: number, credit: number) => (
    <span key={key}>
      {kind !== "c" && <i className="f-S" style={{ height: `${kind === "s" ? (sets / max.s) * 100 : ((sets * 4) / max.all) * 100}%` }} />}
      {kind !== "s" && <i className="f-C" style={{ height: `${kind === "c" ? (credit / max.c) * 100 : (credit / max.all) * 100}%` }} />}
    </span>
  );
  const stepCell = (w: BoardWeek) => <span key={w.weekStart}><i className="f-A" style={{ height: `${((w.dailySteps ?? 0) / max.a) * 100}%` }} /></span>;
  const cells = (g: Group) => {
    const list = [...g.weeks].reverse();
    if (kind === "a") return list.map(stepCell);
    if (span === "week") return g.weeks[0].days.map((d, i) => cell(i, d.sets, d.credit));
    return list.map((w) => cell(w.weekStart, w.sets / 3, w.credit / 3));
  };
  const value = (g: Group) => (kind === "all" ? score(g.total) : kind === "s" ? setsText(g.sets) : kind === "c" ? Math.round(g.credit) : g.steps === null ? "–" : int(g.steps));

  return (
    <Split
      layout="log"
      flood={
        <>
          <h1 className="f-title">每{span === "week" ? "週" : span === "month" ? "月" : "季"}一列</h1>
          <p className="mt-1.5">共 {board.weeks.length} 週。點一列看細節，跟平常的你比</p>
          <div className="f-seg" role="group" aria-label="期間">
            {SPANS.map(([k, t]) => <button key={k} type="button" aria-pressed={span === k} onClick={() => { setSpan(k); setOpen(null); }} data-testid={`log-span-${k}`}>{t}</button>)}
          </div>
          <div className="f-seg !mt-2" role="group" aria-label="看哪一種">
            {KINDS.map(([k, t]) => <button key={k} type="button" aria-pressed={kind === k} onClick={() => setKind(k)} data-testid={`log-kind-${k}`}>{t}</button>)}
          </div>
          <div className="mt-5 flex flex-wrap gap-x-5 text-[15px] underline underline-offset-4">
            <Link href="/entries" className="py-2">全部記錄</Link>
            <Link href="/report" className="py-2">週報告</Link>
            <Link href="/report/period" className="py-2">月／季回顧</Link>
            <Link href="/career" className="py-2">生涯</Link>
          </div>
        </>
      }
    >
      <input type="search" className="f-field mb-2" value={q} onChange={(e) => setQ(e.target.value)} placeholder="找動作或部位，例如 深蹲、胸" aria-label="找動作或部位" data-testid="log-search" />
      {rows.slice(0, limit).map((g) => (
        <div key={g.key}>
          <button type="button" className={`f-wr ${g.rank <= 3 ? "top" : ""}`} aria-expanded={open === g.key} onClick={() => setOpen(open === g.key ? null : g.key)} data-testid={`log-row-${g.key}`}>
            <b>{g.name}</b>
            <div className="f-cells" style={{ gridTemplateColumns: `repeat(${kind === "a" ? g.weeks.length : span === "week" ? 7 : g.weeks.length}, 1fr)` }} aria-hidden="true">{cells(g)}</div>
            <span className="f-num">{value(g)}</span>
            <span className="rk">第 {g.rank}</span>
          </button>
          {open === g.key && <Detail g={g} avg={avg} span={span} entries={span === "week" ? (byWeek.get(g.key) ?? []) : []} />}
        </div>
      ))}
      {!rows.length && <p className="f-mut py-6">{word ? "沒有符合的紀錄" : "還沒有紀錄"}</p>}
      {rows.length > limit && <button type="button" className="f-link" onClick={() => setLimit(limit + 52)} data-testid="log-more">再往前看（還有 {rows.length - limit} 列）</button>}
    </Split>
  );
}

function Detail({ g, avg, span, entries }: { g: Group; avg: { sets: number; credit: number; steps: number }; span: Span; entries: WorkoutEntryWithExercise[] }) {
  const { toast } = useToast();
  const [remove, setRemove] = useState<WorkoutEntryWithExercise | null>(null);
  const bar = (name: string, v: number | null, a: number, cls: string, text: string) => (
    <>
      <span>{name}</span>
      <div><i className={cls} style={{ width: `${a > 0 && v ? Math.min(100, (v / a) * 50) : 0}%` }} /><b /></div>
      <span>{v === null ? "沒有記錄" : text}</span>
    </>
  );
  const best = [...g.weeks].sort((a, b) => b.total - a.total)[0];
  const days = new Map<number, WorkoutEntryWithExercise[]>();
  for (const e of entries) {
    const d = taipeiDayIndex(e.date);
    days.get(d)?.push(e) ?? days.set(d, [e]);
  }
  const del = async (e: WorkoutEntryWithExercise) => {
    try {
      await apiRequest("DELETE", `/api/entries/${e.id}`);
      invalidateWorkoutData();
      toast({ title: "刪掉了", description: entryText(e) });
    } catch (err) {
      toast({ title: "沒刪成功", description: (err as Error).message, variant: "destructive" });
    }
  };
  return (
    <div className="f-det" data-testid="log-detail">
      <p className="f-mut mb-2.5">直線是你平常一週的量{span === "week" ? "" : "，數字是每週平均"}</p>
      <div className="f-cmp">
        {bar("重訓", g.sets, avg.sets, "f-S", `${setsText(g.sets)} 組`)}
        {bar("有氧", g.credit, avg.credit, "f-C", `${Math.round(g.credit)} 分`)}
        {bar("步數", g.steps, avg.steps, "f-A", `${int(g.steps ?? 0)} 步`)}
      </div>
      {span === "week" ? (
        <>
          {Array.from(days.keys()).sort((a, b) => b - a).map((d) => (
            <div key={d}>
              <p className="f-day">週{WEEKDAYS[(d + 3) % 7]} {shortDate(dayIndexToKey(d))}</p>
              <ul className="f-list !mt-0">
                {days.get(d)!.map((e) => (
                  <li key={e.id}>
                    <span className="min-w-0">{entryText(e)}{e.notes && <span className="f-mut block">{e.notes}</span>}</span>
                    <span className="flex shrink-0 gap-2">
                      <Link className="f-link" href={`/entries?edit=${e.id}`}>改</Link>
                      <button type="button" className="f-link" onClick={() => setRemove(e)} aria-label={`刪除 ${entryText(e)}`}>刪除</button>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
          <Link className="f-link mt-3" href={`/report?week=${g.key}`}>看這週的完整報告</Link>
        </>
      ) : (
        <>
          <p className="f-day">最好的一週：{weekName(best)}，{score(best.total)} 分</p>
          <Link className="f-link mt-2" href={`/report/period?type=${span}&key=${g.period}`}>看完整回顧</Link>
        </>
      )}
      <AlertDialog open={!!remove} onOpenChange={(o) => !o && setRemove(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>刪掉這筆記錄？</AlertDialogTitle>
            <AlertDialogDescription>{remove && entryText(remove)}。刪掉後不能復原，名次會跟著重算。</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>留著</AlertDialogCancel>
            <AlertDialogAction onClick={() => remove && del(remove)} data-testid="log-delete-confirm">刪掉</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
