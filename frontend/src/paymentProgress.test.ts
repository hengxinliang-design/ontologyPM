import { describe, expect, it } from "vitest";
import { paymentProgress, type PaymentRow } from "./paymentProgress";

const money = (value: string | null) => (value == null ? "—" : `¥${Number(value).toLocaleString("en-US")}`);
const deadline = (urgency: "overdue" | "due_today" | "due_soon" | "upcoming", label: string) => ({ days_remaining: 0, urgency, label });
type Term = PaymentRow["payment_term_summary"][number];
const term = (name: string, ratio: string | null, node: string | null, status: string | null = null): Term =>
  ({ name, payment_ratio: ratio, planned_amount: "0", linked_milestone_id: node ? `ms_${node}` : null, payment_node_id: node, node_status: status, planned_date: null });

// CRM shows ¥51,675 received; the ontology's crmReceiptCheck compares what the system confirmed with it (D72).
const CRM_RECEIVED = 51675;
function row(overrides: Partial<PaymentRow> & { nodes?: [number, number]; actual?: string; next?: PaymentRow["payment_summary"]["next_node"] } = {}): PaymentRow {
  const [paid, total] = overrides.nodes ?? [0, 0];
  const actual = overrides.actual ?? "0";
  const difference = Number(actual) - CRM_RECEIVED;
  return {
    crm_receipt_check: total === 0 ? null : difference === 0 ? "matched" : difference > 0 ? "crm_behind" : "system_behind",
    crm_receipt_difference: total === 0 ? null : difference.toFixed(2),
    payment_term_summary: overrides.payment_term_summary ?? [],
    payment_summary: { total_nodes: total, paid_nodes: paid, planned_amount: "0", actual_amount: actual, next_node: overrides.next ?? null },
    ...("crm_receipt_difference" in overrides ? { crm_receipt_difference: overrides.crm_receipt_difference! } : {}),
  } as PaymentRow;
}

describe("payment column progress line", () => {
  it("all nodes received: says so instead of naming a 'next' term that is already paid (SEY104)", () => {
    const lines = paymentProgress(row({ nodes: [2, 2], actual: "172250.00",
      payment_term_summary: [term("首付款", "30.00", "n1", "paid"), term("尾款", "70.00", "n2", "paid")] }), money);
    expect(lines.map(l => l.text)).toEqual(["✓ 回款节点已全部到账（2/2）", "CRM 尚未更新：系统多确认 ¥120,575"]);
    expect(lines.map(l => l.tone)).toEqual(["done", "info"]);
    expect(lines.some(l => l.text.includes("下一"))).toBe(false);
  });

  it("some received: the next unpaid node with its ratio and deadline; overdue is red", () => {
    const lines = paymentProgress(row({ nodes: [1, 2], actual: "51675.00",
      payment_term_summary: [term("尾款", "70.00", "n2"), term("首付款", "30.00", "n1", "paid")],
      next: { payment_node_id: "n2", name: "尾款", planned_date: "2026-10-31", planned_amount: "120575.00", status: "planned", deadline: deadline("overdue", "已延期 5 天") } }), money);
    expect(lines).toEqual([{ text: "1/2 个节点已到账", tone: "muted" }, { text: "下一笔：尾款 70% · 已延期 5 天", tone: "danger" }]);
  });

  it("due soon is amber, far away is muted", () => {
    const base = { nodes: [0, 1] as [number, number], payment_term_summary: [term("首付款", null, "n1")] };
    const soon = paymentProgress(row({ ...base, next: { payment_node_id: "n1", name: "首付款", planned_date: "x", planned_amount: "1", status: "planned", deadline: deadline("due_soon", "还有 3 天") } }), money);
    const later = paymentProgress(row({ ...base, next: { payment_node_id: "n1", name: "首付款", planned_date: "x", planned_amount: "1", status: "planned", deadline: deadline("upcoming", "还有 40 天") } }), money);
    expect(soon[1]).toEqual({ text: "下一笔：首付款 · 还有 3 天", tone: "warning" });
    expect(later[1].tone).toBe("muted");
  });

  it("no terms at all, or terms not yet linked to a milestone", () => {
    expect(paymentProgress(row(), money)).toEqual([{ text: "未约定回款节点", tone: "muted" }]);
    expect(paymentProgress(row({ payment_term_summary: [term("首付款", "30", null), term("尾款", "70", null)] }), money))
      .toEqual([{ text: "2 个回款约定待关联里程碑", tone: "warning" }]);
  });

  it("all linked nodes received but another term still unlinked: both are said", () => {
    const lines = paymentProgress(row({ nodes: [1, 1], actual: "51675.00",
      payment_term_summary: [term("尾款", "70", null), term("首付款", "30", "n1", "paid")] }), money);
    expect(lines.map(l => l.text)).toEqual(["✓ 回款节点已全部到账（1/1）", "另有 1 个回款约定待关联里程碑"]);
  });

  it("no reminder when the system and CRM agree; without amounts the reminder stays, without the figure", () => {
    const paid = { nodes: [2, 2] as [number, number], payment_term_summary: [term("首付款", "30", "n1", "paid"), term("尾款", "70", "n2", "paid")] };
    expect(paymentProgress(row({ ...paid, actual: "51675.00" }), money)).toHaveLength(1);
    expect(paymentProgress(row({ ...paid, actual: "172250.00", crm_receipt_difference: null }), money).at(-1))
      .toEqual({ text: "CRM 尚未更新", tone: "info" });
  });

  // D72 (user 2026-11-23): CRM is the record and is updated later by hand; the other direction is a reminder too.
  it("CRM ahead of the system: the system has not confirmed a receipt", () => {
    const lines = paymentProgress(row({ nodes: [0, 1], actual: "0", payment_term_summary: [term("首付款", null, "n1")],
      next: { payment_node_id: "n1", name: "首付款", planned_date: "x", planned_amount: "1", status: "planned", deadline: deadline("upcoming", "还有 40 天") } }), money);
    expect(lines.at(-1)).toEqual({ text: "系统未确认：CRM 多回款 ¥51,675", tone: "info" });
  });

  // D71 (user 2026-11-23): a partly received node shows its shortfall; overdue is amber (关注), not red.
  it("a partly received node: the shortfall, due on its expected date", () => {
    const lines = paymentProgress(row({ nodes: [0, 1], actual: "51675.00", payment_term_summary: [term("首付款", "30.00", "n1", "partially_paid")],
      next: { payment_node_id: "n1", name: "首付款", planned_date: "x", planned_amount: "74950", status: "partially_paid", shortfall_amount: "23275.00",
        deadline: deadline("overdue", "已延期 3 天") } }), money);
    expect(lines[1]).toEqual({ text: "缺口：首付款 30% ¥23,275 · 已延期 3 天", tone: "warning" });
  });
});
