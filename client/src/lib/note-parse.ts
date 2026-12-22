// 記一筆：把一句話變成一筆記錄。認不出來就說認不出來，不硬猜。
import type { Exercise, InsertWorkoutEntry } from "@shared/schema";
import type { PlanItem } from "@shared/training/today-plan";
import { displayLabel } from "@shared/labels";
import { STEPS_EXERCISE } from "@shared/training/week-board";
import { RUN_EXERCISES, pickRunExercise, runPayload } from "@/lib/week-routes";

export type Note =
  | { kind: "entry"; exercise: Exercise; payload: InsertWorkoutEntry; text: string; hint?: string }
  | { kind: "steps"; exercise: Exercise; daily: number; text: string }
  /** 看得出動作、缺數字 */
  | { kind: "incomplete"; exercise: Exercise; text: string }
  | { kind: "unknown"; name: string; near: Exercise[] };

const DAY_MS = 86_400_000;
const norm = (s: string) => s.replace(/[\s・·]/g, "").toLowerCase();
const isRun = (e: Exercise) => RUN_EXERCISES.includes(e.name);

function findExercise(text: string, exercises: Exercise[], runner: Exercise | null): { exercise: Exercise | null; rest: string; name: string; near: Exercise[] } {
  const list = exercises.filter((e) => e.name !== STEPS_EXERCISE);
  // 名字本身可能有數字或空白，先找「開頭就是某個動作全名」的，取最長的
  const compact = norm(text);
  const exact = list
    .filter((e) => compact.startsWith(norm(displayLabel(e.name))) || compact.startsWith(norm(e.name)))
    .sort((a, b) => b.name.length - a.name.length)[0];
  const cut = /^([^\d]+)(.*)$/.exec(text);
  const name = (cut?.[1] ?? text).trim();
  if (exact) {
    let left = norm(displayLabel(exact.name)).length;
    if (!compact.startsWith(norm(displayLabel(exact.name)))) left = norm(exact.name).length;
    let i = 0;
    for (; i < text.length && left > 0; i++) if (norm(text[i])) left--;
    return { exercise: exact, rest: text.slice(i), name, near: [] };
  }
  const rest = cut?.[2] ?? "";
  if (runner && /^(跑走|跑步|慢跑|跑)$/.test(name)) return { exercise: runner, rest, name, near: [] };
  const key = norm(name);
  const near = key ? list.filter((e) => norm(displayLabel(e.name)).includes(key) || key.includes(norm(displayLabel(e.name)))) : [];
  return { exercise: near.length === 1 ? near[0] : null, rest, name, near };
}

