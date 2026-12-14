import { wanYuan } from "../finance/FinanceViews";
import { FinanceWeekChange, WeekChangeChip, WeekPeriod } from "../finance/FinanceWeekChange";
import { wan2 } from "../finance/weekModel";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";
import { fetchDepartmentReview, recordOperatingCost, saveAnnualPlan } from "./api";
import { MonthPicker } from "../components/MonthPicker";
import { StrategyAiPanel } from "../aiWriteback/AiWriteback";
import "./department.css";
import { COST_FIELDS, COST_LABEL, PLAN_FIELDS } from "./types";
import { attentionItems, costProgress, expectedByNow, statusText, type StatusText } from "./overview";
import type { CostField, DepartmentReview, KpiKey, PaymentFollowUp, PlanCompletion, PlanField } from "./types";

const KPI_UNIT: Record<KpiKey, "money" | "days" | "percent" | "people"> = {
  new_contracts: "money", revenue_excl_tax: "money", collections: "money", operating_cost: "money", gross_profit: "money",
  gross_margin: "percent", capacity_used: "days", utilization: "percent", headcount: "people",
};
const PLAN_LABEL: Record<PlanField, string> = {
  new_contract_target: "合同额（元）", revenue_target: "经营收入·不含税（元）", operating_cost_target: "经营成本（元）",
  capacity_person_days_target: "项目投入人天", headcount_target: "人员编制（人）", utilization_target_percent: "利用率（%）",
};

export function money(value: string | null | undefined): string {
  if (value == null) return "—";
  const number = Number(value);
  if (!Number.isFinite(number)) return value;
  return Math.abs(number) >= 10000
    ? `¥${(number / 10000).toLocaleString("zh-CN", { maximumFractionDigits: 1 })} 万`
    : `¥${number.toLocaleString("zh-CN", { maximumFractionDigits: 0 })}`;
}

export function personDays(value: string | number | null | undefined): string {
  if (value == null || value === "") return "—";
  return `${Number(value).toLocaleString("zh-CN", { maximumFractionDigits: 1 })} 人天`;
}

function formatKpi(key: KpiKey, value: string | null): string {
  if (value == null) return "—";
  switch (KPI_UNIT[key]) {
    case "money": return money(value);
    case "days": return personDays(value);
    case "percent": return `${Number(value)}%`;
    default: return `${Number(value)} 人`;
  }
}

function errorMessage(err: unknown, fallback: string): string {
  return err instanceof Error ? err.message : fallback;
}


