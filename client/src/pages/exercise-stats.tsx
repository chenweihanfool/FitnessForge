import { useMemo, useState, type ReactNode } from "react";
import { Link, useLocation, useParams } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { ArrowDown, ArrowLeft, ArrowUp, ChevronLeft, ChevronRight, Trophy } from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ReferenceDot,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { Exercise } from "@shared/schema";
import { displayLabel } from "@shared/labels";
import { taipeiDayIndex } from "@shared/training/time";
import type { ExerciseDetail, ExerciseDetailWeek, ExerciseE1rmWeek } from "@shared/training/exercise-detail";
import { useExerciseDetail } from "@/hooks/use-training";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { makeChartTooltip } from "@/components/training/chart-tooltip";
import { formatDateWithYear } from "@/lib/format-date";

const DAY_MS = 24 * 60 * 60 * 1000;
const WEEKDAYS = ["週一", "週二", "週三", "週四", "週五", "週六", "週日"];
// 配色沿用週報告的 CSS 變數；PR 用既有的琥珀色
const STRENGTH = "hsl(var(--chart-1))";
const CARDIO = "hsl(var(--chart-2))";
const PR_COLOR = "#f59e0b";

const fmt = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
const keyToIdx = (key: string) => Math.floor(Date.parse(`${key}T00:00:00Z`) / DAY_MS);
const weekdayIndex = (day: number) => (((day + 3) % 7) + 7) % 7;
const shortDate = (key: string) => {
  const [, m, d] = key.split("-").map(Number);
  return `${m}/${d}`;
};

type RangeKey = "3m" | "6m" | "1y" | "all";
const RANGES: { key: RangeKey; label: string; days: number | null }[] = [
  { key: "3m", label: "3 個月", days: 90 },
  { key: "6m", label: "6 個月", days: 180 },
  { key: "1y", label: "1 年", days: 365 },
  { key: "all", label: "全部", days: null },
];

function SummaryCard({
  label,
  value,
  unit,
  foot,
  testId,
}: {
  label: string;
  value: string;
  unit?: string;
  foot: ReactNode;
  testId: string;
}) {
  return (
    <Card data-testid={testId}>
      <CardContent className="p-3 md:p-4">
        <p className="text-xs text-muted-foreground">{label}</p>
        <p className="mt-1 text-xl font-semibold tabular-nums md:text-2xl">
          {value}
          {unit && <span className="ml-1 text-sm font-normal text-muted-foreground">{unit}</span>}
        </p>
        <p className="mt-1 text-xs text-muted-foreground">{foot}</p>
      </CardContent>
    </Card>
  );
}

function ChangeArrow({ current, previous }: { current: number; previous: number }) {
  if (current === previous) return <span>與前 4 週持平</span>;
  const up = current > previous;
  return (
    <span className={up ? "text-green-600 dark:text-green-400" : "text-amber-600 dark:text-amber-400"}>
      <span className="inline-flex items-center gap-0.5">
        {up ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />}
        {previous === 0 ? "前 4 週無紀錄" : `${Math.abs(Math.round((current / previous - 1) * 100))}%`}
      </span>
    </span>
  );
}

function Panel({ title, sub, testId, children }: { title: string; sub?: string; testId: string; children: ReactNode }) {
  return (
    <Card data-testid={testId}>
      <CardContent className="space-y-3 p-4">
        <div>
          <h2 className="text-base font-semibold">{title}</h2>
          {sub && <p className="mt-0.5 text-xs text-muted-foreground">{sub}</p>}
        </div>
        {children}
      </CardContent>
    </Card>
  );
}

function FrequencyChart({ data, average }: { data: ExerciseDetailWeek[]; average: number }) {
  const Tip = makeChartTooltip<ExerciseDetailWeek>((w) => ({
    title: `${formatDateWithYear(w.weekStart)} 當週`,
    rows: [
      { label: "訓練日", value: `${w.days} 天` },
      { label: "容量", value: fmt(w.volume) },
      { label: "最佳", value: w.bestMetric == null ? "—" : fmt(w.bestMetric) },
    ],
  }));
  return (
    <div className="h-56" role="img" aria-label="每週訓練日數">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 8, right: 8, left: -20, bottom: 0 }} barCategoryGap="28%">
          <CartesianGrid vertical={false} stroke="hsl(var(--border))" />
          <XAxis dataKey="weekStart" tickFormatter={shortDate} fontSize={12} tickLine={false} axisLine={false} stroke="hsl(var(--muted-foreground))" minTickGap={24} />
          <YAxis allowDecimals={false} fontSize={12} tickLine={false} axisLine={false} stroke="hsl(var(--muted-foreground))" />
          <Tooltip content={Tip} cursor={{ fill: "hsl(var(--muted))", opacity: 0.5 }} />
          <ReferenceLine y={average} stroke="hsl(var(--muted-foreground))" strokeDasharray="4 3" />
          <Bar dataKey="days" name="訓練日" fill={STRENGTH} radius={[4, 4, 0, 0]} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

