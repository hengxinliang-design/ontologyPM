import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ResourceHealthResponse } from "../department/types";
import type { ResourceOperationRow, ResourceOperationsResponse } from "../types";
import { ResourceOperations } from "./ResourceOperations";

const row = (name: string, util: string, allocation: ResourceOperationRow["allocation_status"], available = "0.00", projects: string[] = ["XHC101"]) => ({
  employee_id: null, employee_name: name, utilization_percent: util, reported_person_days: "10.00", overtime_person_days: "0.00",
  allocation_status: allocation, available_person_days: available,
  assignments: projects.map(code => ({ project_number: code, reported_person_days: "1.00", is_internal_nonproject: false })),
}) as unknown as ResourceOperationRow;

const data = {
  data: [row("查宏斌", "138.1", "本月负荷过高"), row("程伟", "56.0", "可优先调剂", "4.80", ["APH459", "APH160", "A1", "A2"]), row("梁鸿明", "9.5", "可优先调剂", "13.80")],
  summary: { available_person_days: "18.60" },
  meta: { month: "2026-11", start_month: "2026-11", end_month: "2026-11", working_days: 21, next_cursor: null, calendar_available: true },
} as unknown as ResourceOperationsResponse;
// 程伟 is both 项目太多 and 闲置; the summary counts him once, under his first status (fragmented).
const health = { month: "2026-11", summary: { fragmented: 1, idle: 1 }, data: [
  { employee_id: null, employee_name: "程伟", statuses: ["fragmented", "idle"], reasons: [], utilization_percent: 56, consecutive_overload_months: 0, concurrent_project_count: 4, overtime_share_percent: 0 },
  { employee_id: null, employee_name: "梁鸿明", statuses: ["idle"], reasons: [], utilization_percent: 9.5, consecutive_overload_months: 0, concurrent_project_count: 1, overtime_share_percent: 0 },
] } as unknown as ResourceHealthResponse;

const noop = () => undefined;
const render = () => renderToStaticMarkup(<ResourceOperations data={data} health={health} forecast={null} loading={false} month="2026-11" setMonth={noop}
  periodMode="month" setPeriodMode={noop} startMonth="" setStartMonth={noop} endMonth="" setEndMonth={noop} employeeInput="" setEmployeeInput={noop}
  submitEmployeeSearch={noop} clearEmployeeSearch={noop} openProject={noop} loadMore={async () => undefined} />);

describe("资源运营监控 layout (v1.74.0)", () => {
  it("counts each tab by the people it shows, and puts the findings above the table instead of cards", () => {
    const html = render();
    expect(html).toContain("闲置 2</button>");  // not the summary's 1
    expect(html).toContain("项目太多 1</button>");
    expect(html).toContain("需要关注 2 件：");
    expect(html).not.toContain("resource-attention");  // the four cards are gone
  });

  it("leads with the conclusion and lists who can be moved beside the table", () => {
    const html = render();
    expect(html).toContain(">可调剂的人<");
    expect(html).toContain("2 人 · 18.6 人天");
    expect(html).toContain("在人员负荷中只看这 2 人");
    expect(html).toContain("可调剂 13.8");
    expect(html).toContain("另 2 个");  // two projects shown, the rest counted
    expect(html.indexOf("capacity-conclusion")).toBeLessThan(html.indexOf("resource-people"));
  });

  it("folds the forecast to one line while it is not running", () => {
    const html = render();
    expect(html).toMatch(/<details class="panel resource-forecast collapsible">/);
    expect(html).toContain("暂不可用");
  });
});