export function DepartmentOperationsPage({ canEditPlan, openView }: { canEditPlan: boolean; openView?: (view: "settings" | "projects") => void }) {
  const thisYear = new Date().getFullYear();
  const [year, setYear] = useState(thisYear);
  const [month, setMonth] = useState("");
  const [review, setReview] = useState<DepartmentReview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [planOpen, setPlanOpen] = useState(false);
  // v1.52: the cost form opens from the 经营成本 card instead of sitting open all the time.
  const [costOpen, setCostOpen] = useState(false);
  const costRef = useRef<HTMLElement>(null);

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      setReview(await fetchDepartmentReview(year, month || undefined));
    } catch (err) {
      setError(errorMessage(err, "部门经营数据加载失败"));
    } finally {
      setLoading(false);
    }
  }, [year, month]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => { if (costOpen) costRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" }); }, [costOpen]);

  const time = review?.kpis.new_contracts.time_progress_percent;
  return <div className="department">
    <section className="department-toolbar" aria-label="统计范围">
      <p>{review?.plan?.department ?? "部门"} · {year} 年{review?.month ? `截至 ${Number(review.month.slice(5))} 月` : ""}{time != null ? <> · 时间进度 <b>{percentText(time)}</b></> : null}</p>
      <div className="department-period">
        <select value={year} aria-label="选择年度" onChange={e => { setYear(Number(e.target.value)); setMonth(""); }}>
          {[thisYear - 1, thisYear, thisYear + 1].map(y => <option key={y} value={y}>{y} 年</option>)}
        </select>
        <label>截至<MonthPicker value={month || review?.month || ""} onChange={setMonth} label="截至月份" min={`${year}-01`} max={`${year}-12`} /></label>
        {canEditPlan && <button type="button" className="button secondary" onClick={() => setPlanOpen(!planOpen)}>{planOpen ? "收起年度计划" : review?.plan ? "调整年度计划" : "设定年度计划"}</button>}
      </div>
    </section>
    {planOpen && review && <section className="panel department-plan-panel"><div className="panel-head"><div><h2>{year} 年度计划</h2><p>经营收入目标为不含税；毛利润与毛利率目标由收入和成本目标推算。</p></div></div>
      <AnnualPlanForm year={year} review={review} onSaved={() => { setPlanOpen(false); void load(); }} reportError={setError} /></section>}

    {error && <div className="error-banner">{error}</div>}
    {loading && !review ? <section className="panel"><div className="resource-loading">正在汇总部门经营数据…</div></section> : review && <>
      <GoalCards review={review} canEdit={canEditPlan} openCost={() => setCostOpen(true)} />
      {costOpen && <OperatingCostPanel review={review} canEdit={canEditPlan} sectionRef={costRef} close={() => setCostOpen(false)} onSaved={() => void load()} reportError={setError} />}
      <AttentionList review={review} openView={openView} />
      <Receivables review={review} openView={openView} />
      <div className="department-columns">
        <SignalPanel review={review} onChanged={() => void load()} />
        <UtilizationPanel review={review} />
      </div>
      <details className="panel department-defs-panel">
        <summary><span><b>口径说明</b><small>合同额、经营收入、经营成本、毛利与资源指标怎么算</small></span><span className="collapsible-toggle" /></summary>
        <dl className="department-defs">
          <div><dt>合同额</dt><dd>当年签约，含税</dd></div>
          <div><dt>经营收入·不含税</dt><dd>当年到账回款 ÷（1 + 增值税率 {Number(review.operating.tax_rate_percent)}%），以 CRM 为准；回款含税另列作参考</dd></div>
          <div><dt>经营成本</dt><dd>财务按月录入</dd></div>
          <div><dt>毛利润与毛利率</dt><dd>按不含税收入，截至最近已录成本的月份</dd></div>
          <div><dt>资源</dt><dd>项目投入人天、产能利用率和在岗人数</dd></div>
        </dl>
      </details>
    </>}
  </div>;
}

function AnnualPlanForm({ year, review, onSaved, reportError }: { year: number; review: DepartmentReview; onSaved: () => void; reportError: (message: string | null) => void }) {
  const initial = useMemo(() => Object.fromEntries(PLAN_FIELDS.map(field => [field, review.plan?.[field] ?? ""])) as Record<PlanField, string>, [review.plan]);
  const [values, setValues] = useState(initial);
  const [notes, setNotes] = useState(review.plan?.notes ?? "");
  const [saving, setSaving] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSaving(true); reportError(null);
    try {
      await saveAnnualPlan(year, { ...Object.fromEntries(PLAN_FIELDS.map(field => [field, values[field] === "" ? null : values[field]])), notes: notes || null });
      onSaved();
    } catch (err) {
      reportError(errorMessage(err, "年度计划保存失败"));
    } finally {
      setSaving(false);
    }
  }

  return <form className="department-plan-form" onSubmit={submit}>
    {PLAN_FIELDS.map(field => <label key={field}>{PLAN_LABEL[field]}
      <input type="number" min="0" max={field.endsWith("_percent") ? 100 : undefined} step="0.01" value={values[field]}
        onChange={e => setValues({ ...values, [field]: e.target.value })} placeholder="未设定" />
    </label>)}
    {review.plan && <p className="span-all plan-derived">推算目标：毛利润 {money(review.plan.grossProfitTarget ?? null)}　毛利率 {review.plan.grossMarginTargetPercent != null ? `${Number(review.plan.grossMarginTargetPercent)}%` : "—"}</p>}
    <label className="span-2">备注<input value={notes} onChange={e => setNotes(e.target.value)} placeholder="例如：年初经营会确定" /></label>
    <div className="form-actions"><button className="button primary" disabled={saving}>保存 {year} 年计划</button>
      {review.plan && <small>上次由 {review.plan.updated_by ?? "—"} 于 {review.plan.updated_at.slice(0, 10)} 更新</small>}</div>
  </form>;
}

