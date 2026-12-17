import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { BaselineChangeRow, ProjectDetail } from "../types";
import { BaselineHistory, BaselineReasonField, HISTORY_SHOWN, OverrunActions, baselineBatches, baselineEdits, baselineValue, budgetTypeLabel, budgetTypeNote, needsReason, settingsDraft, shownValue } from "./BaselineHistory";
import type { BudgetAlertEventRow } from "../types";
import type { BaselineDraft } from "./BaselineHistory";

// 项目基线与变更过程 (D91–D94, 10.5.0): an opportunity with a budget of 100, project manager 张三.
const project = (over: Partial<ProjectDetail> = {}) => ({
  contract_type: "construction", lifecycle_status: "active", lifecycle_source: "manual", planned_person_days: "100.00",
  planned_start: "2026-11-01", planned_end: "2026-12-31", project_manager: "张三", settings: { hours_per_person_day: "8.00" },
  ...over
}) as unknown as ProjectDetail;
const draft = (over: Partial<BaselineDraft> = {}): BaselineDraft => ({
  contract_type: "construction", lifecycle_status: "active", planned_person_days: "100", hours_per_person_day: "8",
  planned_start: "2026-11-01", planned_end: "2026-12-31", project_manager: "张三", ...over
});
const row = (over: Partial<BaselineChangeRow>): BaselineChangeRow => ({
  change_id: "c", batch_id: "b", stage: "opportunity", kind: "established", field: "planned_person_days", old_value: null,
  new_value: "100.00", reason: null, actor: "test", changed_at: "2026-12-01T10:00:00+08:00", ...over
});

