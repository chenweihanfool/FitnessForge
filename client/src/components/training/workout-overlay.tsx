import { useEffect, useMemo, useRef, useState } from "react";
import { Volume2, VolumeX } from "lucide-react";
import { displayLabel } from "@shared/labels";
import { draftEntry, fatigueWith, fatigueWithout, pastWeeks, thisWeekTotal, type WeekBoard } from "@shared/training/week-board";
import type { WorkoutEntryWithExercise } from "@shared/schema";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { FinishBody, LiveScore, Passed, climbOf, useJustPassed, type Climb } from "@/components/v5/finish";
import { BodyMap } from "@/components/training/body-map";
import { useGuidedEngine, useWakeLock } from "@/components/training/guided-engine";
import { addRestSeconds, getRestState, readRestSeconds, restRemainingMs, setRestToastQuiet, stopRest, useRestTimerState } from "@/components/training/rest-timer";
import { speak, speakFreeText, stopSpeaking, voiceSupported } from "@/components/training/voice";
import { useBoard } from "@/hooks/use-board";
import { addSet, completeCurrent, currentSet, isTimedUnit, startTimed, stopTimed, timedRemainingMs, type GuidedState } from "@/lib/guided-session";
import { formatRemaining } from "@/lib/rest-timer";
import { VOICE_KEY, readVoiceEnabled } from "@/lib/voice-count";
import { closeWorkout, dispatchWorkout, minimizeWorkout, useWorkout } from "@/lib/workout-store";
import {
  adjustFromCurrent,
  canPostpone,
  currentItem,
  endWorkout,
  nextTodoIndex,
  postponeCurrent,
  skipCurrent,
  startNext,
  summarize,
  toWorkoutPayload,
  updateGuided,
  type SessionItem,
  type WorkoutSession,
} from "@/lib/workout-session";

// 整場跟練的全螢幕畫面：一份清單接著做到完，名次跟著每一組更新，最後是爬升畫面。
// 流程規則在 lib/workout-session.ts。

const MAX_SETS = 20;

export function WorkoutOverlay() {
  const { session, open } = useWorkout();
  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    setRestToastQuiet(true);
    return () => {
      setRestToastQuiet(false);
      document.body.style.overflow = prev;
    };
  }, [open]);
  if (!session || !open) return null;
  return session.phase === "done" ? <Summary session={session} /> : <Active session={session} />;
}

const setText = (weight: number, reps: number, unit: string, distance: boolean) =>
  distance ? `${reps} ${unit}${weight > 0 ? `・${weight} 公里` : ""}` : `${weight > 0 ? `${weight} kg × ` : ""}${reps} ${unit}`;

/** 這場做到目前為止的分數變化；已存檔的動作不重複算 */
function useClimb(session: WorkoutSession): { climb: Climb; board: WeekBoard; entries: WorkoutEntryWithExercise[] } | null {
  const { board, exercises } = useBoard();
  return useMemo(() => {
    if (!board) return null;
    const exclude = new Set(session.items.map((i) => i.entryId));
    const entries = session.items.flatMap((i) => {
      const ex = exercises.get(i.plan.exerciseId);
      const payload = i.status === "skipped" ? null : toWorkoutPayload(i);
      return ex && payload ? [draftEntry(ex, payload, i.entryId)] : [];
    });
    const from = thisWeekTotal(board, { exclude });
    return { climb: climbOf(pastWeeks(board), from, thisWeekTotal(board, { exclude, entries })), board, entries };
  }, [board, exercises, session]);
}