/** Where 经营收入 comes from (D68, D72): CRM 回款 changes between uploads and the 「估算」 opening amount — CRM only. */
export function RevenueSources({ sources }: { sources?: PlanCompletion["sources"] }) {
  if (!sources) return null;
  const parts = ([["crm_changes", "CRM 回款变动"], ["opening_estimate", "估算"]] as const)
    .filter(([key]) => Number(sources[key]) !== 0)
    .map(([key, label]) => `${label} ${wan(sources[key])}`);
  return parts.length ? <small title="经营收入以 CRM 为准：按每次上传合同列表时 CRM 累计回款的变化计入；本年签约合同首次导入时已有的回款按签约月份估算。系统中确认的到账用于回款跟进，不计入收入（需求基线 D68、D72）">{parts.join(" · ")}</small>
    : <small>本年尚无回款：CRM 合同列表中没有回款变动（经营收入以 CRM 为准）</small>;
}

/** D71 / D72: money still being chased on partly received nodes, and projects whose confirmations differ from CRM. */
export function PaymentFollowUpNote({ followUp }: { followUp?: PaymentFollowUp }) {
  if (!followUp || (!followUp.shortfall_projects && !followUp.crm_difference_projects)) return null;
  const parts: string[] = [];
  if (followUp.shortfall_projects) {
    parts.push(`部分到账缺口${followUp.shortfall_amount != null ? ` ${wan(followUp.shortfall_amount)}` : ""}（${followUp.shortfall_projects} 个项目${followUp.overdue_shortfall_projects ? `，${followUp.overdue_shortfall_projects} 个已过预计到账日期` : ""}）`);
  }
  if (followUp.crm_difference_projects) parts.push(`${followUp.crm_difference_projects} 个项目的系统确认与 CRM 回款不一致（提醒）`);
  return <p className="payment-follow-up" title="项目管理中「回款跟进」筛选可列出这些项目">回款跟进：{parts.join("；")}</p>;
}

/** D70: 软件佣金 (ERP agency commission) counts in the department's money; the row says how much of it. */
export function CommissionShare({ amount }: { amount?: string | null }) {
  if (amount == null || Number(amount) === 0) return null;
  return <small title="ERP 软件代理销售佣金项目，计入部门合同额与经营收入（需求基线 D70）">其中软件佣金 {wan(amount)}</small>;
}

function wan(value: string): string {
  return `¥${(Number(value) / 10000).toLocaleString("zh-CN", { maximumFractionDigits: 1 })} 万`;
}

function percentText(value: number): string {
  return `${value.toLocaleString("zh-CN", { maximumFractionDigits: 1 })}%`;
}

const clamp = (value: number) => Math.min(100, Math.max(0, value));

/** A progress bar: the fill is the completion, the line is where the year (or the costed months) has got to. */
function GoalBar({ fill, mark, label, empty = false, thin = false }: { fill: number | null; mark?: number | null; label: string; empty?: boolean; thin?: boolean }) {
  return <div className={`goal-bar ${thin ? "thin" : ""} ${empty ? "blank" : ""}`} role={empty ? undefined : "img"} aria-label={empty ? undefined : label} aria-hidden={empty || undefined}>
    {!empty && fill != null && <i style={{ width: `${clamp(fill)}%` }} />}
    {mark != null && <b style={{ left: `${clamp(mark)}%` }} />}
  </div>;
}

function Chip({ status }: { status: StatusText }) {
  return <span className={`goal-chip ${status.tone}`}>{status.text}</span>;
}

