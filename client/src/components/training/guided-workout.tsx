import { useState } from "react";
import { Check, Minus, Plus, Play, SkipForward, Square, Volume2, VolumeX, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatRemaining } from "@/lib/rest-timer";
import {
  addSet,
  adjustCurrent,
  completeCurrent,
  completedRows,
  currentSet,
  isTimedUnit,
  startSession,
  startTimed,
  stopTimed,
  timedRemainingMs,
  type GuidedSet,
  type GuidedState,
} from "@/lib/guided-session";
import { addRestSeconds, restRemainingMs, stopRest } from "@/components/training/rest-timer";
import { useGuidedEngine, useWakeLock } from "@/components/training/guided-engine";
import { VOICE_KEY, readVoiceEnabled } from "@/lib/voice-count";
import { speak, stopSpeaking, voiceSupported } from "@/components/training/voice";

// 全螢幕逐組跟練：一組一組做，次數動作按「完成這組」、秒數動作倒數計時，
// 每組之間自動接組間休息倒數，休息完自動接下一組（秒數動作直接開始倒數）。
// 語音讀秒：秒數組與休息都每 10 秒報剩餘、最後 5 秒逐秒倒數（標頭喇叭鈕可關）。結束時把完成的組交回新增記錄對話框（寫進逐組自訂），
// 由使用者確認後按儲存——跟練本身不直接寫資料庫，離線時也一樣能用。

interface GuidedWorkoutProps {
  exerciseName: string;
  unit: string;
  plan: GuidedSet[];
  /** 「加一組」要帶入的值（沿用 nextSetRow 的規則） */
  suggestNext: (done: { weight: number; reps: number }[]) => { weight: number; target: number };
  onClose: (rows: { weight: number; reps: number }[]) => void;
}

function Stepper({
  label,
  value,
  unit,
  onMinus,
  onPlus,
  testId,
  disabled,
}: {
  label: string;
  value: string;
  unit: string;
  onMinus: () => void;
  onPlus: () => void;
  testId: string;
  disabled?: boolean;
}) {
  return (
    <div className="flex flex-col items-center gap-1">
      <span className="text-xs text-muted-foreground">{label}</span>
      <div className="flex items-center gap-3">
        <Button type="button" variant="outline" size="icon" className="h-12 w-12 rounded-full" onClick={onMinus} disabled={disabled} aria-label={`${label}減少`} data-testid={`${testId}-minus`}>
          <Minus className="h-5 w-5" />
        </Button>
        <span className="min-w-[5.5rem] text-center font-mono text-4xl font-bold tabular-nums" data-testid={testId}>
          {value}
          <span className="ml-1 text-base font-normal text-muted-foreground">{unit}</span>
        </span>
        <Button type="button" variant="outline" size="icon" className="h-12 w-12 rounded-full" onClick={onPlus} disabled={disabled} aria-label={`${label}增加`} data-testid={`${testId}-plus`}>
          <Plus className="h-5 w-5" />
        </Button>
      </div>
    </div>
  );
}

