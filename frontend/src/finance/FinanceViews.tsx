import { FINANCE_AGING_LABELS, type FinanceAgingBucket, type FinanceReceivableLine } from "../types";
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

/** D75–D78: what finance's latest report says about this project. */
export function FinanceReceivableSection({ project }: { project: {
  finance_receivables?: FinanceReceivableLine[]; finance_report_date?: string | null; finance_receivable_amount?: string | null;
  finance_overdue_amount?: string | null; finance_bad_debt_amount?: string | null; finance_aging_bucket?: FinanceAgingBucket | null;
  finance_receivable_check?: string | null; finance_receivable_difference?: string | null; receivable_amount: string | null;
} }) {
  const lines = (project.finance_receivables ?? []).filter(line => line.sheet !== "received_not_invoiced");
  if (!project.finance_report_date) return null;
  const difference = project.finance_receivable_difference == null ? null : Math.abs(Number(project.finance_receivable_difference));
  return <section className="detail-section finance-section">
    <div className="section-title"><div><h3>财务应收 <span className="source-tag">财务周报 · 截至 {project.finance_report_date}</span></h3>
      <small>已开票、客户尚未支付的发票；经营收入仍按 CRM 回款，这里只作对照</small></div></div>
    <div className="finance-figures">
      <div><span>待收款项</span><strong>{yuan(project.finance_receivable_amount)}</strong></div>
      <div><span>其中逾期</span><strong className={Number(project.finance_overdue_amount) > 0 ? "warning" : ""}>{yuan(project.finance_overdue_amount)}</strong></div>
      {Number(project.finance_bad_debt_amount) > 0 && <div><span>已计提坏账</span><strong className="danger">{yuan(project.finance_bad_debt_amount)}</strong></div>}
      <div><span>账龄</span><strong className={agingTone(project.finance_aging_bucket)}>{agingLabel(project.finance_aging_bucket)}</strong></div>
    </div>
    {project.finance_receivable_check && project.finance_receivable_check !== "matched" && <p className="finance-check" role="note">
      <strong>{project.finance_receivable_check === "finance_higher" ? "财务应收多于 CRM" : "CRM 应收多于财务"}</strong>
      财务待收款项 {yuan(project.finance_receivable_amount)}，CRM 应收账款（开票 − 回款）{yuan(project.receivable_amount)}{difference != null ? `，相差 ${yuan(difference)}` : ""}。
      {project.finance_receivable_check === "finance_higher" ? "可能是 CRM 开票未更新，或 CRM 已记回款而财务未记。" : "可能是 CRM 回款未更新，或财务尚未开票。"}这是提醒，不是警告。
    </p>}
    {lines.length > 0 && <ul className="finance-lines">{lines.map(line => <li key={line.line_id}>
      <div><strong>开票 {line.invoice_date ?? "日期未填"}</strong><small>开票合计 {yuan(line.invoiced_amount)} · 已收 {yuan(line.received_amount)}{line.project_numbers.length > 1 ? ` · 与 ${line.project_numbers.join("、")} 共用发票` : ""}{line.owner_name ? ` · 责任人 ${line.owner_name}` : ""}</small>
        {line.notes && <small className="finance-note">财务备注：{line.notes}</small>}</div>
      <div className="finance-line-right"><b>{yuan(line.outstanding_amount)}</b><span className={`finance-pill ${agingTone(line.aging_bucket)}`}>{line.sheet === "bad_debt" ? "已计提坏账" : agingLabel(line.aging_bucket)}</span></div>
    </li>)}</ul>}
  </section>;
}

/** D75, D80: uploaded with the CRM lists; each report is kept as the snapshot of its date. */

export interface DepartmentFinanceSummary {
  report_date: string; outstanding_amount: string | null; normal_amount: string | null;
  overdue_1_30_amount: string | null; overdue_31_60_amount: string | null; overdue_61_90_amount: string | null; overdue_91_plus_amount: string | null;
  bad_debt_amount: string | null; week_received_amount: string | null; month_received_amount: string | null;
  invoices: number; unmatched_codes: string[]; unmatched_amount: string | null;
  by_owner: Array<{ owner: string; crm_owner: string | null; finance_names: string[]; outstanding_amount: string | null; overdue_amount: string | null }>;
}

/** D75, D79, D80: the department's receivables by overdue band, the bad debt, unmatched codes and by owner. */
export function DepartmentFinance({ summary }: { summary?: DepartmentFinanceSummary | null }) {
  if (!summary) return <section className="panel finance-department empty"><h3>财务应收</h3><p>还没有上传财务的《应收账款明细表》。在「项目/商机数据维护」中上传后，这里显示应收账龄、坏账与按销售的逾期应收。</p></section>;
  const bands: Array<[string, string | null, string]> = [
    ["未到期", summary.normal_amount, "normal"], ["逾期 1–30 天", summary.overdue_1_30_amount, "w1"],
    ["逾期 31–60 天", summary.overdue_31_60_amount, "w2"], ["逾期 61–90 天", summary.overdue_61_90_amount, "w3"],
    ["逾期 91 天以上", summary.overdue_91_plus_amount, "d"],
  ];
  const total = Number(summary.outstanding_amount ?? 0);
  return <section className="panel finance-department" aria-labelledby="finance-dept-title">
    <div className="finance-department-head"><div><h3 id="finance-dept-title">财务应收 · 截至 {summary.report_date}</h3>
      <p>已开票、客户尚未支付的金额（待收款项）。经营收入仍按 CRM 回款；这里按财务周报对照。</p></div>
      <div className="finance-received"><span>本周回款 <b>{wanYuan(summary.week_received_amount)}</b></span><span>本月回款 <b>{wanYuan(summary.month_received_amount)}</b></span></div></div>
    <div className="finance-total"><strong>{wanYuan(summary.outstanding_amount)}</strong><span>{summary.invoices} 张发票待收{Number(summary.bad_debt_amount) > 0 ? `；另有已计提坏账 ${wanYuan(summary.bad_debt_amount)}` : ""}</span></div>
    {total > 0 && <div className="aging-bar" role="img" aria-label={bands.map(([label, value]) => `${label} ${wanYuan(value)}`).join("，")}>
      {bands.filter(([, value]) => Number(value) > 0).map(([label, value, tone]) => <i key={label} className={tone} style={{ width: `${Number(value) / total * 100}%` }} title={`${label} ${wanYuan(value)}`} />)}
    </div>}
    <ul className="aging-legend">{bands.map(([label, value, tone]) => <li key={label}><i className={tone} />{label}<b>{wanYuan(value)}</b></li>)}</ul>
    {summary.by_owner.length > 0 && <table className="finance-owner-table"><thead><tr><th>销售（责任人）</th><th>待收款项</th><th>逾期与坏账</th></tr></thead>
      <tbody>{summary.by_owner.slice(0, 8).map(item => <tr key={item.owner}><td>{item.owner}{item.crm_owner && item.finance_names.length ? <small>{item.finance_names.join("、")}</small> : null}</td>
        <td>{wanYuan(item.outstanding_amount)}</td><td className={Number(item.overdue_amount) > 0 ? "warning" : ""}>{wanYuan(item.overdue_amount)}</td></tr>)}</tbody></table>}
    {summary.unmatched_codes.length > 0 && <p className="finance-unmatched">系统中没有的项目代码 {summary.unmatched_codes.length} 个（待收 {wanYuan(summary.unmatched_amount)}，已计入合计）：
      {summary.unmatched_codes.slice(0, 12).join("、")}{summary.unmatched_codes.length > 12 ? " 等" : ""}。CRM 导入这些合同后会自动对上。</p>}
  </section>;
}