type HistoryPoint = ExerciseDetail["stats"]["history"][number];

function IntensityChart({ data, unit }: { data: HistoryPoint[]; unit: string }) {
  const Tip = makeChartTooltip<HistoryPoint>((p) => ({
    title: formatDateWithYear(p.date),
    rows: [
      { label: "強度", value: `${p.metricValue}${unit ? ` ${unit}` : ""}` },
      { label: "容量", value: fmt(p.volume) },
      ...(p.isPr ? [{ label: "", value: "★ 新紀錄" }] : []),
    ],
  }));
  return (
    <div className="space-y-2">
      <div className="h-56" role="img" aria-label="每次訓練日的強度趨勢">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={data} margin={{ top: 8, right: 8, left: -20, bottom: 0 }}>
            <CartesianGrid vertical={false} stroke="hsl(var(--border))" />
            <XAxis dataKey="date" tickFormatter={shortDate} fontSize={12} tickLine={false} axisLine={false} stroke="hsl(var(--muted-foreground))" minTickGap={28} />
            <YAxis unit={unit ? ` ${unit}` : undefined} fontSize={12} tickLine={false} axisLine={false} stroke="hsl(var(--muted-foreground))" domain={["auto", "auto"]} />
            <Tooltip content={Tip} />
            <Line dataKey="metricValue" name="強度" stroke={STRENGTH} strokeWidth={2} dot={{ r: 2, fill: STRENGTH, strokeWidth: 0 }} />
            {data.map((p) =>
              p.isPr ? (
                <ReferenceDot key={p.date} x={p.date} y={p.metricValue} r={4} fill={PR_COLOR} stroke="#fff" strokeWidth={1} ifOverflow="visible" />
              ) : null,
            )}
          </LineChart>
        </ResponsiveContainer>
      </div>
      <div className="h-24" role="img" aria-label="每次訓練日的容量">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} margin={{ top: 0, right: 8, left: -20, bottom: 0 }}>
            <XAxis dataKey="date" hide />
            <YAxis hide />
            <Tooltip content={Tip} cursor={{ fill: "hsl(var(--muted))", opacity: 0.5 }} />
            <Bar dataKey="volume" name="容量" fill={CARDIO} radius={[2, 2, 0, 0]} />
          </BarChart>
        </ResponsiveContainer>
      </div>
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
        <span className="flex items-center gap-1"><span className="inline-block h-2 w-2 rounded-full bg-[#f59e0b]" />新紀錄</span>
        <span className="flex items-center gap-1"><span className="inline-block h-2 w-2 rounded-sm" style={{ backgroundColor: CARDIO }} />下圖為容量</span>
      </p>
    </div>
  );
}

