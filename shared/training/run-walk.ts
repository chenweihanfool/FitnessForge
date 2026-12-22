// 跑走教練：每一階是「跑幾分、走幾分」。狀態只存時間戳，畫面隨時用現在時間算出跑到哪，
// 所以鎖螢幕、切到別的 App、重新整理之後，時間都還是對的。

export const RUN_WALK_LEVELS: readonly (readonly [number, number])[] = [
  [1, 2], [2, 2], [2, 1], [3, 1], [5, 1], [8, 1], [10, 1], [15, 1], [30, 0],
];
/** 同一階完成幾次才升 */
export const SESSIONS_PER_LEVEL = 3;
/** 估公里用；結束時可以自己改 */
const RUN_KMH = 8;
const WALK_KMH = 5.5;

export interface Segment {
  run: boolean;
  seconds: number;
}

export function buildSegments(level: number, rounds: number): Segment[] {
  const [run, walk] = RUN_WALK_LEVELS[level];
  return Array.from({ length: rounds }, () => [{ run: true, seconds: run * 60 }, ...(walk ? [{ run: false, seconds: walk * 60 }] : [])]).flat();
}

export const estimateKm = (runSeconds: number, walkSeconds: number) => (runSeconds * RUN_KMH + walkSeconds * WALK_KMH) / 3600;

/** 還沒用過教練：從最近幾次的跑步比例推起點（跑的時間占比不超過最近平均的最高一階） */
export function startingLevel(runShares: number[]): number {
  if (!runShares.length) return 0;
  const avg = runShares.reduce((a, b) => a + b, 0) / runShares.length;
  let level = 0;
  // 30 分鐘不停的最後一階要自己練到，不直接給
  RUN_WALK_LEVELS.slice(0, -1).forEach(([r, w], i) => {
    if (r / (r + w) <= avg + 0.02) level = i;
  });
  return level;
}

export interface RunWalkState {
  id: string;
  exerciseId: string;
  level: number;
  segments: Segment[];
  startedAt: number;
  /** 暫停中：從何時開始 */
  pausedAt: number | null;
  /** 之前暫停過的總毫秒 */
  pausedMs: number;
  /** 跑完或提早結束的時間 */
  endedAt: number | null;
}

export const totalSeconds = (segments: Segment[]) => segments.reduce((t, s) => t + s.seconds, 0);

export function elapsedSeconds(s: RunWalkState, now: number): number {
  const until = s.endedAt ?? s.pausedAt ?? now;
  return Math.min(totalSeconds(s.segments), Math.max(0, (until - s.startedAt - s.pausedMs) / 1000));
}

export interface RunWalkPosition {
  /** 現在第幾段；全部跑完是 segments.length */
  index: number;
  /** 這一段還剩幾秒 */
  left: number;
  runSeconds: number;
  walkSeconds: number;
  finished: boolean;
}

export function positionAt(s: RunWalkState, now: number): RunWalkPosition {
  let rest = elapsedSeconds(s, now);
  let runSeconds = 0;
  let walkSeconds = 0;
  for (let i = 0; i < s.segments.length; i++) {
    const seg = s.segments[i];
    const used = Math.min(rest, seg.seconds);
    if (seg.run) runSeconds += used;
    else walkSeconds += used;
    if (rest < seg.seconds) return { index: i, left: seg.seconds - rest, runSeconds, walkSeconds, finished: false };
    rest -= seg.seconds;
  }
  return { index: s.segments.length, left: 0, runSeconds, walkSeconds, finished: true };
}

export function pauseRun(s: RunWalkState, now: number): RunWalkState {
  return s.pausedAt !== null || s.endedAt !== null ? s : { ...s, pausedAt: now };
}
export function resumeRun(s: RunWalkState, now: number): RunWalkState {
  return s.pausedAt === null ? s : { ...s, pausedAt: null, pausedMs: s.pausedMs + (now - s.pausedAt) };
}
/** 結束；跑完的話停在剛好跑完的時刻，不把之後放著的時間算進去 */
export function endRun(s: RunWalkState, now: number): RunWalkState {
  if (s.endedAt !== null) return s;
  return { ...s, endedAt: Math.min(s.pausedAt ?? now, s.startedAt + s.pausedMs + totalSeconds(s.segments) * 1000), pausedAt: null };
}

/** 做完一次之後的進度。至少跑完九成才算；偏累時只記次數、不升階 */
export function nextProgress(level: number, done: number, completed: number, tired: boolean): { level: number; done: number; up: boolean } {
  if (completed < 0.9) return { level, done, up: false };
  const count = done + 1;
  if (count >= SESSIONS_PER_LEVEL && !tired && level < RUN_WALK_LEVELS.length - 1) return { level: level + 1, done: 0, up: true };
  return { level, done: count, up: false };
}
