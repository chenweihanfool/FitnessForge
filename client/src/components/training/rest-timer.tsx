import { useEffect, useState, useSyncExternalStore } from "react";
import { Dumbbell, Pause, Play, RotateCcw, SkipForward, Timer, Volume2, VolumeX, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/hooks/use-toast";
import {
  REST_AUTO_START_KEY,
  REST_PRESETS,
  REST_SECONDS_KEY,
  adjustTimer,
  clampRestSeconds,
  formatRemaining,
  pauseTimer,
  remainingMs,
  resumeTimer,
  startTimer,
  tick,
  type RestTimerState,
} from "@/lib/rest-timer";
import { VOICE_KEY, cueFor, displaySeconds, readVoiceEnabled, spokenDuration } from "@/lib/voice-count";
import { speak, voiceSupported } from "@/components/training/voice";

// ── 模組層的計時器狀態（關掉對話框也繼續跑） ─────────────────────────
let state: RestTimerState = { status: "idle" };
const listeners = new Set<() => void>();
let ticker: number | null = null;
/** 語音讀秒：上次唸過的剩餘秒數（同一秒只唸一次） */
let lastSpokenSec: number | null = null;

function setState(next: RestTimerState) {
  state = next;
  listeners.forEach((l) => l());
  ensureTicker();
}

function ensureTicker() {
  const active = state.status === "running";
  if (active && ticker === null) {
    ticker = window.setInterval(() => {
      const [next, finished] = tick(state, Date.now());
      if (finished) {
        setState(next);
        notifyRestOver();
      } else {
        if (state.status === "running") {
          const sec = displaySeconds(remainingMs(state, Date.now()));
          const cue = cueFor(sec, state.total, lastSpokenSec);
          lastSpokenSec = sec;
          if (cue) speak(cue);
        }
        listeners.forEach((l) => l()); // 重繪剩餘秒數
      }
    }, 250);
  } else if (!active && ticker !== null) {
    window.clearInterval(ticker);
    ticker = null;
  }
}

/** 跟練畫面用：讀計時器狀態、跳過、加秒數 */
export function useRestTimerState(): RestTimerState {
  return useRestTimer();
}
/** 讀最新狀態（不經 React 渲染，effect 裡判斷用） */
export function getRestState(): RestTimerState {
  return state;
}
export function stopRest() {
  setState({ status: "idle" });
}
export function addRestSeconds(seconds: number) {
  setState(adjustTimer(state, seconds, Date.now()));
}
export { remainingMs as restRemainingMs };

function useRestTimer(): RestTimerState {
  const s = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state,
    () => state,
  );
  // 每 250ms 的重繪靠 listeners，這裡另外用一個本地 tick 讓剩餘時間跟著變
  const [, force] = useState(0);
  useEffect(() => {
    const l = () => force((n) => n + 1);
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  }, []);
  return s;
}

/** 震動＋嗶三聲（休息結束、秒數組時間到共用） */
export function playAlert() {
  try {
    navigator.vibrate?.([300, 150, 300, 150, 300]);
  } catch {
    /* 不支援震動就略過 */
  }
  try {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (Ctx) {
      const ctx = new Ctx();
      [0, 0.35, 0.7].forEach((offset) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.frequency.value = 880;
        gain.gain.setValueAtTime(0.25, ctx.currentTime + offset);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + offset + 0.25);
        osc.connect(gain).connect(ctx.destination);
        osc.start(ctx.currentTime + offset);
        osc.stop(ctx.currentTime + offset + 0.25);
      });
      window.setTimeout(() => ctx.close().catch(() => {}), 1500);
    }
  } catch {
    /* 沒有聲音也沒關係，還有畫面提示 */
  }
}

let quietToast = false;
/** 整場跟練開著時畫面本身就會切到下一組，不再另外跳提示蓋住標頭 */
export function setRestToastQuiet(quiet: boolean) {
  quietToast = quiet;
}

