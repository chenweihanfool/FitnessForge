import { useEffect, useState } from "react";
import { Link } from "wouter";
import { useMutation } from "@tanstack/react-query";
import { oldScore, newScore, type ScoreFormula, type ScoreWeights } from "@shared/training/week-score";
import { Loading, Split } from "@/components/v5/frame";
import { Race } from "@/components/v5/race";
import { ThemeToggle } from "@/components/theme-toggle";
import { VersionHistoryDialog } from "@/components/version-history-dialog";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { changelog } from "@/data/changelog";
import { useAuth } from "@/hooks/use-auth";
import { useBoard, useSettings } from "@/hooks/use-board";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, invalidateWorkoutData, queryClient } from "@/lib/queryClient";
import { WEIGHT_STEP, rebalance } from "@/lib/weights";
import { score } from "@/lib/week-text";

const RULES: Record<ScoreFormula, [keyof ScoreWeights, string, string, string][]> = {
  new: [
    ["strength", "重訓", "var(--s)", "一週 16 個正式組拿滿。孤立動作和撐秒數的算半組，暖身不算"],
    ["cardio", "有氧", "var(--c)", "一週 150 分鐘拿滿。用跑的一分鐘算兩分鐘，用走的算一分鐘"],
    ["activity", "活動量", "var(--a)", "運動以外每天 5,000 步拿滿，1,000 步以下不算"],
  ],
  old: [
    ["strength", "重訓", "var(--s)", "重量 × 次數 × 組數 × 動作係數 ÷ 10"],
    ["cardio", "有氧", "var(--c)", "跑步：（分鐘 + 公里 × 10）× 強度係數 × 7.3；其他：分鐘 × 組數 × 強度係數 × 8.8"],
    ["activity", "活動量", "var(--a)", "日均步數 ÷ 500 ×（1 − 0.00002 × 日均步數）× 7 × 2.4"],
  ],
};

