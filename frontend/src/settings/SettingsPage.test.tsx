import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it } from "vitest";
// api.ts reads window.localStorage when loaded, so the page is imported after a stub.
let SettingsPage: typeof import("./SettingsPage")["SettingsPage"];
beforeAll(async () => {
  (globalThis as unknown as { window: unknown }).window ??= { localStorage: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined } };
  ({ SettingsPage } = await import("./SettingsPage"));
});
import type { WorktimeBaseline } from "../types";

const baseline = {
  config_id: "default", standard_work_days_per_year: "230.00", standard_hours_per_day: "8.00", annual_baseline_hours: "1840.00", effective_baseline_hours: "1564.00",
  monthly_baseline_hours: "153.00", quarterly_baseline_hours: "460.00", minimum_utilization_percent: "75.00", excellent_utilization_percent: "95.00",
  attention_utilization_percent: "60.00", overload_utilization_percent: "100.00", budget_attention_percent: "80.00", budget_high_risk_percent: "95.00", opportunity_budget_attention_percent: "70.00", opportunity_budget_high_risk_percent: "90.00",
  default_tax_rate_percent: "6.00", default_target_margin_percent: "30.00", cost_ahead_warning_points: "20.00", overtime_share_attention_percent: "20.00",
  overload_consecutive_months: "2.00", max_concurrent_projects: "3.00", backlog_coverage_percent: "50.00", plan_lag_tolerance_points: "5.00",
  control_cost_exceeded_projects: "2.00", forecast_min_history_months: "12.00", forecast_min_person_months: "600.00", forecast_mae_improvement_percent: "20.00",
  forecast_min_auc: "0.75", forecast_max_calibration_error: "0.05", ai_proposal_pending_days: "7.00", ai_finding_valid_days: "30.00",
  notes: null, updated_at: "2026-11-18T10:44:11-05:00"
} as WorktimeBaseline;

describe("系统设置 (v1.56)", () => {
  it("opens on 运营口径 with every parameter in use editable, values shown plainly, and nothing to save", () => {
    const html = renderToStaticMarkup(<SettingsPage baseline={baseline} onBaselineSaved={() => undefined} />);
    expect(html.match(/type="number"/g)?.length).toBe(21);
    expect(html).toContain('value="60"');
    expect(html).toContain('value="0.75"');
    expect(html).toContain("没有未保存的修改");
    expect(html).toContain("暂不生效的口径");
  });
});
