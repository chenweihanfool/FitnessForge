import { useEffect, useRef, useState } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { Check, ChevronDown, CloudOff, Loader2, Minus, Play, Plus, SkipForward, Square, Trophy, Volume2, VolumeX } from "lucide-react";
import { displayLabel } from "@shared/labels";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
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
  updateGuided,
  type WorkoutSession,
} from "@/lib/workout-session";
import { BodyMap } from "@/components/training/body-map";
import { useGuidedEngine, useWakeLock } from "@/components/training/guided-engine";
import { addRestSeconds, getRestState, restRemainingMs, setRestToastQuiet, stopRest, useRestTimerState } from "@/components/training/rest-timer";
import { speak, speakFreeText, stopSpeaking, voiceSupported } from "@/components/training/voice";

// 整場跟練的全螢幕畫面：一份清單接著做到完，最後是完成畫面。流程規則在 lib/workout-session.ts。

const MAX_SETS = 20;
const BIG = "text-[clamp(5rem,28vw,9rem)] font-bold leading-none tracking-tight tabular-nums";
const PRIMARY = "h-16 w-full rounded-2xl text-lg font-semibold";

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
  return (
    <div className="fixed inset-0 z-[45] flex flex-col bg-background pb-[env(safe-area-inset-bottom)] pt-[env(safe-area-inset-top)]" role="dialog" aria-modal="true" aria-label="整場跟練" data-testid="workout-overlay">
      {session.phase === "done" ? <Summary session={session} /> : <Active session={session} />}
    </div>
  );
}

const setText = (weight: number, reps: number, unit: string, distance: boolean) =>
  distance ? `${reps} ${unit}${weight > 0 ? `・${weight} 公里` : ""}` : `${weight > 0 ? `${weight} kg × ` : ""}${reps} ${unit}`;

function Active({ session }: { session: WorkoutSession }) {
  useWakeLock();
  const [askExit, setAskExit] = useState(false);
  const [voiceOn, setVoiceOn] = useState(readVoiceEnabled);
  const between = session.phase === "between";
  const item = currentItem(session)!;
  const upcoming = session.items[nextTodoIndex(session)];
  const totalSets = session.items.reduce((n, i) => n + (i.status === "skipped" ? 0 : i.guided.sets.length), 0);
  const doneSets = session.items.reduce((n, i) => n + i.guided.sets.filter((s) => s.actual !== null).length, 0);
  const anyDone = doneSets > 0;

  return (
    <>
      <header className="space-y-3 px-4 pt-3">
        <div className="flex items-center justify-between gap-2">
          <Button type="button" variant="ghost" size="sm" className="-ml-2" onClick={() => setAskExit(true)} data-testid="workout-exit">
            <ChevronDown className="mr-1 h-4 w-4" />離開
          </Button>
          <p className="text-sm tabular-nums text-muted-foreground" data-testid="workout-progress">
            動作 {session.items.filter((i) => i.status !== "todo").length + (between ? 0 : 1)}／{session.items.length}・{doneSets}／{totalSets} 組
          </p>
          {voiceSupported() ? (
            <Button
              type="button"
              variant="ghost"
              size="icon"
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
              {voiceOn ? <Volume2 className="h-5 w-5" /> : <VolumeX className="h-5 w-5 text-muted-foreground" />}
            </Button>
          ) : (
            <span className="w-9" />
          )}
        </div>
        <div className="flex gap-1" aria-hidden="true">
          {session.items.map((i) => {
            const done = i.guided.sets.filter((s) => s.actual !== null).length;
            return (
              <div key={i.entryId} className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted">
                <div className="h-full rounded-full bg-primary transition-[width] duration-500" style={{ width: `${(done / Math.max(1, i.guided.sets.length)) * 100}%` }} />
              </div>
            );
          })}
        </div>
      </header>

      {between && upcoming ? <Between session={session} /> : <Working key={item.entryId} session={session} />}

      <AlertDialog open={askExit} onOpenChange={setAskExit}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>要離開訓練嗎？</AlertDialogTitle>
            <AlertDialogDescription>先離開會留著進度，從首頁可以接著做。結束的話，做完的組會存檔。</AlertDialogDescription>
          </AlertDialogHeader>
          <div className="flex flex-col gap-2">
            <Button type="button" onClick={minimizeWorkout} data-testid="workout-minimize">先離開，等一下繼續</Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setAskExit(false);
                if (!anyDone) return closeEmpty();
                dispatchWorkout((s) => endWorkout(s, Date.now()));
              }}
              data-testid="workout-end"
            >
              {anyDone ? "結束並看結果" : "取消這次訓練"}
            </Button>
            <AlertDialogCancel className="mt-0">回到訓練</AlertDialogCancel>
          </div>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

