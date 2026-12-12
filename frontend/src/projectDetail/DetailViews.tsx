// Read-only parts of the project detail drawer (v1.50 redesign): the tabs, the 回款 and 投入 cards of 概览,
// the next node, and the whole 投入 tab. Actions and forms stay in ProjectDrawer (App.tsx).
import { useState } from "react";
import type { ProjectDetail } from "../types";
import { agingLabel } from "../finance/FinanceViews";
import { projectChange } from "../finance/weekModel";
import { effortMonths, pendingWording, timeProgress } from "./detailModel";
import "./projectDetail.css";

export type DetailTab = "overview" | "plan" | "effort";

const yuan = (value: string | number | null | undefined) => value == null || value === ""
  ? "—"
  : new Intl.NumberFormat("zh-CN", { style: "currency", currency: "CNY", minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(value));
const days = (value: string | number | null | undefined) => value == null || value === "" ? "—" : Number(value).toFixed(2);
const pct = (part: number, whole: number) => whole > 0 ? Math.max(0, (part / whole) * 100) : 0;

export function DetailTabs({ tab, setTab, planBadge, effortBadge }: { tab: DetailTab; setTab: (tab: DetailTab) => void; planBadge?: string | null; effortBadge?: string | null }) {
  const item = (value: DetailTab, label: string, badge?: string | null) => <button type="button" role="tab" aria-selected={tab === value}
    className={`detail-tab ${tab === value ? "active" : ""}`} onClick={() => setTab(value)}>{label}{badge && <span className="detail-tab-badge">{badge}</span>}</button>;
  return <div className="detail-tabs" role="tablist" aria-label="项目详情分区">
    {item("overview", "概览")}
    {item("plan", "计划与回款", planBadge)}
    {item("effort", "投入", effortBadge)}
  </div>;
}

/** 概览 · 回款: the contract split into received, receivable (已开票未付) and unbilled, then the two cross-checks. */
export function MoneyCard({ project, openPlan }: { project: ProjectDetail; openPlan: () => void }) {
  if (project.contract_value == null) return null;
  const workload = project.revenue_settlement_basis === "workload";
  const contract = Number(project.contract_value);
  const received = Number(project.crm_received_amount ?? 0);
  const receivable = Number(project.receivable_amount ?? 0);
  const unbilled = Number(project.unbilled_amount ?? 0);
  const gap = project.crm_receipt_difference == null ? null : Math.abs(Number(project.crm_receipt_difference));
  const checkedOn = [project.finance_report_date ? `财务周报 ${project.finance_report_date.slice(5)}` : null].filter(Boolean).join(" · ");
  // D83: one phrase against last week's report, e.g. 「比上期少 ¥188,112.90 · 本周回款」.
  const weekWords = projectChange(project.finance_week_change, Boolean(project.finance_report_date), value => yuan(String(value)))?.text ?? null;
  return <section className="detail-card" aria-labelledby="detail-money-title">
    <div className="detail-card-head"><h3 id="detail-money-title">回款</h3>{checkedOn && <small>{checkedOn}</small>}</div>
    <div className="detail-figure"><span>{workload ? "合同框架额（开口合同）" : "合同金额"}</span><strong>{yuan(project.contract_value)}</strong></div>
    {!workload && contract > 0 && <div className="money-bar" role="img" aria-label={`合同金额构成：已回款 ${pct(received, contract).toFixed(0)}%，应收账款 ${pct(receivable, contract).toFixed(0)}%，未开票 ${pct(unbilled, contract).toFixed(0)}%`}>
      {received > 0 && <i className="received" style={{ width: `${pct(received, contract)}%` }} />}
      {receivable > 0 && <i className="receivable" style={{ width: `${pct(receivable, contract)}%` }} />}
      {unbilled > 0 && <i className="unbilled" style={{ width: `${pct(unbilled, contract)}%` }} />}
    </div>}
    <dl className="money-legend">
      <div><dt><i className="received" aria-hidden="true" />已回款</dt><dd>{yuan(project.crm_received_amount)}</dd></div>
      <div><dt><i className="receivable" aria-hidden="true" />应收账款 <small>已开票、客户未付</small></dt><dd>{yuan(project.receivable_amount)}</dd></div>
      {!workload && <div><dt><i className="unbilled" aria-hidden="true" />未开票</dt><dd>{yuan(project.unbilled_amount)}</dd></div>}
    </dl>
    <div className="detail-card-foot">
      <div className="detail-pair"><span>已开票</span><b>{yuan(project.invoiced_amount)}</b></div>
      {!workload && <div className="detail-pair"><span>合同未回款 <small>= 应收账款 + 未开票</small></span><b>{yuan(project.contract_unpaid_amount)}</b></div>}
      {workload && <p className="detail-note">开口合同按工作量结算，合同额是框架额，不计算未开票和合同未回款。</p>}
      {project.finance_report_date && (project.finance_receivable_check === "matched"
        ? <p className="detail-check ok"><Tick />财务周报待收 {yuan(project.finance_receivable_amount)}，与 CRM 应收一致{project.finance_aging_bucket && project.finance_aging_bucket !== "none" ? `；${agingLabel(project.finance_aging_bucket)}` : ""}{weekWords ? `；${weekWords}` : ""}</p>
        : project.finance_receivable_check
          ? <p className="detail-check warn"><Info />财务周报待收 {yuan(project.finance_receivable_amount)}，{project.finance_receivable_check === "finance_higher" ? "多于" : "少于"} CRM 应收 {yuan(project.receivable_amount)}；这是提醒，不是警告{weekWords ? `；${weekWords}` : ""}</p>
          : null)}
      {(project.crm_receipt_check === "system_behind" || project.crm_receipt_check === "crm_behind") && <p className="detail-check muted"><Info />
        {project.crm_receipt_check === "system_behind"
          ? `系统确认到账比 CRM 少 ${yuan(gap)}，CRM 已记录的回款请在「计划与回款」中确认到账`
          : `系统确认到账比 CRM 多 ${yuan(gap)}：可能是 CRM 未更新，也可能是按全额确认了部分到账，请在「计划与回款」核对；经营收入以 CRM 为准`}</p>}
    </div>
    <button type="button" className="link-button detail-more" onClick={openPlan}>查看回款节点与财务发票</button>
  </section>;
}

/** 概览 · 投入: reported against the budget, with the share of the planned period that has passed. */
export function EffortCard({ project, openEffort }: { project: ProjectDetail; openEffort: () => void }) {
  // D94: the budget is measured with the stage's hours (a contract's from its signing date); 已审批 / 审批中 stay totals.
  const total = Number(project.actual_person_days ?? 0);
  const actual = Number(project.stage_reported_person_days ?? project.actual_person_days ?? 0);
  const presales = Number(project.opportunity_stage_person_days ?? 0);
  const budget = project.contract_baseline_pending ? 0 : Number(project.planned_person_days ?? 0);
  const time = timeProgress(project.planned_start, project.planned_end);
  const scale = Math.max(actual, budget);
  const used = budget > 0 ? (actual / budget) * 100 : null;
  const { months } = effortMonths(project);
  const recent = months.slice(-12);
  const peak = Math.max(...recent.map(month => Number(month.reported_person_days || 0)), 0);
  const gap = Number(project.confirmation_gap_person_days ?? 0);
  const overtime = Number(project.pmo_resource_summary?.overtime_person_days ?? 0);
  const last = recent[recent.length - 1];
  return <section className="detail-card" aria-labelledby="detail-effort-title">
    <div className="detail-card-head"><h3 id="detail-effort-title">投入</h3>{last && <small>工时截至 {last.month}</small>}</div>
    <div className="detail-figure"><span>{budget > 0 ? (presales > 0 ? "签约后实耗 / 合同预算" : project.budget_stage === "opportunity" ? "已填报 / 商机预算" : "已填报 / 预算") : "已填报"}</span><strong>{days(budget > 0 ? actual : total)} {budget > 0 && <em>/ {days(budget)} 人天</em>}{budget <= 0 && <em>人天</em>}</strong></div>
    {budget > 0 && <div className="effort-bar-wrap">
      <div className="effort-bar" role="img" aria-label={`已用预算 ${used?.toFixed(0)}%${time != null ? `，时间进度 ${time.toFixed(0)}%` : ""}`}>
        <i className="within" style={{ width: `${pct(Math.min(actual, budget), scale)}%` }} />
        {actual > budget && <i className="over" style={{ left: `${pct(budget, scale)}%`, width: `${pct(actual - budget, scale)}%` }} />}
        {time != null && <b className="time-mark" style={{ left: `${pct((time / 100) * budget, scale)}%` }} />}
      </div>
      <div className="effort-bar-note"><span>{actual > budget ? `预算 ${days(budget)} 人天在 ${pct(budget, scale).toFixed(0)}% 处` : `已用预算 ${used?.toFixed(0)}%`}</span>{time != null && <span>竖线：时间进度 {time.toFixed(0)}%</span>}</div>
    </div>}
    <dl className="detail-pairs">
      {used != null && <div><dt>占预算</dt><dd className={used > 100 ? "danger" : ""}>{used.toFixed(0)}%</dd></div>}
      {presales > 0 && <div><dt>商机阶段</dt><dd>{days(presales)} 人天 · 签约前，不计入合同预算</dd></div>}
      {project.contract_baseline_pending && <div><dt>合同预算</dt><dd className="warning">待确认合同基线</dd></div>}
      <div><dt>已审批</dt><dd>{days(total - gap)} 人天</dd></div>
      {gap > 0 && <div><dt>审批中</dt><dd className="warning">{days(gap)} 人天</dd></div>}
      <div><dt>参与人员</dt><dd>{project.pmo_resource_summary?.participant_count ?? 0} 人{overtime > 0 ? ` · 加班 ${days(overtime)} 人天` : " · 无加班"}</dd></div>
    </dl>
    {recent.length > 1 && peak > 0 && <>
      <div className="mini-months" role="img" aria-label={`最近 ${recent.length} 个月每月投入人天`}>
        {recent.map((month, index) => <i key={month.month} className={index === recent.length - 1 ? "latest" : ""} style={{ height: `${pct(Number(month.reported_person_days || 0), peak)}%` }} />)}
      </div>
      <div className="mini-months-note"><span>{Number(recent[0].month.slice(5))} 月</span>{last && <span>{Number(last.month.slice(5))} 月 {days(last.reported_person_days)} 人天</span>}</div>
    </>}
    <button type="button" className="link-button detail-more" onClick={openEffort}>查看人员与月度明细</button>
  </section>;
}

/** 投入 tab: the months as a chart, the people, then each month's entries (all folded). */
export function EffortTab({ project, hoursToDays, entryDays, excludedLabel }: {
  project: ProjectDetail;
  hoursToDays: (hours?: string | null) => string;
  entryDays: (item: ProjectDetail["monthly_time_entries"][number]["entries"][number]) => string;
  excludedLabel: (status: string) => string | undefined;
}) {
  const [open, setOpen] = useState("");
  const [allPeople, setAllPeople] = useState(false);
  const { months, budgetSpentIn } = effortMonths(project);
  const peak = Math.max(...months.map(month => Number(month.reported_person_days || 0)), 0);
  const actual = Number(project.actual_person_days ?? 0);
  const gap = Number(project.confirmation_gap_person_days ?? 0);
  const budget = Number(project.planned_person_days ?? 0);
  const people = project.pmo_resource_rows;
  const shown = allPeople ? people : people.slice(0, 8);
  const rest = people.slice(8);
  const restDays = rest.reduce((sum, row) => sum + Number(row.reported_person_days || 0), 0);
  const restShare = rest.reduce((sum, row) => sum + row.project_effort_share_percent, 0);
  const overtime = people.some(row => Number(row.overtime_person_days) > 0);
  const anyGap = months.some(month => Number(month.confirmation_gap_person_days) > 0);
  return <>
    <section className="detail-card" aria-labelledby="effort-months-title">
      <div className="detail-card-head wrap"><div><h3 id="effort-months-title">每月投入</h3>
        <small>累计 {days(actual)} 人天{budget > 0 ? `，预算 ${days(budget)} 人天${budgetSpentIn ? `在 ${Number(budgetSpentIn.slice(5))} 月用完` : ""}` : ""}；已审批 {days(actual - gap)} 人天（OA 流转完成）</small></div>
        {anyGap && <div className="chart-legend"><span><i className="confirmed" />已审批</span><span><i className="gap" />审批中</span></div>}</div>
      {months.length > 0 && peak > 0 ? <>
        <div className="month-chart" role="img" aria-label={`每月投入人天：${months.map(month => `${month.month} ${month.reported_person_days}`).join("，")}`}
          style={{ gridTemplateColumns: `repeat(${months.length}, minmax(0, 1fr))` }}>
          {months.map(month => {
            const reported = Number(month.reported_person_days || 0);
            const monthGap = Math.max(0, Number(month.confirmation_gap_person_days || 0));
            return <div key={month.month} className="month-col" title={`${month.month}：填报 ${month.reported_person_days} 人天，已审批 ${month.approved_person_days} 人天`}>
              <span className={reported === peak ? "top" : ""}>{reported >= 100 ? reported.toFixed(0) : reported.toFixed(1).replace(/\.0$/, "")}</span>
              {monthGap > 0 && <i className="gap" style={{ height: `${pct(monthGap, peak) * 0.85}%` }} />}
              <i className="confirmed" style={{ height: `${pct(reported - monthGap, peak) * 0.85}%` }} />
            </div>;
          })}
        </div>
        <div className="month-axis" style={{ gridTemplateColumns: `repeat(${months.length}, minmax(0, 1fr))` }}>
          {months.map((month, index) => <span key={month.month}>{index === 0 || month.month.endsWith("-01") ? `${month.month.slice(2, 4)}年${Number(month.month.slice(5))}月` : `${Number(month.month.slice(5))}月`}</span>)}
        </div>
      </> : <p className="detail-empty">暂无工时数据，导入工时后按项目代码汇总。</p>}
    </section>

    <section className="detail-card flush" aria-labelledby="effort-people-title">
      <div className="detail-card-head padded"><div><h3 id="effort-people-title">参与人员 {project.pmo_resource_summary?.participant_count ?? people.length} 人</h3>
        <small>按投入人天排序；{overtime ? "含加班投入" : "全员无加班"}。未配置成本单价，成本以人天计</small></div></div>
      {people.length > 0 ? <div className="table-wrap"><table className="people-table"><thead><tr><th>人员</th><th>参与月份</th><th className="num">投入</th>{overtime && <th className="num">其中加班</th>}<th className="share">占项目投入</th><th className="num">审批中</th></tr></thead><tbody>
        {shown.map(row => <tr key={`${row.employee_id ?? "name"}-${row.employee_name}`}>
          <td><strong>{row.employee_name}</strong>{row.employee_name === project.project_manager && <small> 项目经理</small>}</td>
          <td>{row.active_month_count} 个月</td>
          <td className="num">{row.reported_person_days} 人天</td>
          {overtime && <td className="num">{Number(row.overtime_person_days) > 0 ? `${row.overtime_person_days} 人天` : "—"}</td>}
          <td className="share"><div className="share-cell"><span className="people-share"><i style={{ width: `${Math.min(100, row.project_effort_share_percent)}%` }} /></span><span>{row.project_effort_share_percent}%</span></div></td>
          <PendingCell row={row} />
        </tr>)}
        {rest.length > 0 && <tr><td colSpan={overtime ? 6 : 5} className="fold-cell"><button type="button" className="link-button" onClick={() => setAllPeople(!allPeople)}>
          {allPeople ? "只看前 8 人" : `其余 ${rest.length} 人，共 ${days(restDays)} 人天（${restShare.toFixed(1)}%）· 展开`}</button></td></tr>}
      </tbody></table></div> : <p className="detail-empty padded">暂无员工项目工时。</p>}
    </section>

    <section className="detail-card flush" aria-labelledby="effort-entries-title">
      <div className="detail-card-head padded"><div><h3 id="effort-entries-title">工时填报明细</h3><small>默认收起；有审批中或不计入工时的月份会标出来</small></div></div>
      {[...months].reverse().map(month => {
        const monthGap = Number(month.confirmation_gap_person_days || 0);
        const flagged = monthGap > 0 || month.excluded_entry_count > 0;
        return <div key={month.month} className={`entry-month ${flagged ? "flagged" : ""}`}>
          <button type="button" aria-expanded={open === month.month} onClick={() => setOpen(open === month.month ? "" : month.month)}>
            <span><b>{month.month}</b><small>{month.entry_count} 条 · {month.reported_person_days} 人天{Number(month.overtime_person_days) > 0 ? `（含加班 ${month.overtime_person_days}）` : ""}
              {monthGap > 0 ? <em className="warning"> · {days(monthGap)} 人天审批中</em> : " · 已全部审批"}
              {month.excluded_entry_count > 0 ? ` · 不计入 ${month.excluded_entry_count} 条（${month.excluded_person_days} 人天）` : ""}</small></span>
            <span className="entry-toggle">{open === month.month ? "收起" : "展开"}</span>
          </button>
          {open === month.month && <ul className="entry-list">{month.entries.map(item => <li key={item.external_id}>
            <time>{item.work_date}</time>
            <strong>{item.employee_name}<EntryState item={item} excludedLabel={excludedLabel} /></strong>
            <span className="entry-content" title={item.work_content ?? ""}>{item.work_content}</span>
            <span className="num">{entryDays(item)}{hoursToDays(item.approved_hours) !== entryDays(item) ? ` / 已审批 ${hoursToDays(item.approved_hours)}` : ""}</span>
          </li>)}</ul>}
        </div>;
      })}
      {months.length === 0 && <p className="detail-empty padded">暂无月度工时数据</p>}
    </section>
  </>;
}

/** D88: a person's 审批中 days with the 流程状态 wording behind them. */
function PendingCell({ row }: { row: ProjectDetail["pmo_resource_rows"][number] }) {
  if (!(Number(row.confirmation_gap_person_days) > 0)) return <td className="num muted">—</td>;
  const wording = pendingWording(row.pending_statuses);
  return <td className="num warning" title={wording?.title}>{row.confirmation_gap_person_days} 人天{wording && <small className="pending-wording">{wording.text}</small>}</td>;
}

/** D88: why an entry does not count, or the 流程状态 of one still in approval. */
function EntryState({ item, excludedLabel }: { item: ProjectDetail["monthly_time_entries"][number]["entries"][number]; excludedLabel: (status: string) => string | undefined }) {
  if (item.missing_since) return <small className="mini-state excluded" title={`${item.missing_since.slice(0, 10)} 导入的工时 Excel 中不再出现；之后的文件又列出时恢复计入`}> 最新导出中不再出现 · 不计入</small>;
  const excluded = excludedLabel(item.approval_status);
  if (excluded) return <small className="mini-state excluded"> {excluded} · 不计入</small>;
  if (item.approval_status === "submitted") return <small className="mini-state pending"> 审批中{item.source_status && item.source_status !== "审批中" ? `：${item.source_status}` : ""}</small>;
  return null;
}

function Tick() {
  return <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12l5 5 9-10" /></svg>;
}

function Info() {
  return <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 8h.01M11 12h1v5h1" /></svg>;
}