function E1rmTrendChart({ data }: { data: ExerciseE1rmWeek[] }) {
  const Tip = makeChartTooltip<ExerciseE1rmWeek>((w) => ({
    title: `${formatDateWithYear(w.weekStart)} 當週`,
    rows: [
      { label: "週最佳", value: w.best == null ? "—" : `${fmt(w.best)} kg` },
      { label: "近 12 週最佳", value: w.rollingBest == null ? "—" : `${fmt(w.rollingBest)} kg` },
    ],
  }));
  return (
    <div className="h-56" role="img" aria-label="估算 1RM 趨勢">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={data} margin={{ top: 8, right: 8, left: -20, bottom: 0 }}>
          <CartesianGrid vertical={false} stroke="hsl(var(--border))" />
          <XAxis dataKey="weekStart" tickFormatter={shortDate} fontSize={12} tickLine={false} axisLine={false} stroke="hsl(var(--muted-foreground))" minTickGap={28} />
          <YAxis unit=" kg" fontSize={12} tickLine={false} axisLine={false} stroke="hsl(var(--muted-foreground))" domain={["auto", "auto"]} />
          <Tooltip content={Tip} />
          <Line dataKey="best" name="週最佳" stroke={STRENGTH} strokeWidth={2} connectNulls dot={{ r: 2, fill: STRENGTH, strokeWidth: 0 }} />
          <Line dataKey="rollingBest" name="近 12 週最佳" stroke={CARDIO} strokeWidth={2} strokeDasharray="5 4" dot={false} />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

function WeekdayChart({ counts }: { counts: number[] }) {
  const data = counts.map((count, i) => ({ name: WEEKDAYS[i], count }));
  const Tip = makeChartTooltip<(typeof data)[number]>((d) => ({
    title: d.name,
    rows: [{ label: "訓練日", value: `${d.count} 天` }],
  }));
  return (
    <div className="h-56" role="img" aria-label="星期分布">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 8, right: 8, left: -20, bottom: 0 }} barCategoryGap="32%">
          <CartesianGrid vertical={false} stroke="hsl(var(--border))" />
          <XAxis dataKey="name" fontSize={12} tickLine={false} axisLine={false} stroke="hsl(var(--muted-foreground))" />
          <YAxis allowDecimals={false} fontSize={12} tickLine={false} axisLine={false} stroke="hsl(var(--muted-foreground))" />
          <Tooltip content={Tip} cursor={{ fill: "hsl(var(--muted))", opacity: 0.5 }} />
          <Bar dataKey="count" name="訓練日" fill={STRENGTH} radius={[4, 4, 0, 0]} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

export default function ExerciseStatsPage() {
  const params = useParams<{ id: string }>();
  const id = params.id;
  const [, setLocation] = useLocation();
  const [range, setRange] = useState<RangeKey>("6m");
  const [page, setPage] = useState(0);

  const { data: detail, isLoading: detailLoading, isError } = useExerciseDetail(id);
  const { data: exercises, isLoading: exercisesLoading } = useQuery<Exercise[]>({ queryKey: ["/api/exercises"] });
  const exercise = exercises?.find((e) => e.id === id);

  const todayIdx = taipeiDayIndex(new Date());
  const rangeDays = RANGES.find((r) => r.key === range)?.days ?? null;
  const cutoffIdx = rangeDays === null ? null : todayIdx - rangeDays + 1;
  const withinRange = (day: number) => cutoffIdx === null || day >= cutoffIdx;

  // 只有圖表與表格隨區間改變；摘要卡固定用 summary
  const rangeHistory = useMemo(
    () => (detail ? detail.stats.history.filter((h) => withinRange(keyToIdx(h.date))) : []),
    // withinRange 由 cutoffIdx 決定，直接列依賴避免每次 render 重算
    [detail, cutoffIdx],
  );
  const rangeWeekly = useMemo(
    () => (detail ? detail.weekly.filter((w) => withinRange(keyToIdx(w.weekStart) + 6)) : []),
    [detail, cutoffIdx],
  );
  const rangeEntries = useMemo(
    () => (detail ? detail.entries.filter((e) => withinRange(taipeiDayIndex(e.date))) : []),
    [detail, cutoffIdx],
  );
  const weekdayCounts = useMemo(() => {
    const counts = [0, 0, 0, 0, 0, 0, 0];
    for (const h of rangeHistory) counts[weekdayIndex(keyToIdx(h.date))] += 1;
    return counts;
  }, [rangeHistory]);

  if (isError) {
    return (
      <div className="mx-auto w-full max-w-[1100px]" data-testid="page-exercise-stats">
        <p className="p-8 text-sm text-muted-foreground">統計資料載入失敗，請重新整理。</p>
      </div>
    );
  }

  if (detailLoading || exercisesLoading || !detail) {
    return (
      <div className="mx-auto w-full max-w-[1100px] space-y-4" data-testid="page-exercise-stats-loading">
        <Skeleton className="h-10 w-64" />
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
          {[1, 2, 3, 4, 5, 6].map((i) => (
            <Skeleton key={i} className="h-24" />
          ))}
        </div>
        <Skeleton className="h-64" />
      </div>
    );
  }

  const { stats, summary, weekly, intensity, entries, e1rmTrend, plateau } = detail;
  const name = exercise ? displayLabel(exercise.name) : id ?? "運動統計";
  const category = exercise?.category ? displayLabel(exercise.category) : null;
  const unit = stats.unit;

  const metricLabel = stats.metric === "e1rm" ? "1RM" : stats.metric === "load" ? "最大負重" : "最大值";
  const metricUnit = stats.metric === "value" ? unit : "kg";
  const bestRecord =
    stats.metric === "e1rm" ? stats.records.bestE1rm : stats.metric === "load" ? stats.records.maxLoad : stats.records.maxValue;

  const recentWeeks = weekly.slice(-12);
  const weeklyAverage = recentWeeks.length ? recentWeeks.reduce((s, w) => s + w.days, 0) / recentWeeks.length : 0;

  const pageSize = 20;
  const totalPages = Math.max(1, Math.ceil(rangeEntries.length / pageSize));
  const pageSafe = Math.min(page, totalPages - 1);
  const pageEntries = rangeEntries.slice(pageSafe * pageSize, pageSafe * pageSize + pageSize);

  const changeRange = (key: RangeKey) => {
    setRange(key);
    setPage(0);
  };

  const goBack = () => {
    if (window.history.length > 1) window.history.back();
    else setLocation("/exercises");
  };

  return (
    <div className="mx-auto w-full max-w-[1100px] space-y-4" data-testid="page-exercise-stats">
      <header className="flex flex-wrap items-center gap-3">
        <Button variant="outline" size="sm" onClick={goBack} data-testid="button-back" aria-label="返回">
          <ArrowLeft className="mr-1 h-4 w-4" />
          返回
        </Button>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="truncate text-2xl font-black tracking-tight">{name}</h1>
            {category && <Badge variant="outline">{category}</Badge>}
            <Badge variant="secondary">單位：{unit}</Badge>
          </div>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {summary.firstDate ? `${formatDateWithYear(summary.firstDate)} 起，共 ${summary.sessionCount} 個訓練日` : "還沒有紀錄"}
          </p>
        </div>
      </header>

      <div className="flex flex-wrap gap-1" role="group" aria-label="顯示區間">
        {RANGES.map((r) => (
          <Button
            key={r.key}
            size="sm"
            variant={range === r.key ? "default" : "outline"}
            onClick={() => changeRange(r.key)}
            data-testid={`range-${r.key}`}
          >
            {r.label}
          </Button>
        ))}
      </div>

      {stats.sessionCount === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center justify-center gap-3 py-12 text-sm text-muted-foreground">
            <p>還沒有紀錄</p>
            <Button asChild>
              <Link href="/entries">新增記錄</Link>
            </Button>
          </CardContent>
        </Card>
      ) : (
        <>
          {plateau.status === "plateau" && plateau.lastImprovedWeek && plateau.referenceBest != null && (
            <Card data-testid="plateau-alert" className="border-amber-300 bg-amber-50 dark:border-amber-700/60 dark:bg-amber-950/30">
              <CardContent className="p-4 text-sm">
                <p className="font-medium">估算 1RM 停滯</p>
                <p className="mt-1 text-muted-foreground">
                  已連續 {plateau.stalledWeeks} 個有練的週，估算 1RM 沒超過 {formatDateWithYear(plateau.lastImprovedWeek)} 那週的{" "}
                  {fmt(plateau.referenceBest)} kg
                  {plateau.recentBest != null ? `（最近最佳 ${fmt(plateau.recentBest)} kg）` : ""}。可以考慮換菜單：換動作變化、改次數區間或調整組數。
                </p>
              </CardContent>
            </Card>
          )}

          <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
            <SummaryCard testId="summary-card-total-days" label="總訓練日數" value={String(summary.sessionCount)} unit="天"
              foot={summary.lastDate ? `上次 ${formatDateWithYear(summary.lastDate)}` : "—"} />
            <SummaryCard testId="summary-card-frequency" label="近 4 週頻率" value={fmt(summary.freqLast4w)} unit="次／週"
              foot={<ChangeArrow current={summary.freqLast4w} previous={summary.freqPrev4w} />} />
            <SummaryCard testId="summary-card-interval" label="平均間隔" value={summary.avgIntervalDays == null ? "—" : fmt(summary.avgIntervalDays)} unit={summary.avgIntervalDays == null ? undefined : "天"}
              foot="相鄰訓練日" />
            <SummaryCard testId="summary-card-days-since" label="距上次" value={summary.daysSinceLast == null ? "—" : String(summary.daysSinceLast)} unit={summary.daysSinceLast == null ? undefined : "天"}
              foot="以台北日計算" />
            <SummaryCard testId="summary-card-intensity" label="近 4 週強度變化" value={intensity.metricChangePct == null ? "—" : `${intensity.metricChangePct > 0 ? "+" : ""}${intensity.metricChangePct}%`}
              foot="近 4 週 vs 前 4 週" />
            <SummaryCard testId="summary-card-best" label={`最佳紀錄（${metricLabel}）`} value={bestRecord ? fmt(bestRecord.amount) : "—"} unit={bestRecord ? metricUnit : undefined}
              foot={bestRecord ? formatDateWithYear(bestRecord.date) : "—"} />
          </div>

          {plateau.status !== "not-applicable" && (
            <Panel testId="e1rm-trend-card" title="估算 1RM 趨勢" sub="每週最佳（實線）與近 12 週滾動最佳（虛線）。">
              {e1rmTrend.length ? (
                <E1rmTrendChart data={e1rmTrend} />
              ) : (
                <p className="py-8 text-center text-sm text-muted-foreground">還沒有可估算的紀錄。</p>
              )}
              {plateau.status === "progressing" && plateau.lastImprovedWeek && (
                <p data-testid="e1rm-progress-note" className="text-xs text-muted-foreground">
                  最近一次進步：{formatDateWithYear(plateau.lastImprovedWeek)} 那週
                </p>
              )}
              {plateau.status === "insufficient" && (
                <p data-testid="e1rm-insufficient-note" className="text-xs text-muted-foreground">
                  資料還不夠判斷進步或停滯
                </p>
              )}
              <p className="text-[11px] text-muted-foreground">
                Epley 公式：1RM ≈ 重量 × (1 + 次數 ÷ 30)，單組超過 20 下不估算；力量項目的重量是動作強度＋外加負重。
              </p>
            </Panel>
          )}

          <Panel testId="chart-frequency" title="訓練頻率" sub={`每週訓練日數；虛線是近 12 週平均 ${fmt(Math.round(weeklyAverage * 10) / 10)} 天。`}>
            {rangeWeekly.length ? <FrequencyChart data={rangeWeekly} average={weeklyAverage} /> : <p className="py-8 text-center text-sm text-muted-foreground">此區間沒有紀錄。</p>}
          </Panel>

          <Panel testId="chart-intensity" title="強度趨勢" sub={`每個訓練日的${metricLabel}（${metricUnit}），琥珀色點是新紀錄。`}>
            {rangeHistory.length ? <IntensityChart data={rangeHistory} unit={metricUnit} /> : <p className="py-8 text-center text-sm text-muted-foreground">此區間沒有紀錄。</p>}
          </Panel>

          <Panel testId="chart-weekday" title="星期分布" sub={`${range === "all" ? "全部" : RANGES.find((r) => r.key === range)?.label}期間各星期幾的訓練日數。`}>
            <WeekdayChart counts={weekdayCounts} />
          </Panel>

          <Panel testId="table-exercise-history" title="歷史紀錄" sub={`由新到舊，共 ${rangeEntries.length} 筆。`}>
            {rangeEntries.length === 0 ? (
              <p className="py-8 text-center text-sm text-muted-foreground">此區間沒有紀錄。</p>
            ) : (
              <>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm tabular-nums">
                    <thead>
                      <tr className="border-b text-xs text-muted-foreground">
                        <th className="whitespace-nowrap px-2 py-2 text-left font-medium">日期</th>
                        <th className="whitespace-nowrap px-2 py-2 text-right font-medium">組數</th>
                        <th className="whitespace-nowrap px-2 py-2 text-right font-medium">數值</th>
                        <th className="whitespace-nowrap px-2 py-2 text-right font-medium">負重</th>
                        <th className="whitespace-nowrap px-2 py-2 text-right font-medium">容量</th>
                      </tr>
                    </thead>
                    <tbody>
                      {pageEntries.map((e) => (
                        <tr key={e.id} className="border-b border-border/60 last:border-0">
                          <td className="whitespace-nowrap px-2 py-2">{formatDateWithYear(e.date)}</td>
                          <td className="px-2 py-2 text-right">{fmt(e.sets)}</td>
                          <td className="px-2 py-2 text-right">{fmt(e.value)} {unit}</td>
                          <td className="px-2 py-2 text-right">{e.load == null ? "—" : `${fmt(e.load)}${stats.loadIsIndex ? "" : " kg"}`}</td>
                          <td className="px-2 py-2 text-right">{fmt(e.volume)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs text-muted-foreground">第 {pageSafe + 1} / {totalPages} 頁</span>
                  <div className="flex gap-1">
                    <Button variant="outline" size="sm" disabled={pageSafe === 0} onClick={() => setPage(pageSafe - 1)} data-testid="table-prev">
                      <ChevronLeft className="mr-1 h-4 w-4" />上一頁
                    </Button>
                    <Button variant="outline" size="sm" disabled={pageSafe >= totalPages - 1} onClick={() => setPage(pageSafe + 1)} data-testid="table-next">
                      下一頁<ChevronRight className="ml-1 h-4 w-4" />
                    </Button>
                  </div>
                </div>
              </>
            )}
          </Panel>
        </>
      )}
    </div>
  );
}
