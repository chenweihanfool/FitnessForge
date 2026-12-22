import { useEffect, type ReactNode } from "react";
import { Link, useLocation } from "wouter";
import { useQueryClient } from "@tanstack/react-query";
import { dayIndexToKey, taipeiDayIndex } from "@shared/training/time";
import type { WeekBoard } from "@shared/training/week-board";
import { useBoard } from "@/hooks/use-board";
import { useAuth } from "@/hooks/use-auth";
import { invalidateWorkoutData } from "@/lib/queryClient";

export type Place = "week" | "log" | "progress" | "settings";

const PLACES: { id: Place; title: string; url: string }[] = [
  { id: "week", title: "這週", url: "/" },
  { id: "log", title: "紀錄", url: "/log" },
  { id: "progress", title: "進步", url: "/progress" },
  { id: "settings", title: "設定", url: "/settings" },
];

/** 次頁歸在哪個地方底下；網址沿用舊版，書籤不會失效 */
const SUB_PAGES: { url: string; title: string; place: Place; admin?: boolean }[] = [
  { url: "/analysis", title: "分析", place: "week" },
  { url: "/entries", title: "全部記錄", place: "log" },
  { url: "/report", title: "週報告", place: "log" },
  { url: "/report/period", title: "月／季回顧", place: "log" },
  { url: "/career", title: "生涯", place: "log" },
  { url: "/exercises", title: "動作清單", place: "progress" },
  { url: "/import", title: "匯入", place: "settings" },
  { url: "/export", title: "匯出", place: "settings" },
  { url: "/score-lab", title: "新舊公式對照", place: "settings" },
  { url: "/admin", title: "管理", place: "settings", admin: true },
];

export function placeOf(path: string): Place {
  const main = PLACES.find((p) => p.url === path);
  if (main) return main.id;
  if (path.startsWith("/exercises")) return "progress";
  return SUB_PAGES.find((p) => p.url === path)?.place ?? "week";
}

/** 左（手機在上）深底、右（手機在下）內容 */
export function Split({ flood, children, layout }: { flood: ReactNode; children: ReactNode; layout?: "log" | "set" | "sub" }) {
  return (
    <main className="f-view" data-layout={layout}>
      <div className="f-flood">{flood}</div>
      <div className="f-sheet">{children}</div>
    </main>
  );
}

/** 沿用的詳細頁：同一個外殼，左邊切換同一區的其他頁 */
export function SubPage({ children }: { children: ReactNode }) {
  const [path] = useLocation();
  const { isAdmin } = useAuth();
  const place = PLACES.find((p) => p.id === placeOf(path))!;
  const siblings = SUB_PAGES.filter((p) => p.place === place.id && (!p.admin || isAdmin));
  const here = siblings.filter((s) => path === s.url || path.startsWith(`${s.url}/`)).sort((a, b) => b.url.length - a.url.length)[0];
  return (
    <Split
      layout="sub"
      flood={
        <>
          <p className="f-title">{place.title}</p>
          <div className="f-seg" role="navigation" aria-label={`${place.title}底下的頁面`}>
            <Link href={place.url}>回{place.title}</Link>
            {siblings.map((s) => (
              <Link key={s.url} href={s.url} aria-current={here?.url === s.url ? "page" : undefined}>{s.title}</Link>
            ))}
          </div>
        </>
      }
    >
      {children}
    </Split>
  );
}

export function PlaceNav({ onNote }: { onNote: () => void }) {
  const [path] = useLocation();
  const now = placeOf(path);
  const link = (p: (typeof PLACES)[number]) => (
    <Link key={p.id} href={p.url} aria-current={now === p.id ? "page" : undefined} data-testid={`nav-${p.id}`}>{p.title}</Link>
  );
  return (
    <nav className="f-nav" aria-label="主要導覽">
      {PLACES.slice(0, 2).map(link)}
      <button type="button" className="f-add" onClick={onNote} aria-label="記一筆" title="記一筆（按 N）" data-testid="nav-note">+</button>
      {PLACES.slice(2).map(link)}
    </nav>
  );
}

/** 底色跟著疲勞走；開著過夜就換成新的一天 */
export function useZoneAndDay() {
  const { board } = useBoard();
  const client = useQueryClient();
  const zone = board?.fatigue.zone ?? "normal";
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.z = zone === "insufficient" ? "normal" : zone;
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", getComputedStyle(root).getPropertyValue("--deep").trim());
  }, [zone]);
  useEffect(() => {
    const check = () => {
      if (document.visibilityState !== "visible") return;
      const cached = client.getQueryData<WeekBoard>(["/api/training/board"]);
      if (cached && cached.today !== dayIndexToKey(taipeiDayIndex(new Date()))) invalidateWorkoutData();
    };
    document.addEventListener("visibilitychange", check);
    const id = window.setInterval(check, 60_000);
    return () => {
      document.removeEventListener("visibilitychange", check);
      window.clearInterval(id);
    };
  }, [client]);
}

export function Loading({ error, onRetry }: { error?: boolean; onRetry?: () => void }) {
  return (
    <main className="f-view">
      <div className="f-flood">
        {error ? (
          <div data-testid="load-error">
            <p className="f-title">讀不到資料</p>
            <p className="mt-3">可能是沒網路，或伺服器正在重新啟動。</p>
            <button type="button" className="f-ghost mt-4" onClick={onRetry}>再試一次</button>
          </div>
        ) : (
          <p role="status">讀取中</p>
        )}
      </div>
      <div className="f-sheet" />
    </main>
  );
}
