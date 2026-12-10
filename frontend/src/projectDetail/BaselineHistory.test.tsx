import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { BaselineChangeRow, ProjectDetail } from "../types";
import { BaselineHistory, BaselineReasonField, baselineBatches, baselineEdits, needsReason } from "./BaselineHistory";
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
});