export function GuidedWorkout({ exerciseName, unit, plan, suggestNext, onClose }: GuidedWorkoutProps) {
  const timed = isTimedUnit(unit);
  const targetUnit = timed ? "秒" : unit || "下";
  const [session, setSession] = useState<GuidedState>(() =>
    startSession(plan.length ? plan : [{ weight: 0, target: timed ? 30 : 10, actual: null }]),
  );
  const [voiceOn, setVoiceOn] = useState(() => readVoiceEnabled());
  useWakeLock();

  const { now, rest } = useGuidedEngine({ session, update: setSession, timed, unit });

  const set = currentSet(session);
  const total = session.sets.length;
  const doneCount = session.sets.filter((s) => s.actual !== null).length;

  const close = () => {
    if (session.phase === "rest") stopRest();
    onClose(completedRows(session));
  };
  const add = () => setSession((s) => addSet(s, suggestNext(completedRows(s).length ? completedRows(s) : s.sets.map((x) => ({ weight: x.weight, reps: x.target })))));

  return (
    <div className="fixed inset-0 z-[70] flex flex-col bg-background" role="dialog" aria-modal="true" aria-label="逐組跟練" data-testid="guided-overlay">
      <header className="flex items-center justify-between gap-2 border-b px-4 py-3">
        <div className="min-w-0">
          <p className="truncate font-semibold">{exerciseName}</p>
          <p className="text-xs text-muted-foreground" data-testid="guided-progress">
            已完成 {doneCount} / {total} 組
          </p>
        </div>
        <div className="flex items-center gap-1">
          {voiceSupported() && (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={voiceOn ? "關閉語音讀秒" : "開啟語音讀秒"}
              aria-pressed={voiceOn}
              onClick={() => {
                const on = !voiceOn;
                setVoiceOn(on);
                localStorage.setItem(VOICE_KEY, on ? "1" : "0");
                if (on) speak("語音讀秒已開啟");
                else stopSpeaking();
              }}
              data-testid="guided-voice-toggle"
            >
              {voiceOn ? <Volume2 className="h-5 w-5" /> : <VolumeX className="h-5 w-5 text-muted-foreground" />}
            </Button>
          )}
          <Button type="button" variant="ghost" size="sm" onClick={close} data-testid="guided-finish">
            <X className="mr-1 h-4 w-4" />結束跟練
          </Button>
        </div>
      </header>

      <div className="flex flex-wrap gap-1.5 px-4 pt-3" data-testid="guided-sets">
        {session.sets.map((s, i) => (
          <span
            key={i}
            className={`rounded-full border px-2 py-0.5 text-xs tabular-nums ${
              s.actual !== null ? "border-primary bg-primary/10 text-primary" : i === session.index && session.phase !== "finished" ? "border-foreground" : "text-muted-foreground"
            }`}
            data-testid={`guided-chip-${i}`}
          >
            {i + 1}. {s.weight > 0 ? `+${s.weight}kg×` : ""}
            {s.actual ?? s.target}
            {targetUnit}
            {s.actual !== null && " ✓"}
          </span>
        ))}
      </div>

      <main className="flex flex-1 flex-col items-center justify-center gap-6 px-4">
        {session.phase === "ready" && set && (
          <>
            <p className="text-lg font-medium" data-testid="guided-set-title">第 {session.index + 1} 組</p>
            <Stepper
              label="外加負重"
              value={String(set.weight)}
              unit="kg"
              testId="guided-weight"
              onMinus={() => setSession((s) => adjustCurrent(s, "weight", -2.5))}
              onPlus={() => setSession((s) => adjustCurrent(s, "weight", 2.5))}
            />
            <Stepper
              label={timed ? "目標秒數" : "次數"}
              value={String(set.target)}
              unit={targetUnit}
              testId="guided-target"
              onMinus={() => setSession((s) => adjustCurrent(s, "target", timed ? -5 : -1))}
              onPlus={() => setSession((s) => adjustCurrent(s, "target", timed ? 5 : 1))}
            />
            {timed ? (
              <Button type="button" size="lg" className="h-16 w-full max-w-xs text-lg" onClick={() => {
                  speak("開始");
                  setSession((s) => startTimed(s, Date.now()));
                }}
                data-testid="guided-start">
                <Play className="mr-2 h-5 w-5" />開始 {set.target} 秒
              </Button>
            ) : (
              <Button type="button" size="lg" className="h-16 w-full max-w-xs text-lg" onClick={() => setSession((s) => completeCurrent(s))} data-testid="guided-complete">
                <Check className="mr-2 h-5 w-5" />完成這組
              </Button>
            )}
          </>
        )}

        {session.phase === "running" && set && (
          <>
            <p className="text-lg font-medium">第 {session.index + 1} 組・撐住！</p>
            <p className="font-mono text-7xl font-bold tabular-nums" data-testid="guided-timed-remaining">
              {formatRemaining(timedRemainingMs(session, now))}
            </p>
            <Button type="button" size="lg" variant="outline" className="h-16 w-full max-w-xs text-lg" onClick={() => setSession((s) => stopTimed(s, Date.now()))} data-testid="guided-stop">
              <Square className="mr-2 h-5 w-5" />停（記下實際秒數）
            </Button>
          </>
        )}

        {session.phase === "rest" && (
          <>
            <p className="text-lg font-medium text-muted-foreground">休息</p>
            <p className="font-mono text-7xl font-bold tabular-nums" data-testid="guided-rest-remaining">
              {formatRemaining(restRemainingMs(rest, now))}
            </p>
            {session.sets[session.index + 1] && (
              <p className="text-sm text-muted-foreground" data-testid="guided-next-preview">
                下一組：{session.sets[session.index + 1].weight > 0 ? `+${session.sets[session.index + 1].weight}kg × ` : ""}
                {session.sets[session.index + 1].target} {targetUnit}
              </p>
            )}
            <div className="flex gap-3">
              <Button type="button" variant="outline" size="lg" onClick={() => addRestSeconds(15)} data-testid="guided-rest-plus">
                +15 秒
              </Button>
              <Button type="button" size="lg" onClick={() => stopRest()} data-testid="guided-skip-rest">
                <SkipForward className="mr-2 h-4 w-4" />跳過休息
              </Button>
            </div>
          </>
        )}

        {session.phase === "finished" && (
          <>
            <p className="text-2xl font-bold" data-testid="guided-finished">完成 {doneCount} 組 💪</p>
            <p className="text-sm text-muted-foreground">回到記錄畫面確認後按「儲存」</p>
            <div className="flex w-full max-w-xs flex-col gap-3">
              <Button type="button" size="lg" className="h-14 text-lg" onClick={close} data-testid="guided-done">
                <Check className="mr-2 h-5 w-5" />完成，回到記錄
              </Button>
              <Button type="button" size="lg" variant="outline" onClick={add} data-testid="guided-add-set">
                <Plus className="mr-2 h-4 w-4" />再加一組
              </Button>
            </div>
          </>
        )}
      </main>

      {session.phase !== "finished" && (
        <footer className="flex justify-center border-t px-4 py-3">
          <Button type="button" variant="ghost" size="sm" onClick={add} data-testid="guided-add-set-footer">
            <Plus className="mr-1 h-4 w-4" />加一組
          </Button>
        </footer>
      )}
    </div>
  );
}
