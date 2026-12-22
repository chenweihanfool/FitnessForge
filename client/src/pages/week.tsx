import { useMemo, useState } from "react";
import { Link } from "wouter";
import { FATIGUE_RULES } from "@shared/training/fatigue";
import { RUN_WALK_LEVELS, startingLevel } from "@shared/training/run-walk";
import { dayIndexToDate, dayIndexToKey, keyToDayIndex } from "@shared/training/time";
import type { PlanItem, TodayPlan } from "@shared/training/today-plan";
import type { WeekBoard } from "@shared/training/week-board";
import { DayEntriesDialog } from "@/components/dashboard/day-entries-dialog";
import { Loading, Split } from "@/components/v5/frame";
import { Race } from "@/components/v5/race";
import { WalkScreen, startRunWalk } from "@/components/v5/run-walk";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useBoard, useSettings } from "@/hooks/use-board";
import { useTodayPlan } from "@/hooks/use-training";
import { planText } from "@/lib/plan-text";
import { setRunWalk, useRunWalk } from "@/lib/run-walk-store";
import { readChoice, saveChoice } from "@/lib/today-choice";
import { buildRoutes, type Choice, type Route } from "@/lib/week-routes";
import { WEEKDAYS, ZONE_TEXT, int, score, setsText, shortDate, signed, weekName } from "@/lib/week-text";
import { openWorkout, startWorkout, useWorkout } from "@/lib/workout-store";

const MAX_ITEMS = 12;
const MAX_SETS = 10;
const COLOR = { strength: "var(--s)", run: "var(--c)", walk: "var(--a)" } as const;

export default function WeekPage() {
  const { board, exercises, isError, refetch } = useBoard();
  const plan = useTodayPlan();
  if (!board || !plan.data || !exercises.size) {
    const empty = board && plan.data && exercises.size === 0;
    return empty ? <NoExercises /> : <Loading error={isError || plan.isError} onRetry={() => { refetch(); plan.refetch(); }} />;
  }
  return <Week key={board.today} board={board} plan={plan.data} exercises={exercises} />;
}

function NoExercises() {
  return (
    <Split flood={<h1 className="f-title">先建立動作</h1>}>
      <p>還沒有任何運動項目。新增幾個常做的動作，或匯入舊資料，這裡就會開始算名次。</p>
      <div className="f-chips"><Link href="/exercises">新增動作</Link><Link href="/import">匯入資料</Link></div>
    </Split>
  );
}

function routeTitle(r: Route) {
  if (r.kind === "strength") return r.sets ? `重訓 ${r.sets} 組` : "重訓";
  if (r.kind === "run") return `跑走 ${r.minutes} 分鐘`;
  return `散步 ${int(r.steps)} 步`;
}

