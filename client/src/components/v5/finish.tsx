import { useEffect, useRef, useState, type ReactNode } from "react";
import { rankAmong, type BoardWeek } from "@shared/training/week-board";
import type { FatigueResult } from "@shared/training/fatigue";
import { ZONE_TEXT, score, signed, weekName } from "@/lib/week-text";
import { speakFreeText } from "@/components/training/voice";

/** 開始前與現在的分數、名次，以及這次超過了哪幾週 */
export interface Climb {
  past: BoardWeek[];
  from: number;
  total: number;
  r0: number;
  rank: number;
  beat: BoardWeek[];
}

export function climbOf(past: BoardWeek[], from: number, total: number): Climb {
  const r0 = rankAmong(from, past);
  const rank = rankAmong(total, past);
  return { past, from, total, r0, rank, beat: past.slice(rank - 1, Math.max(rank - 1, r0 - 1)) };
}

export function LiveScore({ climb }: { climb: Climb }) {
  return (
    <div className="f-live" data-testid="live-score">
      <span>第 <span className="f-num">{climb.rank}</span> 名</span>
      <span>這次 <span className="f-num">{signed(climb.total - climb.from)}</span> 分</span>
    </div>
  );
}

/** 剛超過哪一週；換組或過一陣子由呼叫端收掉。會唸一次 */
export function useJustPassed(climb: Climb | null, resetKey: string | number): BoardWeek[] {
  const last = useRef<{ key: string | number; rank: number } | null>(null);
  const [passed, setPassed] = useState<{ key: string | number; weeks: BoardWeek[] }>({ key: resetKey, weeks: [] });
  const rank = climb?.rank;
  useEffect(() => {
    if (!climb || rank === undefined) return;
    const before = last.current?.rank ?? climb.rank;
    last.current = { key: resetKey, rank };
    if (rank < before) {
      const weeks = climb.past.slice(rank - 1, before - 1);
      setPassed({ key: resetKey, weeks });
      navigator.vibrate?.(60);
      speakFreeText(`超過 ${weekName(weeks[0])}了`, false);
    }
  }, [rank, resetKey]);
  return passed.key === resetKey ? passed.weeks : [];
}

export function Passed({ weeks }: { weeks: BoardWeek[] }) {
  if (!weeks.length) return null;
  return (
    <div className="f-ov" role="status" data-testid="passed">
      <span>超過 {weekName(weeks[0])}了{weeks.length > 1 && `，一次過了 ${weeks.length} 週`}</span>
    </div>
  );
}

const ROW = 44;
const WINDOW = 6;

/** 名次爬升：這週那一列從原本的位置升到新的位置 */
export function Ladder({ climb }: { climb: Climb }) {
  const { past, rank, r0, total } = climb;
  const [up, setUp] = useState(false);
  useEffect(() => {
    const id = window.setTimeout(() => setUp(true), 450);
    return () => window.clearTimeout(id);
  }, []);
  const lo = Math.min(Math.max(0, rank - 3), Math.max(0, past.length + 1 - WINDOW));
  const y = (i: number) => `translateY(${(i - lo) * ROW}px)`;
  const at = up ? rank : r0;
  return (
    <div className="f-ladder" aria-hidden="true" data-testid="ladder">
      {past.map((w, i) =>
        i < lo - 1 || i > Math.max(r0, lo + WINDOW) + 1 ? null : (
          <div key={w.weekStart} style={{ transform: y(i < at - 1 ? i : i + 1) }}>
            <span>{weekName(w)}</span>
            <span className="f-num">{score(w.total)}</span>
          </div>
        ),
      )}
      <div className="me" style={{ transform: y(at - 1) }}>
        <span>這週</span>
        <span className="f-num">{score(total)}</span>
      </div>
    </div>
  );
}

export function climbTitle({ rank, r0, past }: Climb): string {
  if (rank < r0) return `從第 ${r0} 名，爬到第 ${rank} 名`;
  if (rank === 1) return past.length ? "還是第 1 名，又拉開一點" : "第一週，記下來了";
  return `還是第 ${rank} 名，離上一名更近了`;
}

export function FinishBody({ climb, before, after, children }: { climb: Climb; before: FatigueResult; after: FatigueResult; children?: ReactNode }) {
  const room = after.roomToday ?? 0;
  return (
    <>
      <h1 className="text-[34px] font-black leading-tight" data-testid="finish-title">{climbTitle(climb)}</h1>
      <Ladder climb={climb} />
      <div className="f-narrow space-y-3 text-[17px]">
        <p>
          <b>這次 {signed(climb.total - climb.from)} 分</b>
          {climb.beat.length > 0 && `，超過了 ${climb.beat.length} 週`}
        </p>
        {after.index !== null && (
          <p data-testid="finish-fatigue">
            疲勞 {before.index ?? "–"} → <b>{after.index}（{ZONE_TEXT[after.zone]}）</b>。{room < 20 ? "今天夠了，明天散步或休息最划算。" : "還在正常範圍，明天可以換另一種運動。"}
          </p>
        )}
        {children}
      </div>
    </>
  );
}