/** 年度目标: 经营收入、经营成本、毛利率 as cards; 合同额、投入人天、利用率、在岗人数 as one small row (user 2026-11-28). */
function GoalCards({ review, canEdit, openCost }: { review: DepartmentReview; canEdit: boolean; openCost: () => void }) {
  const { kpis, operating } = review;
  const revenue = kpis.revenue_excl_tax;
  const cost = kpis.operating_cost;
  const margin = kpis.gross_margin;
  const profit = kpis.gross_profit;
  const time = revenue.time_progress_percent;
  const revenueExpected = expectedByNow(revenue);
  const revenueGap = revenueExpected != null && revenue.actual != null ? revenueExpected - Number(revenue.actual) : null;
  const costShare = costProgress(review);
  const costExpected = expectedByNow(cost, costShare);
  const months = operating.cost_entries.length;
  const lastMonth = Number(review.month.slice(5));
  const divisor = (1 + Number(operating.tax_rate_percent) / 100).toFixed(2);
  const collections = kpis.collections;
  return <section className="department-goals" aria-labelledby="goals-title">
    <div className="goals-head"><h2 id="goals-title">年度目标</h2>
      <span className="goals-legend"><span><i className="fill" />完成比例</span><span><i className="mark" />截至 {lastMonth} 月的时间进度（{percentText(time)}）</span></span></div>
    <div className="goal-cards">
      <article className="goal-card" aria-labelledby="goal-revenue">
        <div className="goal-card-head"><h3 id="goal-revenue">经营收入·不含税</h3><Chip status={statusText(revenue)} /></div>
        <div className="goal-figure"><strong>{money(revenue.actual)}</strong><span>/ 目标 {money(revenue.target)}</span></div>
        <GoalBar fill={revenue.completion_percent} mark={time} label={`经营收入完成 ${percentText(revenue.completion_percent ?? 0)}，时间进度 ${percentText(time)}`} />
        <div className="goal-scale"><span>完成 {revenue.completion_percent != null ? percentText(revenue.completion_percent) : "—"}</span>{revenueExpected != null && <span>按进度应到 {money(String(revenueExpected))}</span>}</div>
        <div className="goal-foot">
          {revenueGap != null && revenueGap > 0 && <p>比进度少 <b className="bad">{money(String(revenueGap))}</b>。</p>}
          <p>回款含税 {money(collections.actual)} ÷ {divisor}，以 CRM 为准{revenue.commission_amount && Number(revenue.commission_amount) ? `；其中软件佣金 ${money(revenue.commission_amount)}` : ""}。</p>
          <RevenueSources sources={collections.sources} />
        </div>
      </article>

      <article className="goal-card" aria-labelledby="goal-cost">
        <div className="goal-card-head"><h3 id="goal-cost">经营成本</h3><Chip status={statusText(cost)} /></div>
        <div className="goal-figure"><strong className={cost.actual == null ? "none" : ""}>{money(cost.actual)}</strong><span>/ 预算 {money(cost.target)}</span></div>
        <GoalBar fill={cost.completion_percent} mark={cost.target ? costShare : null} empty={cost.actual == null} label={`经营成本占预算 ${percentText(cost.completion_percent ?? 0)}`} />
        <div className="goal-scale"><span>{months ? `已录 ${months} 个月，截至 ${operating.cost_cutoff_month}` : `1–${lastMonth} 月都还没有录入`}</span>{costExpected != null && <span>按进度应控制在 {money(String(costExpected))} 以内</span>}</div>
        {operating.missing_cost_months.length > 0 && <p className="goal-warn">缺 {operating.missing_cost_months.join("、")} 的成本，成本偏低、毛利偏高，仅供参考</p>}
        <div className="goal-foot split">
          <p>财务按月提供人工、绩效、差旅、外包、培训和其他成本。</p>
          <button type="button" className={`button ${months ? "secondary" : "primary"}`} onClick={openCost}>{canEdit ? (months ? "查看与录入成本" : "录入经营成本") : "查看已录成本"}</button>
        </div>
      </article>

      <article className="goal-card" aria-labelledby="goal-margin">
        <div className="goal-card-head"><h3 id="goal-margin">毛利率</h3><Chip status={margin.status === "no_data" ? { text: "等经营成本", tone: "muted" } : statusText(margin)} /></div>
        <div className="goal-figure"><strong className={margin.actual == null ? "none" : ""}>{margin.actual == null ? "—" : `${Number(margin.actual)}%`}</strong><span>/ 目标 {margin.target == null ? "—" : `${Number(Number(margin.target).toFixed(1))}%`}</span></div>
        <GoalBar fill={margin.completion_percent} empty={margin.actual == null} label={`毛利率达成 ${percentText(margin.completion_percent ?? 0)}`} />
        <div className="goal-scale"><span>毛利润 {money(profit.actual)}</span><span>目标毛利润 {money(profit.target)}</span></div>
        <div className="goal-foot"><p>毛利率 =（经营收入·不含税 − 经营成本）÷ 经营收入·不含税，截至最近已录成本的月份{margin.as_of ? `（${margin.as_of}）` : ""}。</p></div>
      </article>
    </div>

    <div className="goal-minor" aria-label="其他年度指标">
      {(["new_contracts", "capacity_used", "utilization", "headcount"] as KpiKey[]).map(key => {
        const kpi = kpis[key];
        const cumulative = kpi.measure === "cumulative";
        return <div key={key}>
          <div className="minor-head"><span>{kpi.label}{key === "utilization" && review.utilization_by_month.length ? ` · ${Number(review.utilization_by_month[review.utilization_by_month.length - 1].month.slice(5))} 月` : ""}</span><Chip status={statusText(kpi)} /></div>
          <div className="minor-value"><b>{formatKpiValue(key, kpi.actual)}</b><span>/ {key === "utilization" ? "目标 " : ""}{formatKpi(key, kpi.target)}</span></div>
          <GoalBar thin fill={kpi.completion_percent} mark={cumulative ? kpi.time_progress_percent : null} label={`${kpi.label}完成 ${percentText(kpi.completion_percent ?? 0)}`} />
          {key === "new_contracts" && <CommissionShare amount={kpi.commission_amount} />}
        </div>;
      })}
    </div>
  </section>;
}

