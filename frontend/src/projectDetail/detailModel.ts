// Project detail drawer (v1.50 redesign): how the drawer arranges what the ontology derives. Nothing here decides a
// business fact; it only groups the alerts, to-dos, milestones, payment terms and nodes the server already returned.
import type { PendingStatus, ProjectDetail, TodoEvent } from "../types";

export type Alert = ProjectDetail["anomaly_alerts"][number];
export type Milestone = ProjectDetail["milestones"][number];
export type PaymentNode = ProjectDetail["payment_nodes"][number];
export type PaymentTerm = ProjectDetail["payment_terms"][number];

/** The urgencies that raise a MILESTONE_DUE / PAYMENT_DUE alert on the server (derivations/project.py). */
const ATTENTION = new Set(["overdue", "due_today", "due_soon"]);
const NODE_ALERTS = new Set(["MILESTONE_DUE", "PAYMENT_DUE", "PAYMENT_SHORTFALL"]);
const OVERDUE_BUCKETS = new Set(["1_30", "31_60", "61_90", "91_plus"]);

/** One milestone and its payment node, with every alert that is about them. */
export interface NodeGroup {
  key: string;
  name: string;
  severity: "critical" | "warning";
  label: string;
  dueDate: string;
  daysRemaining: number;
  milestone: Milestone | null;
  milestoneEvent: TodoEvent | null;
  payment: PaymentNode | null;
  paymentEvent: TodoEvent | null;
  term: PaymentTerm | null;
  alerts: Alert[];
  /** The project's finance-overdue alert, when the overdue invoices are all this node's. */
  financeAlert: Alert | null;
}

export type AttentionItem = { kind: "node"; group: NodeGroup } | { kind: "alert"; alert: Alert };

function nodeKey(project: ProjectDetail, event: TodoEvent): { key: string; milestone: Milestone | null; payment: PaymentNode | null } {
  if (event.event_type === "milestone") {
    const milestone = project.milestones.find(item => item.milestone_id === event.event_id) ?? null;
    const payment = milestone?.payment_node_id ? project.payment_nodes.find(item => item.payment_node_id === milestone.payment_node_id) ?? null : null;
    return { key: `m:${event.event_id}`, milestone, payment };
  }
  const payment = project.payment_nodes.find(item => item.payment_node_id === event.event_id) ?? null;
  const milestone = project.milestones.find(item => item.payment_node_id === event.event_id) ?? null;
  return { key: milestone ? `m:${milestone.milestone_id}` : `p:${event.event_id}`, milestone, payment };
}

function termFor(project: ProjectDetail, milestone: Milestone | null, payment: PaymentNode | null): PaymentTerm | null {
  return project.payment_terms.find(term => (milestone?.payment_term_id && term.payment_term_id === milestone.payment_term_id)
    || (payment && term.payment_node_id === payment.payment_node_id)
    || (milestone && term.linked_milestone_id === milestone.milestone_id)) ?? null;
}

function alertTitle(event: TodoEvent): string {
  return event.partial ? `${event.name} · 回款缺口${event.label}` : `${event.name} · ${event.label}`;
}

/**
 * The drawer's 「需要处理」 list: a milestone and its payment become one item instead of two alerts, and finance's
 * overdue alert joins the node whose invoice it is. Every other alert stays as it is. Critical items come first.
 */
