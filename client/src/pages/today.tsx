import { useMemo, useState } from "react";
import { Link } from "wouter";
import { ArrowRight, Pencil, Play, Plus, Replace, X } from "lucide-react";
import { displayLabel } from "@shared/labels";
import { dayIndexToKey, taipeiDayIndex } from "@shared/training/time";
import type { PlanItem, TodayMuscle, TodayPlan } from "@shared/training/today-plan";
import { DayEntriesDialog } from "@/components/dashboard/day-entries-dialog";
import { StepsCard } from "@/components/dashboard/steps-card";
import { WeekStrip } from "@/components/dashboard/week-strip";
import { BodyMap } from "@/components/training/body-map";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { useTodayPlan } from "@/hooks/use-training";
import { isTimedUnit } from "@/lib/guided-session";
import { openWorkout, startWorkout, useWorkout } from "@/lib/workout-store";

// 首頁「今天」：看恢復狀況 → 看建議 → 開始。圖表與排名在「分析」。

const CHOICE_KEY = "ff-today-choice";
const MAX_ITEMS = 12;

/** 使用者當天改過的清單（隔天自動回到建議） */
function readChoice(day: string): string[] | null {
  try {
    const c = JSON.parse(localStorage.getItem(CHOICE_KEY) ?? "null");
    return c?.day === day && Array.isArray(c.ids) ? c.ids : null;
  } catch {
    return null;
  }
}

function muscleText(m: TodayMuscle): string {
  const name = displayLabel(m.name);
  const when = m.daysSince === null ? "很久沒練" : m.daysSince === 0 ? "今天練過" : `${m.daysSince} 天前練過`;
  const what = m.status === "fatigued" ? "最近練得多，先休息" : m.status === "due" ? "該練了" : "恢復中，可以練";
  return `${name}：${when}，${what}`;
}

function planText(p: PlanItem): string {
  const unit = isTimedUnit(p.unit) ? "秒" : p.unit;
  const [first] = p.sets;
  if (p.mode === "distance") return `${first.reps} ${unit}${first.weight > 0 ? `・${first.weight} 公里` : ""}`;
  const same = p.sets.every((s) => s.weight === first.weight && s.reps === first.reps);
  if (same) return `${first.weight > 0 ? `${first.weight} kg × ` : ""}${first.reps} ${unit} × ${p.sets.length} 組`;
  const weights = p.sets.map((s) => s.weight);
  const [lo, hi] = [Math.min(...weights), Math.max(...weights)];
  const reps = p.sets.every((s) => s.reps === first.reps) ? `${first.reps} ${unit} × ${p.sets.length} 組` : `${p.sets.map((s) => s.reps).join("、")} ${unit}`;
  return `${hi > 0 ? `${lo === hi ? hi : `${lo}～${hi}`} kg，` : ""}${reps}`;
}

export default function TodayPage() {
  const { data, isLoading, isError, refetch } = useTodayPlan();
  if (isLoading) {
    return (
      <div className="mx-auto max-w-4xl space-y-4">
        <Skeleton className="h-10 w-48" />
        <Skeleton className="h-72 w-full rounded-2xl" />
        <Skeleton className="h-40 w-full rounded-2xl" />
      </div>
    );
  }
  if (isError || !data) {
    return (
      <div className="mx-auto max-w-md space-y-4 py-16 text-center" data-testid="today-error">
        <p>讀不到今天的建議。</p>
        <Button onClick={() => refetch()}>再試一次</Button>
      </div>
    );
  }
  return <Today plan={data} />;
}