function Active({ session }: { session: WorkoutSession }) {
  useWakeLock();
  const [askExit, setAskExit] = useState(false);
  const [voiceOn, setVoiceOn] = useState(readVoiceEnabled);
  const live = useClimb(session);
  const between = session.phase === "between";
  const item = currentItem(session)!;
  const upcoming = session.items[nextTodoIndex(session)];
  const active = session.items.filter((i) => i.status !== "skipped");
  const totalSets = active.reduce((n, i) => n + (i.status === "done" ? doneOf(i) : i.guided.sets.length), 0);
  const doneSets = active.reduce((n, i) => n + doneOf(i), 0);
  const passed = useJustPassed(live?.climb ?? null, doneSets);
  const resting = between || item.guided.phase === "rest";

  return (
    <div className={`f-full ${resting ? "flip" : ""}`} tabIndex={-1} role="dialog" aria-modal="true" aria-label="整場跟練" data-testid="workout-overlay">
      {resting && <RestFill />}
      <div className="f-top">
        <button type="button" className="txt" onClick={() => setAskExit(true)} data-testid="workout-exit">離開</button>
        <span data-testid="workout-progress">{resting ? `做完 ${doneSets} 組，共 ${totalSets} 組` : `第 ${doneSets + 1} 組，共 ${totalSets} 組`}</span>
        {voiceSupported() ? (
          <button
            type="button"
            className="grid place-items-center"
            aria-label={voiceOn ? "關閉語音" : "開啟語音"}
            aria-pressed={voiceOn}
            onClick={() => {
              const on = !voiceOn;
              setVoiceOn(on);
              localStorage.setItem(VOICE_KEY, on ? "1" : "0");
              if (on) speak("語音讀秒已開啟");
              else stopSpeaking();
            }}
            data-testid="workout-voice"
          >
            {voiceOn ? <Volume2 className="h-6 w-6" /> : <VolumeX className="h-6 w-6 opacity-60" />}
          </button>
        ) : (
          <span className="w-11" />
        )}
      </div>
      <div className="f-dots" aria-hidden="true">
        {active.flatMap((i, n) => [
          ...(n ? [<i key={`g${i.entryId}`} className="gap" />] : []),
          ...(i.status === "done" ? i.guided.sets.filter((s) => s.actual !== null) : i.guided.sets).map((s, k) => <i key={`${i.entryId}-${k}`} className={s.actual !== null ? "d" : ""} />),
        ])}
      </div>

      {between && upcoming ? (
        <Between session={session} passed={<Passed weeks={passed} />} live={live && <LiveScore climb={live.climb} />} />
      ) : (
        <Working key={item.entryId} session={session} passed={<Passed weeks={passed} />} live={live && <LiveScore climb={live.climb} />} />
      )}

      <AlertDialog open={askExit} onOpenChange={setAskExit}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>要離開訓練嗎？</AlertDialogTitle>
            <AlertDialogDescription>先離開會留著進度，從「這週」可以接著做。結束的話，做完的組會存檔。</AlertDialogDescription>
          </AlertDialogHeader>
          <div className="flex flex-col gap-2">
            <button type="button" className="f-big !mt-0" onClick={minimizeWorkout} data-testid="workout-minimize">先離開，等一下繼續</button>
            <button
              type="button"
              className="f-link justify-center"
              onClick={() => {
                setAskExit(false);
                dispatchWorkout((s) => endWorkout(s, Date.now()));
              }}
              data-testid="workout-end"
            >
              {doneSets > 0 ? "結束並看結果" : "取消這次訓練"}
            </button>
            <AlertDialogCancel className="mt-0">回到訓練</AlertDialogCancel>
          </div>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

const doneOf = (i: SessionItem) => i.guided.sets.filter((s) => s.actual !== null).length;

/** 休息剩多少，背景就退多少 */
function RestFill() {
  const rest = useRestTimerState();
  const full = useRef(readRestSeconds() * 1000);
  const [, tick] = useState(0);
  useEffect(() => {
    const id = window.setInterval(() => tick((n) => n + 1), 250);
    return () => window.clearInterval(id);
  }, []);
  const left = restRemainingMs(rest, Date.now());
  full.current = Math.max(full.current, left);
  return <div className="f-fill" style={{ transform: `scaleY(${left / Math.max(1, full.current)})` }} />;
}

function Dial({ label, value, unit, step, canAdjust, onStep, testId }: { label: string; value: number; unit: string; step: number; canAdjust: boolean; onStep: (d: number) => void; testId: string }) {
  return (
    <div>
      <div className={`f-num ${String(value).length > 3 ? "long" : ""}`} data-testid={testId}>{value}<small>{unit}</small></div>
      {canAdjust && (
        <div className="f-adj">
          <button type="button" onClick={() => onStep(-step)} aria-label={`${label}減少`} data-testid={`${testId}-minus`}>−</button>
          <button type="button" onClick={() => onStep(step)} aria-label={`${label}增加`} data-testid={`${testId}-plus`}>+</button>
        </div>
      )}
    </div>
  );
}

interface PartProps {
  session: WorkoutSession;
  passed: React.ReactNode;
  live: React.ReactNode;
}

function Working({ session, passed, live }: PartProps) {
  const item = currentItem(session)!;
  const { plan, guided } = item;
  const timed = isTimedUnit(plan.unit);
  const distance = plan.mode === "distance";
  const unit = timed ? "秒" : plan.unit || "下";
  const update = (fn: (g: GuidedState) => GuidedState) => dispatchWorkout((s) => updateGuided(s, fn, Date.now()));

  // 要排在報「第 1 組」之前，所以放在 useGuidedEngine 前面
  useEffect(() => {
    if (guided.phase === "ready") speakFreeText(plan.name);
  }, []);
  const { now, rest } = useGuidedEngine({ session: guided, update, timed, unit: plan.unit, announceKey: item.entryId });

  const set = currentSet(guided)!;
  const nextSet = guided.sets[guided.index + 1];
  const addOne = () =>
    update((g) => {
      const last = g.sets[g.sets.length - 1];
      return g.sets.length >= MAX_SETS ? g : addSet(g, { weight: last.weight, target: last.target });
    });

  if (guided.phase === "rest") {
    return (
      <>
        <div className="f-mid">
          {passed}
          <div className="f-num f-clock" data-testid="workout-rest">{formatRemaining(restRemainingMs(rest, now))}</div>
          {nextSet && (
            <p data-testid="workout-next-set">
              接下來 <b>{plan.name}</b> 第 {guided.index + 2} 組<br />
              {setText(nextSet.weight, nextSet.target, unit, distance)}
            </p>
          )}
        </div>
        {live}
        <RestButtons />
      </>
    );
  }

  const ready = guided.phase === "ready";
  return (
    <>
      <div className="f-mid">
        <h1 data-testid="workout-exercise">{plan.name}</h1>
        <p data-testid="workout-set">
          {distance ? "目標" : `第 ${guided.index + 1} 組，共 ${guided.sets.length} 組`}・<span data-testid="workout-advice">{plan.advice.text}</span>
        </p>
        {ready ? (
          <div className={`f-pair ${plan.mode === "sets" ? "one" : ""}`}>
            {plan.mode !== "sets" && (
              <Dial label={distance ? "距離" : "外加負重"} value={set.weight} unit={distance ? "公里" : "kg"} step={distance ? 0.5 : 2.5} canAdjust onStep={(d) => update((g) => adjustFromCurrent(g, "weight", d))} testId="workout-weight" />
            )}
            <Dial label={timed ? "目標秒數" : distance ? "時間" : "次數"} value={set.target} unit={unit} step={timed ? 5 : 1} canAdjust onStep={(d) => update((g) => adjustFromCurrent(g, "target", d))} testId="workout-reps" />
          </div>
        ) : (
          <div className="f-num f-clock" data-testid="workout-target">{formatRemaining(timedRemainingMs(guided, now))}</div>
        )}
      </div>
      {live}
      <div className="f-extra">
        {!distance && guided.sets.length < MAX_SETS && <button type="button" onClick={addOne} data-testid="workout-add-set">加一組</button>}
        {canPostpone(session) && <button type="button" onClick={() => dispatchWorkout(postponeCurrent)} data-testid="workout-postpone">等一下再做</button>}
        {ready && (
          <button type="button" onClick={() => dispatchWorkout((s) => skipCurrent(s, Date.now()))} data-testid="workout-skip">
            {doneOf(item) > 0 ? "這個做到這裡就好" : "跳過"}
          </button>
        )}
      </div>
      {!ready ? (
        <button type="button" className="f-go" onClick={() => update((g) => stopTimed(g, Date.now()))} data-main data-testid="workout-stop">停，記下實際秒數<span className="f-key">空白鍵</span></button>
      ) : timed ? (
        <button
          type="button"
          className="f-go"
          onClick={() => {
            speak("開始");
            update((g) => startTimed(g, Date.now()));
          }}
          data-main
          data-testid="workout-start-timed"
        >
          開始計時<span className="f-key">空白鍵</span>
        </button>
      ) : (
        <button
          type="button"
          className="f-go"
          onClick={() => {
            navigator.vibrate?.(60);
            update((g) => completeCurrent(g));
          }}
          data-main
          data-testid="workout-complete"
        >
          {distance ? "完成" : "做完這組"}<span className="f-key">空白鍵</span>
        </button>
      )}
    </>
  );
}

function RestButtons() {
  return (
    <>
      <div className="f-extra"><button type="button" onClick={() => addRestSeconds(15)} data-testid="workout-rest-plus">再休息 15 秒</button></div>
      <button type="button" className="f-go" onClick={stopRest} data-main data-testid="workout-skip-rest">直接下一組<span className="f-key">空白鍵</span></button>
    </>
  );
}

function Between({ session, passed, live }: PartProps) {
  const rest = useRestTimerState();
  const finished = currentItem(session)!;
  const next = session.items[nextTodoIndex(session)];
  useEffect(() => {
    const live = getRestState().status;
    if (live === "done" || live === "idle") {
      stopRest();
      dispatchWorkout((s) => (s.phase === "between" ? startNext(s, Date.now()) : s));
    }
  }, [rest.status]);
  const unit = isTimedUnit(next.plan.unit) ? "秒" : next.plan.unit;
  const first = next.guided.sets[0];
  return (
    <>
      <div className="f-mid" data-testid="workout-between">
        {passed}
        <div className="f-num f-clock" data-testid="workout-rest">{formatRemaining(restRemainingMs(rest, Date.now()))}</div>
        <p>
          換動作：<b data-testid="workout-next">{next.plan.name}</b><br />
          {setText(first.weight, first.target, unit, next.plan.mode === "distance")}
          {next.guided.sets.length > 1 && `，${next.guided.sets.length} 組`}
        </p>
        <p className="!text-[15px]" data-testid="workout-saved">
          {finished.plan.name}{finished.save === "queued" ? "已存在這台裝置，之後自動同步" : finished.save === "saved" ? "已存檔" : "存檔中"}
        </p>
      </div>
      {live}
      <RestButtons />
    </>
  );
}

function Summary({ session }: { session: WorkoutSession }) {
  const [filled, setFilled] = useState(false);
  const result = summarize(session);
  const view = useClimb(session);
  const trained = new Set(result.muscles.map((m) => m.name));
  const queued = session.items.some((i) => i.save === "queued");
  const saving = session.items.some((i) => i.status === "done" && (i.save === null || i.save === "saving"));
  // 名次與疲勞的「開始前」固定在打開完成畫面的那一刻，之後重抓資料不會跳動
  const frozen = useRef<typeof view>(null);
  if (!frozen.current && view) frozen.current = view;
  const v = frozen.current;
  const after = v ? fatigueWith(v.board, v.entries) : null;
  // 有些動作在完成前就已存檔，board 的疲勞可能已含一部分：開始前的疲勞用扣掉這場的資料算
  const before = v ? beforeSession(v.board, session) : null;
  useEffect(() => {
    const id = window.setTimeout(() => setFilled(true), 250);
    if (result.records.length) navigator.vibrate?.([80, 60, 160]);
    return () => window.clearTimeout(id);
  }, []);

  return (
    <div className="f-full" tabIndex={-1} role="dialog" aria-modal="true" aria-label="訓練完成" data-testid="workout-summary">
      <div className="f-top">
        <span data-testid="workout-totals">{result.exercises} 個動作，{result.sets} 組，{result.minutes} 分鐘</span>
        <span data-testid="workout-save-status">{saving ? "存檔中" : queued ? "先存在這台裝置" : "已存檔"}</span>
      </div>
      <div className="flex-1 pb-4">
        {v && after && before ? <FinishBody climb={v.climb} before={before} after={after} /> : <h1 className="text-[34px] font-black">今天完成</h1>}
        {result.records.length > 0 && (
          <section className="f-narrow mt-6 space-y-3" data-testid="workout-records">
            <h2 className="text-xl font-black">破紀錄了</h2>
            {result.records.map((r) => (
              <div key={r.name} className="f-row border-b border-current/20 pb-2">
                <span><b>{r.name}</b><br /><span className="text-sm">{r.label}，比之前最佳多 {r.delta}</span></span>
                <span className="f-num text-4xl text-[color:var(--ac)]">{r.amount}<small className="ml-1 text-base">{r.unit}</small></span>
              </div>
            ))}
          </section>
        )}
        {result.muscles.length > 0 && (
          <section className="f-narrow mt-6" aria-label="這次練到的肌群">
            <h2 className="text-xl font-black">這次練到</h2>
            <div className="mt-3 grid grid-cols-[96px_1fr] items-center gap-4 md:grid-cols-[150px_1fr]">
              <BodyMap className="h-auto w-full" classFor={(m) => (filled && trained.has(m) ? "fill-[var(--ac)]" : "fill-current opacity-20")} />
              <div className="space-y-3">
                {result.muscles.map((m) => {
                  const pct = (n: number) => Math.min(100, (n / m.target) * 100);
                  return (
                    <div key={m.name} data-testid={`summary-muscle-${m.name}`}>
                      <div className="mb-1 flex justify-between gap-2 text-sm">
                        <b>{displayLabel(m.name)}</b>
                        <span className="tabular-nums">{m.before} → {m.after}／{m.target} {m.name === "有氧" ? "分鐘" : "組"}</span>
                      </div>
                      <div className="f-gauge !mb-0 after:hidden transition-[background-size] duration-1000" style={{ "--v": `${pct(filled ? m.after : m.before)}%` } as React.CSSProperties} />
                    </div>
                  );
                })}
              </div>
            </div>
          </section>
        )}
      </div>
      <button type="button" className="f-go" onClick={closeWorkout} data-main data-testid="workout-close">回到這週</button>
    </div>
  );
}

function beforeSession(board: WeekBoard, session: WorkoutSession) {
  const ids = new Set(session.items.map((i) => i.entryId));
  const mine = board.currentEntries.filter((e) => ids.has(e.id));
  if (!mine.length) return board.fatigue;
  return fatigueWithout(board, mine);
}
