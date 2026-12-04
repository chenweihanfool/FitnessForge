import { useEffect, useState, useSyncExternalStore } from "react";
import { Pause, Play, RotateCcw, Timer, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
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

// ── 模組層的計時器狀態（關掉對話框也繼續跑） ─────────────────────────
let state: RestTimerState = { status: "idle" };
const listeners = new Set<() => void>();
let ticker: number | null = null;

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

/** 時間到：震動、嗶三聲、提示訊息；頁面在背景且已允許通知時另發系統通知 */
function notifyRestOver() {
  playAlert();
  toast({ title: "休息結束", description: "可以開始下一組了" });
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
  setState(startTimer(seconds, Date.now()));
}

// ── 新增記錄對話框內的完整面板 ─────────────────────────────────────
export function RestTimerPanel() {
  const timer = useRestTimer();
  const [seconds, setSeconds] = useState<number | "">(() => readRestSeconds());
  const [autoStart, setAutoStart] = useState(() => readRestAutoStart());
  const now = Date.now();
  const left = remainingMs(timer, now);

  const saveSeconds = (value: number) => {
    const v = clampRestSeconds(value);
    setSeconds(v);
    localStorage.setItem(REST_SECONDS_KEY, String(v));
    return v;
  };

  return (
    <div className="rounded-lg border p-3 space-y-2" data-testid="rest-timer-panel">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-medium flex items-center gap-1.5">
          <Timer className="h-4 w-4 text-primary" />組間休息
        </p>
        <span
          className={`font-mono text-lg tabular-nums ${timer.status === "done" ? "text-primary font-bold" : ""}`}
          data-testid="rest-timer-remaining"
        >
          {timer.status === "idle" ? formatRemaining((typeof seconds === "number" ? seconds : 90) * 1000) : timer.status === "done" ? "時間到" : formatRemaining(left)}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {REST_PRESETS.map((p) => (
          <Button
            key={p}
            type="button"
            size="sm"
            variant={seconds === p ? "secondary" : "outline"}
            className="h-7 px-2 text-xs"
            onClick={() => saveSeconds(p)}
            data-testid={`rest-preset-${p}`}
          >
            {p >= 60 && p % 60 === 0 ? `${p / 60} 分` : `${p} 秒`}
          </Button>
        ))}
        <Input
          type="number"
          min={5}
          max={600}
          step={5}
          className="h-7 w-20 text-xs"
          value={seconds}
          onChange={(e) => setSeconds(e.target.value === "" ? "" : Number(e.target.value))}
          onBlur={() => saveSeconds(typeof seconds === "number" ? seconds : 90)}
          aria-label="休息秒數"
          data-testid="input-rest-seconds"
        />
        <span className="text-xs text-muted-foreground">秒</span>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {timer.status === "running" ? (
          <Button type="button" size="sm" variant="outline" className="h-8" onClick={() => setState(pauseTimer(timer, Date.now()))} data-testid="button-rest-pause">
            <Pause className="h-3.5 w-3.5 mr-1" />暫停
          </Button>
        ) : timer.status === "paused" ? (
          <Button type="button" size="sm" className="h-8" onClick={() => setState(resumeTimer(timer, Date.now()))} data-testid="button-rest-resume">
            <Play className="h-3.5 w-3.5 mr-1" />繼續
          </Button>
        ) : (
          <Button
            type="button"
            size="sm"
            className="h-8"
            onClick={() => startRest(saveSeconds(typeof seconds === "number" ? seconds : 90))}
            data-testid="button-rest-start"
          >
            <Play className="h-3.5 w-3.5 mr-1" />{timer.status === "done" ? "再休息一次" : "開始休息"}
          </Button>
        )}
        {(timer.status === "running" || timer.status === "paused") && (
          <>
            <Button type="button" size="sm" variant="ghost" className="h-8 px-2 text-xs" onClick={() => setState(adjustTimer(timer, 15, Date.now()))} data-testid="button-rest-plus15">
              +15 秒
            </Button>
            <Button type="button" size="sm" variant="ghost" className="h-8 px-2" onClick={() => setState({ status: "idle" })} aria-label="停止休息" data-testid="button-rest-reset">
              <RotateCcw className="h-3.5 w-3.5" />
            </Button>
          </>
        )}
      </div>
      <label className="flex items-center gap-2 text-xs text-muted-foreground">
        <Checkbox
          checked={autoStart}
          onCheckedChange={(v) => {
            const on = v === true;
            setAutoStart(on);
            localStorage.setItem(REST_AUTO_START_KEY, on ? "1" : "0");
          }}
          data-testid="checkbox-rest-auto-start"
        />
        逐組記錄按「新增一組」時自動開始休息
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
