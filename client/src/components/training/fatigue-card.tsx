import { CartesianGrid, Line, LineChart, ReferenceArea, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { FATIGUE_RULES, type FatigueZone } from "@shared/training/fatigue";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { useBoard } from "@/hooks/use-board";

const ZONE: Record<FatigueZone, { label: string; text: string }> = {
  insufficient: { label: "資料不足", text: "滿 28 天的記錄後才會顯示。" },
  low: { label: "恢復充足", text: "最近練得比平常少，可以多做一點。" },
  normal: { label: "正常", text: "負荷跟平常差不多，照常練。" },
  high: { label: "偏累", text: "最近練得比習慣的多，先走路或做輕的。" },
  over: { label: "過量", text: "短時間加太多，今天建議休息。" },
};

const int = (n: number) => Math.round(n).toLocaleString("zh-TW");
const day = (key: string) => key.replace(/-0?/g, "/");

/** 疲勞指數：數字、今天還能練多少、近 12 週走勢 */
export function FatigueCard({ note }: { note?: string }) {
  const { board } = useBoard();
  if (!board) return <Skeleton className="h-64 w-full" />;
  const f = board.fatigue;
  const z = ZONE[f.zone];
  const chart = f.series.map((p) => ({ ...p, label: day(p.date).slice(5) }));
  return (
    <Card data-testid="section-fatigue">
      <CardContent className="space-y-3 p-4">
      <h2 className="font-semibold">疲勞指數</h2>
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
              <Line dataKey="index" stroke="hsl(var(--chart-1))" strokeWidth={2} dot={false} isAnimationActive={false} />
            </LineChart>
          </ResponsiveContainer>
        </div>
      )}
      <p className="text-sm text-muted-foreground">
        50 代表跟平常一樣，65 以上偏累，75 以上過量。重訓和有氧合在一起算，走路的步數不算。{note}
      </p>
      <p className="text-xs text-muted-foreground">這是訓練量的提醒，不是受傷預測；身體不舒服時以感覺為準。</p>
    </CardContent>
    </Card>
  );
}