describe("项目基线 (D91)", () => {
  it("compares numbers by value and asks a reason only when a set value changes", () => {
    expect(baselineEdits(project(), draft())).toEqual([]);
    const raised = baselineEdits(project(), draft({ planned_person_days: "120" }));
    expect(raised).toEqual([{ field: "planned_person_days", label: "初始预算人天", old: "100.00", next: "120.00" }]);
    expect(needsReason(project(), raised)).toBe(true);
    const established = baselineEdits(project({ project_manager: null } as Partial<ProjectDetail>), draft());
    expect(established.map(e => [e.field, e.old])).toEqual([["project_manager", null]]);
    expect(needsReason(project(), established)).toBe(false);
  });

  it("shows what changes with a required reason, and the restate note after the contract arrives", () => {
    const edits = baselineEdits(project(), draft({ planned_person_days: "120", contract_type: "maintenance" }));
    const html = renderToStaticMarkup(<BaselineReasonField project={project()} edits={edits} reason="" setReason={() => undefined} />);
    expect(html).toContain("将修改基线");
    expect(html).toContain("项目类型 系统实施 → <b>TSnT365</b>");
    expect(html).toContain("初始预算人天 100.00 → <b>120.00</b>");
    expect(html).toMatch(/<textarea[^>]*required/);
    const restate = renderToStaticMarkup(<BaselineReasonField project={project({ contract_baseline_pending: true })} edits={edits} reason="" setReason={() => undefined} />);
    expect(restate).toContain("这次保存即为合同基线");
    expect(restate).not.toContain("required");
    expect(needsReason(project({ contract_baseline_pending: true }), edits)).toBe(false);
  });

  it("groups one save's rows and collapses the history to one line", () => {
    const rows = [
      row({ change_id: "c3", batch_id: "b2", kind: "changed", old_value: "100.00", new_value: "120.00", reason: "客户追加范围", changed_at: "2026-12-05T09:00:00+08:00" }),
      row({ change_id: "c2", batch_id: "b1", field: "project_manager", new_value: "张三" }),
      row({ change_id: "c1", batch_id: "b1" }),
    ];
    expect(baselineBatches(rows).map(b => [b.id, b.rows.length])).toEqual([["b2", 1], ["b1", 2]]);
    const html = renderToStaticMarkup(<BaselineHistory project={project({
      baseline_changes: rows,
      budget_alert_events: [{ event_id: "e1", stage: "opportunity", level: "attention", previous_level: null, threshold_percent: "70.00",
        used_person_days: "70.00", budget_person_days: "100.00", utilization_percent: "70.0", trigger: "工时导入", recorded_at: "2026-12-03T10:00:00+08:00" }]
    })} />);
    expect(html).toContain("基线建立于 2026-12-01 · 之后变更 1 次 · 预警记录 1 条");
    expect(html).toContain("展开");
    expect(html).not.toContain("客户追加范围"); // collapsed until opened
    expect(renderToStaticMarkup(<BaselineHistory project={project()} />)).toBe("");
  });

  it("compares like the backend: numbers by value, 未分类 and blanks empty, dates by day", () => {
    expect(["88", "88.00", " 88 "].map(v => baselineValue("planned_person_days", v))).toEqual(["88.00", "88.00", "88.00"]);
    expect(baselineValue("contract_type", "unknown")).toBeNull();
    expect(baselineValue("project_manager", "  ")).toBeNull();
    expect(baselineValue("planned_start", "2026-11-01T00:00:00")).toBe("2026-11-01");
    expect(baselineValue("planned_person_days", null)).toBeNull();
  });

  it("asks a reason for clearing a value or switching to 开口合同, not for blank hours", () => {
    expect(baselineEdits(project(), draft({ hours_per_person_day: "" }))).toEqual([]);
    const cleared = baselineEdits(project(), draft({ project_manager: "" }));
    expect(cleared).toEqual([{ field: "project_manager", label: "项目经理", old: "张三", next: null }]);
    expect(needsReason(project(), cleared)).toBe(true);
    // D108: an open-ended contract keeps its initial budget person-days (按人天计费, but still a baseline).
    const openEnded = baselineEdits(project(), draft({ contract_type: "open_ended", planned_person_days: "100" }));
    expect(openEnded.map(e => [e.field, e.next])).toEqual([["contract_type", "open_ended"]]);
  });

  it("names the budget type and says when the system judged it (D107)", () => {
    expect([budgetTypeLabel({ revenue_settlement_basis: "contract" }), budgetTypeLabel({ revenue_settlement_basis: "workload" })]).toEqual(["固定总价", "按人天计费"]);
    expect(budgetTypeNote({ revenue_settlement_basis: "workload", contract_type: "open_ended" })).toBeNull();
    expect(budgetTypeNote({ revenue_settlement_basis: "workload", contract_type: "construction" })).toBe("系统判断：开票或回款已超过合同额");
    expect(budgetTypeNote({ revenue_settlement_basis: "contract", contract_type: "construction" })).toBeNull();
  });

  it("treats a 项目状态 that was never saved as being established, like the backend", () => {
    const derived = project({ lifecycle_source: "contract_status" });
    const edits = baselineEdits(derived, draft({ lifecycle_status: "on_hold" }));
    expect(edits).toEqual([{ field: "lifecycle_status", label: "项目状态", old: null, next: "on_hold" }]);
    expect(needsReason(derived, edits)).toBe(false);
  });
});

