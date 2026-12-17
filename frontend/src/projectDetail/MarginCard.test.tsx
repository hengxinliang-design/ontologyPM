import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ProjectDetail, ProjectMargin } from "../types";
import { MarginCard, baselineGapText, costStatusText } from "./MarginCard";
import { baseCaseText, marginTone, percentText, trendGeometry } from "./marginModel";

const margin = (over: Partial<ProjectMargin> = {}): ProjectMargin => ({
  cutoff_date: "2026-09-30", snapshot_count: 1, incurred_cost_amount: "1592625.54", received_at_cutoff_amount: "627043.00",
  contract_amount: "1254086.00", tax_rate_percent: 6, current_margin_percent: -169.2, margin_ceiling_percent: -34.6, forecast_margin_percent: -100.3,
  forecast: {
    optimistic: { remaining_person_days: null, remaining_cost_amount: null, total_cost_amount: null, margin_percent: null },
    base: { remaining_person_days: "330.00", remaining_cost_amount: "438000.00", total_cost_amount: "2030625.54", margin_percent: -100.3, source: "system" },
    cautious: { remaining_person_days: "495.00", remaining_cost_amount: "657000.00", total_cost_amount: "2249625.54", margin_percent: -117.8 },
  },
  rate_basis: "department", hours_incomplete: true, person_days_to_cutoff: "20.00", logged_after_cutoff_person_days: "0.00",
  monthly_pace_person_days: "110.00", months_to_end: "3.00", overrun_factor: "1.50", estimate: null,
  notes: ["工时不全，按部门平均"], checks: ["hours_incomplete", "loss_forecast"], contract_difference: null,
  trend: [
    { month: "2026-09", kind: "actual", received_amount: "627043.00", cost_amount: "1592625.54", margin_percent: -169.2 },
    { month: "2026-10", kind: "forecast", received_amount: "815155.90", cost_amount: "1738625.54", margin_percent: -126.0 },
    { month: "2026-12", kind: "forecast", received_amount: "1254086.00", cost_amount: "2030625.54", margin_percent: -71.6 },
  ],
  cost_breakdown: { labor_cost_amount: "1140239.62", travel_cost_amount: "120546.84", outsourcing_cost_amount: "238100.00", entertainment_cost_amount: "471.00",
    rent_cost_amount: "93268.08", business_cost_amount: "0.00", other_cost_amount: "0.00", labor_rate_amount: "943.80", non_labor_ratio_percent: 39.7,
    periods: [{ cutoff_date: "2026-09-30", period_cost_amount: null }] },
  ...over,
});
const render = (value: ProjectMargin | null, estimate = true) => renderToStaticMarkup(<MarginCard saving={false}
  estimate={estimate ? async () => undefined : undefined} project={{ project_number: "SEY101", project_margin: value } as unknown as ProjectDetail} />);

describe("成本与毛利 (D95–D101)", () => {
  it("formats margins with a real minus sign and tones losses", () => {
    expect([percentText(-169.2), percentText(25.06), percentText(null)]).toEqual(["−169.2%", "25.1%", "—"]);
    expect([marginTone(-1), marginTone(5), marginTone(30), marginTone(null)]).toEqual(["loss", "thin", "ok", "none"]);
  });

  it("shows both margins, the three cases and how the base was made", () => {
    const html = render(margin());
    expect(html).toContain("财务成本表截至 2026-09-30");
    expect(html).toContain("−169.2%");
    expect(html).toContain("即使不再发生成本最多 −34.6%");
    expect(html).toContain("近 3 个月月均 110.0 人天 × 到计划结束 3.0 个月");
    expect(html).toContain("部门平均（工时不全）");
    expect(html).toContain("943.80");
    expect(html).toContain("成本明细（1 期）");
    expect(html).toContain("录入预计剩余人天");
    expect(html).toContain('class="margin-value loss"');
  });

  it("leaves the cost detail out for a project manager (COST_DETAIL) and renders nothing without a cost sheet", () => {
    const html = render(margin({ cost_breakdown: null }));
    expect(html).not.toContain("成本明细");
    expect(html).not.toContain("/ 人天");
    expect(html).toContain("−100.3%");
    expect(render(null)).toBe("");
  });

  it("names the manager's estimate when it is the base case", () => {
    const value = margin({ estimate: { estimate_id: "e1", remaining_person_days: "200.00", reason: "客户追加两个模块", estimated_by: "王经理", estimated_at: "", estimated_on: "2026-12-10" },
      forecast: { ...margin().forecast, base: { ...margin().forecast.base, source: "manager" } }, logged_after_cutoff_person_days: "10.00" });
    expect(baseCaseText(value)).toBe("项目经理估算从 2026-12-10 起还需 200.0 人天，加截止日期后已填报的部分");
    expect(render(value)).toContain("修改估算");
    expect(render(value, false)).not.toContain("修改估算");
  });

  it("draws the trend with 0% in range and the forecast joined to the last actual point", () => {
    const chart = trendGeometry(margin().trend, 560, 120)!;
    expect(chart.points.map(p => p.kind)).toEqual(["actual", "forecast", "forecast"]);
    expect(chart.high).toBe(0);
    expect(chart.zero).toBeCloseTo(8);
    expect(chart.forecast.startsWith(`M${chart.points[0].x.toFixed(1)}`)).toBe(true);
    expect(trendGeometry(margin().trend.slice(0, 1), 560, 120)).toBeNull();
    expect(render(margin({ trend: margin().trend.slice(0, 1) }))).toContain("暂无走势");
  });

  it("says why there is no margin when finance has not entered the costs (D102)", () => {
    const base = { project_number: "SEY104", project_margin: null, contract_count: 1 } as unknown as ProjectDetail;
    const status = (value: string, listed: string | null) => ({ ...base, project_cost_status: { status: value, latest_sheet_cutoff_date: "2026-10-31", listed_cutoff_date: listed, entered_cutoff_date: null } }) as unknown as ProjectDetail;
    expect(costStatusText(status("notEntered", "2026-10-31"))).toBe("财务成本表（截至 2026-10-31）列出了本项目，但没有录入成本，暂不计算毛利率。");
    expect(costStatusText(status("notListed", null))).toContain("都没有列出本项目");
    expect(costStatusText({ ...status("notListed", null), contract_count: 0 } as ProjectDetail)).toBeNull();
    expect(costStatusText(status("entered", "2026-10-31"))).toBeNull();
    expect(costStatusText(base)).toBeNull();
    expect(renderToStaticMarkup(<MarginCard project={status("notEntered", "2026-10-31")} saving={false} />)).toContain("没有录入成本");
  });
});

describe("基线毛利率 (D111)", () => {
  it("shows the baseline as a reference with the forecast's gap, and nothing when it is redacted", () => {
    const html = render(margin({ baseline_margin_percent: 30, baseline_margin_source: "default", forecast_vs_baseline_points: -130.3 }));
    expect(html).toContain("基线毛利率 · 目标参考");
    expect(html).toContain("部门默认 · 预计完工低于基线 130.30 个百分点");
    expect(baselineGapText(margin({ baseline_margin_percent: 25, baseline_margin_source: "project", forecast_vs_baseline_points: 4.5 })))
      .toBe("项目调整 · 预计完工高于基线 4.50 个百分点");
    expect(baselineGapText(margin({ baseline_margin_percent: 30, baseline_margin_source: "default", forecast_vs_baseline_points: null }))).toBe("部门默认");
    expect(render(margin({ baseline_margin_percent: null }))).not.toContain("基线毛利率");
  });
});