function formatKpiValue(key: KpiKey, value: string | null): string {
  if (value == null) return "—";
  if (KPI_UNIT[key] === "days") return Number(value).toLocaleString("zh-CN", { maximumFractionDigits: 1 });
  if (KPI_UNIT[key] === "people") return String(Number(value));
  return formatKpi(key, value);
}

function AttentionList({ review, openView }: { review: DepartmentReview; openView?: (view: "settings" | "projects") => void }) {
  const items = attentionItems(review);
  if (!items.length) return null;
  const go = (target: string) => document.getElementById(`dept-${target}`)?.scrollIntoView({ block: "start", behavior: "smooth" });
  return <section className="panel department-attention" aria-labelledby="dept-attention-title">
    <div className="panel-head"><div><h2 id="dept-attention-title">需要关注 {items.length} 件</h2><p>年度目标之外还需要跟进的事；建议动作见下方策略信号</p></div></div>
    <div className="attention-grid">{items.map(item => <article key={item.key}>
      <div className="attention-title"><h3>{item.title}</h3><span className={`attention-badge ${item.tone}`}>{item.badge}</span></div>
      <p>{item.detail}</p>
      {item.target === "settings"
        ? openView && <button type="button" className="button secondary" onClick={() => openView("settings")}>去系统设置对照</button>
        : <button type="button" className="link-button" onClick={() => go(item.target)}>{item.target === "receivables" ? "看应收账款" : "看每月利用率"}</button>}
    </article>)}</div>
  </section>;
}