function Week({ board, plan, exercises }: { board: WeekBoard; plan: TodayPlan; exercises: Parameters<typeof buildRoutes>[0]["exercises"] }) {
  const [choice, setChoice] = useState<Choice[] | null>(() => readChoice(board.today));
  const [picked, setPicked] = useState<Route["kind"] | null>(null);
  const [picker, setPicker] = useState<{ replace: string | null } | null>(null);
  const [warn, setWarn] = useState<Route | null>(null);
  const [day, setDay] = useState<{ date: string; name: string } | null>(null);
  const [walking, setWalking] = useState(false);
  const { data: settings } = useSettings();
  const { session } = useWorkout();
  const { run } = useRunWalk();

  const level = settings?.runWalkLevel ?? startingLevel(board.runWalk.map((r) => r.runShare));
  const runId = useMemo(() => Array.from(exercises.values()).find((e) => e.name === board.runWalk[0]?.name)?.id, [exercises, board]);
  const R = useMemo(() => buildRoutes({ board, plan, exercises, choice, level, runExerciseId: runId }), [board, plan, exercises, choice, level, runId]);

  const f = board.fatigue;
  const week = board.weeks[board.weeks.length - 1];
  const tired = f.zone === "high" || f.zone === "over";
  const usable = R.routes.filter((r) => !(r.kind === "strength" && !r.sets));
  const current = R.routes.find((r) => r.kind === picked) ?? (tired ? R.routes.find((r) => r.kind === "walk")! : usable.find((r) => !r.heavy) ?? R.routes[0]);
  const walk = R.routes.find((r) => r.kind === "walk")!;
  const strength = R.routes.find((r) => r.kind === "strength")!;
  const items = strength.kind === "strength" ? strength.items : [];

  const todayIdx = keyToDayIndex(board.today);
  const dow = (todayIdx + 3) % 7;
  const didToday = week.days[dow].sets > 0 || week.days[dow].credit > 0;

  const save = (next: Choice[] | null) => {
    setChoice(next);
    saveChoice(board.today, next);
  };
  const asChoice = () => items.map((p) => ({ id: p.exerciseId, sets: p.sets.length }));
  const setCount = (id: string, delta: number) =>
    save(asChoice().map((c) => (c.id === id ? { ...c, sets: Math.min(MAX_SETS, c.sets + delta) } : c)).filter((c) => c.sets > 0));
  const pick = (p: PlanItem) => {
    const now = asChoice();
    const c = { id: p.exerciseId, sets: p.sets.length };
    save(picker?.replace ? now.map((x) => (x.id === picker.replace ? c : x)) : [...now, c]);
    setPicker(null);
  };
  const begin = (r: Route) => {
    setWarn(null);
    if (r.kind === "walk") return setWalking(true);
    if (r.kind === "run") return startRunWalk(r);
    save(null);
    startWorkout(r.items, plan.muscles);
  };
  const choose = (r: Route) => {
    setPicked(r.kind);
    if (r.heavy) setWarn(r);
  };

  const lead = (() => {
    const beats = current.rank < R.rank ? R.past[current.rank - 1] : null;
    if (beats) return `做完「${routeTitle(current)}」會到第 ${current.rank} 名，超過 ${weekName(beats)}`;
    if (R.rank === 1) return `${R.past.length ? "已經是最好的一週" : "第一週，從這裡開始"}${tired ? "，今天可以放心休息" : ""}`;
    return `離第 ${R.rank - 1} 名還差 ${score(R.target!.total - R.total)} 分`;
  })();
  const roomText =
    f.zone === "insufficient"
      ? `累積滿 28 天記錄才會算，目前 ${f.historyDays} 天`
      : (f.roomToday ?? 0) >= FATIGUE_RULES.minutesPerSet
        ? `今天還能練 ${Math.floor(f.roomToday! / FATIGUE_RULES.minutesPerSet)} 組，或快走 ${f.roomToday} 分鐘`
        : f.restDays
          ? `休息約 ${f.restDays} 天會恢復，今天適合散步`
          : "今天的量夠了，想動就散步";
  const daysLeft = 6 - dow;

  return (
    <>
      <Split
        flood={
          <>
            <div className="f-row">
              <b>{shortDate(board.today)} 週{WEEKDAYS[dow]}</b>
              <span>{daysLeft === 0 ? "這週最後一天" : `這週還有 ${daysLeft + 1} 天，含今天`}</span>
            </div>
            <h1 className="f-rank f-num" data-testid="week-rank"><span>{R.rank}</span><small>名／{board.weeks.length} 週</small></h1>
            <p className="f-lead" data-testid="week-lead">{lead}</p>
            <Race past={R.past} value={current.total} />
            <div className="f-fat" data-testid="week-fatigue">
              <span className="f-num">{f.index ?? "–"}</span>
              <div>
                <div className="f-gauge" style={{ "--v": `${f.index ?? 0}%` } as React.CSSProperties} />
                <b>疲勞：{ZONE_TEXT[f.zone]}</b>。{roomText}
              </div>
            </div>
          </>
        }
      >
        {session && session.phase !== "done" && (
          <button type="button" className="f-banner" onClick={openWorkout} data-testid="button-resume-workout"><span>重訓還沒做完</span><b>接著做</b></button>
        )}
        {run && (
          <button type="button" className="f-banner" onClick={() => setRunWalk(run, true)} data-testid="button-resume-run"><span>{run.endedAt ? "上次跑走還沒存" : "跑走進行中"}</span><b>回去看</b></button>
        )}
        <h2>{didToday ? "還想再往前" : "今天走哪條路"}</h2>
        {R.routes.map((r) => (
          <button
            key={r.kind}
            type="button"
            className="f-way"
            style={{ "--k": COLOR[r.kind] } as React.CSSProperties}
            aria-pressed={r.kind === current.kind}
            onClick={() => choose(r)}
            data-testid={`route-${r.kind}`}
          >
            <strong>{routeTitle(r)}</strong>
            <span className="f-num">{(r.kind === "walk" && !r.known) || (r.kind === "strength" && !r.sets) ? "–" : signed(r.gain)}</span>
            <span className="f-mut">
              {r.kind === "strength"
                ? r.items.map((p) => p.name).join("、") || "自己挑動作"
                : r.kind === "run"
                  ? RUN_WALK_LEVELS[r.level][1]
                    ? `跑 ${RUN_WALK_LEVELS[r.level][0]} 分、走 ${RUN_WALK_LEVELS[r.level][1]} 分，共 ${r.rounds} 輪`
                    : "不停地跑"
                  : r.known
                    ? `約 ${Math.round(r.steps / 100)} 分鐘，不增加疲勞`
                    : "這週步數還沒進來，之後會補上分數"}
            </span>
            <span className="to">{r.rank < R.rank ? `到第 ${r.rank} 名` : r.gain < 0.05 ? "" : R.rank === 1 ? "拉大領先" : "名次不變"}</span>
            {r.heavy && <span className="warn">今天做這個會太累，先不建議</span>}
          </button>
        ))}

        {current.kind === "strength" && (
          <>
            <ul className="f-list">
              {items.map((p) => (
                <li key={p.exerciseId} data-testid={`today-item-${p.exerciseId}`}>
                  <div className="min-w-0">
                    <b>{p.name}</b>
                    <p className="f-mut">{planText(p, false)}・{p.advice.kind === "repeat" ? p.reason : p.advice.text}</p>
                    <button type="button" className="f-link !px-0" onClick={() => setPicker({ replace: p.exerciseId })} data-testid={`today-swap-${p.exerciseId}`}>換一個</button>
                  </div>
                  <div className="f-step">
                    <button type="button" onClick={() => setCount(p.exerciseId, -1)} aria-label={p.sets.length === 1 ? `拿掉${p.name}` : `${p.name}少一組`}>−</button>
                    <output className="f-num">{p.sets.length}</output>
                    <button type="button" onClick={() => setCount(p.exerciseId, 1)} disabled={p.sets.length >= MAX_SETS || p.mode === "distance"} aria-label={`${p.name}多一組`}>+</button>
                  </div>
                </li>
              ))}
            </ul>
            {!items.length && <p className="f-mut mt-3">目前沒有特別該補的動作，想練的話自己挑幾個。</p>}
            <div className="f-chips">
              {items.length < MAX_ITEMS && <button type="button" onClick={() => setPicker({ replace: null })} data-testid="today-add">加動作</button>}
              {choice && <button type="button" onClick={() => save(null)} data-testid="today-reset">回到建議</button>}
            </div>
          </>
        )}

        <button
          type="button"
          className="f-big"
          disabled={(current.kind === "strength" && !current.sets) || (current.kind === "run" && !!run) || (current.kind === "strength" && !!session && session.phase !== "done")}
          onClick={() => (current.heavy ? setWarn(current) : begin(current))}
          data-testid="button-start"
        >
          {{ strength: "開始重訓", run: "開始跑走", walk: "出門散步" }[current.kind]}
        </button>

        <h2>這週做了什麼</h2>
        <div className="f-week">
          {week.days.map((d, i) => {
            const key = dayIndexToKey(todayIdx - dow + i);
            const did = d.sets > 0 || d.credit > 0;
            return (
              <button
                key={key}
                type="button"
                className={i === dow ? "today" : ""}
                disabled={i > dow}
                onClick={() => setDay({ date: dayIndexToDate(todayIdx - dow + i).toISOString(), name: `週${WEEKDAYS[i]}` })}
                aria-label={`週${WEEKDAYS[i]}${did ? `，${setsText(d.sets)} 組，有氧 ${Math.round(d.credit)} 分` : i > dow ? "，還沒到" : "，沒有運動"}`}
                data-testid={`week-day-${i}`}
              >
                <DayColumn sets={d.sets} credit={d.credit} />
                {WEEKDAYS[i]}
              </button>
            );
          })}
        </div>
        <p className="f-mut mt-3">
          正式組 {setsText(week.sets)}・有氧 {Math.round(week.credit)} 分・{week.dailySteps === null ? "步數還沒進來" : `每天 ${int(week.dailySteps)} 步`}
        </p>
        <h2>想看更細</h2>
        <div className="f-chips">
          <Link href="/analysis" data-testid="link-analysis">完整分析</Link>
          <Link href={`/report?week=${week.weekStart}`}>這週的報告</Link>
        </div>
      </Split>

      <Dialog open={!!picker} onOpenChange={(o) => !o && setPicker(null)}>
        <DialogContent data-testid="dialog-today-picker">
          <DialogHeader>
            <DialogTitle>{picker?.replace ? `把${items.find((p) => p.exerciseId === picker.replace)?.name ?? "這個"}換成` : "加哪個動作"}</DialogTitle>
            <DialogDescription>份量會照你的紀錄帶入</DialogDescription>
          </DialogHeader>
          <ul className="divide-y">
            {sortForPicker(plan.catalog.filter((p) => exercises.has(p.exerciseId) && !items.some((i) => i.exerciseId === p.exerciseId)), items.find((p) => p.exerciseId === picker?.replace)).map((p) => (
              <li key={p.exerciseId}>
                <button type="button" className="w-full py-3 text-left hover-elevate" onClick={() => pick(p)} data-testid={`picker-${p.exerciseId}`}>
                  <p className="font-bold">{p.name}</p>
                  <p className="f-mut">{planText(p)}，{p.reason}</p>
                </button>
              </li>
            ))}
          </ul>
        </DialogContent>
      </Dialog>

      <Dialog open={!!warn} onOpenChange={(o) => !o && setWarn(null)}>
        <DialogContent data-testid="dialog-heavy">
          <DialogHeader>
            <DialogTitle>今天先不要比較好</DialogTitle>
            <DialogDescription>
              {warn && routeTitle(warn)}做完，疲勞會到 {FATIGUE_RULES.high} 以上（偏累）。改成散步不增加疲勞
              {walk.kind === "walk" && walk.known && walk.gain >= 0.05 ? `，走 ${int(walk.steps)} 步也能加 ${score(walk.gain)} 分` : ""}。
            </DialogDescription>
          </DialogHeader>
          <button type="button" className="f-big !mt-0" onClick={() => { setPicked("walk"); begin(walk); }}>改散步</button>
          <button type="button" className="f-link justify-center" onClick={() => warn && begin(warn)} data-testid="heavy-anyway">還是要做{warn?.kind === "run" ? "跑走" : "重訓"}</button>
        </DialogContent>
      </Dialog>

      <DayEntriesDialog date={day?.date ?? null} dayName={day?.name ?? ""} onClose={() => setDay(null)} />
      {walking && walk.kind === "walk" && <WalkScreen steps={walk.steps} known={walk.known} onClose={() => setWalking(false)} />}
    </>
  );
}

export function DayColumn({ sets, credit }: { sets: number; credit: number }) {
  return (
    <div className="f-col" aria-hidden="true">
      <i className="f-S" style={{ height: Math.min(28, sets * 1.8) }} />
      <i className="f-C" style={{ height: Math.min(22, credit * 0.32) }} />
    </div>
  );
}

/** 換動作時，練到同樣肌群的排前面；其餘依多久沒練 */
function sortForPicker(list: PlanItem[], target?: PlanItem): PlanItem[] {
  const overlap = (p: PlanItem) => (target ? p.muscles.reduce((s, m) => s + Math.min(m.pct, target.muscles.find((t) => t.name === m.name)?.pct ?? 0), 0) : 0);
  return [...list].sort((a, b) => overlap(b) - overlap(a) || (b.daysSince ?? -1) - (a.daysSince ?? -1) || a.name.localeCompare(b.name, "zh-Hant"));
}
