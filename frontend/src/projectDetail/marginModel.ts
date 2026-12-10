import type { MarginTrendPoint, ProjectMargin } from "../types";

/** −169.2 → "−169.2%"; null → "—". */
export function percentText(value: number | null | undefined): string {
  if (value == null) return "—";
  return `${value < 0 ? "−" : ""}${Math.abs(value).toFixed(1)}%`;
}

/** The tone of a margin: below 0 is a loss, below 10% is thin (shown, never colour alone: the number is beside it). */
export function marginTone(value: number | null | undefined): "loss" | "thin" | "ok" | "none" {
  if (value == null) return "none";
  return value < 0 ? "loss" : value < 10 ? "thin" : "ok";
}

/** How the base case was made, in words (D97): the manager's estimate, or the recent pace to the planned end. */
export function baseCaseText(margin: ProjectMargin): string {
  const base = margin.forecast.base;
  if (base.remaining_person_days == null) return "没有计划结束日期，也没有项目经理的估算";
  const after = Number(margin.logged_after_cutoff_person_days);
  if (base.source === "manager" && margin.estimate) {
    return `项目经理估算从 ${margin.estimate.estimated_on} 起还需 ${Number(margin.estimate.remaining_person_days).toFixed(1)} 人天`
      + (after > 0 ? `，加截止日期后已填报的部分` : "");
  }
  const months = Number(margin.months_to_end ?? 0);
  return months > 0
    ? `近 3 个月月均 ${Number(margin.monthly_pace_person_days).toFixed(1)} 人天 × 到计划结束 ${months.toFixed(1)} 个月`
    : `截止日期后已填报 ${after.toFixed(1)} 人天（计划结束日期已过）`;
}

export interface ChartPoint { month: string; kind: MarginTrendPoint["kind"]; value: number; x: number; y: number }

/** Line geometry of the margin trend: points with a margin, x by month order, y by value with 0% always in range. */
export function trendGeometry(points: MarginTrendPoint[], width: number, height: number, pad = 8) {
  const usable = points.filter((p): p is MarginTrendPoint & { margin_percent: number } => p.margin_percent != null);
  if (usable.length < 2) return null;
  const values = usable.map(p => p.margin_percent);
  const high = Math.max(0, ...values);
  const low = Math.min(0, ...values);
  const span = high - low || 1;
  const step = (width - pad * 2) / (usable.length - 1);
  const y = (value: number) => pad + (high - value) / span * (height - pad * 2);
  const chart: ChartPoint[] = usable.map((p, i) => ({ month: p.month, kind: p.kind, value: p.margin_percent, x: pad + i * step, y: y(p.margin_percent) }));
  const line = (rows: ChartPoint[]) => rows.map((p, i) => `${i ? "L" : "M"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
  const lastActual = chart.map(p => p.kind).lastIndexOf("actual");
  return {
    points: chart,
    actual: line(chart.slice(0, lastActual + 1)),
    // The forecast starts at the last actual point so the two lines join.
    forecast: line(chart.slice(Math.max(lastActual, 0))),
    zero: y(0),
    high, low
  };
}