/** D75, D79, D80 on this page: the department's receivables by overdue band, by owner, unmatched codes and follow-up. */
function Receivables({ review, openView }: { review: DepartmentReview; openView?: (view: "settings" | "projects") => void }) {
  const [allOwners, setAllOwners] = useState(false);
  const summary = review.finance_receivables;
  if (!summary) return <section className="panel department-receivables" id="dept-receivables"><div className="panel-head"><div><h2>应收账款</h2>
    <p>还没有上传财务的《应收账款明细表》。在「项目/商机数据维护」中上传后，这里显示应收账龄、坏账与按销售的逾期应收。</p></div></div></section>;
  const bands: Array<[string, string | null, string]> = [
    ["未到期", summary.normal_amount, "normal"], ["逾期 1–30 天", summary.overdue_1_30_amount, "w1"],
    ["31–60 天", summary.overdue_31_60_amount, "w2"], ["61–90 天", summary.overdue_61_90_amount, "w3"],
    ["91 天以上", summary.overdue_91_plus_amount, "d"],
  ];
  const total = Number(summary.outstanding_amount ?? 0);
  const week = summary.week_change ?? null;
  const owners = allOwners ? summary.by_owner : summary.by_owner.slice(0, 5);
  const followUp = review.payment_follow_up;
  return <section className="panel department-receivables" id="dept-receivables" aria-labelledby="dept-ar-title">
    <div className="panel-head"><div><h2 id="dept-ar-title">应收账款</h2><p>财务周报 · 截至 {summary.report_date} · 已开票、客户尚未支付</p></div>
      <div className="ar-received"><span>本周回款 <b>{week ? wan2(summary.week_received_amount) : wanYuan(summary.week_received_amount)}</b></span><span>本月回款 <b>{week ? wan2(summary.month_received_amount) : wanYuan(summary.month_received_amount)}</b></span><WeekPeriod week={week} /></div></div>
    <div className="ar-body">
      <div className="ar-total"><strong>{week ? wan2(summary.outstanding_amount) : wanYuan(summary.outstanding_amount)}</strong><WeekChangeChip week={week} /><span>{summary.invoices} 张发票待收</span>
        {Number(summary.bad_debt_amount) > 0 && <span className="bad">另有已计提坏账 {wanYuan(summary.bad_debt_amount)}（不在上面合计里{week && week.previous_bad_debt_amount === summary.bad_debt_amount ? "，与上期相同" : ""}）</span>}</div>
      {total > 0 && <div className="aging-bar" role="img" aria-label={bands.map(([label, value]) => `${label} ${wanYuan(value)}`).join("，")}>
        {bands.filter(([, value]) => Number(value) > 0).map(([label, value, tone]) => <i key={label} className={tone} style={{ width: `${Number(value) / total * 100}%` }} title={`${label} ${wanYuan(value)}`} />)}
      </div>}
      {week ? <FinanceWeekChange week={week} weekReceived={summary.week_received_amount} />
        : <ul className="aging-legend">{bands.map(([label, value, tone]) => <li key={label}><i className={tone} />{label}<b className={tone === "d" && Number(value) > 0 ? "bad" : ""}>{wanYuan(value)}</b></li>)}</ul>}
      <div className="ar-columns">
        {summary.by_owner.length > 0 && <div className="table-wrap ar-owners"><table>
          <thead><tr><th>销售</th><th className="num">待收</th><th className="num">其中逾期</th></tr></thead>
          <tbody>{owners.map(item => <tr key={item.owner}>
            <td>{item.crm_owner ?? item.finance_names.join("、")}{item.crm_owner ? <small>{item.finance_names.join("、")}</small> : <small className="warn-text">未对照</small>}</td>
            <td className="num">{wanYuan(item.outstanding_amount)}</td>
            <td className={`num ${Number(item.overdue_amount) > 0 ? "bad" : ""}`}>{wanYuan(item.overdue_amount)}</td>
          </tr>)}
          {summary.by_owner.length > 5 && <tr><td colSpan={3} className="fold-cell"><button type="button" className="link-button" onClick={() => setAllOwners(!allOwners)}>{allOwners ? "只看前 5 位" : `其余 ${summary.by_owner.length - 5} 位 · 展开`}</button></td></tr>}</tbody>
        </table></div>}
        <div className="ar-notes">
          {summary.unmatched_codes.length > 0 && <details className="ar-note">
            <summary><b>{summary.unmatched_codes.length} 个项目代码在系统里对不上</b><span>展开</span></summary>
            <p>这些发票待收 {wanYuan(summary.unmatched_amount)}，已计入上面的合计，但不在任何项目的详情里。CRM 导入这些合同后会自动对上。</p>
            <p className="codes">{summary.unmatched_codes.join("、")}</p>
          </details>}
          {followUp && (followUp.shortfall_projects > 0 || followUp.crm_difference_projects > 0) && <div className="ar-note">
            <b>回款跟进</b>
            <p>{[followUp.shortfall_projects ? `部分到账缺口${followUp.shortfall_amount != null ? ` ${wanYuan(followUp.shortfall_amount)}` : ""}（${followUp.shortfall_projects} 个项目${followUp.overdue_shortfall_projects ? `，${followUp.overdue_shortfall_projects} 个已过预计到账日期` : ""}）` : "没有部分到账的缺口",
              followUp.crm_difference_projects ? `${followUp.crm_difference_projects} 个项目的系统确认与 CRM 回款不一致（提醒）` : ""].filter(Boolean).join("；")}。</p>
            {openView && <button type="button" className="link-button" onClick={() => openView("projects")}>在项目管理中查看</button>}
          </div>}
        </div>
      </div>
    </div>
  </section>;
}

