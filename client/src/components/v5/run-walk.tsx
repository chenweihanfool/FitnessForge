import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Volume2, VolumeX } from "lucide-react";
import { displayLabel } from "@shared/labels";
import {
  RUN_WALK_LEVELS,
  SESSIONS_PER_LEVEL,
  buildSegments,
  elapsedSeconds,
  endRun,
  estimateKm,
  nextProgress,
  pauseRun,
  positionAt,
  resumeRun,
  totalSeconds,
  type RunWalkState,
} from "@shared/training/run-walk";
import { draftEntry, fatigueWith, pastWeeks, thisWeekTotal } from "@shared/training/week-board";
import { cardioCredit } from "@shared/training/week-score";
import { FinishBody, LiveScore, Passed, climbOf, useJustPassed } from "@/components/v5/finish";
import { useWakeLock } from "@/components/training/guided-engine";
import { playAlert } from "@/components/training/rest-timer";
import { speak, speakFreeText, stopSpeaking } from "@/components/training/voice";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { useBoard, useSettings } from "@/hooks/use-board";
import { useToast } from "@/hooks/use-toast";
import { newEntryId } from "@/lib/offline-queue";
import { submitEntryKeep } from "@/lib/offline-sync";
import { apiRequest, invalidateWorkoutData, queryClient } from "@/lib/queryClient";
import { formatRemaining } from "@/lib/rest-timer";
import { setRunWalk, useRunWalk } from "@/lib/run-walk-store";
import { VOICE_KEY, readVoiceEnabled } from "@/lib/voice-count";
import { RUN_EXERCISES, runPayload, type RunRoute } from "@/lib/week-routes";
import { int } from "@/lib/week-text";

export function startRunWalk(r: RunRoute) {
  const segments = buildSegments(r.level, r.rounds);
  // 在點擊當下先發一次聲，手機瀏覽器才允許之後自動出聲
  speak(`開始，${segments[0].seconds / 60} 分鐘`);
  setRunWalk({ id: newEntryId(), exerciseId: r.exercise.id, level: r.level, segments, startedAt: Date.now(), pausedAt: null, pausedMs: 0, endedAt: null }, true);
}

export function RunWalkOverlay() {
  const { run, open } = useRunWalk();
  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, [open]);
  if (!run || !open) return null;
  return run.endedAt ? <SaveRun run={run} /> : <Running run={run} />;
}

/** 跑到目前為止算成一筆，用來即時試算名次 */
function useRunClimb(run: RunWalkState, minutes: number, km: number) {
  const { board, exercises } = useBoard();
  const exercise = exercises.get(run.exerciseId);
  return useMemo(() => {
    if (!board || !exercise) return null;
    const entry = minutes >= 0.5 ? [draftEntry(exercise, { ...runPayload(exercise, minutes, km), date: new Date(run.startedAt).toISOString() }, run.id)] : [];
    const exclude = new Set([run.id]);
    const from = thisWeekTotal(board, { exclude });
    // 重存同一筆時，以目前輸入的數字為準
    return { climb: climbOf(pastWeeks(board), from, thisWeekTotal(board, { exclude, entries: entry.map((e) => ({ ...e, id: "draft" })) })), board, entry };
  }, [board, exercise, Math.floor(minutes * 6), km.toFixed(2), run.id]);
}

