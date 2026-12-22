import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { CartesianGrid, Line, LineChart, ReferenceArea, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { displayLabel } from "@shared/labels";
import type { AcwrZone } from "@shared/training/acwr";
import { FATIGUE_RULES, type FatigueResult, type FatigueZone } from "@shared/training/fatigue";
import type { ComparisonWeek, ScoreComparison, ScoreWeights } from "@shared/training/week-score";

const PARTS = [
  { key: "strength", label: "重訓", color: "hsl(var(--chart-1))" },
  { key: "cardio", label: "有氧", color: "hsl(var(--chart-2))" },
  { key: "activity", label: "活動量", color: "hsl(var(--chart-3))" },
] as const;

const ZONE: Record<FatigueZone, { label: string; text: string }> = {
  insufficient: { label: "資料不足", text: "滿 28 天的記錄後才會顯示。" },
  low: { label: "恢復充足", text: "最近練得比平常少，可以多做一點。" },
  normal: { label: "正常", text: "負荷跟平常差不多，照常練。" },
  high: { label: "偏累", text: "最近練得比習慣的多，先走路或做輕的。" },
  over: { label: "過量", text: "短時間加太多，今天建議休息。" },
};
const OLD_ZONE: Record<AcwrZone, string> = {
  insufficient: "資料不足",
  low: "訓練偏少",
  optimal: "甜蜜點",
  caution: "注意",
  danger: "高風險",
};

const int = (n: number) => Math.round(n).toLocaleString("zh-TW");
const one = (n: number) => n.toLocaleString("zh-TW", { maximumFractionDigits: 1 });
const day = (key: string) => key.replace(/-0?/g, "/");

function Section({ title, children, testId }: { title: string; children: React.ReactNode; testId: string }) {
  return (
    <Card data-testid={testId}>
      <CardContent className="space-y-3 p-4">
        <h2 className="font-semibold">{title}</h2>
        {children}
      </CardContent>
    </Card>
  );
}

function ShareBar({ label, share }: { label: string; share: ScoreWeights }) {
  return (
    <div className="grid grid-cols-[4rem_1fr] items-center gap-2 text-sm">
      <span className="text-muted-foreground">{label}</span>
      <div>
        <div className="flex h-3 gap-0.5 overflow-hidden rounded-sm" aria-hidden="true">
          {PARTS.map((p) => (
            <div key={p.key} style={{ width: `${share[p.key]}%`, background: p.color }} />
          ))}
        </div>
        <p className="mt-1 text-xs tabular-nums text-muted-foreground">
          {PARTS.map((p) => `${p.label} ${int(share[p.key])}%`).join("、")}
        </p>
      </div>
    </div>
  );
}

function weekFacts(w: ComparisonWeek): string {
  return [
    `正式組 ${one(w.sets)}`,
    `有氧算 ${int(w.cardioCredit)} 分鐘`,
    w.otherSteps === null ? "沒有步數" : `運動以外每天 ${int(w.otherSteps)} 步`,
  ].join("、");
}

function Mover({ w }: { w: ComparisonWeek }) {
  return (
    <li className="flex items-start justify-between gap-3 border-t py-2 first:border-t-0">
      <div className="min-w-0">
        <p className="text-sm font-medium tabular-nums">{day(w.weekStart)} 起</p>
        <p className="text-xs text-muted-foreground">
          {weekFacts(w)}
          {w.estimated && "（部分推估）"}
        </p>
      </div>
      <p className="shrink-0 text-sm tabular-nums">
        第 {w.oldRank} → <span className="font-semibold">第 {w.nextRank}</span>
      </p>
    </li>
  );
}

function FatigueSection({ data }: { data: ScoreComparison }) {
  const f: FatigueResult = data.fatigue;
  const z = ZONE[f.zone];
  const chart = f.series.map((p) => ({ ...p, label: day(p.date).slice(5) }));
  return (
    <Section title="疲勞指數" testId="section-fatigue">
      <div className="flex items-end gap-4">
        <div className="shrink-0">
          <p className="text-4xl font-bold tabular-nums" data-testid="text-fatigue-index">{f.index ?? "—"}</p>
          <p className="text-sm font-medium" data-testid="text-fatigue-zone">{z.label}</p>
        </div>
        <div className="text-sm text-muted-foreground">
          <p>{z.text}</p>
          {f.restDays > 0 && <p data-testid="text-fatigue-rest">完全休息約 {f.restDays} 天會回到正常。</p>}
          {f.restDays === 0 && f.roomToday !== null && (
            <p data-testid="text-fatigue-room">
              {f.roomToday >= 300
                ? "今天正常練都不會超過。"
                : f.roomToday === 0
                  ? "今天的量已經接近上限，再練就會偏累。"
                  : `今天再練 ${Math.floor(f.roomToday / FATIGUE_RULES.minutesPerSet)} 組重訓，或快走 ${int(f.roomToday)} 分鐘，還在正常範圍。`}
            </p>
          )}
        </div>
      </div>
      {f.index !== null && (
        <div className="h-40" aria-hidden="true">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={chart} margin={{ top: 4, right: 8, bottom: 0, left: -24 }}>
              <CartesianGrid strokeDasharray="3 3" className="stroke-muted" vertical={false} />
              <ReferenceArea y1={FATIGUE_RULES.low} y2={FATIGUE_RULES.high} fill="hsl(var(--chart-3))" fillOpacity={0.14} />
              <ReferenceArea y1={FATIGUE_RULES.over} y2={100} fill="hsl(var(--chart-4))" fillOpacity={0.14} />
              <XAxis dataKey="label" tick={{ fontSize: 11, fill: "hsl(var(--muted-foreground))" }} minTickGap={32} />
              <YAxis domain={[0, 100]} ticks={[0, 40, 65, 75, 100]} interval={0} tick={{ fontSize: 11, fill: "hsl(var(--muted-foreground))" }} />
              <Tooltip
                contentStyle={{ background: "hsl(var(--popover))", border: "1px solid hsl(var(--border))", borderRadius: 6, fontSize: 12 }}
                formatter={(v) => [v, "疲勞指數"]}
              />
              <Line dataKey="index" stroke="hsl(var(--primary))" strokeWidth={2} dot={false} isAnimationActive={false} />
            </LineChart>
          </ResponsiveContainer>
        </div>
      )}
      <p className="text-sm text-muted-foreground">
        50 代表跟平常一樣，65 以上偏累，75 以上過量。重訓和有氧合在一起算，走路的步數不算。現行的判定是「
        {OLD_ZONE[data.oldFatigue.zone]}」{data.oldFatigue.zone !== "insufficient" && data.oldFatigue.ratio !== null && `（比值 ${data.oldFatigue.ratio}）`}。
      </p>
      <p className="text-xs text-muted-foreground">這是訓練量的提醒，不是受傷預測；身體不舒服時以感覺為準。</p>
    </Section>
  );
}

function AllWeeks({ weeks }: { weeks: ComparisonWeek[] }) {
  const [all, setAll] = useState(false);
  const rows = [...weeks].reverse();
  return (
    <Section title="每一週的新舊名次" testId="section-weeks">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[32rem] text-sm tabular-nums">
          <thead>
            <tr className="text-left text-xs text-muted-foreground">
              {["週一", "舊名次", "新名次", "疲勞", "新總分", "正式組", "有氧分鐘", "日常步數"].map((h, i) => (
                <th key={h} className={`py-1 font-normal ${i ? "text-right" : ""}`}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {(all ? rows : rows.slice(0, 12)).map((w) => (
              <tr key={w.weekStart} className="border-t [&>td]:py-1.5 [&>td:not(:first-child)]:text-right" data-testid={`row-week-${w.weekStart}`}>
                <td className="whitespace-nowrap">{day(w.weekStart).slice(2)}{w.current && " 這週"}</td>
                <td>{w.oldRank}</td>
                <td className="font-semibold">{w.nextRank}</td>
                <td>{w.fatigue ?? "—"}</td>
                <td>{one(w.next.total)}</td>
                <td>{one(w.sets)}</td>
                <td>{int(w.cardioCredit)}</td>
                <td>{w.otherSteps === null ? "—" : int(w.otherSteps)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {weeks.length > 12 && (
        <Button variant="outline" size="sm" onClick={() => setAll(!all)} data-testid="button-toggle-weeks">
          {all ? "只看最近 12 週" : `看全部 ${weeks.length} 週`}
        </Button>
      )}
    </Section>
  );
}

export default function ScoreLabPage() {
  const { data, isLoading, isError, refetch } = useQuery<ScoreComparison>({ queryKey: ["/api/stats/score-comparison"] });

  if (isLoading) return <Skeleton className="mx-auto h-96 max-w-3xl" />;
  if (isError || !data) {
    return (
      <div className="mx-auto max-w-3xl space-y-3" data-testid="score-lab-error">
        <p>比較資料讀取失敗，可能是連線中斷。</p>
        <Button variant="outline" onClick={() => refetch()}>再試一次</Button>
      </div>
    );
  }
  if (data.weeks.length === 0) {
    return <p className="mx-auto max-w-3xl" data-testid="score-lab-empty">還沒有運動記錄，記錄之後就能比較新舊公式。</p>;
  }

  const last = data.weeks[data.weeks.length - 1];
  const past = data.weeks.filter((w) => !w.current && (w.old.total > 0 || w.next.total > 0));
  const byShift = [...past].sort((a, b) => b.oldRank - b.nextRank - (a.oldRank - a.nextRank));
  const up = byShift.filter((w) => w.nextRank < w.oldRank).slice(0, 4);
  const down = byShift.filter((w) => w.nextRank > w.oldRank).slice(-4).reverse();
  const estimated = data.weeks.filter((w) => w.estimated).length;
  const noSteps = past.filter((w) => w.dailySteps === null).length;

  return (
    <div className="mx-auto max-w-3xl space-y-4 pb-8" data-testid="page-score-lab">
      <div className="space-y-2">
        <h1 className="text-2xl font-bold" data-testid="text-score-lab-title">
          {last.current ? "這週" : `${day(last.weekStart)} 那週`}：舊公式第 {last.oldRank} 名，新公式第 {last.nextRank} 名
        </h1>
        <p className="text-sm text-muted-foreground">
          全部 {data.weeks.length} 週一起比。{last.current && "這週還沒結束，名次還會變。"}新公式還沒套用，其他頁面的分數和名次都照舊。
        </p>
      </div>

      <FatigueSection data={data} />

      <Section title="三種運動實際占了多少" testId="section-share">
        <ShareBar label="你的設定" share={data.weights} />
        <ShareBar label="舊公式" share={data.share.old} />
        <ShareBar label="新公式" share={data.share.next} />
        <p className="text-sm text-muted-foreground">新公式的比例跟你的設定不同，代表你平常哪一種做得多、哪一種做得少。</p>
      </Section>

      <Section title="名次變動最大的幾週" testId="section-movers">
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <h3 className="text-sm text-muted-foreground">往前</h3>
            {up.length ? <ul>{up.map((w) => <Mover key={w.weekStart} w={w} />)}</ul> : <p className="py-2 text-sm">沒有</p>}
          </div>
          <div>
            <h3 className="text-sm text-muted-foreground">往後</h3>
            {down.length ? <ul>{down.map((w) => <Mover key={w.weekStart} w={w} />)}</ul> : <p className="py-2 text-sm">沒有</p>}
          </div>
        </div>
      </Section>

      <Section title="最近的跑走" testId="section-runwalk">
        {data.runWalk.length ? (
          <div className="overflow-x-auto">
            <table className="w-full text-sm tabular-nums">
              <thead>
                <tr className="text-left text-xs text-muted-foreground">
                  {["日期", "分鐘", "公里", "時速", "跑的比例", "算幾分"].map((h, i) => (
                    <th key={h} className={`py-1 font-normal ${i ? "text-right" : ""}`}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.runWalk.map((r, i) => (
                  <tr key={i} className="border-t [&>td]:py-1.5 [&>td:not(:first-child)]:text-right">
                    <td className="whitespace-nowrap">{day(r.date).slice(2)}</td>
                    <td>{one(r.minutes)}</td>
                    <td>{r.km.toLocaleString("zh-TW", { maximumFractionDigits: 2 })}</td>
                    <td>{one(r.kmh)}</td>
                    <td>{int(r.runShare * 100)}%</td>
                    <td className="font-semibold">{int(r.credit)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="text-sm">還沒有同時填了分鐘和公里的跑步記錄。</p>
        )}
        <p className="text-sm text-muted-foreground">「算幾分」是換算成快走的分鐘數。走路當時速 5.5 公里、跑步當 8 公里來推算。如果比例跟你的感覺差很多，這兩個速度就要改。</p>
      </Section>

      <AllWeeks weeks={data.weeks} />

      <Section title="新公式怎麼算" testId="section-rules">
        <ul className="list-disc space-y-1 pl-5 text-sm">
          <li>重訓：每週 16 個正式組達標。單關節和計時動作算半組，輕於最重一組七成的熱身不算。</li>
          <li>有氧：每週 150 分鐘達標。走一分鐘算一分鐘，跑一分鐘算兩分鐘。</li>
          <li>活動量：運動以外每天 5,000 步達標，1,000 步以下不算分。</li>
          <li>剛好達標就拿滿你設定的配分，超過還會加，但越加越少。</li>
          <li>疲勞不會扣總分。之後首頁會用它擋掉練過頭的做法。</li>
        </ul>
        <div className="space-y-1 text-sm text-muted-foreground" data-testid="text-caveats">
          {estimated > 0 && <p>{estimated} 週有記錄沒填組數或公里，用總量推估，名次只能看方向。</p>}
          {noSteps > 0 && <p>{noSteps} 週沒有步數記錄，活動量算 0 分，名次會偏後。</p>}
          {data.unscored.length > 0 && <p>這些運動沒有計入總分：{data.unscored.map(displayLabel).join("、")}。</p>}
        </div>
      </Section>
    </div>
  );
}