export function attentionItems(project: ProjectDetail, alerts: Alert[]): AttentionItem[] {
  const groups = new Map<string, NodeGroup>();
  for (const event of project.todo_events) {
    if (event.completed || !ATTENTION.has(event.urgency)) continue;
    const { key, milestone, payment } = nodeKey(project, event);
    const group = groups.get(key) ?? {
      key, name: milestone?.name ?? event.name, severity: "warning", label: event.label, dueDate: event.due_date,
      daysRemaining: event.days_remaining, milestone, milestoneEvent: null, payment, paymentEvent: null,
      term: termFor(project, milestone, payment), alerts: [], financeAlert: null,
    } satisfies NodeGroup;
    if (event.event_type === "milestone") group.milestoneEvent = event;
    else group.paymentEvent = event;
    if (event.urgency === "overdue") group.severity = "critical";
    if (event.days_remaining < group.daysRemaining) { group.daysRemaining = event.days_remaining; group.label = event.label; group.dueDate = event.due_date; }
    groups.set(key, group);
  }

  const others: Alert[] = [];
  for (const alert of alerts) {
    if (!NODE_ALERTS.has(alert.code)) { others.push(alert); continue; }
    const wanted = alert.code === "MILESTONE_DUE" ? "milestone" : "payment";
    const group = [...groups.values()].find(item => {
      const event = wanted === "milestone" ? item.milestoneEvent : item.paymentEvent;
      return event != null && alertTitle(event) === alert.title;
    });
    if (group) group.alerts.push(alert);
    else others.push(alert);
  }

  // D103: finance shows money on a node that is not confirmed — the item belongs to that node.
  for (const alert of others.filter(item => item.code === "FINANCE_RECEIPT_UNCONFIRMED" || item.code === "CRM_RECEIPT_OVER_CONFIRMED")) {
    const group = [...groups.values()].find(item => item.payment?.payment_node_id === alert.payment_node_id);
    if (group) { group.alerts.push(alert); others.splice(others.indexOf(alert), 1); }
  }

  // D77 matched invoices: when every overdue invoice belongs to a node listed here (and nothing is bad debt),
  // the finance alert is told inside that node rather than as an eighth item.
  const finance = others.find(alert => alert.code === "FINANCE_RECEIVABLE_OVERDUE");
  if (finance && Number(project.finance_bad_debt_amount ?? 0) === 0) {
    const withInvoice = [...groups.values()].filter(group => group.payment?.finance_invoice && OVERDUE_BUCKETS.has(group.payment.finance_invoice.aging_bucket));
    const covered = withInvoice.reduce((sum, group) => sum + Number(group.payment?.finance_invoice?.outstanding_amount ?? 0), 0);
    const overdue = Number(project.finance_overdue_amount ?? 0);
    if (withInvoice.length && overdue > 0 && covered + 0.005 >= overdue) {
      withInvoice[0].financeAlert = finance;
      others.splice(others.indexOf(finance), 1);
    }
  }

  const items: AttentionItem[] = [
    ...[...groups.values()].map(group => ({ kind: "node" as const, group })),
    ...others.map(alert => ({ kind: "alert" as const, alert })),
  ];
  const rank = (item: AttentionItem) => (item.kind === "node" ? item.group.severity : item.alert.severity) === "critical" ? 0 : 1;
  return items
    .map((item, index) => ({ item, index }))
    .sort((left, right) => rank(left.item) - rank(right.item)
      || (left.item.kind === "node" && right.item.kind === "node" ? left.item.group.daysRemaining - right.item.group.daysRemaining : 0)
      || left.index - right.index)
    .map(entry => entry.item);
}

/** One line of 「计划与回款」: a milestone with its payment term, node and finance invoice, or a node with no milestone. */
export interface PlanRow {
  key: string;
  sequence: number | null;
  name: string;
  start: string | null;
  end: string | null;
  milestone: Milestone | null;
  payment: PaymentNode | null;
  term: PaymentTerm | null;
  milestoneEvent: TodoEvent | null;
  paymentEvent: TodoEvent | null;
  done: boolean;
  label: string;
  urgency: string;
}