function Running({ run }: { run: RunWalkState }) {
  useWakeLock();
  const [now, setNow] = useState(Date.now());
  const [voice, setVoice] = useState(readVoiceEnabled);
  const [ask, setAsk] = useState(false);
  const pos = positionAt(run, now);
  const seg = run.segments[Math.min(pos.index, run.segments.length - 1)];
  const next = run.segments[pos.index + 1];
  const paused = run.pausedAt !== null;
  const live = useRunClimb(run, (pos.runSeconds + pos.walkSeconds) / 60, estimateKm(pos.runSeconds, pos.walkSeconds));
  const passed = useJustPassed(live?.climb ?? null, pos.index);

  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(id);
  }, []);

  // 換段提示：剛開始那次在按鈕裡已經出過聲，這裡只補完整句子
  const said = useRef<number | null>(null);
  useEffect(() => {
    if (pos.finished) {
      playAlert();
      setRunWalk(endRun(run, Date.now()));
      return;
    }
    const first = said.current === null;
    if (said.current === pos.index) return;
    said.current = pos.index;
    if (first && pos.index > 0) return; // 重新打開接續，不補喊
    if (!first) {
      playAlert();
      speak(`開始，${seg.seconds / 60} 分鐘`);
    }
    speakFreeText(seg.run ? `跑 ${seg.seconds / 60} 分鐘` : `用走的，${seg.seconds / 60} 分鐘`, true);
  }, [pos.index, pos.finished]);
  useEffect(() => () => stopSpeaking(), []);

  const toggle = () => {
    const t = Date.now();
    setNow(t);
    setRunWalk(paused ? resumeRun(run, t) : pauseRun(run, t));
  };
  const perRound = run.segments.some((s) => !s.run) ? 2 : 1;

  return (
    <div className={`f-full ${seg.run ? "flip" : ""}`} tabIndex={-1} role="dialog" aria-modal="true" aria-label="跑走教練" data-testid="run-overlay">
      <div className="f-fill" style={{ transform: `scaleY(${pos.left / seg.seconds})` }} />
      <div className="f-top">
        <button type="button" className="txt" onClick={() => setAsk(true)} data-testid="run-exit">離開</button>
        <span>第 {Math.floor(pos.index / perRound) + 1} 輪，共 {Math.ceil(run.segments.length / perRound)} 輪</span>
        <button
          type="button"
          className="grid place-items-center"
          aria-label={voice ? "關閉語音" : "開啟語音"}
          aria-pressed={voice}
          onClick={() => {
            const on = !voice;
            setVoice(on);
            localStorage.setItem(VOICE_KEY, on ? "1" : "0");
            if (on) speak("語音讀秒已開啟");
            else stopSpeaking();
          }}
        >
          {voice ? <Volume2 className="h-6 w-6" /> : <VolumeX className="h-6 w-6 opacity-60" />}
        </button>
      </div>
      <div className="f-mid">
        <h1 className="f-runword" style={{ color: seg.run ? "#c23a10" : "#8fbbff" }} data-testid="run-word">{seg.run ? "跑" : "走"}</h1>
        <div className="f-num f-clock" data-testid="run-clock">{formatRemaining(pos.left * 1000)}</div>
        <p>{paused ? "暫停中" : next ? `接著${next.run ? "跑" : "走"} ${next.seconds / 60} 分鐘` : "最後一段"}</p>
        <Passed weeks={passed} />
      </div>
      <div className="f-tl" aria-hidden="true">
        {run.segments.map((s, i) => <i key={i} className={i < pos.index ? "d" : s.run ? "r" : ""} style={{ flex: s.seconds }} />)}
      </div>
      {live && <LiveScore climb={live.climb} />}
      <button type="button" className="f-go" onClick={toggle} data-main data-testid="run-pause">{paused ? "繼續" : "暫停"}<span className="f-key">空白鍵</span></button>

      <AlertDialog open={ask} onOpenChange={setAsk}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>要離開跑走嗎？</AlertDialogTitle>
            <AlertDialogDescription>先離開的話計時會繼續，從「這週」可以回來。</AlertDialogDescription>
          </AlertDialogHeader>
          <div className="flex flex-col gap-2">
            <button type="button" className="f-big !mt-0" onClick={() => setRunWalk(run, false)} data-testid="run-minimize">先離開，計時繼續</button>
            <button
              type="button"
              className="f-link justify-center"
              onClick={() => {
                const t = Date.now();
                setAsk(false);
                // 不到半分鐘就當作沒跑
                setRunWalk(elapsedSeconds(run, t) < 30 ? null : endRun(run, t));
              }}
              data-testid="run-end"
            >
              {elapsedSeconds(run, now) < 30 ? "取消這次跑走" : "跑到這裡就好，去存檔"}
            </button>
            <AlertDialogCancel className="mt-0">回去繼續</AlertDialogCancel>
          </div>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

const round1 = (n: number) => Math.round(n * 10) / 10;

function SaveRun({ run }: { run: RunWalkState }) {
  const pos = positionAt(run, run.endedAt!);
  const [minutes, setMinutes] = useState(String(round1((pos.runSeconds + pos.walkSeconds) / 60)));
  const [km, setKm] = useState(String(Math.round(estimateKm(pos.runSeconds, pos.walkSeconds) * 100) / 100));
  const [saved, setSaved] = useState<null | "saved" | "queued">(null);
  const [busy, setBusy] = useState(false);
  const [discard, setDiscard] = useState(false);
  const [progress, setProgress] = useState<ReturnType<typeof nextProgress> | null>(null);
  const { exercises } = useBoard();
  const { data: settings } = useSettings();
  const { toast } = useToast();
  const min = Number(minutes);
  const dist = Number(km);
  const kmh = dist / (min / 60);
  const valid = min > 0 && min <= 600 && dist >= 0 && dist <= 100 && (!dist || kmh <= 25);
  const view = useRunClimb(run, valid ? min : 0, valid ? dist : 0);
  // 存檔後 board 會重抓，畫面上的「前後」用存檔當下的
  const frozen = useRef<typeof view>(null);
  const runners = Array.from(exercises.values()).filter((e) => RUN_EXERCISES.includes(e.name));
  const exercise = exercises.get(run.exerciseId);

  const save = async () => {
    if (!exercise || !valid || busy) return;
    setBusy(true);
    frozen.current = view;
    const r = await submitEntryKeep({ ...runPayload(exercise, min, dist), date: new Date(run.startedAt).toISOString() }, displayLabel(exercise.name), run.id);
    const after = view ? fatigueWith(view.board, view.entry) : null;
    const tired = after?.zone === "high" || after?.zone === "over";
    const at = settings?.runWalkLevel ?? run.level;
    // 偏累時會降一階跑，那次不影響目前的進度
    const p = nextProgress(at, settings?.runWalkDone ?? 0, run.level >= at ? elapsedSeconds(run, run.endedAt!) / totalSeconds(run.segments) : 0, tired);
    setProgress(p);
    setSaved(r.status);
    setBusy(false);
    if (r.status === "saved") invalidateWorkoutData();
    try {
      await apiRequest("POST", "/api/settings/run-walk", { level: p.level, done: Math.min(99, p.done) });
      queryClient.invalidateQueries({ queryKey: ["/api/settings"] });
    } catch {
      toast({ title: "跑步存好了，階梯進度沒更新到", description: "連上網路後可以在「進步」自己點一階" });
    }
  };

  if (saved) {
    const v = frozen.current;
    const [a, b] = RUN_WALK_LEVELS[progress!.level];
    return (
      <div className="f-full" tabIndex={-1} role="dialog" aria-modal="true" aria-label="跑走完成" data-testid="run-finish">
        <div className="f-top"><span>完成</span><span>{saved === "saved" ? "已存檔" : "先存在這台裝置，連線後自動同步"}</span></div>
        <div className="flex-1">
          {v && (
            <FinishBody climb={v.climb} before={v.board.fatigue} after={fatigueWith(v.board, v.entry)}>
              {v.entry[0] && cardioCredit(v.entry[0])?.runShare != null && <p>跑的比例約 {Math.round(cardioCredit(v.entry[0])!.runShare! * 100)}%，{min} 分鐘算 {Math.round(cardioCredit(v.entry[0])!.credit)} 分鐘。</p>}
              <p>{progress!.up ? `升一階：下次跑 ${a} 分${b ? `、走 ${b} 分` : "不停"}。` : progress!.done < SESSIONS_PER_LEVEL ? `這一階已完成 ${progress!.done} 次，滿 ${SESSIONS_PER_LEVEL} 次升階。` : "次數夠了，等疲勞降下來就升階。"}</p>
            </FinishBody>
          )}
        </div>
        <button type="button" className="f-go mt-4" onClick={() => setRunWalk(null)} data-main data-testid="run-close">回到這週</button>
      </div>
    );
  }

  return (
    <div className="f-full" tabIndex={-1} role="dialog" aria-modal="true" aria-label="儲存跑走" data-testid="run-save">
      <div className="f-top">
        <span>{pos.finished ? "跑完了" : "跑到這裡"}</span>
        <button type="button" className="txt" onClick={() => (discard ? setRunWalk(null) : setDiscard(true))} data-testid="run-discard">{discard ? "確定丟掉這次" : "不要存"}</button>
      </div>
      <div className="f-mid f-narrow">
        <h1>跑了多遠？</h1>
        <p>公里是估的。看跑步機或手錶改成實際數字，跑的比例才會準。</p>
        <div className="grid grid-cols-2 gap-3">
          <label>分鐘<input className="f-input" type="number" inputMode="decimal" min="0" step="any" value={minutes} onChange={(e) => setMinutes(e.target.value)} data-testid="run-minutes" /></label>
          <label>公里<input className="f-input" type="number" inputMode="decimal" min="0" step="any" value={km} onChange={(e) => setKm(e.target.value)} data-testid="run-km" /></label>
        </div>
        {runners.length > 1 && (
          <div className="f-seg" role="group" aria-label="記在哪個項目">
            {runners.map((e) => <button key={e.id} type="button" aria-pressed={e.id === run.exerciseId} onClick={() => setRunWalk({ ...run, exerciseId: e.id })}>{displayLabel(e.name)}</button>)}
          </div>
        )}
        {!valid && <p role="alert">{kmh > 25 ? "時速超過 25 公里，檢查一下數字" : "分鐘要大於 0"}</p>}
      </div>
      {view && valid && <LiveScore climb={view.climb} />}
      <button type="button" className="f-go" disabled={!valid || busy || !exercise} onClick={save} data-main data-testid="run-save-button">{busy ? "存檔中" : "存檔"}</button>
    </div>
  );
}

/** 散步：手機會自己算步數，這裡只告訴你走多少 */
export function WalkScreen({ steps, known, onClose }: { steps: number; known: boolean; onClose: () => void }) {
  return createPortal(
    <div className="f-full" onKeyDown={(e) => e.key === "Escape" && onClose()} tabIndex={-1} role="dialog" aria-modal="true" aria-label="散步" data-testid="walk-screen">
      <div className="f-top"><span>散步</span><button type="button" className="txt" onClick={onClose}>關閉</button></div>
      <div className="f-mid">
        <div className="f-num text-[112px]">{int(steps)}</div>
        <h1>步，慢慢走就好</h1>
        <p className="f-narrow">手機放口袋就會算步數，不用開著 APP。步數同步進來後，{known ? "名次會自己更新" : "這週才會開始算活動量"}，也不會增加疲勞。</p>
      </div>
      <button type="button" className="f-go" onClick={onClose} data-main autoFocus>知道了</button>
    </div>,
    document.body,
  );
}
