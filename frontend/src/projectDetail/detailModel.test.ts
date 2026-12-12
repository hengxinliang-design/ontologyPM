import { describe, expect, it } from "vitest";
import type { ProjectDetail, TodoEvent } from "../types";
import { attentionItems, effortMonths, pendingWording, planRows, planTotals, timeProgress } from "./detailModel";

const deadline = (urgency: string, days: number, label: string) => ({ urgency, days_remaining: days, label });

function event(type: "milestone" | "payment", id: string, name: string, urgency: string, days: number, label: string, extra: Partial<TodoEvent> = {}): TodoEvent {
  return { event_type: type, event_id: id, name, due_date: "2026-10-01", amount: type === "payment" ? "376225.80" : null, deliverable: null,
    completed: false, completed_at: null, confirmed_by: null, completion_state: null, completion_label: null, delay_days: 0,
    ...deadline(urgency, days, label), ...extra } as TodoEvent;
}

function milestone(id: string, seq: number, name: string, status: string, node: string, term: string, end: string, urgency = "overdue") {
  return { milestone_id: id, sequence_no: seq, name, planned_date: end, planned_start: end, planned_end: end, completed_date: status === "completed" ? "2026-11-23" : null,
    status, owner: null, deliverable: null, is_payment_node: 1, payment_node_id: node, payment_term_id: term, payment_date: null, payment_amount: null,
    payment_status: null, confirmed_by: null, confirmed_at: null, deadline: deadline(urgency, 0, "") };
}

// SEY101 on 2026-11-28: two nodes done, 上线 and 月结 overdue (milestone + payment each), 维护 upcoming; the 上线 invoice is overdue.
function sey101(): ProjectDetail {
  return {
    project_number: "SEY101", finance_overdue_amount: "376225.80", finance_bad_debt_amount: "0.00", finance_report_date: "2026-11-27",
    milestones: [
      milestone("m1", 1, "项目启动", "completed", "p1", "t1", "2025-11-30", "completed"),
      milestone("m2", 2, "蓝图确认", "completed", "p2", "t2", "2026-02-28", "completed"),
      milestone("m3", 3, "上线", "planned", "p3", "t3", "2026-10-01"),
      milestone("m4", 4, "月结", "planned", "p4", "t4", "2026-10-31"),
      milestone("m5", 5, "维护", "planned", "p5", "t5", "2027-10-31", "upcoming"),
    ],
    payment_nodes: [
      { payment_node_id: "p1", name: "项目启动", planned_date: "2025-11-30", planned_amount: "376225.80", actual_amount: "376225.80", status: "paid" },
      { payment_node_id: "p2", name: "蓝图确认", planned_date: "2026-02-28", planned_amount: "250817.20", actual_amount: "250817.00", status: "paid" },
      { payment_node_id: "p3", name: "上线", planned_date: "2026-10-01", planned_amount: "376225.80", actual_amount: "0.00", status: "planned",
        finance_invoice: { invoice_date: "2026-10-08", aging_bucket: "1_30", aging_label: "逾期 1–30 天", outstanding_amount: "376225.80", report_date: "2026-11-27" } },
      { payment_node_id: "p4", name: "月结", planned_date: "2026-10-31", planned_amount: "125408.60", actual_amount: "0.00", status: "planned" },
      { payment_node_id: "p5", name: "维护", planned_date: "2027-10-31", planned_amount: "125408.60", actual_amount: "0.00", status: "planned" },
    ],
    payment_terms: ["t1", "t2", "t3", "t4", "t5"].map((id, index) => ({ payment_term_id: id, name: id, payment_ratio: ["30", "20", "30", "10", "10"][index],
      planned_amount: "1", linked_milestone_id: `m${index + 1}`, payment_node_id: `p${index + 1}` })),
    todo_events: [
      event("milestone", "m3", "上线", "overdue", -58, "已延期 58 天"),
      event("payment", "p3", "上线", "overdue", -58, "已延期 58 天"),
      event("milestone", "m4", "月结", "overdue", -28, "已延期 28 天"),
      event("payment", "p4", "月结", "overdue", -28, "已延期 28 天", { amount: "125408.60" }),
      event("milestone", "m5", "维护", "upcoming", 337, "还有 337 天"),
      event("payment", "p5", "维护", "upcoming", 337, "还有 337 天", { amount: "125408.60" }),
    ],
    monthly_time_entries: [
      { month: "2026-07", reported_person_days: "126.50", confirmation_gap_person_days: "3.00" },
      { month: "2026-06", reported_person_days: "130.00", confirmation_gap_person_days: "0.00" },
      { month: "2026-05", reported_person_days: "300.00", confirmation_gap_person_days: "0.00" },
    ],
    planned_person_days: "500.00",
  } as unknown as ProjectDetail;
}

