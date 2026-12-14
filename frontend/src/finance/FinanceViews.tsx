import { FINANCE_AGING_LABELS, type FinanceAgingBucket, type FinanceInvoice, type FinanceReceivableLine } from "../types";
import { useState } from "react";
import { DROPPED_OUTCOME_LABELS, lineNote, projectChange, shortDate, type DepartmentWeekChange, type DroppedInvoice, type DroppedOutcome, type ProjectWeekChange } from "./weekModel";
import { InvoiceNode, type AssignInvoice, type InvoiceNodeOption } from "./InvoiceNode";
import "./finance-week.css";
import "./finance.css";

/*
 * D75–D81 (user 2026-11-28): finance's weekly 《应收账款明细表》. Words are kept apart on purpose (D81):
 * 已开票 = the work is done and invoiced (not revenue, not a receipt); 已回款 / 已收款项 = confirmed receipts;
 * 应收账款 / 待收款项 = 已开票 − 已回款; 未开票 = 合同额 − 已开票; 合同未回款 = 合同额 − 已回款 (includes 未开票).
 */

const yuan = (value: string | number | null | undefined) =>
  value == null ? "—" : new Intl.NumberFormat("zh-CN", { style: "currency", currency: "CNY", minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(value));
export const wanYuan = (value: string | number | null | undefined) =>
  value == null ? "—" : `¥${(Number(value) / 10000).toLocaleString("zh-CN", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} 万`;

export function agingLabel(bucket?: FinanceAgingBucket | null) { return bucket ? FINANCE_AGING_LABELS[bucket] : "—"; }
export function agingTone(bucket?: FinanceAgingBucket | null) {
  return bucket === "91_plus" || bucket === "doubtful" ? "danger" : bucket === "1_30" || bucket === "31_60" || bucket === "61_90" ? "warning" : "muted";
}

/** D81 on the project: 已回款, 应收账款 and 未开票 add up to the 合同额 (not for a 开口合同's framework amount). */
export function ReceivableBreakdown({ project }: { project: { revenue_settlement_basis: string; contract_value: string | null; crm_received_amount: string | null; invoiced_amount?: string | null; receivable_amount: string | null; unbilled_amount: string | null; contract_unpaid_amount: string | null } }) {
  if (project.contract_value == null) return null;
  const workload = project.revenue_settlement_basis === "workload";
  return <p className="receivable-breakdown">
    <span><b>应收账款</b> {yuan(project.receivable_amount)}<small>已开票、客户尚未支付</small></span>
    {!workload && <span><b>未开票</b> {yuan(project.unbilled_amount)}<small>合同额 − 已开票</small></span>}
    {!workload && <span><b>合同未回款</b> {yuan(project.contract_unpaid_amount)}<small>= 应收账款 + 未开票</small></span>}
    {workload && <span className="muted">开口合同按工作量结算，合同额是框架额，不计算未开票</span>}
  </p>;
}

/** D75–D78: what finance's latest report says about this project; D83–D85: against the previous report. */
export function FinanceReceivableSection({ project, saving = false, onReview, onAssign }: { project: {
  project_number: string;
  finance_receivables?: FinanceReceivableLine[]; finance_report_date?: string | null; finance_receivable_amount?: string | null;
  finance_overdue_amount?: string | null; finance_bad_debt_amount?: string | null; finance_aging_bucket?: FinanceAgingBucket | null;
  finance_receivable_check?: string | null; finance_receivable_difference?: string | null; receivable_amount: string | null;
  finance_week_change?: ProjectWeekChange | null;
  finance_invoices?: FinanceInvoice[]; payment_nodes?: InvoiceNodeOption[];
}; saving?: boolean; onReview?: (invoiceId: string, outcome: DroppedOutcome | null, note: string) => Promise<boolean>; onAssign?: AssignInvoice }) {
  const lines = (project.finance_receivables ?? []).filter(line => line.sheet !== "received_not_invoiced");
  const week = project.finance_week_change ?? null;
  // D105: a paid invoice leaves the report after a while; it stays here so its node can still be seen and changed.
  const invoices = new Map((project.finance_invoices ?? []).map(item => [item.line_id, item]));
  const earlier = (project.finance_invoices ?? []).filter(item => !item.listed);
  if (!project.finance_report_date && !week?.dropped.length && !earlier.length) return null;
  const nodeOf = (invoice?: FinanceInvoice) => invoice && (project.payment_nodes ?? []).length > 0
    && <InvoiceNode invoice={invoice} nodes={project.payment_nodes ?? []} saving={saving} onAssign={onAssign} />;
  const difference = project.finance_receivable_difference == null ? null : Math.abs(Number(project.finance_receivable_difference));
  const change = projectChange(week, Boolean(project.finance_report_date), value => yuan(value));
  const before = new Map((week?.lines ?? []).filter(line => line.line_id).map(line => [line.line_id as string, line]));
  return <section className="detail-section finance-section" id="finance-receivables">
    <div className="section-title"><div><h3>财务应收 <span className="source-tag">财务周报 · 截至 {project.finance_report_date ?? week?.report_date}{week?.previous_report_date ? ` · 上期 ${shortDate(week.previous_report_date)}` : ""}</span></h3>
      <small>已开票、客户尚未支付的发票；经营收入仍按 CRM 回款，这里只作对照</small></div></div>
    {project.finance_report_date ? <div className="finance-figures">
      <div><span>待收款项</span><strong>{yuan(project.finance_receivable_amount)}</strong></div>
      <div><span>其中逾期</span><strong className={Number(project.finance_overdue_amount) > 0 ? "warning" : ""}>{yuan(project.finance_overdue_amount)}</strong></div>
      {Number(project.finance_bad_debt_amount) > 0 && <div><span>已计提坏账</span><strong className="danger">{yuan(project.finance_bad_debt_amount)}</strong></div>}
      <div><span>账龄</span><strong className={agingTone(project.finance_aging_bucket)}>{agingLabel(project.finance_aging_bucket)}</strong></div>
    </div> : <p className="detail-note">这个项目不在最新一期周报中。</p>}
    {change && <p className="fw-project-change"><span className={`fw-chip ${change.tone}`}>{change.text}</span>
      {week?.in_previous && <span>上期待收 {yuan(week.previous_amount)}</span>}</p>}
    {project.finance_receivable_check && project.finance_receivable_check !== "matched" && <p className="finance-check" role="note">
      <strong>{project.finance_receivable_check === "finance_higher" ? "财务应收多于 CRM" : "CRM 应收多于财务"}</strong>
      财务待收款项 {yuan(project.finance_receivable_amount)}，CRM 应收账款（开票 − 回款）{yuan(project.receivable_amount)}{difference != null ? `，相差 ${yuan(difference)}` : ""}。
      {project.finance_receivable_check === "finance_higher" ? "可能是 CRM 开票未更新，或 CRM 已记回款而财务未记。" : "可能是 CRM 回款未更新，或财务尚未开票。"}这是提醒，不是警告。
    </p>}
    {(lines.length > 0 || earlier.length > 0) && <ul className="finance-lines">{lines.map(line => {
      const moved = before.get(line.line_id);
      return <li key={line.line_id}>
        <div><strong>开票 {line.invoice_date ?? "日期未填"}</strong><small>开票合计 {yuan(line.invoiced_amount)} · 已收 {yuan(line.received_amount)}{line.project_numbers.length > 1 ? ` · 与 ${line.project_numbers.join("、")} 共用发票` : ""}{line.owner_name ? ` · 责任人 ${line.owner_name}` : ""}</small>
          {line.notes && <small className="finance-note">财务备注：{line.notes}</small>}
          {moved && <small className={`fw-line-before ${moved.change === "paid" ? "paid" : ""}`}>{[moved.change === "new" ? "本期新开票" : `上期待收 ${yuan(moved.previous_outstanding_amount)}`, lineNote(moved)].filter(Boolean).join(" · ")}</small>}
          {nodeOf(invoices.get(line.line_id))}</div>
        <div className="finance-line-right"><b>{yuan(line.outstanding_amount)}</b><span className={`finance-pill ${agingTone(line.aging_bucket)}`}>{line.sheet === "bad_debt" ? "已计提坏账" : agingLabel(line.aging_bucket)}</span></div>
      </li>;
    })}{earlier.map(item => <li key={item.invoice_key}>
      <div><strong>开票 {item.invoice_date ?? "日期未填"}</strong><small>开票合计 {yuan(item.invoiced_amount)} · 已收 {yuan(item.received_amount)} · 最后列出于 {item.report_date} 周报</small>
        {nodeOf(item)}</div>
      <div className="finance-line-right"><b>{yuan(item.outstanding_amount)}</b><span className="finance-pill muted">已结清</span></div>
    </li>)}</ul>}
    {week && week.dropped.length > 0 && <div className="fw-dropped" id="finance-dropped">
      {week.dropped.map(item => <DroppedItem key={item.dropped_id} item={item} invoiceId={`${item.dropped_id}:${project.project_number}`} saving={saving} onReview={onReview} />)}
    </div>}
  </section>;
}

/** D84, D85: an invoice that left the report still owing, with the check finance gave (or a form to record it). */
function DroppedItem({ item, invoiceId, saving, onReview }: { item: DroppedInvoice; invoiceId: string; saving: boolean;
  onReview?: (invoiceId: string, outcome: DroppedOutcome | null, note: string) => Promise<boolean> }) {
  const [outcome, setOutcome] = useState<DroppedOutcome>("paid");
  const [note, setNote] = useState("");
  const done = item.status !== "open";
  return <article className={`fw-dropped-item ${done ? "done" : ""}`}>
    <b>开票 {item.invoice_date ?? "日期未填"} 的发票在 {item.missing_from_report_date} 的周报中不再列出，上期待收 {yuan(item.outstanding_amount)}</b>
    <p>开票合计 {yuan(item.invoiced_amount)} · 上期{agingLabel(item.aging_bucket)}{item.owner_name ? ` · 责任人 ${item.owner_name}` : ""}{item.project_numbers.length > 1 ? ` · 与 ${item.project_numbers.join("、")} 共用发票` : ""}{item.notes ? ` · 财务备注：${item.notes}` : ""}</p>
    {item.status === "reappeared" && <p>之后的周报又列出了这张发票，不需要核对。</p>}
    {item.status === "checked" && <p>已核对：{item.outcome ? DROPPED_OUTCOME_LABELS[item.outcome] : ""}{item.note ? `，${item.note}` : ""}{item.reviewed_by ? ` · ${item.reviewed_by}` : ""}{item.reviewed_at ? ` ${item.reviewed_at.slice(0, 10)}` : ""}
      {onReview && <> <button type="button" className="fw-link" disabled={saving} onClick={() => void onReview(invoiceId, null, "")}>撤销核对</button></>}</p>}
    {item.status === "open" && <>
      <p>周报中没有回款记录。请向财务确认是已回款、作废红冲还是转到别的表，确认后标记已核对。</p>
      {onReview && <form className="fw-review" onSubmit={event => { event.preventDefault(); void onReview(invoiceId, outcome, note); }}>
        <select aria-label="财务说明的去向" value={outcome} onChange={event => setOutcome(event.target.value as DroppedOutcome)}>
          {(Object.keys(DROPPED_OUTCOME_LABELS) as DroppedOutcome[]).map(key => <option key={key} value={key}>{DROPPED_OUTCOME_LABELS[key]}</option>)}
        </select>
        <input aria-label="核对说明" value={note} maxLength={500} onChange={event => setNote(event.target.value)} placeholder={outcome === "other" ? "必填：财务怎么说" : "说明（可选），例如财务：12-02 已到账"} required={outcome === "other"} />
        <button type="submit" className="button primary" disabled={saving}>标记已核对</button>
      </form>}
    </>}
  </article>;
}

/** D75, D80: uploaded with the CRM lists; each report is kept as the snapshot of its date. */

export interface DepartmentFinanceSummary {
  report_date: string; outstanding_amount: string | null; normal_amount: string | null;
  overdue_1_30_amount: string | null; overdue_31_60_amount: string | null; overdue_61_90_amount: string | null; overdue_91_plus_amount: string | null;
  bad_debt_amount: string | null; week_received_amount: string | null; month_received_amount: string | null;
  invoices: number; unmatched_codes: string[]; unmatched_amount: string | null;
  /** D82–D84: against the previous report; null with only one report. */
  week_change?: DepartmentWeekChange | null;
  by_owner: Array<{ owner: string; crm_owner: string | null; finance_names: string[]; outstanding_amount: string | null; overdue_amount: string | null }>;
}
