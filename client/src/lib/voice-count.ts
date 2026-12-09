// 語音讀秒：決定倒數到哪一秒要唸什麼（純函式，發聲在 components/training/voice.ts）。
//
// 規則：
//   - 最後 5 秒逐秒唸「5、4、3、2、1」
//   - 其餘每逢 10 的倍數唸「剩 N 秒」（滿一分鐘的唸「剩 1 分鐘」「剩 1 分 30 秒」）
//   - 剛開始的那一秒不唸（開始時另有「開始，30 秒」這類提示），0 秒不唸（結束另有提示）
//
// 計時器每 200～250ms 跑一次，用「上次唸到的秒數」去重：同一秒只唸一次，
// 手機鎖屏或分頁節流跳過好幾秒時，只唸最新那一秒，不會補唸一串。

export const VOICE_KEY = "ff-voice-count";

/** 剩餘毫秒 → 目前顯示的秒數（跟畫面 formatRemaining 一樣無條件進位） */
export function displaySeconds(ms: number): number {
  return Math.max(0, Math.ceil(ms / 1000));
}

/** 秒數 → 口語（90 → 「1 分 30 秒」，60 → 「1 分鐘」，45 → 「45 秒」） */
export function spokenDuration(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  if (m === 0) return `${s} 秒`;
  if (s === 0) return `${m} 分鐘`;
  return `${m} 分 ${s} 秒`;
}

/**
 * 這一秒要唸什麼；不用唸回傳 null。
 * @param sec 目前顯示的剩餘秒數
 * @param total 這段倒數的總秒數
 * @param lastSpoken 上次已經處理過的秒數（同一秒不重複唸）
 */
export function cueFor(sec: number, total: number, lastSpoken: number | null): string | null {
  if (sec === lastSpoken) return null;
  if (sec <= 0 || sec >= total) return null;
  if (sec <= 5) return String(sec);
  if (sec % 10 === 0) return `剩 ${spokenDuration(sec)}`;
  return null;
}

export function readVoiceEnabled(): boolean {
  // 預設開啟；使用者關掉才存 "0"
  return typeof localStorage === "undefined" || localStorage.getItem(VOICE_KEY) !== "0";
}
