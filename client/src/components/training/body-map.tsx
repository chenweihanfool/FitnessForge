import type { ReactNode } from "react";

// 正反面人體圖。左右對稱：只畫右半邊，左半邊用鏡射。
// 肌群名稱用資料庫的鍵（二头肌／三头肌），顯示時由呼叫端轉成繁體。

const HALF_BODY =
  "M0 30 L8 31 L9 38 Q28 41 35 50 Q41 58 41 72 L47 104 L53 136 Q54 143 49 144 Q45 143 43 137 L35 106 L30 82 L28 102 Q27 116 31 128 Q34 150 29 178 Q31 202 25 232 L29 246 L12 246 Q14 206 10 182 Q7 160 2 140 L0 139Z";
const SHOULDER = "M21 42 Q35 45 39 60 Q39 68 36 70 Q28 64 24 54Z";
const UPPER_ARM = "M31 72 Q38 70 40 78 L43 98 Q38 102 34 97Z";
const CALF = "M13 190 Q22 186 26 194 Q27 212 22 229 L16 229 Q13 210 13 190Z";

type Region = { muscle: string; d: string };
const FRONT: Region[] = [
  { muscle: "胸", d: "M1 46 L19 44 Q25 54 27 65 Q20 76 8 74 L1 71Z" },
  { muscle: "肩", d: SHOULDER },
  { muscle: "二头肌", d: UPPER_ARM },
  { muscle: "核心", d: "M1 76 L13 78 Q22 80 26 78 L24 104 Q16 122 1 129Z" },
  { muscle: "腿", d: `M4 135 Q15 122 27 114 Q32 138 29 160 Q27 176 20 182 Q12 178 9 160Z ${CALF}` },
];
const BACK: Region[] = [
  { muscle: "背", d: "M1 33 L8 40 Q17 43 21 46 L25 60 Q30 76 26 92 Q14 102 1 109Z" },
  { muscle: "肩", d: SHOULDER },
  { muscle: "三头肌", d: UPPER_ARM },
  { muscle: "臀", d: "M1 112 Q16 104 27 109 Q32 124 28 134 Q14 142 1 135Z" },
  { muscle: "腿", d: `M4 142 Q18 144 29 138 Q32 158 27 176 Q18 184 11 176Z ${CALF}` },
];

interface BodyMapProps {
  /** 每個肌群的樣式 class（填色） */
  classFor: (muscle: string) => string;
  labelFor?: (muscle: string) => string;
  onSelect?: (muscle: string) => void;
  selected?: string | null;
  className?: string;
}

export function BodyMap({ classFor, labelFor, onSelect, selected, className }: BodyMapProps) {
  const half = (regions: Region[], mirrored: boolean): ReactNode => (
    <g transform={mirrored ? "scale(-1,1)" : undefined}>
      <path d={HALF_BODY} className="fill-muted" />
      {regions.map((r) => (
        <path
          key={r.muscle}
          d={r.d}
          strokeWidth={selected === r.muscle ? 2 : 1}
          className={`transition-[fill,stroke] duration-700 ${selected === r.muscle ? "stroke-foreground" : "stroke-background"} ${classFor(r.muscle)} ${onSelect ? "cursor-pointer outline-none focus-visible:stroke-foreground" : ""}`}
          // 左半邊是同一個肌群的鏡射，不重複進鍵盤順序
          {...(onSelect
            ? {
                onClick: () => onSelect(r.muscle),
                ...(mirrored
                  ? { "aria-hidden": true }
                  : {
                      role: "button",
                      tabIndex: 0,
                      "aria-label": labelFor?.(r.muscle) ?? r.muscle,
                      onKeyDown: (e: React.KeyboardEvent) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          onSelect(r.muscle);
                        }
                      },
                    }),
              }
            : {})}
          data-testid={mirrored ? undefined : `body-${r.muscle}`}
        />
      ))}
    </g>
  );
  const figure = (regions: Region[], x: number, label: string) => (
    <g transform={`translate(${x},4)`}>
      <ellipse cx={0} cy={17} rx={11} ry={15} className="fill-muted" />
      {half(regions, true)}
      {half(regions, false)}
      <text x={0} y={264} textAnchor="middle" className="fill-muted-foreground text-[11px]">{label}</text>
    </g>
  );
  return (
    <svg viewBox="0 0 250 272" className={className} role="group" aria-label="人體肌群圖" data-testid="body-map">
      {figure(FRONT, 65, "正面")}
      {figure(BACK, 185, "背面")}
    </svg>
  );
}
