import { useQuery } from "@tanstack/react-query";
import { Link, useLocation, useSearch } from "wouter";
import { AlertTriangle, ArrowDown, ArrowUp, CalendarRange, CheckCircle2, ChevronLeft, ChevronRight, Info, Trophy } from "lucide-react";
import { Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { makeChartTooltip } from "@/components/training/chart-tooltip";
import type { PeriodReport, PeriodType, PeriodWeek } from "@shared/training/period-report";
import type { ReportObservation } from "@shared/training/weekly-report";
import { displayLabel } from "@shared/labels";

const STRENGTH = "hsl(var(--chart-1))";

const num = (n: number, digits = 0) => n.toLocaleString("zh-TW", { maximumFractionDigits: digits });
const shortDate = (key: string) => {
  const [, m, d] = key.split("-").map(Number);
  return `${m}/${d}`;
};
const longDate = (key: string) => key.replace(/-0?/g, "/");

function Delta({ pct }: { pct: number | null | undefined }) {
  if (pct === null || pct === undefined) return <span>比上一期：—</span>;
  const up = pct >= 0;
  return (
    <span className="inline-flex items-center gap-0.5">
      比上一期
      {up ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />}
      <span className="font-medium tabular-nums text-foreground">{Math.abs(pct)}%</span>
    </span>
  );
}

function Tile({ label, value, unit, foot, testId }: { label: string; value: string; unit?: string; foot: React.ReactNode; testId: string }) {
  return (
    <Card data-testid={testId}>
      <CardContent className="p-4">
        <p className="text-xs text-muted-foreground">{label}</p>
        <p className="mt-1 text-2xl font-bold tabular-nums">
          {value}
          {unit && <span className="ml-1 text-sm font-normal text-muted-foreground">{unit}</span>}
        </p>
        <p className="mt-1 text-xs text-muted-foreground">{foot}</p>
      </CardContent>
    </Card>
  );
}

function Section({ title, children, testId }: { title: string; children: React.ReactNode; testId?: string }) {
  return (
    <Card data-testid={testId}>
      <CardContent className="p-4">
        <h2 className="mb-3 text-sm font-semibold">{title}</h2>
        {children}
      </CardContent>
    </Card>
  );
}

const TONE_ICON = {
  good: <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-green-600" />,
  warn: <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />,
  info: <Info className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />,
};

function Observations({ items }: { items: ReportObservation[] }) {
  if (items.length === 0) return <p className="text-sm text-muted-foreground">這段期間沒有特別的觀察。</p>;
  return (
    <ul className="space-y-2.5 text-sm" data-testid="period-observations">
      {items.map((o, i) => (
        <li key={i} className="flex gap-2">
          {TONE_ICON[o.tone]}
          <span>{o.text}</span>
        </li>
      ))}
    </ul>
  );
}

function WeekChart({ weeks }: { weeks: PeriodWeek[] }) {
  const data = weeks.filter((w) => !w.isFuture);
  const WeekTooltip = makeChartTooltip<PeriodWeek>((w) => ({
    title: `${longDate(w.weekStart)} 當週`,
    rows: [
      { label: "綜合分", value: num(w.total, 1) },
      { label: "力量", value: num(w.strength, 1) },
      { label: "有氧", value: num(w.cardio, 1) },
      { label: "活動量", value: num(w.activity, 1) },
      { label: "訓練天數", value: `${w.trainingDays} 天` },
    ],
  }));
  return (
    <div className="h-56" data-testid="period-week-chart">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 8, right: 8, left: -12, bottom: 0 }} barCategoryGap="28%">
          <CartesianGrid vertical={false} stroke="hsl(var(--border))" />
          <XAxis dataKey="weekStart" tickFormatter={shortDate} fontSize={12} tickLine={false} axisLine={false} stroke="hsl(var(--muted-foreground))" />
          <YAxis fontSize={12} tickLine={false} axisLine={false} stroke="hsl(var(--muted-foreground))" />
          <Tooltip content={WeekTooltip} cursor={{ fill: "hsl(var(--muted))", opacity: 0.5 }} />
          <Bar dataKey="total" name="綜合分" radius={[4, 4, 0, 0]}>
            {data.map((w) => (
              <Cell key={w.weekStart} fill={STRENGTH} />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

export default function PeriodReportPage() {
  const search = useSearch();
  const [, navigate] = useLocation();
  const params = new URLSearchParams(search);
  const type: PeriodType = params.get("type") === "quarter" ? "quarter" : "month";
  const key = params.get("key");

  const go = (nextType: PeriodType, nextKey?: string | null) => {
    const q = new URLSearchParams({ type: nextType });
    if (nextKey) q.set("key", nextKey);
    navigate(`/report/period?${q.toString()}`);
  };

  const query = new URLSearchParams({ type });
  if (key) query.set("key", key);
  const { data: report, isLoading, isError } = useQuery<PeriodReport>({
    queryKey: [`/api/stats/period-report?${query.toString()}`],
  });

  const header = (r?: PeriodReport) => (
    <header className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex min-w-0 items-center gap-3">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md bg-primary">
          <CalendarRange className="h-6 w-6 text-primary-foreground" />
        </div>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-bold tracking-tight" data-testid="period-title">{r?.label ?? "月／季回顧"}</h1>
            {r?.isCurrent && <Badge variant="secondary">進行中</Badge>}
          </div>
          {r && (
            <p className="text-sm tabular-nums text-muted-foreground" data-testid="period-range">
              {longDate(r.start)} – {shortDate(r.end)}，共 {r.weeks.length} 週
            </p>
          )}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex items-center gap-1">
          <Button variant={type === "month" ? "default" : "outline"} size="sm" onClick={() => go("month")} data-testid="period-type-month">月</Button>
          <Button variant={type === "quarter" ? "default" : "outline"} size="sm" onClick={() => go("quarter")} data-testid="period-type-quarter">季</Button>
        </div>
        <div className="flex items-center gap-1">
          <Button variant="outline" size="icon" aria-label="上一期" disabled={!r?.prevKey} onClick={() => r?.prevKey && go(type, r.prevKey)} data-testid="period-prev">
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <Button variant="outline" size="icon" aria-label="下一期" disabled={!r?.nextKey} onClick={() => r?.nextKey && go(type, r.nextKey)} data-testid="period-next">
            <ChevronRight className="h-4 w-4" />
          </Button>
        </div>
      </div>
    </header>
  );

  if (isError) {
    return (
      <div className="mx-auto w-full max-w-[1600px] space-y-4" data-testid="period-report-page">
        {header()}
        <p className="p-8 text-sm text-muted-foreground">月／季回顧載入失敗，請重新整理。</p>
      </div>
    );
  }

  if (isLoading || !report) {
    return (
      <div className="mx-auto w-full max-w-[1600px] space-y-4" data-testid="period-report-page">
        {header()}
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 xl:grid-cols-6">
          {[1, 2, 3, 4, 5, 6].map((i) => <Skeleton key={i} className="h-28" />)}
        </div>
        <Skeleton className="h-72" />
      </div>
    );
  }

  const t = report.totals;
  const ch = report.prev?.changePct;

  return (
    <div className="mx-auto w-full max-w-[1600px] space-y-4 xl:space-y-5" data-testid="period-report-page">
      {header(report)}

      {!report.hasData ? (
        <Card>
          <CardContent className="py-12 text-center text-sm text-muted-foreground">這段期間沒有任何訓練記錄。</CardContent>
        </Card>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 xl:grid-cols-6">
            <Tile testId="period-tile-score" label="平均週分數" value={num(t.avgWeeklyScore, 1)} foot={<Delta pct={ch?.avgWeeklyScore} />} />
            <Tile testId="period-tile-days" label="訓練日" value={num(t.trainingDays)} unit="天" foot={<Delta pct={ch?.trainingDays} />} />
            <Tile testId="period-tile-sets" label="力量組數" value={num(t.strengthSets)} unit="組" foot={<Delta pct={ch?.strengthSets} />} />
            <Tile testId="period-tile-cardio" label="有氧" value={num(t.cardioMinutes)} unit="分鐘" foot={<Delta pct={ch?.cardioMinutes} />} />
            <Tile testId="period-tile-steps" label="日均步數" value={t.avgDailySteps === null ? "—" : num(t.avgDailySteps)} unit={t.avgDailySteps === null ? undefined : "步"} foot="各週日均步數的平均" />
            <Tile testId="period-tile-stars" label="星星" value={num(t.stars)} foot={report.bestWeek ? `最佳週 ${shortDate(report.bestWeek.weekStart)}（${num(report.bestWeek.total, 1)} 分）` : "—"} />
          </div>

          <Section title="每週綜合分（點週別看該週報告）" testId="period-weeks-section">
            <WeekChart weeks={report.weeks} />
            <div className="mt-3 flex flex-wrap gap-2">
              {report.weeks.map((w) =>
                w.isFuture ? (
                  <span key={w.weekStart} className="rounded-md border border-dashed px-2.5 py-1 text-xs tabular-nums text-muted-foreground/60" data-testid={`period-week-${w.weekStart}`}>
                    {shortDate(w.weekStart)} 未到
                  </span>
                ) : (
                  <Link key={w.weekStart} href={`/report?week=${w.weekStart}`} data-testid={`period-week-${w.weekStart}`}
                    className="rounded-md border px-2.5 py-1 text-xs tabular-nums hover-elevate">
                    {shortDate(w.weekStart)} 週 · {num(w.total, 1)} 分 · {w.trainingDays} 天
                  </Link>
                ),
              )}
            </div>
          </Section>

          <div className="grid gap-4 xl:grid-cols-3">
            <Section title="觀察" testId="period-observations-section">
              <Observations items={report.observations} />
            </Section>
            <Section title="破紀錄" testId="period-records-section">
              {report.records.length === 0 ? (
                <p className="text-sm text-muted-foreground">這段期間沒有破紀錄。</p>
              ) : (
                <ul className="space-y-2 text-sm" data-testid="period-records">
                  {report.records.map((rec) => (
                    <li key={rec.exerciseId} className="flex items-center gap-2">
                      <Trophy className="h-4 w-4 shrink-0 text-amber-500" />
                      <span className="min-w-0 flex-1 truncate">{displayLabel(rec.name)}</span>
                      <span className="tabular-nums text-muted-foreground">{rec.metricLabel} {num(rec.value, 1)}{rec.unit}</span>
                    </li>
                  ))}
                </ul>
              )}
            </Section>
            <Section title="主力項目" testId="period-top-section">
              <ul className="space-y-2 text-sm" data-testid="period-top-exercises">
                {report.topExercises.map((ex) => (
                  <li key={ex.exerciseId} className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 truncate">{displayLabel(ex.name)}</span>
                    <span className="tabular-nums text-muted-foreground">{Math.round(ex.share * 100)}% · {ex.sessions} 天</span>
                  </li>
                ))}
              </ul>
            </Section>
          </div>
        </>
      )}
    </div>
  );
}