function Today({ plan }: { plan: TodayPlan }) {
  const day = dayIndexToKey(taipeiDayIndex(new Date()));
  const [choice, setChoice] = useState<string[] | null>(() => readChoice(day));
  const [picker, setPicker] = useState<{ replace: string | null } | null>(null);
  const [muscle, setMuscle] = useState<string | null>(null);
  const [selectedDay, setSelectedDay] = useState<{ date: string; name: string } | null>(null);
  const { session } = useWorkout();

  const byId = useMemo(() => new Map(plan.catalog.map((p) => [p.exerciseId, p])), [plan]);
  const byMuscle = useMemo(() => new Map(plan.muscles.map((m) => [m.name, m])), [plan]);
  const ids = (choice ?? plan.pickedIds).filter((id) => byId.has(id));
  const items = ids.map((id) => byId.get(id)!);
  const active = session && session.phase !== "done" ? session : null;

  const save = (next: string[] | null) => {
    setChoice(next);
    try {
      if (next) localStorage.setItem(CHOICE_KEY, JSON.stringify({ day, ids: next }));
      else localStorage.removeItem(CHOICE_KEY);
    } catch {
      /* 存不下來就只在這次開著時有效 */
    }
  };
  const pick = (id: string) => {
    save(picker?.replace ? ids.map((x) => (x === picker.replace ? id : x)) : [...ids, id]);
    setPicker(null);
  };
  const start = () => {
    save(null);
    startWorkout(items, plan.muscles);
  };

  const heading = active
    ? "訓練還沒做完"
    : items.length
      ? choice
        ? "今天的訓練"
        : `練${plan.focus.join("、") || "一下"}`
      : plan.trainedToday
        ? "今天練完了"
        : "今天休息也可以";
  const selected = muscle ? byMuscle.get(muscle) : undefined;

  return (
    <div className="mx-auto w-full max-w-4xl space-y-6" data-testid="page-today">
      <header>
        <p className="text-sm text-muted-foreground">今天{plan.trainedToday > 0 && `已經做了 ${plan.trainedToday} 個動作`}</p>
        <h1 className="text-4xl font-bold tracking-tight" data-testid="today-heading">{heading}</h1>
        {(plan.loadZone === "caution" || plan.loadZone === "danger") && (
          <p className="mt-2 text-sm text-amber-600 dark:text-amber-400" data-testid="today-load-warning">最近一週的量比平常多不少，今天先不加重。</p>
        )}
      </header>

      <div className="grid gap-6 md:grid-cols-[minmax(0,5fr)_minmax(0,6fr)] md:items-start">
        <section aria-label="肌群恢復狀況">
          <BodyMap
            className="mx-auto h-56 w-auto md:h-80"
            classFor={(m) => `muscle-${byMuscle.get(m)?.status ?? "due"}`}
            labelFor={(m) => (byMuscle.has(m) ? muscleText(byMuscle.get(m)!) : m)}
            selected={muscle}
            onSelect={(m) => setMuscle(m === muscle ? null : m)}
          />
          <p className="mt-2 min-h-5 text-center text-sm" aria-live="polite" data-testid="today-muscle">
            {selected ? (
              muscleText(selected)
            ) : (
              <span className="flex justify-center gap-4 text-xs text-muted-foreground">
                {[["muscle-due", "該練"], ["muscle-ok", "恢復中"], ["muscle-fatigued", "先休息"]].map(([c, label]) => (
                  <span key={c} className="flex items-center gap-1.5">
                    <svg width="10" height="10" aria-hidden="true"><circle cx="5" cy="5" r="5" className={c} /></svg>
                    {label}
                  </span>
                ))}
              </span>
            )}
          </p>
        </section>

        <section aria-label="今天的動作" className="space-y-3">
          {active ? (
            <Button className="h-16 w-full rounded-2xl text-lg font-semibold" onClick={openWorkout} data-testid="button-resume-workout">
              <Play className="mr-2 h-5 w-5" />繼續訓練
            </Button>
          ) : (
            <>
              {items.length === 0 && (
                <p className="text-muted-foreground" data-testid="today-empty">
                  {plan.catalog.length === 0 ? "還沒有運動項目，先到「運動管理」新增。" : "目前沒有特別該補的動作。想練的話，自己挑幾個也行。"}
                </p>
              )}
              <ul className="divide-y">
                {items.map((p) => (
                  <li key={p.exerciseId} className="flex items-center gap-2 py-3" data-testid={`today-item-${p.exerciseId}`}>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-lg font-semibold">{p.name}</p>
                      <p className="text-sm tabular-nums">{planText(p)}</p>
                      <p className={`text-xs ${p.advice.kind === "up" ? "text-primary" : "text-muted-foreground"}`}>
                        {p.advice.kind === "repeat" ? p.reason : p.advice.text}
                      </p>
                    </div>
                    <Button size="icon" variant="ghost" aria-label={`換掉${p.name}`} onClick={() => setPicker({ replace: p.exerciseId })} data-testid={`today-swap-${p.exerciseId}`}>
                      <Replace className="h-4 w-4 text-muted-foreground" />
                    </Button>
                    <Button size="icon" variant="ghost" aria-label={`移除${p.name}`} onClick={() => save(ids.filter((x) => x !== p.exerciseId))} data-testid={`today-remove-${p.exerciseId}`}>
                      <X className="h-4 w-4 text-muted-foreground" />
                    </Button>
                  </li>
                ))}
              </ul>
              <div className="flex flex-wrap gap-2">
                {plan.catalog.length > ids.length && ids.length < MAX_ITEMS && (
                  <Button variant="outline" size="sm" onClick={() => setPicker({ replace: null })} data-testid="today-add">
                    <Plus className="mr-1 h-4 w-4" />加動作
                  </Button>
                )}
                {choice && (
                  <Button variant="ghost" size="sm" onClick={() => save(null)} data-testid="today-reset">
                    <Pencil className="mr-1 h-4 w-4" />回到建議
                  </Button>
                )}
              </div>
              {items.length > 0 && (
                // 包一層：Button 的 hover-elevate 會把自己設成 relative，蓋掉 sticky
                <div className="sticky bottom-0 z-10">
                  <Button className="h-16 w-full rounded-2xl text-lg font-semibold" onClick={start} data-testid="button-start-workout">
                    <Play className="mr-2 h-5 w-5" />開始訓練
                  </Button>
                </div>
              )}
            </>
          )}
        </section>
      </div>

      <section aria-label="本週" className="space-y-3">
        <WeekStrip onSelectDay={setSelectedDay} />
        <StepsCard />
        <Button variant="ghost" size="sm" asChild>
          <Link href="/analysis" data-testid="link-analysis">
            看趨勢與分析<ArrowRight className="ml-1 h-4 w-4" />
          </Link>
        </Button>
      </section>

      <Dialog open={!!picker} onOpenChange={(o) => !o && setPicker(null)}>
        <DialogContent data-testid="dialog-today-picker">
          <DialogHeader>
            <DialogTitle>{picker?.replace ? `把${byId.get(picker.replace)?.name ?? "這個"}換成` : "加動作"}</DialogTitle>
            <DialogDescription>選一個動作，份量會照你的紀錄帶入</DialogDescription>
          </DialogHeader>
          <ul className="divide-y">
            {sortForPicker(plan.catalog.filter((p) => !ids.includes(p.exerciseId)), picker?.replace ? byId.get(picker.replace) : undefined).map((p) => (
              <li key={p.exerciseId}>
                <button type="button" className="w-full py-3 text-left hover-elevate" onClick={() => pick(p.exerciseId)} data-testid={`picker-${p.exerciseId}`}>
                  <p className="font-medium">{p.name}</p>
                  <p className="text-xs text-muted-foreground">{planText(p)}，{p.reason}</p>
                </button>
              </li>
            ))}
          </ul>
        </DialogContent>
      </Dialog>

      <DayEntriesDialog date={selectedDay?.date ?? null} dayName={selectedDay?.name ?? ""} onClose={() => setSelectedDay(null)} />
    </div>
  );
}

/** 換動作時，練到同樣肌群的排前面；其餘依多久沒練 */
function sortForPicker(list: PlanItem[], target?: PlanItem): PlanItem[] {
  const overlap = (p: PlanItem) =>
    target ? p.muscles.reduce((s, m) => s + Math.min(m.pct, target.muscles.find((t) => t.name === m.name)?.pct ?? 0), 0) : 0;
  return [...list].sort((a, b) => overlap(b) - overlap(a) || (b.daysSince ?? -1) - (a.daysSince ?? -1) || a.name.localeCompare(b.name, "zh-Hant"));
}
