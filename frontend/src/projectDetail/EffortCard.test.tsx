import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it } from "vitest";
import type { ProjectDetail } from "../types";

// DetailViews pulls in the API client, which reads the session from localStorage when loaded.
let EffortCard: typeof import("./DetailViews").EffortCard;
beforeAll(async () => {
  (globalThis as unknown as { window: unknown }).window ??= { localStorage: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined } };
  ({ EffortCard } = await import("./DetailViews"));
});

const project = (over: Partial<ProjectDetail>) => ({
  actual_person_days: "13.00", planned_person_days: "10.00", planned_start: null, planned_end: null, monthly_time_entries: [],
  confirmation_gap_person_days: "0.00", pmo_resource_summary: { participant_count: 2, overtime_person_days: "0.00" }, ...over
}) as unknown as ProjectDetail;

describe("投入 card by budget stage (D94)", () => {
  it("measures a contract with the hours from its signing date and lists the opportunity stage apart", () => {
    const html = renderToStaticMarkup(<EffortCard openEffort={() => undefined} project={project({
      budget_stage: "contract", stage_reported_person_days: "8.00", opportunity_stage_person_days: "5.00" })} />);
    expect(html).toContain("签约后实耗 / 合同预算");
    expect(html).toContain("已用预算 80%");
    expect(html).toContain("商机阶段");
    expect(html).toContain("签约前，不计入合同预算");
    expect(html).toContain("13.00 人天"); // 已审批 stays the total
  });

  it("names an opportunity's budget and hides the bar while the contract baseline is pending", () => {
    const opportunity = renderToStaticMarkup(<EffortCard openEffort={() => undefined} project={project({
      budget_stage: "opportunity", stage_reported_person_days: "13.00" })} />);
    expect(opportunity).toContain("已填报 / 商机预算");
    const pending = renderToStaticMarkup(<EffortCard openEffort={() => undefined} project={project({
      budget_stage: "contract", contract_baseline_pending: true, stage_reported_person_days: "8.00" })} />);
    expect(pending).toContain("待确认合同基线");
    expect(pending).not.toContain("已用预算");
  });
});