/** 一組都沒做：先標成結束（全部跳過），再直接收掉，不進結果頁 */
function closeEmpty() {
  dispatchWorkout((s) => endWorkout(s, Date.now()));
  closeWorkout();
}

function Adjuster({ label, value, unit, onMinus, onPlus, testId }: { label: string; value: number; unit: string; onMinus: () => void; onPlus: () => void; testId: string }) {
  return (
    <div className="flex items-center justify-between rounded-2xl bg-card p-2">
      <Button type="button" variant="ghost" size="icon" className="h-12 w-12 rounded-xl" onClick={onMinus} aria-label={`${label}減少`} data-testid={`${testId}-minus`}>
        <Minus className="h-5 w-5" />
      </Button>
      <p className="text-center">
        <span className="text-xl font-semibold tabular-nums" data-testid={testId}>{value}</span>
        <span className="ml-1 text-sm text-muted-foreground">{unit}</span>
        <span className="block text-xs text-muted-foreground">{label}</span>
      </p>
      <Button type="button" variant="ghost" size="icon" className="h-12 w-12 rounded-xl" onClick={onPlus} aria-label={`${label}增加`} data-testid={`${testId}-plus`}>
        <Plus className="h-5 w-5" />
      </Button>
    </div>
  );
}

function Working({ session }: { session: WorkoutSession }) {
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
  const upcoming = session.items[nextTodoIndex(session)];
  const step = timed ? 5 : 1;
  const weightStep = distance ? 0.5 : 2.5;
  const addOne = () =>
    update((g) => {
      const last = g.sets[g.sets.length - 1];
      return g.sets.length >= MAX_SETS ? g : addSet(g, { weight: last.weight, target: last.target });
    });

  return (
    <div className="mx-auto flex min-h-0 w-full max-w-md flex-1 flex-col overflow-y-auto px-4 pb-4 pt-6">
      <h1 className="text-3xl font-bold tracking-tight" data-testid="workout-exercise">{plan.name}</h1>
      <p className="mt-1 text-sm text-muted-foreground" data-testid="workout-advice">{plan.advice.text}</p>

      <div className="flex flex-1 flex-col items-center justify-center py-6 text-center">
        {guided.phase === "rest" ? (
          <>
            <p className="text-lg text-muted-foreground">休息</p>
            <p className={BIG} data-testid="workout-rest">{formatRemaining(restRemainingMs(rest, now))}</p>
            {nextSet && (
              <p className="mt-3 text-muted-foreground" data-testid="workout-next-set">
                接著第 {guided.index + 2} 組：{setText(nextSet.weight, nextSet.target, unit, distance)}
              </p>
            )}
          </>
        ) : (
          <>
            <p className="text-lg text-muted-foreground" data-testid="workout-set">
              {distance ? "目標" : `第 ${guided.index + 1} 組，共 ${guided.sets.length} 組`}
            </p>
            <p className={BIG} data-testid="workout-target">
              {guided.phase === "running" ? formatRemaining(timedRemainingMs(guided, now)) : set.target}
            </p>
            <p className="mt-3 text-xl text-muted-foreground">
              {[
                guided.phase === "running" ? "" : unit,
                set.weight > 0 ? (distance ? `${set.weight} 公里` : `外加 ${set.weight} kg`) : "",
              ].filter(Boolean).join("，")}
            </p>
          </>
        )}
      </div>

      <div className="space-y-3">
        {guided.phase === "ready" && (
          <>
            <div className={`grid gap-2 ${plan.mode === "sets" ? "" : "grid-cols-2"}`}>
              {plan.mode !== "sets" && (
                <Adjuster
                  label={distance ? "距離" : "外加負重"}
                  value={set.weight}
                  unit={distance ? "公里" : "kg"}
                  onMinus={() => update((g) => adjustFromCurrent(g, "weight", -weightStep))}
                  onPlus={() => update((g) => adjustFromCurrent(g, "weight", weightStep))}
                  testId="workout-weight"
                />
              )}
              <Adjuster
                label={timed ? "目標秒數" : distance ? "時間" : "次數"}
                value={set.target}
                unit={unit}
                onMinus={() => update((g) => adjustFromCurrent(g, "target", -step))}
                onPlus={() => update((g) => adjustFromCurrent(g, "target", step))}
                testId="workout-reps"
              />
            </div>
            {timed ? (
              <Button
                type="button"
                className={PRIMARY}
                onClick={() => {
                  speak("開始");
                  update((g) => startTimed(g, Date.now()));
                }}
                data-testid="workout-start-timed"
              >
                <Play className="mr-2 h-5 w-5" />開始計時
              </Button>
            ) : (
              <Button type="button" className={PRIMARY} onClick={() => update((g) => completeCurrent(g))} data-testid="workout-complete">
                <Check className="mr-2 h-5 w-5" />{distance ? "完成" : "完成這組"}
              </Button>
            )}
          </>
        )}
        {guided.phase === "running" && (
          <Button type="button" variant="outline" className={PRIMARY} onClick={() => update((g) => stopTimed(g, Date.now()))} data-testid="workout-stop">
            <Square className="mr-2 h-5 w-5" />停，記下實際秒數
          </Button>
        )}
        {guided.phase === "rest" && <RestButtons />}

        <div className="flex justify-center gap-1">
          {!distance && guided.sets.length < MAX_SETS && (
            <Button type="button" variant="ghost" size="sm" onClick={addOne} data-testid="workout-add-set">加一組</Button>
          )}
          {canPostpone(session) && (
            <Button type="button" variant="ghost" size="sm" onClick={() => dispatchWorkout(postponeCurrent)} data-testid="workout-postpone">等一下再做</Button>
          )}
          {guided.phase !== "running" && (
            <Button type="button" variant="ghost" size="sm" onClick={() => dispatchWorkout((s) => skipCurrent(s, Date.now()))} data-testid="workout-skip">
              {guided.sets.some((s) => s.actual !== null) ? "做到這裡就好" : "跳過"}
            </Button>
          )}
        </div>
        <p className="text-center text-xs text-muted-foreground">{upcoming ? `下一個：${upcoming.plan.name}` : "最後一個動作"}</p>
      </div>
    </div>
  );
}

