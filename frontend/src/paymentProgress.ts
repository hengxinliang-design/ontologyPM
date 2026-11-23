import type { ProjectHealthRow } from "./types";

export type PaymentRow = Pick<ProjectHealthRow, "payment_summary" | "payment_term_summary" | "crm_receipt_check" | "crm_receipt_difference">;
export interface PaymentLine { text: string; tone: "muted" | "warning" | "danger" | "done" | "info" }

// The payment column: the CRM figure (official, imported) on top, then where the system's payment nodes stand.
// Every case gets one plain line: no terms yet, terms waiting for a milestone, the next unpaid node (with its
// deadline; a partly received node shows its shortfall, due on its expected date, D71), or everything received;
// plus a reminder when the system's confirmations and CRM differ either way — the ontology's Project.crmReceiptCheck
// (D72), so the page does not compare the two figures itself. CRM is updated later, by hand: a reminder, not a warning.
export function paymentProgress(row: PaymentRow, money: (value: string | null) => string): PaymentLine[] {
  const summary = row.payment_summary;
  const terms = row.payment_term_summary ?? [];
  const unlinked = terms.filter(term => !term.payment_node_id).length;
  const lines: PaymentLine[] = [];
  if (summary.total_nodes === 0) {
    lines.push(terms.length === 0 ? { text: "未约定回款节点", tone: "muted" } : { text: `${unlinked} 个回款约定待关联里程碑`, tone: "warning" });
    return lines;
  }
  const next = summary.next_node;
  if (next) {
    const term = terms.find(item => item.payment_node_id === next.payment_node_id);
    const ratio = term?.payment_ratio ? ` ${Number(term.payment_ratio)}%` : "";
    const partial = next.status === "partially_paid";
    // D71: an overdue shortfall is 关注 (amber), an overdue unpaid node 严重 (red).
    const tone = next.deadline.urgency === "overdue" ? (partial ? "warning" : "danger") : next.deadline.urgency === "due_today" || next.deadline.urgency === "due_soon" ? "warning" : "muted";
    lines.push({ text: `${summary.paid_nodes}/${summary.total_nodes} 个节点已到账`, tone: "muted" });
    lines.push(partial
      ? { text: `缺口：${next.name}${ratio}${next.shortfall_amount != null ? ` ${money(next.shortfall_amount)}` : ""} · ${next.deadline.label}`, tone }
      : { text: `下一笔：${next.name}${ratio} · ${next.deadline.label}`, tone });
  } else {
    lines.push({ text: `✓ 回款节点已全部到账（${summary.paid_nodes}/${summary.total_nodes}）`, tone: "done" });
  }
  if (unlinked > 0) lines.push({ text: `另有 ${unlinked} 个回款约定待关联里程碑`, tone: "warning" });
  // The difference is null when amounts are masked (no FINANCE permission): the reminder stays, without the amount.
  const difference = row.crm_receipt_difference == null ? null : Math.abs(Number(row.crm_receipt_difference)).toFixed(2);
  if (row.crm_receipt_check === "crm_behind") {
    lines.push({ text: difference ? `CRM 尚未更新：系统多确认 ${money(difference)}` : "CRM 尚未更新", tone: "info" });
  } else if (row.crm_receipt_check === "system_behind") {
    lines.push({ text: difference ? `系统未确认：CRM 多回款 ${money(difference)}` : "系统未确认到账（CRM 已更新）", tone: "info" });
  }
  return lines;
}
