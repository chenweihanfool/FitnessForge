// 逐組樣板（遞增 / 自訂）的純計算。記錄本身只存平均值（次數 × 組數 @ 平均重量），
// 但「總訓練量」要保持跟逐組實際相加一致，所以用「次數加權平均重量」換算；
// 逐組明細另外存在 setDetails，下次才能原樣還原成同樣的遞增方式。
// 每組的 weight 是「外加負重」（kg，可為 0）；合計強度 = 動作強度 + 平均外加負重，由頁面加上。

export interface SetRow {
  weight: number;
  reps: number;
}
export type SetRowInput = { weight: number | ""; reps: number | "" };

export function validRows(rows: SetRowInput[]): SetRow[] {
  return rows.filter(
    (s): s is SetRow => typeof s.weight === "number" && typeof s.reps === "number" && s.weight >= 0 && s.reps > 0,
  );
}

/** 逐組 → 單列（value/sets/weightFactor）：次數加權平均重量，總容量（Σ重量×次數）不變 */
export function computeCustomSets(rows: SetRowInput[]) {
  const valid = validRows(rows);
  if (valid.length === 0) return null;
  const totalVolume = valid.reduce((sum, s) => sum + s.weight * s.reps, 0);
  const avgReps = valid.reduce((sum, s) => sum + s.reps, 0) / valid.length;
  const avgWeight = totalVolume / (avgReps * valid.length);
  return { count: valid.length, totalVolume, avgReps, avgWeight };
}

/**
 * 遞增樣板：依「起始重量／每組遞增／總組數／每組次數／每組次數遞減」產生每組明細
 * （次數遞減 0 = 每組次數相同）。次數遞減到 1 以下夾在 1。
 */
export function computeProgressiveSets(
  startWeight: number,
  weightIncrement: number,
  numSets: number,
  baseReps: number,
  repsDecrement: number,
): SetRow[] {
  const sets: SetRow[] = [];
  for (let i = 0; i < numSets; i++) {
    sets.push({ weight: startWeight + i * weightIncrement, reps: Math.max(1, baseReps - i * repsDecrement) });
  }
  return sets;
}

export interface ProgressionParams {
  startWeight: number;
  increment: number;
  numSets: number;
  repsPerSet: number;
  repsDecrement: number;
}

const EPS = 1e-6;

/**
 * 看逐組明細是不是遞增樣板產生的：重量每組增加固定值、次數每組減少固定值（含 0），
 * 次數減到 1 以下夾在 1（跟 computeProgressiveSets 一樣，例如 8→6→4→2→1）。是的話回傳樣板參數。
 */
export function detectProgression(rows: SetRow[]): ProgressionParams | null {
  if (rows.length < 2) return null;
  const dw = rows[1].weight - rows[0].weight;
  const dr = rows[0].reps - rows[1].reps; // 每組減少幾下
  if (dr < 0) return null;
  for (let i = 1; i < rows.length; i++) {
    if (Math.abs(rows[i].weight - rows[i - 1].weight - dw) > EPS) return null;
    if (Math.abs(rows[i].reps - Math.max(1, rows[0].reps - i * dr)) > EPS) return null;
  }
  return { startWeight: rows[0].weight, increment: dw, numSets: rows.length, repsPerSet: rows[0].reps, repsDecrement: dr };
}

/** 上次同一動作的資料（新增一組時帶入用） */
export interface LastSetsHint {
  /** 上次的逐組明細（遞增/自訂樣板才有） */
  setDetails: SetRow[] | null;
  /** 上次每組次數（一般記錄的 value） */
  reps: number | null;
  /** 上次的外加負重（kg）；沒有就 0 */
  externalLoad: number | null;
  /** 上次的組數（一般記錄的 sets）；逐組帶入時照這個數量展開 */
  sets?: number | null;
}

/**
 * 逐組自訂按「新增一組」要帶入的值，優先順序：
 *  1. 上次同一動作有逐組明細、而且有這一組（第 N 組）→ 照上次第 N 組的重量與次數
 *  2. 這次已經有上一組（有填東西）→ 沿用上一組的重量與次數（通常下一組跟上一組一樣）
 *  3. 上次是一般記錄 → 上次的外加負重 × 每組次數
 *  4. 都沒有 → 空白
 */
export function nextSetRow(rows: SetRowInput[], last: LastSetsHint | null): SetRowInput {
  const idx = rows.length;
  const fromLast = last?.setDetails?.[idx];
  if (fromLast) return { weight: fromLast.weight, reps: fromLast.reps };
  const prev = rows[idx - 1];
  if (prev && (prev.weight !== "" || prev.reps !== "")) return { weight: prev.weight, reps: prev.reps };
  if (last?.reps && last.reps > 0) return { weight: last.externalLoad ?? 0, reps: last.reps };
  return { weight: "", reps: "" };
}

/**
 * 切到逐組自訂（或開始跟練）、表格還是空的時候：上次有明細就整份帶入；
 * 上次是一般記錄（例如 7 下 × 3 組）就照上次組數展開成 3 列，不是只帶 1 列。
 */
export function initialCustomRows(last: LastSetsHint | null): SetRowInput[] {
  if (last?.setDetails?.length) return last.setDetails.map((s) => ({ weight: s.weight, reps: s.reps }));
  const first = nextSetRow([], last);
  if (first.reps === "") return [first];
  return Array.from({ length: clampSetCount(last?.sets) }, () => ({ ...first }));
}

/** 組數夾在 1～10，沒填當 1 */
export function clampSetCount(n: number | null | undefined): number {
  return typeof n === "number" && Number.isFinite(n) ? Math.min(10, Math.max(1, Math.round(n))) : 1;
}