function RestButtons() {
  return (
    <div className="grid grid-cols-[1fr_2fr] gap-2">
      <Button type="button" variant="outline" className="h-16 rounded-2xl" onClick={() => addRestSeconds(15)} data-testid="workout-rest-plus">+15 秒</Button>
      <Button type="button" className="h-16 rounded-2xl text-lg font-semibold" onClick={stopRest} data-testid="workout-skip-rest">
        <SkipForward className="mr-2 h-5 w-5" />跳過休息
      </Button>
    </div>
  );
}

function Between({ session }: { session: WorkoutSession }) {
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
    <div className="mx-auto flex min-h-0 w-full max-w-md flex-1 flex-col overflow-y-auto px-4 pb-4 pt-6" data-testid="workout-between">
      <p className="flex items-center gap-2 text-sm text-muted-foreground" data-testid="workout-saved">
        {finished.save === "queued" ? <CloudOff className="h-4 w-4" /> : finished.save === "saved" ? <Check className="h-4 w-4 text-primary" /> : <Loader2 className="h-4 w-4 animate-spin" />}
        {finished.plan.name}
        {finished.save === "queued" ? "已存在這台裝置，之後自動同步" : finished.save === "saved" ? "已存檔" : "存檔中"}
      </p>
      <div className="flex flex-1 flex-col items-center justify-center py-6 text-center">
        <p className="text-lg text-muted-foreground">休息</p>
        <p className={BIG} data-testid="workout-rest">{formatRemaining(restRemainingMs(rest, Date.now()))}</p>
        <p className="mt-8 text-sm text-muted-foreground">下一個</p>
        <p className="text-2xl font-bold" data-testid="workout-next">{next.plan.name}</p>
        <p className="mt-1 text-muted-foreground">
          {setText(first.weight, first.target, unit, next.plan.mode === "distance")}
          {next.guided.sets.length > 1 && `，${next.guided.sets.length} 組`}
        </p>
      </div>
      <RestButtons />
    </div>
  );
}

function Burst() {
  // 破紀錄時從獎盃往外散開的碎片；角度與距離固定，不用亂數
  return (
    <div className="pointer-events-none absolute left-1/2 top-10" aria-hidden="true">
      {Array.from({ length: 22 }, (_, i) => {
        const a = (i / 22) * Math.PI * 2;
        const r = 90 + (i % 4) * 34;
        return (
          <motion.span
            key={i}
            className={`absolute h-2 w-2 rounded-[2px] ${i % 3 === 0 ? "bg-foreground" : i % 3 === 1 ? "bg-primary" : "bg-amber-400"}`}
            initial={{ x: 0, y: 0, opacity: 1, scale: 1, rotate: 0 }}
            animate={{ x: Math.cos(a) * r, y: Math.sin(a) * r + 40, opacity: 0, scale: 0.4, rotate: 200 }}
            transition={{ duration: 1.3, delay: 0.25, ease: "easeOut" }}
          />
        );
      })}
    </div>
  );
}