export default function SettingsPage() {
  const { board, isError, refetch } = useBoard();
  const { data: settings } = useSettings();
  const { user, isAdmin, logout } = useAuth();
  const { toast } = useToast();
  const [draft, setDraft] = useState<ScoreWeights | null>(null);
  const [askFormula, setAskFormula] = useState(false);
  const [versions, setVersions] = useState(false);
  useEffect(() => setDraft(null), [settings]);

  const save = useMutation({
    mutationFn: (body: Record<string, unknown>) => apiRequest("POST", "/api/settings", body),
    onSuccess: () => {
      invalidateWorkoutData();
      queryClient.invalidateQueries({ queryKey: ["/api/settings"] });
      toast({ title: "存好了", description: "所有週的分數和名次都重新算過" });
    },
    onError: (e: Error) => toast({ title: "沒存成功", description: e.message, variant: "destructive" }),
  });

  if (!board || !settings) return <Loading error={isError} onRetry={refetch} />;
  const formula = settings.scoreFormula;
  const saved: ScoreWeights = { strength: settings.strengthWeight, cardio: settings.cardioWeight, activity: settings.activityWeight };
  const w = draft ?? saved;
  const changed = draft !== null && (Object.keys(saved) as (keyof ScoreWeights)[]).some((k) => draft[k] !== saved[k]);
  const totals = board.weeks.map((x) => (formula === "old" ? oldScore(x.oldRaw, w) : newScore(x.sets, x.credit, x.otherSteps, w)).total);
  const now = totals[totals.length - 1];
  const other: ScoreFormula = formula === "new" ? "old" : "new";

  return (
    <>
      <Split
        layout="set"
        flood={
          <>
            <h1 className="f-title" data-testid="text-settings-title">設定</h1>
            <p className="mt-1.5">你覺得哪種運動重要，就給它多一點分</p>
            <p className="f-lead !min-h-0" aria-live="polite" data-testid="settings-preview">照{changed ? "新的" : "現在的"}配分，這週第 {1 + totals.filter((t) => t > now).length} 名，{score(now)} 分</p>
            <Race past={board.weeks.slice(0, -1).map((x, i) => ({ ...x, total: totals[i] }))} value={now} />
          </>
        }
      >
        <h2>配分</h2>
        {RULES[formula].map(([key, name, color, rule]) => (
          <label key={key} className="f-slider" style={{ "--k": color } as React.CSSProperties}>
            <span>{name}<span className="f-mut block font-normal">{rule}</span></span>
            <span className="f-num" data-testid={`weight-${key}`}>{w[key]}</span>
            <input type="range" min="0" max="100" step={WEIGHT_STEP} value={w[key]} onChange={(e) => setDraft(rebalance(w, key, Number(e.target.value)))} aria-label={`${name}配分`} data-testid={`slider-${key}`} />
          </label>
        ))}
        {formula === "new" && <p className="f-mut mt-1">每一類超過達標量還會加分，但越加越少；三類加起來就是這週的分數。</p>}
        {changed && (
          <div className="flex items-center gap-4">
            <button type="button" className="f-big flex-1" disabled={save.isPending} onClick={() => save.mutate({ strengthWeight: w.strength, cardioWeight: w.cardio, activityWeight: w.activity })} data-testid="button-save-settings">{save.isPending ? "儲存中" : "儲存配分"}</button>
            <button type="button" className="f-link mt-4" onClick={() => setDraft(null)}>不改了</button>
          </div>
        )}

        <h2>資料</h2>
        <ul className="f-list">
          <Item title="匯入舊資料" text="Excel 或 CSV" href="/import" />
          <Item title="匯出全部紀錄" text="下載備份" href="/export" />
          <Item title="動作清單" text="新增、修改、刪除動作" href="/exercises" />
          <Item title="新舊公式對照" text="每週用兩種算法各排第幾" href="/score-lab" />
          <li>
            <div><b>{formula === "new" ? "現在用新公式" : "現在用舊公式"}</b><p className="f-mut">紀錄不會變，隨時可以換回來</p></div>
            <button type="button" className="f-link shrink-0" onClick={() => setAskFormula(true)} data-testid="button-switch-formula">改用{other === "old" ? "舊" : "新"}公式</button>
          </li>
          {isAdmin && <Item title="管理" text="使用者、動作參數匯入、重算訓練量" href="/admin" />}
        </ul>

        <h2>這個 APP</h2>
        <ul className="f-list">
          <li><div><b>深色或淺色</b><p className="f-mut">改內容區的底色</p></div><ThemeToggle /></li>
          <li>
            <div><b>版本 {changelog[0].version}</b><p className="f-mut">{changelog[0].title}</p></div>
            <button type="button" className="f-link shrink-0" onClick={() => setVersions(true)} data-testid="button-version-badge">更新紀錄</button>
          </li>
          {user && (
            <li>
              <div><b>{user.username}</b><p className="f-mut">{isAdmin ? "管理員" : "已登入"}</p></div>
              <button type="button" className="f-link shrink-0" onClick={() => logout()} data-testid="button-logout">登出</button>
            </li>
          )}
        </ul>

        <h2>以前的頁面在哪</h2>
        <ul className="f-list">
          {[["這週", "今天、分析、排名、疲勞"], ["紀錄", "資料記錄、週報告、月季回顧、生涯"], ["進步", "運動管理、運動統計、肌群"], ["設定", "配分、匯入、匯出、管理"]].map(([a, b]) => <li key={a}><b className="shrink-0">{a}</b><span className="f-mut text-right">{b}</span></li>)}
        </ul>
      </Split>

      <VersionHistoryDialog entries={changelog} open={versions} onOpenChange={setVersions} />
      <AlertDialog open={askFormula} onOpenChange={setAskFormula}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>改用{other === "old" ? "舊" : "新"}公式？</AlertDialogTitle>
            <AlertDialogDescription>
              {other === "old"
                ? "每週分數和名次會變回 5.0 以前的算法，入口網的運動分數也一起變。紀錄不會動到，隨時能換回來。"
                : "每週分數和名次會改用新算法：三種運動各自達標就拿滿，入口網的運動分數也一起變。"}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>先不要</AlertDialogCancel>
            <AlertDialogAction onClick={() => save.mutate({ scoreFormula: other })} data-testid="confirm-switch-formula">改用{other === "old" ? "舊" : "新"}公式</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

function Item({ title, text, href }: { title: string; text: string; href: string }) {
  return (
    <li>
      <div><b>{title}</b><p className="f-mut">{text}</p></div>
      <Link className="f-link shrink-0" href={href}>打開</Link>
    </li>
  );
}
