import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it } from "vitest";
// api.ts reads window.localStorage when loaded, so the page is imported after a stub.
let EmployeeWorktimePage: typeof import("./EmployeeWorktimePage")["EmployeeWorktimePage"];
beforeAll(async () => {
  (globalThis as unknown as { window: unknown }).window ??= { localStorage: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined } };
  ({ EmployeeWorktimePage } = await import("./EmployeeWorktimePage"));
});
import type { EmployeeWorktimeResponse, EmployeeWorktimeRow } from "../types";

const row = (employee_name: string, utilization_percent: string, status: EmployeeWorktimeRow["status"]): EmployeeWorktimeRow => ({
  employee_id: employee_name, employee_name, reported_hours: "0", overtime_hours: "0.00", approved_hours: "0", confirmation_gap_hours: "0.00",
  reported_person_days: "18.00", overtime_person_days: "0.00", approved_person_days: "18.00", baseline_hours: "144.00", utilization_percent,
  entry_count: 18, project_count: 1, status
});
const assessment = {
  data: [row("张俊申", "136.1", "工时充足"), row("孔伟", "84.4", "基本达标"), row("程伟", "63.9", "需要关注")],
  summary: { total_employees: 3, sufficient_count: 1, qualified_count: 1, attention_count: 1, critical_count: 0 },
  baseline: { attention_utilization_percent: "60.00", minimum_utilization_percent: "75.00", excellent_utilization_percent: "95.00", overload_utilization_percent: "100.00" },
  meta: { period: "month", period_label: "2026-10", start_date: "2026-10-01", end_date: "2026-10-31", baseline_hours: "144.00", working_days: 18,
    holiday_excluded_days: 5, makeup_workdays: 1, calendar_available: true, calendar_stale: false, latest_work_month: "2026-10" }
} as unknown as EmployeeWorktimeResponse;
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const page = (extra: Record<string, unknown> = {}) => text(renderToStaticMarkup(<EmployeeWorktimePage assessment={assessment}
  loading={false} period="month" setPeriod={() => undefined} month="2026-10" setMonth={() => undefined} year="2026" setYear={() => undefined}
  refresh={async () => undefined} baseline={null} {...extra} />));

describe("员工工时数据 (v1.58)", () => {
  it("states the period once, counts each rating with its threshold, and the people above the overload line", () => {
    const html = page();
    expect(html).toContain("18 个工作日");
    expect(html).toContain("已扣公休 5 天，含补班 1 天");
    expect(html).toContain("每人基线 18.00 人天");
    expect(html).toContain("1 工时充足 &gt; 95%");
    expect(html).toContain("1 基本达标 75–95%");
    expect(html).toContain("其中 1 人超过 100%");
  });

  it("lists the lowest first and hides overtime and approval columns nobody has", () => {
    const html = page();
    expect(html.indexOf("程伟")).toBeLessThan(html.indexOf("孔伟"));
    expect(html).not.toContain("加班人天");
    expect(html).toContain("本期没有加班和审批中的工时");
  });

  it("without the 资源运营监控 menu, names are not expandable and the page says where the split is", () => {
    const html = renderToStaticMarkup(<EmployeeWorktimePage assessment={assessment} loading={false} period="month" setPeriod={() => undefined}
      month="2026-10" setMonth={() => undefined} year="2026" setYear={() => undefined} refresh={async () => undefined} baseline={null} canSeeProjects={false} />);
    expect(html).not.toContain("aria-expanded");
    expect(text(html)).toContain("各项目人天在资源运营监控中查看（需要该菜单权限）");
  });
});