export function parseNote(input: string, exercises: Exercise[], catalog: PlanItem[], runExerciseId?: string | null, now = new Date()): Note | null {
  let text = input.trim().replace(/[０-９．]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
  if (!text) return null;
  let date: string | undefined;
  const day = /^(今天|昨天|前天)\s*/.exec(text);
  if (day) {
    text = text.slice(day[0].length);
    const back = { 今天: 0, 昨天: 1, 前天: 2 }[day[1] as "今天"];
    if (back) date = new Date(now.getTime() - back * DAY_MS).toISOString();
  }
  const when = day && date ? `${day[1]}・` : "";

  const steps = /^(?:步數|走路|散步|每天|平均|日均|\s)*([\d,]+)\s*步?$/.exec(text);
  if (steps && (/步/.test(text))) {
    const exercise = exercises.find((e) => e.name === STEPS_EXERCISE);
    const daily = Number(steps[1].replace(/,/g, ""));
    if (exercise && daily > 0) return { kind: "steps", exercise, daily, text: `這週每天平均 ${daily.toLocaleString("en-US")} 步` };
  }

  const runner = pickRunExercise(new Map(exercises.map((e) => [e.id, e])), runExerciseId);
  const { exercise, rest, name, near } = findExercise(text, exercises, runner);
  if (!exercise) return { kind: "unknown", name, near: near.slice(0, 6) };
  const label = displayLabel(exercise.name);

  const tagged: Record<string, number> = {};
  const free: number[] = [];
  for (const m of Array.from(rest.matchAll(/(\d+(?:\.\d+)?)\s*(kg|公斤|公里|km|分鐘|分|秒|組|下|次|k)?/gi))) {
    const n = Number(m[1]);
    const u = (m[2] ?? "").toLowerCase();
    const slot = /kg|公斤/.test(u) ? "weight" : /公里|km|^k$/.test(u) ? "km" : /分/.test(u) ? "min" : u === "秒" ? "sec" : u === "組" ? "sets" : u ? "reps" : "";
    if (slot) tagged[slot] = n;
    else free.push(n);
  }
  const need = (t: string): Note => ({ kind: "incomplete", exercise, text: t });
  const done = (payload: Omit<InsertWorkoutEntry, "exerciseId">, t: string, hint?: string): Note => ({
    kind: "entry",
    exercise,
    payload: { notes: "", ...payload, exerciseId: exercise.id, ...(date ? { date } : {}) },
    text: `${when}${label} ${t}`,
    hint,
  });

  if (isRun(exercise)) {
    const min = tagged.min ?? free.shift();
    const km = tagged.km ?? free.shift() ?? 0;
    if (!min || min > 1000) return need("再打分鐘和公里，例如「30分 3.6公里」");
    const kmh = km ? km / (min / 60) : 0;
    if (kmh > 25) return need("公里或分鐘好像不對，時速超過 25 公里");
    const p = runPayload(exercise, min, km);
    return done(p, `${min} 分${km ? `・${km} 公里` : ""}`, km ? undefined : "沒寫公里，會全部當成用走的計算");
  }

  const plan = catalog.find((p) => p.exerciseId === exercise.id);
  const timed = /秒|sec/i.test(exercise.unit);
  const minutes = /分|min/i.test(exercise.unit);
  const amount = timed ? (tagged.sec ?? (tagged.min ? tagged.min * 60 : undefined)) : minutes ? (tagged.min ?? (tagged.sec ? tagged.sec / 60 : undefined)) : (tagged.reps ?? tagged.km ?? tagged.min);
  const values = { weight: tagged.weight, reps: amount, sets: tagged.sets } as { weight?: number; reps?: number; sets?: number };
  const loaded = exercise.category === "力量" && !timed && !!plan?.sets.some((s) => s.weight > 0);
  // 沒標單位的數字照「重量 次數 組數」填；平常不加重的動作只有兩個數字時當「次數 組數」
  let slots = (["weight", "reps", "sets"] as const).filter((k) => values[k] === undefined);
  if (free.length < slots.length && !loaded) slots = slots.filter((k) => k !== "weight");
  if (exercise.category !== "力量" && exercise.category !== "核心") slots = slots.filter((k) => k !== "weight");
  slots.forEach((k, i) => {
    if (free[i] !== undefined) values[k] = free[i];
  });
  const unit = timed ? "秒" : exercise.unit;
  if (!values.reps || values.reps <= 0) return need(loaded ? "再打「重量 次數 組數」，例如「60 8 3」" : `再打${unit}數${minutes ? "" : "和組數"}`);
  const sets = values.sets ? Math.min(20, Math.max(1, Math.round(values.sets))) : undefined;
  const weight = values.weight && values.weight > 0 ? Math.min(1000, values.weight) : 0;
  const parts = `${weight ? `${weight} kg × ` : ""}${values.reps} ${unit}${sets ? ` × ${sets} 組` : ""}`;
  if (exercise.category === "力量") {
    const base = plan?.base || exercise.weightFactor;
    return done({ value: values.reps, sets: sets ?? 1, weightFactor: Math.round((base + weight) * 100) / 100, loadKg: weight || null }, sets ? parts : `${parts} × 1 組`);
  }
  return done({ value: values.reps, ...(sets ? { sets } : {}), ...(weight ? { loadKg: weight } : {}) }, parts);
}