function Summary({ session }: { session: WorkoutSession }) {
  const reduce = useReducedMotion();
  const [filled, setFilled] = useState(false);
  const result = summarize(session);
  const trained = new Set(result.muscles.map((m) => m.name));
  const queued = session.items.some((i) => i.save === "queued");
  const saving = session.items.some((i) => i.status === "done" && (i.save === null || i.save === "saving"));
  const cheered = useRef(false);
  useEffect(() => {
    const id = window.setTimeout(() => setFilled(true), 250);
    if (!cheered.current && result.records.length) navigator.vibrate?.([80, 60, 160]);
    cheered.current = true;
    return () => window.clearTimeout(id);
  }, []);
  const rise = (delay: number) => (reduce ? {} : { initial: { opacity: 0, y: 18 }, animate: { opacity: 1, y: 0 }, transition: { delay, duration: 0.4 } });

  return (
    <div className="mx-auto flex min-h-0 w-full max-w-md flex-1 flex-col" data-testid="workout-summary">
      <div className="flex-1 space-y-6 overflow-y-auto overflow-x-hidden px-4 pb-4 pt-8">
        <motion.div {...rise(0)}>
          <h1 className="text-4xl font-bold tracking-tight">{result.records.length ? "破紀錄了" : "今天完成"}</h1>
          <p className="mt-2 text-muted-foreground" data-testid="workout-totals">
            {result.exercises} 個動作，{result.sets} 組，{result.minutes} 分鐘
          </p>
        </motion.div>

        {result.records.length > 0 && (
          <div className="relative">
            {!reduce && <Burst />}
            <motion.div
              className="space-y-4 rounded-2xl bg-primary p-5 text-[hsl(14_80%_9%)]"
              {...(reduce ? {} : { initial: { scale: 0.85, opacity: 0 }, animate: { scale: 1, opacity: 1 }, transition: { type: "spring", stiffness: 260, damping: 16, delay: 0.15 } })}
              data-testid="workout-records"
            >
              <Trophy className="h-8 w-8" />
              {result.records.map((r) => (
                <div key={r.name}>
                  <p className="font-semibold">{r.name}</p>
                  <p className="text-3xl font-bold tabular-nums">{r.amount}{r.unit && <span className="ml-1 text-lg">{r.unit}</span>}</p>
                  <p className="text-sm">{r.label}，比之前最佳多 {r.delta}</p>
                </div>
              ))}
            </motion.div>
          </div>
        )}

        {result.muscles.length > 0 && (
          <motion.section {...rise(0.3)} aria-label="這次練到的肌群">
            <BodyMap className="mx-auto h-56 w-auto" classFor={(m) => (filled && trained.has(m) ? "muscle-due" : "fill-muted-foreground/20")} />
            <div className="mt-4 space-y-3">
              {result.muscles.map((m) => {
                const pct = (n: number) => Math.min(100, (n / m.target) * 100);
                const suffix = m.name === "有氧" ? "分鐘" : "組";
                return (
                  <div key={m.name} data-testid={`summary-muscle-${m.name}`}>
                    <div className="mb-1 flex justify-between text-sm">
                      <span className="font-medium">{displayLabel(m.name)}</span>
                      <span className="tabular-nums text-muted-foreground">本週 {m.before} → {m.after}／{m.target} {suffix}</span>
                    </div>
                    <div className="h-2 overflow-hidden rounded-full bg-muted">
                      <div className="h-full rounded-full bg-primary transition-[width] duration-1000 ease-out motion-reduce:transition-none" style={{ width: `${pct(filled ? m.after : m.before)}%` }} />
                    </div>
                  </div>
                );
              })}
            </div>
          </motion.section>
        )}
      </div>
      <div className="space-y-2 px-4 pb-4 pt-2">
        <p className="text-center text-xs text-muted-foreground" data-testid="workout-save-status">
          {saving ? "存檔中" : queued ? "部分記錄先存在這台裝置，恢復連線後自動同步" : "全部已存檔"}
        </p>
        <Button type="button" className={PRIMARY} onClick={closeWorkout} data-testid="workout-close">完成</Button>
      </div>
    </div>
  );
}