/** 時間到：震動、嗶三聲、提示訊息；頁面在背景且已允許通知時另發系統通知 */
function notifyRestOver() {
  playAlert();
  speak("休息結束");
  if (!quietToast) toast({ title: "休息結束", description: "可以開始下一組了" });
  if (document.visibilityState === "hidden" && "Notification" in window && Notification.permission === "granted") {
    try {
      new Notification("休息結束", { body: "可以開始下一組了", tag: "ff-rest-timer" });
    } catch {
      /* 部分手機瀏覽器只允許從 service worker 發通知，失敗就算了 */
    }
  }
}

export function readRestSeconds(): number {
  const raw = typeof localStorage !== "undefined" ? localStorage.getItem(REST_SECONDS_KEY) : null;
  return clampRestSeconds(raw ? Number(raw) : 90);
}

export function readRestAutoStart(): boolean {
  return typeof localStorage !== "undefined" && localStorage.getItem(REST_AUTO_START_KEY) === "1";
}

/** 開始休息（給「新增一組」這類動作呼叫） */
export function startRest(seconds = readRestSeconds()) {
  // 使用者按下按鈕的當下順便要通知權限（瀏覽器要求必須由使用者操作觸發）
  if ("Notification" in window && Notification.permission === "default") {
    Notification.requestPermission().catch(() => {});
  }
  const next = startTimer(seconds, Date.now());
  lastSpokenSec = next.status === "running" ? next.total : null;
  if (next.status === "running") speak(`休息 ${spokenDuration(next.total)}`, false);
  setState(next);
}

// ── 新增記錄對話框內的訓練計時卡（跟練入口＋組間休息合成一張） ─────
// 版面：標題列（休息長度選擇）→ 主區（閒置時兩顆動作鈕；計時中大字倒數＋進度條＋控制）→ 底部自動休息開關。
function presetLabel(p: number) {
  return p % 60 === 0 ? `${p / 60}:00` : formatRemaining(p * 1000);
}

