// 預錄語音：瀏覽器沒有中文語音合成時（例如 Linux 的 Flatpak Chromium 完全沒有語音、
// 或只有英文語音），把要唸的句子拆成預錄音檔依序播放。純函式，播放在 components/training/voice.ts。
//
// 音檔在 client/public/voice/<名稱>.mp3：數字 1～100 是 n1～n100，其餘詞見 WORD_CLIPS。
// 2026-12-20 用 edge-tts zh-TW-HsiaoChenNeural（rate +10%）產生，ffmpeg 裁掉頭尾靜音。
// 要加新詞：產生同樣規格的 mp3 放進 public/voice，再把詞加進 WORD_CLIPS（測試會檢查檔案存在）。

/** 句中逗號：播放時停一下 */
export const PAUSE = "|";

export const MAX_NUMBER_CLIP = 100;

/** 詞 → 音檔名稱（不含副檔名） */
export const WORD_CLIPS: Record<string, string> = {
  語音讀秒已開啟: "voice-on",
  休息結束: "rest-end",
  休息: "rest",
  開始: "start",
  完成: "done",
  分鐘: "min",
  分钟: "min",
  第: "di",
  組: "zu",
  组: "zu",
  秒: "sec",
  分: "fen",
  下: "xia",
  次: "ci",
  剩: "left",
  公尺: "meter",
  公里: "km",
  圈: "lap",
  步: "step",
};

/** 所有音檔名稱（測試用來確認檔案都在） */
export function allClipNames(): string[] {
  const nums = Array.from({ length: MAX_NUMBER_CLIP }, (_, i) => `n${i + 1}`);
  return [...nums, ...Array.from(new Set(Object.values(WORD_CLIPS)))];
}

// 長的詞先比對，「休息結束」不會被拆成「休息」＋未知
const WORDS_LONGEST_FIRST = Object.keys(WORD_CLIPS).sort((a, b) => b.length - a.length);

/**
 * 把句子拆成音檔名稱序列。數字 1～100 用數字音檔；認得的詞用詞音檔；
 * 不認得的字（例如自訂單位「公斤」、超過 100 的數字）略過，不讓整句失聲。
 * 逗號變成 PAUSE（不會出現在開頭、結尾或連續兩個）。
 */
export function clipsFor(text: string): string[] {
  const out: string[] = [];
  const pushPause = () => {
    if (out.length && out[out.length - 1] !== PAUSE) out.push(PAUSE);
  };
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "，" || ch === "," || ch === "、" || ch === "。") {
      pushPause();
      i++;
      continue;
    }
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    const digits = /^\d+/.exec(text.slice(i));
    if (digits) {
      const n = Number(digits[0]);
      if (n >= 1 && n <= MAX_NUMBER_CLIP) out.push(`n${n}`);
      i += digits[0].length;
      continue;
    }
    const word = WORDS_LONGEST_FIRST.find((w) => text.startsWith(w, i));
    if (word) {
      out.push(WORD_CLIPS[word]);
      i += word.length;
      continue;
    }
    i++; // 不認得的字略過
  }
  if (out[out.length - 1] === PAUSE) out.pop();
  return out;
}
