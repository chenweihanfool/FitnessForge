// 語音讀秒的發聲。兩種方式：
//   1. 瀏覽器內建的語音合成（Web Speech API）有中文語音時用它（手機、Windows、macOS）。
//   2. 沒有中文語音時（Linux 的 Flatpak Chromium 完全沒有語音、或只有英文語音），
//      把句子拆成預錄音檔依序播放（拆法在 lib/voice-clips.ts，音檔在 public/voice/）。
// 要唸什麼由 lib/voice-count.ts 決定；開關存在 localStorage（預設開），每次發聲都重讀，
// 跟練畫面與計時卡兩處的開關共用同一個設定。
// iOS Safari 要先在使用者點擊時發過一次聲才允許之後自動發聲，所以按鈕的 onClick 裡會先 speak 一次。

import { readVoiceEnabled } from "@/lib/voice-count";
import { PAUSE, clipsFor } from "@/lib/voice-clips";

const PAUSE_MS = 150;

// ---------- 語音合成 ----------

let cachedVoice: SpeechSynthesisVoice | null = null;

function synthAvailable(): boolean {
  return typeof window !== "undefined" && "speechSynthesis" in window && typeof SpeechSynthesisUtterance !== "undefined";
}

/** 中文語音；沒有（或清單還沒載入）回傳 null。清單是非同步載入的，所以每次都重找到有為止。 */
function zhVoice(): SpeechSynthesisVoice | null {
  if (cachedVoice) return cachedVoice;
  if (!synthAvailable()) return null;
  let voices: SpeechSynthesisVoice[] = [];
  try {
    voices = window.speechSynthesis.getVoices();
  } catch {
    return null;
  }
  cachedVoice =
    voices.find((v) => /zh[-_]TW/i.test(v.lang)) ??
    voices.find((v) => /zh[-_](HK|Hant)/i.test(v.lang)) ??
    voices.find((v) => /^zh/i.test(v.lang)) ??
    null;
  return cachedVoice;
}

// 及早觸發語音清單載入，第一次發聲時才比較可能已經知道有沒有中文語音
if (synthAvailable()) {
  try {
    window.speechSynthesis.getVoices();
    window.speechSynthesis.addEventListener?.("voiceschanged", () => void zhVoice());
  } catch {
    /* ignore */
  }
}

function speakSynth(text: string, voice: SpeechSynthesisVoice, interrupt: boolean) {
  const synth = window.speechSynthesis;
  if (interrupt) synth.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.voice = voice;
  u.lang = voice.lang;
  u.rate = 1.1;
  synth.speak(u);
}

// ---------- 預錄音檔 ----------

const clipCache = new Map<string, HTMLAudioElement>();
let queue: string[] = [];
let current: HTMLAudioElement | null = null;
let pauseTimer: number | null = null;
// 每次開始播一段或中斷都換號；舊播放的 ended／error／play() 失敗回呼號碼不符就不理
// （同一個音檔元素會被重複使用，「第 1 組」被「第 2 組」中斷時兩次都是 di.mp3）
let playToken = 0;

function clipUrl(name: string): string {
  const base = (import.meta.env?.BASE_URL ?? "/").replace(/\/?$/, "/");
  return `${base}voice/${name}.mp3`;
}

function clip(name: string): HTMLAudioElement {
  let a = clipCache.get(name);
  if (!a) {
    a = new Audio(clipUrl(name));
    a.preload = "auto";
    clipCache.set(name, a);
  }
  return a;
}

function playNext() {
  current = null;
  const token = ++playToken;
  const name = queue.shift();
  if (name === undefined) return;
  if (name === PAUSE) {
    pauseTimer = window.setTimeout(() => {
      pauseTimer = null;
      if (token === playToken) playNext();
    }, PAUSE_MS);
    return;
  }
  const a = clip(name);
  current = a;
  const done = () => {
    if (token !== playToken) return;
    a.onended = null;
    a.onerror = null;
    playNext();
  };
  a.onended = done;
  a.onerror = done; // 單一音檔載入失敗就跳過，不卡住後面
  try {
    a.currentTime = 0;
    const p = a.play();
    if (p && typeof p.catch === "function") p.catch(done);
  } catch {
    done();
  }
}

function stopClips() {
  playToken++;
  queue = [];
  if (pauseTimer !== null) {
    window.clearTimeout(pauseTimer);
    pauseTimer = null;
  }
  if (current) {
    const a = current;
    current = null;
    a.onended = null;
    a.onerror = null;
    try {
      a.pause();
    } catch {
      /* ignore */
    }
  }
}

function speakClips(text: string, interrupt: boolean) {
  const names = clipsFor(text);
  if (interrupt) stopClips();
  if (!names.length) return;
  const idle = current === null && pauseTimer === null && queue.length === 0;
  if (!idle) queue.push(PAUSE); // 排在還沒唸完的後面，中間停一下
  queue.push(...names);
  if (idle) playNext();
}

// ---------- 對外 ----------

/**
 * 唸出一段文字。
 * @param interrupt true（預設）先停掉還沒唸完的，倒數數字用這個，避免舊的秒數排隊；
 *                  false 排在後面唸，例如「休息結束」之後接「第 2 組，開始」。
 */
export function speak(text: string, interrupt = true) {
  if (!readVoiceEnabled()) return;
  if (typeof window === "undefined") return;
  try {
    const voice = zhVoice();
    if (voice) {
      // 中文語音可能是播音檔途中才載入的：中斷時連音檔一起停
      if (interrupt) stopClips();
      speakSynth(text, voice, interrupt);
    } else {
      if (interrupt && synthAvailable()) window.speechSynthesis.cancel();
      speakClips(text, interrupt);
    }
  } catch {
    /* 發不出聲就算了，還有畫面與嗶聲 */
  }
}

/** 唸動作名稱這類任意文字：預錄音檔只有數字與固定詞，沒有語音合成就不唸（免得只唸出其中一個字） */
export function speakFreeText(text: string, interrupt = false) {
  if (zhVoice()) speak(text, interrupt);
}

export function stopSpeaking() {
  try {
    if (synthAvailable()) window.speechSynthesis.cancel();
  } catch {
    /* ignore */
  }
  try {
    stopClips();
  } catch {
    /* ignore */
  }
}

/** 有語音合成或能播音檔就算支援（幾乎所有瀏覽器都能播音檔） */
export function voiceSupported(): boolean {
  return typeof window !== "undefined" && (synthAvailable() || typeof Audio !== "undefined");
}
