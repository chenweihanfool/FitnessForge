import { useEffect, useRef, useState } from "react";
import {
  currentSet,
  finishRestAndGo,
  stopTimed,
  timedRemainingMs,
  type GuidedState,
} from "@/lib/guided-session";
import { getRestState, playAlert, readRestSeconds, startRest, stopRest, useRestTimerState } from "@/components/training/rest-timer";
import { cueFor, displaySeconds, spokenDuration } from "@/lib/voice-count";
import { speak, stopSpeaking } from "@/components/training/voice";

// 逐組跟練的計時與語音（單項跟練與整場跟練共用）：報第幾組、計秒倒數、組間休息自動接下一組。

export function useWakeLock() {
  useEffect(() => {
    let lock: { release: () => Promise<void> } | null = null;
    const nav = navigator as Navigator & { wakeLock?: { request: (t: "screen") => Promise<{ release: () => Promise<void> }> } };
    const request = () => {
      nav.wakeLock?.request("screen").then((l) => (lock = l)).catch(() => {});
    };
    request();
    const onVisible = () => document.visibilityState === "visible" && request();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      lock?.release().catch(() => {});
    };
  }, []);
}

export function useGuidedEngine({
  session,
  update,
  timed,
  unit,
  announceKey = "",
}: {
  session: GuidedState;
  update: (fn: (s: GuidedState) => GuidedState) => void;
  timed: boolean;
  unit: string;
  /** 換動作時要變，才會重新報「第 1 組」 */
  announceKey?: string;
}) {
  // 只用來觸發重繪；顯示時間一律取當下，剛進休息的第一格才不會用到舊時間
  const [, setNow] = useState(0);
  const rest = useRestTimerState();
  const sessionRef = useRef(session);
  sessionRef.current = session;
  useEffect(() => () => stopSpeaking(), []);

  // 每一組開始時報「第 N 組」（秒數組另報目標秒數）；排在「休息結束」後面唸
  const announced = useRef<string>("");
  useEffect(() => {
    const cur = currentSet(session);
    if (!cur || (session.phase !== "ready" && session.phase !== "running")) return;
    const key = `${announceKey}:${session.index}`;
    if (announced.current === key) return;
    announced.current = key;
    if (session.phase === "running") speak(`第 ${session.index + 1} 組，開始，${spokenDuration(cur.target)}`, false);
    else speak(`第 ${session.index + 1} 組，${timed ? spokenDuration(cur.target) : `${cur.target} ${unit || "下"}`}`, false);
  }, [session.phase, session.index, announceKey]);

  // 秒數組倒數：語音讀秒；時間到嗶聲並自動完成
  useEffect(() => {
    if (session.phase !== "running") return;
    let lastSpoken: number | null = null;
    const id = window.setInterval(() => {
      const t = Date.now();
      setNow(t);
      const cur = sessionRef.current;
      const left = timedRemainingMs(cur, t);
      if (left <= 0) {
        playAlert();
        speak("完成");
        update((s) => stopTimed(s, t));
        return;
      }
      const sec = displaySeconds(left);
      const cue = cueFor(sec, currentSet(cur)?.target ?? 0, lastSpoken);
      lastSpoken = sec;
      if (cue) speak(cue);
    }, 200);
    return () => window.clearInterval(id);
  }, [session.phase]);

  // 進入休息就開始組間休息倒數；休息時間到（計時器變 done）就換下一組
  const prevPhase = useRef(session.phase);
  useEffect(() => {
    if (session.phase === "rest" && prevPhase.current !== "rest") startRest(readRestSeconds());
    prevPhase.current = session.phase;
  }, [session.phase]);
  useEffect(() => {
    if (session.phase !== "rest") return;
    // 用最新的計時器狀態判斷：剛進休息的同一次渲染裡 rest 還是舊值（idle），不能當成休息結束
    const live = getRestState();
    if (live.status === "done" || live.status === "idle") {
      if (live.status === "done") stopRest();
      // 不用再按「開始」：秒數動作直接開始倒數，次數動作直接進「做這組」
      update((s) => finishRestAndGo(s, timed, Date.now()));
    }
  }, [rest.status, session.phase]);

  // 休息倒數的畫面更新
  useEffect(() => {
    if (session.phase !== "rest") return;
    const id = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(id);
  }, [session.phase]);

  return { now: Date.now(), rest };
}
