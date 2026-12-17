import { describe, expect, it } from "vitest";
import type { ResourceHealthResponse } from "../department/types";
import type { ResourceOperationRow, ResourceOperationsResponse } from "../types";
import { byUtilization, capacity, capacityConclusion, conclusionParts, healthItems, projectConcentration } from "./overview";

const row = (name: string, util: string, daysValue: string, allocation: ResourceOperationRow["allocation_status"], projects: Array<[string, string, boolean?]>, available = "0.00") => ({
  employee_id: null, employee_name: name, utilization_percent: util, reported_person_days: daysValue, overtime_person_days: "0.00",
  allocation_status: allocation, available_person_days: available,
  assignments: projects.map(([code, value, internal]) => ({ project_number: code, reported_person_days: value, is_internal_nonproject: internal ?? false })),
}) as unknown as ResourceOperationRow;

// A slice of October 2026 (preview data): 18 working days.
const rows = [
  row("查宏斌", "116.7", "21.00", "本月负荷过高", [["HJA112", "21.00"]]),
  row("王梦珂", "111.1", "20.00", "本月负荷过高", [["ANK130", "18.00"], ["APH439", "2.00"]]),
  row("刘浪", "100.0", "18.00", "负荷较高", [["SEY101", "14.00"], ["CFT113", "4.00"]]),
  row("张振", "99.3", "17.88", "负荷较高", [["XHC101", "7.56"], ["HJA107", "5.38"]]),
  row("程伟", "63.9", "11.50", "可适度支持", [["TSG999", "5.00", true], ["APH459", "9.88"]], "5.00"),
];
const data = { data: rows, summary: { available_person_days: "5.00" }, meta: { working_days: 18, next_cursor: null } } as unknown as ResourceOperationsResponse;

const health = { month: "2026-10", summary: {}, data: [
  { employee_id: null, employee_name: "王梦珂", statuses: ["overloaded"], utilization_percent: 111.1, consecutive_overload_months: 2, concurrent_project_count: 2, overtime_share_percent: 0 },
  { employee_id: null, employee_name: "查宏斌", statuses: ["overloaded"], utilization_percent: 116.7, consecutive_overload_months: 3, concurrent_project_count: 1, overtime_share_percent: 0 },
  { employee_id: null, employee_name: "张振", statuses: ["fragmented"], utilization_percent: 99.3, consecutive_overload_months: 0, concurrent_project_count: 10, overtime_share_percent: 0 },
  { employee_id: null, employee_name: "张坤", statuses: ["fragmented"], utilization_percent: 100, consecutive_overload_months: 0, concurrent_project_count: 6, overtime_share_percent: 0 },
  { employee_id: null, employee_name: "樊淋", statuses: ["fragmented"], utilization_percent: 105.6, consecutive_overload_months: 0, concurrent_project_count: 6, overtime_share_percent: 0 },
  { employee_id: null, employee_name: "于爱华", statuses: ["first_month"], utilization_percent: 102.8, consecutive_overload_months: 0, concurrent_project_count: 1, overtime_share_percent: 0 },
] } as unknown as ResourceHealthResponse;

describe("resource overview", () => {
  it("adds up the month's effort against the working days and counts each allocation", () => {
    const cap = capacity(data, true);
    expect(cap.capacity).toBe(90);
    expect(cap.utilization).toBeCloseTo(98.2, 1);
    expect(cap.counts).toEqual([{ status: "本月负荷过高", count: 2 }, { status: "负荷较高", count: 2 }, { status: "可适度支持", count: 1 }]);
    expect(cap.busy).toBe(4);
    expect(capacityConclusion(cap)).toBe("5 人里 4 人负荷较高或过高，全部门只有 5.0 人天可调剂（程伟）。新项目或插单需要先释放人，或从外部支援。");
  });

  it("splits the conclusion into the finding and the advice, without names when the page lists the people (v1.74.0)", () => {
    expect(conclusionParts(capacity(data, true), false)).toEqual({
      finding: "5 人里 4 人负荷较高或过高，全部门只有 5.0 人天可调剂。", advice: "新项目或插单需要先释放人，或从外部支援。" });
    const calm = capacity({ ...data, data: rows.slice(3) } as ResourceOperationsResponse, true);
    expect(conclusionParts(calm, false)).toEqual({ finding: "1 人负荷较高或过高；可调剂 5.0 人天。", advice: "" });
  });

  it("says who is in each health status and why", () => {
    const items = healthItems(health, rows);
    expect(items.map(item => item.status)).toEqual(["overloaded", "fragmented", "first_month"]);
    expect(items[0].lines).toEqual(["查宏斌 116.7% · 连续 3 个月 · HJA112", "王梦珂 111.1% · 连续 2 个月 · ANK130、APH439"]);
    expect(items[1].lines).toEqual(["张振 10 个；张坤、樊淋各 6 个"]);
    expect(items[2].title).toBe("本月首次出现 1 人");
  });

  it("sums person-days per project without the internal code, and sorts people busiest first", () => {
    const { list, share } = projectConcentration(rows, 2);
    expect(list.map(item => [item.code, item.days, item.people])).toEqual([["HJA112", 21, 1], ["ANK130", 18, 1]]);
    expect(share).toBeCloseTo(39 / 81.82 * 100, 1);
    expect(byUtilization(rows).map(item => item.employee_name)).toEqual(["查宏斌", "王梦珂", "刘浪", "张振", "程伟"]);
  });
});