export function RestTimerPanel({ onStartGuided }: { onStartGuided?: () => void }) {
  const timer = useRestTimer();
  const [seconds, setSeconds] = useState<number>(() => readRestSeconds());
  const [customOpen, setCustomOpen] = useState(() => !(REST_PRESETS as readonly number[]).includes(readRestSeconds()));
  const [customDraft, setCustomDraft] = useState<string>(() => String(readRestSeconds()));
  const [autoStart, setAutoStart] = useState(() => readRestAutoStart());
  const [voiceOn, setVoiceOn] = useState(() => readVoiceEnabled());
  const left = remainingMs(timer, Date.now());
  const active = timer.status === "running" || timer.status === "paused";
  const isPreset = (REST_PRESETS as readonly number[]).includes(seconds);

  const saveSeconds = (value: number) => {
    const v = clampRestSeconds(value);
    setSeconds(v);
    setCustomDraft(String(v));
    localStorage.setItem(REST_SECONDS_KEY, String(v));
    return v;
  };
  const commitCustom = () => saveSeconds(customDraft === "" ? seconds : Number(customDraft));
  // 自訂框打開時，按「休息」直接採用框內數字（手機上不一定先觸發 blur）
  const currentSeconds = () => (customOpen ? commitCustom() : seconds);

  const total = "total" in timer ? timer.total : seconds;
  const progress = timer.status === "done" ? 100 : active ? Math.min(100, Math.max(0, 100 - (left / (total * 1000)) * 100)) : 0;

  return (
    <div className="rounded-xl border bg-muted/20 overflow-hidden" data-testid="rest-timer-panel">
      {/* 標題列：休息長度 */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 pt-3">
        <p className="text-sm font-medium flex items-center gap-1.5">
          <Timer className="h-4 w-4 text-primary" />組間休息
        </p>
        <div className="inline-flex rounded-md border bg-background p-0.5" role="radiogroup" aria-label="休息長度">
          {REST_PRESETS.map((p) => (
            <button
              key={p}
              type="button"
              role="radio"
              aria-checked={!customOpen && seconds === p}
              className={`h-7 min-w-[2.75rem] rounded px-2 text-xs font-mono tabular-nums transition-colors ${
                !customOpen && seconds === p ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"
              }`}
              onClick={() => {
                setCustomOpen(false);
                saveSeconds(p);
              }}
              data-testid={`rest-preset-${p}`}
            >
              {presetLabel(p)}
            </button>
          ))}
          <button
            type="button"
            role="radio"
            aria-checked={customOpen}
            className={`h-7 rounded px-2 text-xs transition-colors ${customOpen ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"}`}
            onClick={() => setCustomOpen(true)}
            data-testid="rest-preset-custom"
          >
            {customOpen && !isPreset ? presetLabel(seconds) : "自訂"}
          </button>
        </div>
      </div>
      {customOpen && (
        <div className="flex items-center justify-end gap-1.5 px-3 pt-2">
          <span className="text-xs text-muted-foreground">自訂</span>
          <Input
            type="number"
            inputMode="numeric"
            min={5}
            max={600}
            step={5}
            className="h-7 w-20 text-xs text-right"
            value={customDraft}
            onChange={(e) => setCustomDraft(e.target.value)}
            onBlur={commitCustom}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                commitCustom();
              }
            }}
            aria-label="休息秒數"
            data-testid="input-rest-seconds"
          />
          <span className="text-xs text-muted-foreground">秒（5～600）</span>
        </div>
      )}

      {/* 主區 */}
      <div className="px-3 py-3">
        {active || timer.status === "done" ? (
          <div className="space-y-2">
            <div className="flex items-end justify-between gap-2">
              <span
                className={`font-mono tabular-nums leading-none ${
                  timer.status === "done" ? "text-2xl font-bold text-primary animate-pulse" : "text-4xl font-semibold"
                } ${timer.status === "paused" ? "text-muted-foreground" : ""}`}
                data-testid="rest-timer-remaining"
              >
                {timer.status === "done" ? "時間到，下一組！" : formatRemaining(left)}
              </span>
              <span className="text-xs text-muted-foreground pb-0.5">
                {timer.status === "paused" ? "已暫停" : timer.status === "done" ? "" : `共 ${formatRemaining(total * 1000)}`}
              </span>
            </div>
            <div className="h-1.5 w-full rounded-full bg-muted overflow-hidden">
              <div
                className={`h-full rounded-full transition-[width] duration-300 ${timer.status === "paused" ? "bg-muted-foreground" : "bg-primary"}`}
                style={{ width: `${progress}%` }}
              />
            </div>
            <div className="grid grid-cols-3 gap-2 pt-1">
              {timer.status === "running" ? (
                <Button type="button" variant="outline" className="h-10" onClick={() => setState(pauseTimer(timer, Date.now()))} data-testid="button-rest-pause">
                  <Pause className="h-4 w-4 mr-1" />暫停
                </Button>
              ) : timer.status === "paused" ? (
                <Button type="button" className="h-10" onClick={() => setState(resumeTimer(timer, Date.now()))} data-testid="button-rest-resume">
                  <Play className="h-4 w-4 mr-1" />繼續
                </Button>
              ) : (
                <Button type="button" variant="outline" className="h-10" onClick={() => startRest(currentSeconds())} data-testid="button-rest-start">
                  <RotateCcw className="h-4 w-4 mr-1" />再休息
                </Button>
              )}
              <Button
                type="button"
                variant="outline"
                className="h-10"
                disabled={!active}
                onClick={() => setState(adjustTimer(timer, 15, Date.now()))}
                data-testid="button-rest-plus15"
              >
                +15 秒
              </Button>
              <Button type="button" variant="ghost" className="h-10" onClick={() => setState({ status: "idle" })} data-testid="button-rest-reset">
                {timer.status === "done" ? <><X className="h-4 w-4 mr-1" />關閉</> : <><SkipForward className="h-4 w-4 mr-1" />跳過</>}
              </Button>
            </div>
          </div>
        ) : (
          <div className={`grid gap-2 ${onStartGuided ? "grid-cols-[1fr_auto]" : "grid-cols-1"}`}>
            {onStartGuided && (
              <Button type="button" className="h-auto py-2 flex-col items-start gap-0.5" onClick={onStartGuided} data-testid="button-start-guided">
                <span className="flex items-center text-sm font-semibold">
                  <Dumbbell className="h-4 w-4 mr-1.5" />開始跟練
                </span>
                <span className="text-[11px] font-normal opacity-80">逐組計次／計秒，做完自動休息</span>
              </Button>
            )}
            <Button
              type="button"
              variant="outline"
              className="h-auto py-2 flex-col gap-0.5"
              onClick={() => startRest(currentSeconds())}
              data-testid="button-rest-start"
            >
              <span className="flex items-center text-sm font-semibold">
                <Play className="h-4 w-4 mr-1" />休息
              </span>
              <span className="text-[11px] font-mono tabular-nums text-muted-foreground">{formatRemaining(seconds * 1000)}</span>
            </Button>
          </div>
        )}
      </div>

      {/* 底部：語音讀秒、自動休息開關 */}
      {voiceSupported() && (
        <label className="flex items-center justify-between gap-3 border-t px-3 py-2 text-xs text-muted-foreground cursor-pointer">
          <span className="flex items-center gap-1.5">
            {voiceOn ? <Volume2 className="h-3.5 w-3.5" /> : <VolumeX className="h-3.5 w-3.5" />}
            語音讀秒（每 10 秒報剩餘、最後 5 秒倒數）
          </span>
          <Switch
            checked={voiceOn}
            onCheckedChange={(on) => {
              setVoiceOn(on);
              localStorage.setItem(VOICE_KEY, on ? "1" : "0");
              if (on) speak("語音讀秒已開啟");
            }}
            className="scale-90"
            data-testid="switch-voice-count"
          />
        </label>
      )}
      <label className="flex items-center justify-between gap-3 border-t px-3 py-2 text-xs text-muted-foreground cursor-pointer">
        <span>手動逐組記錄時，按「新增一組」自動開始休息</span>
        <Switch
          checked={autoStart}
          onCheckedChange={(on) => {
            setAutoStart(on);
            localStorage.setItem(REST_AUTO_START_KEY, on ? "1" : "0");
          }}
          className="scale-90"
          data-testid="checkbox-rest-auto-start"
        />
      </label>
    </div>
  );
}