describe("基线与预警记录 opened (D91, D94)", () => {
  const event = (n: number, over: Partial<BudgetAlertEventRow> = {}): BudgetAlertEventRow => ({
    event_id: `e${n}`, stage: "opportunity", level: "attention", previous_level: null, threshold_percent: "70.00",
    used_person_days: "7.00", budget_person_days: "10.00", utilization_percent: "70.0", trigger: "工时导入",
    recorded_at: `2026-12-0${n}T10:00:00+08:00`, ...over
  });

  it("shows the newest records and folds the rest behind 显示全部", () => {
    const rows = Array.from({ length: 8 }, (_, i) => row({ change_id: `c${8 - i}`, batch_id: `b${8 - i}`, kind: i === 7 ? "established" : "changed",
      old_value: "1.00", new_value: `${9 - i}.00`, reason: `原因-${8 - i}`, changed_at: `2026-12-0${8 - i}T10:00:00+08:00` }));
    const html = renderToStaticMarkup(<BaselineHistory initiallyOpen project={project({ baseline_changes: rows, budget_alert_events: [event(1)] })} />);
    expect(html.match(/<li /g)?.length).toBe(HISTORY_SHOWN + 1);
    expect(html).toContain("原因-8");
    expect(html).not.toContain("原因-3");
    expect(html).toContain("显示全部（基线变更 8 次、预警记录 1 条）");
    expect(html).toContain("初始预算人天 1.00 → 9.00");
    expect(html).toContain("— → 关注：实耗 7.00 / 预算 10.00 人天（70%） · 工时导入");
  });

  it("tags the stage once a project has two, and says what was accepted and what came before 10.5.0", () => {
    const rows = [
      row({ change_id: "c3", batch_id: "b3", stage: "contract", kind: "restated", old_value: "10.00", new_value: "50.00", reason: "商机转合同" }),
      row({ change_id: "c2", batch_id: "b2", kind: "overrun_accepted", old_value: "10.00", new_value: "10.00", reason: "方案验证",
        used_person_days: "11.00", utilization_percent: "110.0" }),
      row({ change_id: "c1", batch_id: "b1", kind: "migrated", reason: "10.5.0 上线时已有的基线" }),
    ];
    const html = renderToStaticMarkup(<BaselineHistory initiallyOpen project={project({ baseline_changes: rows,
      budget_alert_events: [event(2, { stage: "contract", level: "none", previous_level: "high" })] })} />);
    expect(html).toContain("合同阶段");
    expect(html).toContain("商机阶段");
    expect(html).toContain("接受超支：预算 10.00 人天，当时实耗 11.00 人天（110%）");
    expect(html).toContain("10.5.0 之前的修改过程没有记录");
    expect(html).not.toContain("原因：10.5.0 上线时已有的基线");
    expect(html).toContain("10.5.0 上线时已有基线 · 之后变更 2 次 · 预警记录 1 条");
    expect(html).toContain("高风险 → 未达关注线");
  });

  it("offers the two ways to handle an overrun", () => {
    const html = renderToStaticMarkup(<OverrunActions saving={false} raiseBudget={() => undefined} accept={async () => undefined} />);
    expect(html).toContain("追加预算");
    expect(html).toContain("登记接受超支");
    expect(html).not.toContain("<form"); // the reason form opens on demand
  });
});

describe("基线毛利率是基线字段 (D111)", () => {
  const withMargin = (stored: string | null) => project({
    settings: { hours_per_person_day: "8.00", target_gross_margin_percent: stored }, default_baseline_margin_percent: "30.00",
  } as Partial<ProjectDetail>);
  it("compares an empty margin with the department default, so leaving and returning to it need a reason", () => {
    const leave = baselineEdits(withMargin(null), draft({ target_gross_margin_percent: "25" }));
    expect(leave).toEqual([{ field: "target_gross_margin_percent", label: "基线毛利率", old: "30.00", next: "25.00" }]);
    expect(needsReason(withMargin(null), leave)).toBe(true);
    expect(baselineEdits(withMargin("25.00"), draft({ target_gross_margin_percent: "" })).map(e => [e.old, e.next])).toEqual([["25.00", "30.00"]]);
    expect(baselineEdits(withMargin(null), draft({ target_gross_margin_percent: "30" }))).toEqual([]);
    expect(baselineEdits(withMargin("25.00"), draft())).toEqual([]);  // a form without the margin (no FINANCE) leaves it alone
  });

  it("shows the margin as a percentage and compares it by value", () => {
    expect(baselineValue("target_gross_margin_percent", "25")).toBe("25.00");
    expect(shownValue("target_gross_margin_percent", "25.00")).toBe("25.00%");
    expect(shownValue("target_gross_margin_percent", null)).toBe("空");
  });

  it("puts the margin in the form only for someone who can see amounts", () => {
    expect(settingsDraft(withMargin("25.00")).target_gross_margin_percent).toBe("25.00");
    expect(settingsDraft(withMargin(null)).target_gross_margin_percent).toBe("");
    const hidden = settingsDraft({ ...withMargin(null), redacted_markings: ["FINANCE"] } as ProjectDetail);
    expect("target_gross_margin_percent" in hidden).toBe(false);
  });
});