function OperatingCostPanel({ review, canEdit, sectionRef, close, onSaved, reportError }: { review: DepartmentReview; canEdit: boolean; sectionRef: React.RefObject<HTMLElement | null>; close: () => void; onSaved: () => void; reportError: (message: string | null) => void }) {
  const operating = review.operating;
  const thisMonth = new Date().toISOString().slice(0, 7);
  const latestMonth = review.year === Number(thisMonth.slice(0, 4)) ? thisMonth : `${review.year}-12`;
  const [month, setMonth] = useState(review.month || latestMonth);
  const existing = operating.cost_entries.find(entry => entry.month === month);
  const [values, setValues] = useState<Record<CostField, string>>(() => Object.fromEntries(COST_FIELDS.map(f => [f, ""])) as Record<CostField, string>);
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    setValues(Object.fromEntries(COST_FIELDS.map(f => [f, existing ? existing[f] : ""])) as Record<CostField, string>);
    setNotes(existing?.notes ?? "");
  }, [month, existing]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSaving(true); reportError(null);
    try {
      await recordOperatingCost(month, Object.fromEntries(COST_FIELDS.map(f => [f, values[f] === "" ? "0" : values[f]])), notes || null);
      onSaved();
    } catch (err) {
      reportError(errorMessage(err, "经营成本保存失败"));
    } finally {
      setSaving(false);
    }
  }

  return <section className="panel department-costs" ref={sectionRef} aria-labelledby="dept-cost-title">
    <div className="panel-head"><div><h2 id="dept-cost-title">经营成本</h2>
      <p>财务线下提供，按月录入。毛利润 = 经营收入·不含税 − 经营成本，与收入同样截至最近已录成本的月份。{operating.cost_cutoff_month ? `当前截至 ${operating.cost_cutoff_month}。` : "本年度还没有录入。"}</p>
      {operating.missing_cost_months.length > 0 && <p className="cost-missing">未录入的月份：{operating.missing_cost_months.join("、")}（毛利计算中按缺失处理，不按 0 计）</p>}
    </div><button type="button" className="button secondary" onClick={close}>收起</button></div>
    {operating.cost_entries.length > 0 && <div className="table-wrap"><table>
      <thead><tr><th>月份</th>{COST_FIELDS.map(f => <th key={f}>{COST_LABEL[f]}</th>)}<th>合计</th><th>录入人</th></tr></thead>
      <tbody>{operating.cost_entries.map(entry => <tr key={entry.month}><td>{entry.month}</td>
        {COST_FIELDS.map(f => <td key={f}>{money(entry[f])}</td>)}<td><strong>{money(entry.total)}</strong></td><td>{entry.updated_by ?? "—"}</td></tr>)}</tbody>
    </table></div>}
    {canEdit && <form className="department-plan-form" onSubmit={submit}>
      <label>月份<input type="month" value={month} min={`${review.year}-01`} max={latestMonth} required onChange={e => setMonth(e.target.value)} /></label>
      {COST_FIELDS.map(f => <label key={f}>{COST_LABEL[f]}（元）
        <input type="number" min="0" step="0.01" value={values[f]} placeholder="0" onChange={e => setValues({ ...values, [f]: e.target.value })} />
      </label>)}
      <label className="span-2">备注<input value={notes} onChange={e => setNotes(e.target.value)} placeholder="例如：财务 9 月成本报表" /></label>
      <div className="form-actions"><button className="button primary" disabled={saving}>{existing ? `修改 ${month} 成本` : `录入 ${month} 成本`}</button>
        {existing && <small>已由 {existing.updated_by ?? "—"} 录入；再次保存将覆盖，审计日志保留每次录入</small>}</div>
    </form>}
  </section>;
}

