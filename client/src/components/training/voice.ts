// 語音讀秒的發聲：用瀏覽器內建的語音合成（Web Speech API），不需網路、不需權限。
// 要唸什麼由 lib/voice-count.ts 決定；開關存在 localStorage（預設開），每次發聲都重讀，
// 跟練畫面與計時卡兩處的開關共用同一個設定。
// iOS Safari 要先在使用者點擊時發過一次聲才允許之後自動發聲，所以按鈕的 onClick 裡會先 speak 一次。

import { readVoiceEnabled } from "@/lib/voice-count";

let cachedVoice: SpeechSynthesisVoice | null | undefined;

function pickVoice(): SpeechSynthesisVoice | null {
  if (cachedVoice !== undefined && cachedVoice !== null) return cachedVoice;
  const voices = window.speechSynthesis.getVoices();
  if (!voices.length) return null; // 有些瀏覽器語音清單是非同步載入，先用預設語音、下次再挑
  cachedVoice =
    voices.find((v) => /zh[-_]TW/i.test(v.lang)) ??
    voices.find((v) => /zh[-_](HK|Hant)/i.test(v.lang)) ??
    voices.find((v) => /^zh/i.test(v.lang)) ??
    null;
  return cachedVoice;
}

/**
 * 唸出一段文字。
 * @param interrupt true（預設）先停掉還沒唸完的，倒數數字用這個，避免舊的秒數排隊；
 *                  false 排在後面唸，例如「休息結束」之後接「第 2 組，開始」。
 */
export function speak(text: string, interrupt = true) {
  if (!readVoiceEnabled()) return;
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
  try {
    const synth = window.speechSynthesis;
    if (interrupt) synth.cancel();
    const u = new SpeechSynthesisUtterance(text);
    const voice = pickVoice();
    if (voice) u.voice = voice;
    u.lang = voice?.lang ?? "zh-TW";
    u.rate = 1.1;
    synth.speak(u);
  } catch {
    /* 不支援語音就算了，還有畫面與嗶聲 */
  }
}

export function stopSpeaking() {
  try {
    window.speechSynthesis?.cancel();
  } catch {
    /* ignore */
  }
}

export function voiceSupported(): boolean {
  return typeof window !== "undefined" && "speechSynthesis" in window;
}