export function planRows(project: ProjectDetail): { open: PlanRow[]; done: PlanRow[]; unlinkedTerms: PaymentTerm[] } {
  const events = new Map(project.todo_events.map(event => [`${event.event_type}:${event.event_id}`, event]));
  const rows: PlanRow[] = [];
  const milestones = [...project.milestones].sort((left, right) => (left.sequence_no ?? 1e9) - (right.sequence_no ?? 1e9) || left.planned_end.localeCompare(right.planned_end));
  for (const milestone of milestones) {
    const payment = milestone.payment_node_id ? project.payment_nodes.find(item => item.payment_node_id === milestone.payment_node_id) ?? null : null;
    const milestoneEvent = events.get(`milestone:${milestone.milestone_id}`) ?? null;
    const paymentEvent = payment ? events.get(`payment:${payment.payment_node_id}`) ?? null : null;
    rows.push(planRow(`m:${milestone.milestone_id}`, milestone.sequence_no, milestone.name, milestone.planned_start, milestone.planned_end,
      milestone, payment, termFor(project, milestone, payment), milestoneEvent, paymentEvent));
  }
  const linkedNodes = new Set(project.milestones.map(item => item.payment_node_id).filter(Boolean));
  for (const payment of project.payment_nodes) {
    if (linkedNodes.has(payment.payment_node_id)) continue;
    rows.push(planRow(`p:${payment.payment_node_id}`, null, payment.name, null, payment.planned_date, null, payment,
      termFor(project, null, payment), null, events.get(`payment:${payment.payment_node_id}`) ?? null));
  }
  const unlinkedTerms = project.payment_terms.filter(term => !term.linked_milestone_id && !term.payment_node_id);
  return { open: rows.filter(row => !row.done), done: rows.filter(row => row.done), unlinkedTerms };
}

function planRow(key: string, sequence: number | null, name: string, start: string | null, end: string | null, milestone: Milestone | null,
  payment: PaymentNode | null, term: PaymentTerm | null, milestoneEvent: TodoEvent | null, paymentEvent: TodoEvent | null): PlanRow {
  const milestoneDone = !milestone || milestone.status === "completed";
  const paymentDone = !payment || payment.status === "paid";
  const pending = [milestoneEvent, paymentEvent].filter((event): event is TodoEvent => event != null && !event.completed)
    .sort((left, right) => left.days_remaining - right.days_remaining);
  const lead = pending[0];
  return {
    key, sequence, name, start, end, milestone, payment, term, milestoneEvent, paymentEvent,
    done: milestoneDone && paymentDone,
    label: lead?.label ?? milestone?.deadline.label ?? (paymentDone ? "已到账" : ""),
    urgency: lead?.urgency ?? (milestoneDone && paymentDone ? "completed" : milestone?.deadline.urgency ?? "upcoming"),
  };
}

// 待关联的回款约定（user 2026-12-10）：排进节点序列、在那里直接关联。关联关系存在里程碑上（payment_term_id），
// 所以「关联已有里程碑」就是编辑那个里程碑，「添加里程碑并关联」就是新建一个带 payment_term_id 的里程碑。

/** Milestones a payment term can be linked to: not completed, with no payment term and no (legacy) payment node. */
export function linkCandidates(project: ProjectDetail): Milestone[] {
  return project.milestones
    .filter(item => item.status !== "completed" && !item.payment_term_id && !item.payment_node_id)
    .sort((left, right) => left.planned_end.localeCompare(right.planned_end));
}

function shiftDate(date: string, days: number): string {
  const [year, month, day] = date.split("-").map(Number);
  const value = new Date(Date.UTC(year, month - 1, day + days));
  return value.toISOString().slice(0, 10);
}

/** Suggested dates for a milestone added for an unlinked term: the day after the last milestone ends, for 30 days.
 * Only a suggestion the person can change; without any milestone, the form starts empty. */
export function nextMilestoneDates(project: ProjectDetail, today = new Date().toLocaleDateString("sv-SE")): { start: string; end: string } {
  const ends = project.milestones.map(item => item.planned_end).filter(Boolean).sort();
  if (!ends.length) return { start: "", end: "" };
  const after = shiftDate(ends[ends.length - 1], 1);
  const start = after < today ? today : after;
  return { start, end: shiftDate(start, 30) };
}