// ── 全站右下角的小計時條（計時中或剛結束時才出現） ─────────────────
export function RestTimerFloating() {
  const timer = useRestTimer();
  if (timer.status === "idle") return null;
  const left = remainingMs(timer, Date.now());
  return (
    <div
      className="fixed right-4 bottom-20 md:bottom-4 z-50 flex items-center gap-2 rounded-full border bg-background/95 px-3 py-1.5 shadow-lg"
      data-testid="rest-timer-floating"
    >
      <Timer className={`h-4 w-4 ${timer.status === "done" ? "text-primary animate-pulse" : "text-muted-foreground"}`} />
      <span className="font-mono tabular-nums text-sm">{timer.status === "done" ? "休息結束" : formatRemaining(left)}</span>
      {timer.status === "running" && (
        <button type="button" className="text-muted-foreground" onClick={() => setState(pauseTimer(timer, Date.now()))} aria-label="暫停休息">
          <Pause className="h-3.5 w-3.5" />
        </button>
      )}
      {timer.status === "paused" && (
        <button type="button" className="text-muted-foreground" onClick={() => setState(resumeTimer(timer, Date.now()))} aria-label="繼續休息">
          <Play className="h-3.5 w-3.5" />
        </button>
      )}
      <button type="button" className="text-muted-foreground" onClick={() => setState({ status: "idle" })} aria-label="關閉休息計時" data-testid="button-rest-floating-close">
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
