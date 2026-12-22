import type { Choice } from "@/lib/week-routes";

// 使用者當天改過的重訓清單（隔天自動回到建議）
const KEY = "ff-today-choice";

export function readChoice(day: string): Choice[] | null {
  try {
    const c = JSON.parse(localStorage.getItem(KEY) ?? "null");
    if (c?.day !== day || !Array.isArray(c.items)) return null;
    return c.items.filter((i: Choice) => i && typeof i.id === "string" && i.sets > 0);
  } catch {
    return null;
  }
}

export function saveChoice(day: string, items: Choice[] | null) {
  try {
    if (items) localStorage.setItem(KEY, JSON.stringify({ day, items }));
    else localStorage.removeItem(KEY);
  } catch {
    /* 存不下來就只在這次開著時有效 */
  }
}