function SignalPanel({ review, onChanged }: { review: DepartmentReview; onChanged: () => void }) {
  return <section className="panel department-signals" aria-labelledby="dept-signal-title">
    <div className="panel-head"><div><h2 id="dept-signal-title">策略信号</h2><p>规则给出的建议动作，按优先级排列，附触发依据；是否采纳由部门管理者决定</p></div></div>
    {review.signals.length ? <ol className="signal-list">
      {review.signals.map((signal, index) => <li key={signal.signal} className={`signal ${signal.signal}`}>
        <span className="signal-rank">{index + 1}</span>
        <div><strong>{signal.label}</strong><ul>{signal.evidence.map(item => <li key={item}>{item}</li>)}</ul></div>
      </li>)}
    </ol> : <p className="department-empty">没有触发的策略信号。</p>}
    <StrategyAiPanel notes={review.aiStrategyNotes ?? []} proposals={review.aiStrategyProposals ?? []}
      canApprove={Boolean(review.canApproveStrategy)} onChanged={onChanged} gaps={review.aiStrategyGaps ?? []} history={review.aiStrategyHistory ?? []} />
  </section>;
}

function UtilizationPanel({ review }: { review: DepartmentReview }) {
  const rows = review.utilization_by_month;
  const target = review.plan?.utilization_target_percent != null ? Number(review.plan.utilization_target_percent) : null;
  const top = Math.max(100, target ?? 0, ...rows.map(r => r.utilization_percent));
  const scale = (value: number) => value / top * 85;
  const below = target != null ? rows.filter(row => row.utilization_percent < target) : [];
  const over = rows.filter(row => row.utilization_percent > 100);
  const monthLabel = (month: string) => `${Number(month.slice(5))} 月`;
  const notes = [
    target != null ? (below.length ? `${below.map(row => `${monthLabel(row.month)}（${row.utilization_percent}%）`).join("、")}低于目标` : "每个月都达到目标") : "",
    over.length ? `${over.map(row => monthLabel(row.month)).join("、")}超过 100%` : "",
  ].filter(Boolean);
  return <section className="panel department-utilization" id="dept-utilization" aria-labelledby="dept-util-title">
    <div className="panel-head"><div><h2 id="dept-util-title">每月产能利用率与在岗人数</h2><p>当月项目工时 ÷（在岗人数 × 工作日 × 每日标准小时），内部代码不计入{target != null ? `；虚线为目标 ${target}%` : ""}</p></div></div>
    {rows.length === 0 ? <p className="department-empty">本年度还没有工时数据。</p> : <>
      <div className="util-chart" role="img" aria-label={`${review.year} 年各月利用率：${rows.map(row => `${monthLabel(row.month)} ${row.utilization_percent}%`).join("，")}`}
        style={{ gridTemplateColumns: `repeat(${rows.length}, minmax(0, 1fr))` }}>
        {target != null && <i className="util-target" style={{ bottom: `${scale(target)}%` }} />}
        {rows.map(row => {
          const low = target != null && row.utilization_percent < target;
          return <div key={row.month} className={`util-col ${low ? "low" : ""}`} title={`${row.month}：${row.utilization_percent}%（${row.active_employees} 人）`}>
            <span>{row.utilization_percent}</span><i style={{ height: `${scale(row.utilization_percent)}%` }} />
          </div>;
        })}
      </div>
      <div className="util-axis" style={{ gridTemplateColumns: `repeat(${rows.length}, minmax(0, 1fr))` }}>{rows.map(row => <span key={row.month}>{monthLabel(row.month)}</span>)}</div>
      <div className="util-axis people" style={{ gridTemplateColumns: `repeat(${rows.length}, minmax(0, 1fr))` }}>{rows.map((row, index) => <span key={row.month}>{row.active_employees}{index === 0 ? " 人" : ""}</span>)}</div>
      {notes.length > 0 && <p className="util-note">{notes.join("；")}。</p>}
    </>}
  </section>;
}