/** Sequence numbers for the unlinked terms, continuing after the last milestone. */
export function unlinkedSequenceStart(project: ProjectDetail): number {
  const numbers = project.milestones.map(item => item.sequence_no).filter((value): value is number => value != null);
  return (numbers.length ? Math.max(...numbers) : project.milestones.length) + 1;
}

/** 回款约定合计: received from the nodes, outstanding split by whether its to-do is overdue. */
export function planTotals(project: ProjectDetail) {
  const ratios = project.payment_terms.map(term => term.payment_ratio).filter((value): value is string => value != null && value !== "");
  const received = project.payment_nodes.reduce((sum, node) => sum + Number(node.actual_amount || 0), 0);
  let overdue = 0;
  let upcoming = 0;
  for (const event of project.todo_events) {
    if (event.completed || event.event_type !== "payment") continue;
    if (event.urgency === "overdue") overdue += Number(event.amount || 0);
    else upcoming += Number(event.amount || 0);
  }
  const untracked = project.payment_terms.filter(term => !term.linked_milestone_id && !term.payment_node_id)
    .reduce((sum, term) => sum + Number(term.planned_amount || 0), 0);
  return {
    untracked,
    termCount: project.payment_terms.length,
    ratioSum: ratios.length ? ratios.reduce((sum, value) => sum + Number(value), 0) : null,
    received, overdue, upcoming,
  };
}

/** Months oldest first, with the month in which the cumulative effort passed the budget. */
export function effortMonths(project: ProjectDetail) {
  const months = [...project.monthly_time_entries].sort((left, right) => left.month.localeCompare(right.month));
  // D94: only the hours that count against the stage's budget (a contract's from its signing date), and none while the
  // contract baseline is still the opportunity's; an opportunity is spent at 100%, a contract above it (D92).
  const budget = project.contract_baseline_pending ? 0 : Number(project.planned_person_days ?? 0);
  const spent = (used: number) => project.budget_stage === "opportunity" ? used >= budget : used > budget;
  let cumulative = 0;
  let budgetSpentIn: string | null = null;
  for (const month of months) {
    cumulative += Number(month.budget_person_days ?? month.reported_person_days ?? 0);
    if (budget > 0 && budgetSpentIn == null && spent(cumulative)) budgetSpentIn = month.month;
  }
  return { months, budgetSpentIn };
}

/** Share of the planned period that has passed, or null without both dates. */
export function timeProgress(start: string | null | undefined, end: string | null | undefined, today = new Date().toLocaleDateString("sv-SE")): number | null {
  if (!start || !end) return null;
  const from = Date.parse(start);
  const to = Date.parse(end);
  const now = Date.parse(today);
  if (!(to > from)) return null;
  return Math.max(0, Math.min(100, ((now - from) / (to - from)) * 100));
}

/** D88: 「审批中 · 3 条」 or 「流转中 2 条、退回修改 1 条」 — the 流程状态 wording behind a person's 审批中 days; the
 * tooltip adds the dates. Entries imported before the wording was kept say so. */
export function pendingWording(statuses: PendingStatus[] | undefined): { text: string; title: string } | null {
  if (!statuses?.length) return null;
  const name = (status: string | null) => status ?? "流程状态未记录";
  const text = statuses.length === 1 ? `${name(statuses[0].status)} · ${statuses[0].entry_count} 条`
    : statuses.map(item => `${name(item.status)} ${item.entry_count} 条`).join("、");
  const title = statuses.map(item => `${name(item.status)}：${item.entry_count} 条，${item.first_date === item.last_date ? item.first_date : `${item.first_date} 至 ${item.last_date}`}`).join("\n")
    + (statuses.some(item => item.status == null) ? "\n未记录的是 2026-12-08 前导入的工时，下次导入工时 Excel 后补上" : "");
  return { text, title };
}
