import { describe, expect, it } from "vitest";
import type { DepartmentReview, PlanCompletion } from "./types";
import { attentionItems, costProgress, expectedByNow, statusText, wan } from "./overview";

const kpi = (values: Partial<PlanCompletion>): PlanCompletion => ({ label: "", measure: "cumulative", actual: null, target: null,
  completion_percent: null, time_progress_percent: 83.33, status: "on_track", ...values });

// 实施交付部, 2026 up to October (preview data).
function review(): DepartmentReview {
  return {
    year: 2026, month: "2026-10",
    kpis: {
      new_contracts: kpi({ actual: "21011498.58", target: "21510000.00", status: "on_track", lag_points: -14.35 }),
      revenue_excl_tax: kpi({ actual: "11841838.35", target: "20300000.00", status: "behind", lag_points: 25.0 }),
      operating_cost: kpi({ target: "14080000.00", status: "no_data" }),
      capacity_used: kpi({ actual: "5745.94", target: "8000.00", status: "behind", lag_points: 11.51 }),
      utilization: kpi({ measure: "rate", actual: "91.90", target: "80.00", status: "on_track", lag_points: -11.9 }),
      headcount: kpi({ measure: "count", actual: "32.00", target: "40.00", status: "behind", shortfall: 8 }),
    },
    operating: { tax_rate_percent: "6.00", cost_cutoff_month: null },
    finance_receivables: {
      outstanding_amount: "8882777.42", overdue_1_30_amount: "3139131.17", overdue_31_60_amount: "187950.90",
      overdue_61_90_amount: "0.00", overdue_91_plus_amount: "2016975.78",
      by_owner: [{ owner: "程龙玉（未对照）", crm_owner: null }, { owner: "Li Qiang", crm_owner: "Li Qiang" }],
    },
  } as unknown as DepartmentReview;
}

describe("department overview", () => {
  it("words each indicator's status the way the page shows it", () => {
    const { kpis } = review();
    expect(statusText(kpis.new_contracts)).toEqual({ text: "领先 14.4 点", tone: "good" });
    expect(statusText(kpis.revenue_excl_tax)).toEqual({ text: "落后 25 点", tone: "bad" });
    expect(statusText(kpis.capacity_used)).toEqual({ text: "落后 11.5 点", tone: "warn" });
    expect(statusText(kpis.utilization)).toEqual({ text: "达成", tone: "good" });
    expect(statusText(kpis.headcount)).toEqual({ text: "缺 8 人", tone: "warn" });
    expect(statusText(kpis.operating_cost)).toEqual({ text: "未录入", tone: "muted" });
  });

  it("works out where revenue should be by now", () => {
    expect(wan(expectedByNow(review().kpis.revenue_excl_tax))).toBe("¥1,691.6 万");
    expect(costProgress(review())).toBeCloseTo(83.33, 2);
    expect(costProgress({ ...review(), operating: { tax_rate_percent: "6.00", cost_cutoff_month: "2026-06" } } as DepartmentReview)).toBe(50);
  });

  it("lists receivables, effort and owner mapping, not what the goal cards already say", () => {
    const items = attentionItems(review());
    expect(items.map(item => item.key)).toEqual(["receivables", "effort", "owners"]);
    expect(items[0]).toMatchObject({ title: "已开票未收 ¥888.3 万", badge: "逾期 ¥534.4 万" });
    expect(items[0].detail).toContain("经营收入比进度少 ¥507.4 万");
    expect(items[0].detail).toContain("91 天以上 ¥201.7 万");
    expect(items[0].detail).toContain("÷ 1.06");
    expect(items[1].title).toBe("项目投入比进度少 920.5 人天");
    expect(items[1].detail).toBe("利用率 91.9% 已高于目标 80%；在岗 32 人，比计划少 8 人。");
    expect(items[2].title).toBe("1 位财务责任人还没有对照 CRM 销售");
  });
});
