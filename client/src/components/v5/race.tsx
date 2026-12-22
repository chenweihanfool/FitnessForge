import { useLayoutEffect, useRef, useState } from "react";
import type { BoardWeek } from "@shared/training/week-board";

/** 每週一根，由低到高排好；這週的那根會隨試算滑到新的名次 */
export function Race({ past, value }: { past: BoardWeek[]; value: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = ref.current!;
    const read = () => setBox({ w: el.clientWidth, h: el.clientHeight });
    read();
    const ob = new ResizeObserver(read);
    ob.observe(el);
    return () => ob.disconnect();
  }, []);
  const all = [...past.map((w) => ({ key: w.weekStart, v: w.total })), { key: "me", v: value }].sort((a, b) => a.v - b.v);
  const at = new Map(all.map((x, i) => [x.key, i]));
  const max = Math.max(1, ...all.map((x) => x.v));
  const step = box.w / all.length;
  const height = (v: number) => 0.05 + 0.95 * (v / max);
  const me = at.get("me")!;
  const bar = (key: string, v: number, cls = "") => (
    <i key={key} className={cls} style={{ width: Math.max(1, step - (step > 9 ? 3 : 1)), transform: `translateX(${at.get(key)! * step}px) scaleY(${height(v)})` }} />
  );
  return (
    <div className="f-race" ref={ref} aria-hidden="true" data-testid="race">
      {past.map((w) => bar(w.weekStart, w.total))}
      {bar("me", value, "me")}
      <b style={{ transform: `translate(${Math.min(Math.max(0, me * step - 8), Math.max(0, box.w - 30))}px, ${(box.h - 24) * (1 - height(value)) + 2}px)` }}>這週</b>
    </div>
  );
}
