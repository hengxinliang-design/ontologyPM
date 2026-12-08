import { describe, expect, it } from "vitest";
import { aboveOverload, changeLine, importSummary, internalTime, projectSplit, shownExtras, statusCounts, statusRules, visibleRows } from "./worktimeModel";
import type { EmployeeWorktimeRow, ResourceOperationRow } from "../types";

const row = (employee_name: string, utilization_percent: string, status: EmployeeWorktimeRow["status"], extra: Partial<EmployeeWorktimeRow> = {}): EmployeeWorktimeRow => ({
  employee_id: employee_name, employee_name, reported_hours: "0", overtime_hours: "0.00", approved_hours: "0", confirmation_gap_hours: "0.00",
  reported_person_days: "0", overtime_person_days: "0", approved_person_days: "0", baseline_hours: "144.00", utilization_percent,
  entry_count: 1, project_count: 1, status, ...extra
});

// 2026-10 shape: most at 100%, one above, one needing attention.
const rows = [row("张俊申", "136.1", "工时充足"), row("刘浪", "100.0", "工时充足"), row("孔伟", "84.4", "基本达标"), row("程伟", "63.9", "需要关注")];

describe("worktime ratings", () => {
  it("counts each rating, including 基本达标 which the old cards left out", () => {
    expect(statusCounts(rows)).toEqual({ 工时充足: 2, 基本达标: 1, 需要关注: 1, 严重不足: 0 });
  });

  it("explains the ratings with the thresholds from 系统设置", () => {
    expect(statusRules({ attention_utilization_percent: "60.00", minimum_utilization_percent: "75.00", excellent_utilization_percent: "95.00" }))
      .toEqual({ 工时充足: "> 95%", 基本达标: "75–95%", 需要关注: "60–75%", 严重不足: "≤ 60%" });
  });

  it("lists the lowest first, and filters by rating and name", () => {
    expect(visibleRows(rows, null, "", "low").map(r => r.employee_name)).toEqual(["程伟", "孔伟", "刘浪", "张俊申"]);
    expect(visibleRows(rows, null, "", "high")[0].employee_name).toBe("张俊申");
    expect(visibleRows(rows, "工时充足", "", "low").map(r => r.employee_name)).toEqual(["刘浪", "张俊申"]);
    expect(visibleRows(rows, null, "程", "low").map(r => r.employee_name)).toEqual(["程伟"]);
  });

  it("shows overtime and the approval gap only when someone has them, and counts people above the overload line", () => {
    expect(shownExtras(rows)).toEqual({ overtime: false, gap: false });
    expect(shownExtras([...rows, row("加班", "90", "基本达标", { overtime_hours: "4.00" })]).overtime).toBe(true);
    expect(aboveOverload(rows, "100.00")).toBe(1);
  });
});

describe("project split", () => {
  const resource = {
    ...row("程伟", "63.9", "需要关注"), internal_nonproject_person_days: "5.00", internal_nonproject_entry_count: 6,
    assignments: [
      { project_number: "TSG999", project_name: "内部", reported_person_days: "5.00", overtime_person_days: "0", is_internal_nonproject: true },
      { project_number: "JAC10J", project_name: "", reported_person_days: "1.62", overtime_person_days: "0" },
      { project_number: "APH459", project_name: "", reported_person_days: "9.88", overtime_person_days: "0" }
    ]
  } as unknown as ResourceOperationRow;

  it("lists projects largest first against the baseline, with internal time apart", () => {
    const split = projectSplit(resource, 18);
    expect(split.projects.map(p => p.code)).toEqual(["APH459", "JAC10J"]);
    expect(Math.round(split.projects[0].width)).toBe(55);  // 9.88 of 18
    expect(split.internalDays).toBe(5);
    expect(internalTime([resource])).toEqual([{ name: "程伟", days: 5, entries: 6 }]);
    expect(projectSplit(undefined, 18).projects).toEqual([]);
  });
});

describe("timesheet import notice", () => {
  it("says how many statuses changed, which reappeared and which the export no longer lists", () => {
    const text = importSummary({ imported: 2, unchanged: 5, parsed: 9, status_changes: { approved: 3, submitted: 1 }, missing: 1, reappeared: 1, date_range: { start: "2026-11-01", end: "2026-11-30" } });
    expect(text).toBe("新增 2 条记录，4 条审批状态有变化（3 条变为已审批、1 条变为审批中），1 条重新出现，恢复计入，1 条审批中的记录在这份导出中不再出现，暂不计入，5 条已存在保持不变；数据范围 2026-11-01 至 2026-11-30");
    expect(importSummary({ imported: 0, unchanged: 0, parsed: 0 })).toBe("新增 0 条记录");
  });
  it("shows each change with the OA wording when the file had it", () => {
    const base = { project_number: "SEY101", employee_name: "张静翔", work_date: "2026-11-03" };
    expect(changeLine({ ...base, kind: "status", from_status: "submitted", to_status: "approved", from_text: "部门经理审批", to_text: "流转完成" })).toBe("2026-11-03 张静翔 · SEY101：部门经理审批 → 流转完成");
    expect(changeLine({ ...base, kind: "status", from_status: "submitted", to_status: "approved" })).toBe("2026-11-03 张静翔 · SEY101：审批中 → 已审批");
    expect(changeLine({ ...base, kind: "missing", from_status: "submitted", to_status: "submitted" })).toBe("2026-11-03 张静翔 · SEY101：审批中，最新导出中不再出现");
    expect(changeLine({ ...base, kind: "reappeared", from_status: "submitted", to_status: "submitted", to_text: "部门经理审批" })).toBe("2026-11-03 张静翔 · SEY101：不再出现 → 部门经理审批");
  });
});