const alerts = [
  { code: "BUDGET_OVERRUN", severity: "critical" as const, title: "工时已超出初始预算", detail: "" },
  { code: "TIME_CONFIRMATION_GAP", severity: "warning" as const, title: "存在客户未确认工时", detail: "" },
  { code: "MILESTONE_DUE", severity: "critical" as const, title: "上线 · 已延期 58 天", detail: "里程碑尚未确认完成" },
  { code: "PAYMENT_DUE", severity: "critical" as const, title: "上线 · 已延期 58 天", detail: "回款尚未确认到账" },
  { code: "MILESTONE_DUE", severity: "critical" as const, title: "月结 · 已延期 28 天", detail: "里程碑尚未确认完成" },
  { code: "PAYMENT_DUE", severity: "critical" as const, title: "月结 · 已延期 28 天", detail: "回款尚未确认到账" },
  { code: "FINANCE_RECEIVABLE_OVERDUE", severity: "warning" as const, title: "财务应收 · 逾期 1–30 天", detail: "已开票未回款 376,225.80 元；财务备注：已催" },
];

describe("project detail drawer model", () => {
  it("turns seven alerts into four things to do: one per node, with the matched invoice inside its node", () => {
    const items = attentionItems(sey101(), alerts);
    expect(items).toHaveLength(4);
    const [first, second, third, fourth] = items;
    expect(first.kind === "node" && first.group.name).toBe("上线");
    if (first.kind !== "node") throw new Error("node expected");
    expect(first.group.alerts.map(alert => alert.code)).toEqual(["MILESTONE_DUE", "PAYMENT_DUE"]);
    expect(first.group.financeAlert?.code).toBe("FINANCE_RECEIVABLE_OVERDUE");
    expect(first.group.term?.payment_ratio).toBe("30");
    expect(second.kind === "node" && second.group.name).toBe("月结");
    expect(third.kind === "alert" && third.alert.code).toBe("BUDGET_OVERRUN");
    expect(fourth.kind === "alert" && fourth.alert.code).toBe("TIME_CONFIRMATION_GAP");
  });

  it("puts finance's unconfirmed receipt inside the node it belongs to (D103)", () => {
    const unconfirmed = { code: "FINANCE_RECEIPT_UNCONFIRMED", severity: "warning" as const, payment_node_id: "p3",
      title: "上线 · 财务周报显示已到账，系统未确认", detail: "2026-12-04 的财务周报显示这张发票已收 188,112.90 元" };
    const items = attentionItems(sey101(), [...alerts, unconfirmed]);
    expect(items).toHaveLength(4);
    const first = items[0];
    if (first.kind !== "node") throw new Error("node expected");
    expect(first.group.alerts.map(alert => alert.code)).toEqual(["MILESTONE_DUE", "PAYMENT_DUE", "FINANCE_RECEIPT_UNCONFIRMED"]);
    const elsewhere = { ...unconfirmed, payment_node_id: "p5" };
    expect(attentionItems(sey101(), [...alerts, elsewhere]).some(item => item.kind === "alert" && item.alert.code === "FINANCE_RECEIPT_UNCONFIRMED"))
      .toBe(true);
  });

  it("keeps the finance alert apart when bad debt exists or an overdue invoice is not on a listed node", () => {
    const withBadDebt = { ...sey101(), finance_bad_debt_amount: "100.00" } as ProjectDetail;
    expect(attentionItems(withBadDebt, alerts).some(item => item.kind === "alert" && item.alert.code === "FINANCE_RECEIVABLE_OVERDUE")).toBe(true);
    const moreOverdue = { ...sey101(), finance_overdue_amount: "500000.00" } as ProjectDetail;
    expect(attentionItems(moreOverdue, alerts)).toHaveLength(5);
  });

  it("lists each milestone once with its term and node, folding the finished ones", () => {
    const { open, done, unlinkedTerms } = planRows(sey101());
    expect(done.map(row => row.name)).toEqual(["项目启动", "蓝图确认"]);
    expect(open.map(row => [row.name, row.urgency, row.label])).toEqual([["上线", "overdue", "已延期 58 天"], ["月结", "overdue", "已延期 28 天"], ["维护", "upcoming", "还有 337 天"]]);
    expect(open[0].payment?.finance_invoice?.invoice_date).toBe("2026-10-08");
    expect(unlinkedTerms).toEqual([]);
  });

  it("totals received from the nodes and splits the rest by overdue", () => {
    const totals = planTotals(sey101());
    expect(totals.ratioSum).toBe(100);
    expect(totals.received).toBeCloseTo(627042.80, 2);
    expect(totals.overdue).toBeCloseTo(501634.40, 2);
    expect(totals.upcoming).toBeCloseTo(125408.60, 2);
  });

  it("finds the month the budget ran out and the share of the plan that has passed", () => {
    const { months, budgetSpentIn } = effortMonths(sey101());
    expect(months.map(month => month.month)).toEqual(["2026-05", "2026-06", "2026-07"]);
    expect(budgetSpentIn).toBe("2026-07");
    expect(timeProgress("2025-11-01", "2026-12-31", "2026-11-28")).toBeCloseTo(92.2, 1);
    expect(timeProgress(null, "2026-12-31")).toBeNull();
  });

  it("counts only the hours against the stage's budget when finding the month it ran out (D94)", () => {
    const month = (m: string, reported: string, budget: string) => ({ month: m, reported_person_days: reported, budget_person_days: budget });
    const base = { planned_person_days: "10.00", monthly_time_entries: [month("2026-02", "8.00", "0.00"), month("2026-03", "6.00", "6.00"), month("2026-04", "4.00", "4.00")] };
    // A contract signed on 2026-03-01: February's 8 days were before it. 6 + 4 = 10 is not above the budget.
    expect(effortMonths({ ...base, budget_stage: "contract" } as unknown as ProjectDetail).budgetSpentIn).toBeNull();
    // An opportunity is spent at exactly 100% (D92).
    expect(effortMonths({ ...base, budget_stage: "opportunity" } as unknown as ProjectDetail).budgetSpentIn).toBe("2026-04");
    // While the contract baseline is still the opportunity's there is no budget to run out.
    expect(effortMonths({ ...base, budget_stage: "contract", contract_baseline_pending: true, planned_person_days: "1.00" } as unknown as ProjectDetail).budgetSpentIn).toBeNull();
  });
});

describe("pendingWording", () => {
  it("names the OA status the pending entries are in, and says when it was not recorded", () => {
    expect(pendingWording([])).toBeNull();
    expect(pendingWording([{ status: "部门经理审批", entry_count: 3, first_date: "2026-11-03", last_date: "2026-11-05" }])?.text).toBe("部门经理审批 · 3 条");
    const mixed = pendingWording([
      { status: "部门经理审批", entry_count: 2, first_date: "2026-11-03", last_date: "2026-11-03" },
      { status: null, entry_count: 1, first_date: "2026-11-10", last_date: "2026-11-10" },
    ]);
    expect(mixed?.text).toBe("部门经理审批 2 条、流程状态未记录 1 条");
    expect(mixed?.title).toContain("部门经理审批：2 条，2026-11-03");
    expect(mixed?.title).toContain("下次导入工时 Excel 后补上");
  });
});
