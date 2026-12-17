import { useEffect, useState } from "react";
import type { MarginCase, ProjectDetail, ProjectMargin } from "../types";
import { baseCaseText, marginTone, percentText, trendGeometry } from "./marginModel";

const yuan = (value: string | number | null | undefined) => value == null || value === ""
  ? "—"
  : new Intl.NumberFormat("zh-CN", { style: "currency", currency: "CNY", minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(value));

const CATEGORIES: Array<[keyof NonNullable<ProjectMargin["cost_breakdown"]>, string]> = [
  ["labor_cost_amount", "工资及社保公积金"], ["travel_cost_amount", "差旅费"], ["outsourcing_cost_amount", "外包成本"],
  ["entertainment_cost_amount", "业务招待费"], ["rent_cost_amount", "房租费"], ["business_cost_amount", "商务费用"], ["other_cost_amount", "其他成本"]
];
const CASES: Array<["optimistic" | "base" | "cautious", string, string]> = [
  ["optimistic", "乐观", "按剩余预算人天"], ["base", "基准", ""], ["cautious", "保守", "基准 × 已有的超支倍数"]
];

function Margin({ value }: { value: number | null | undefined }) {
  return <strong className={`margin-value ${marginTone(value)}`}>{percentText(value)}</strong>;
}

/** D96, R6: the receipts-basis margin month by month — actual snapshots solid, the forecast dashed — with a table view. */
function Trend({ margin }: { margin: ProjectMargin }) {
  const [table, setTable] = useState(false);
  const width = 560, height = 120;
  const chart = trendGeometry(margin.trend, width, height);
  const forecast = margin.trend.filter(p => p.kind === "forecast");
  if (!chart) return <p className="muted margin-trend-empty">暂无走势：再导入一期成本表，或维护计划结束日期与回款节点后可以推算。</p>;
  const first = chart.points[0], last = chart.points[chart.points.length - 1];
  const lowest = chart.points.reduce((low, p) => p.value < low.value ? p : low, first);
  return <div className="margin-trend">
    <div className="margin-trend-head"><span>当前毛利率走势（回款口径）</span>
      <span className="chart-legend"><span><i className="actual" />实际</span><span><i className="forecast" />推算</span></span>
      <button type="button" className="link-button" aria-expanded={table} onClick={() => setTable(!table)}>{table ? "看图" : "按月查看"}</button></div>
    {table ? <div className="table-wrap"><table className="margin-table">
      <thead><tr><th>月份</th><th></th><th>累计回款</th><th>累计成本</th><th>当前毛利率</th></tr></thead>
      <tbody>{margin.trend.map(p => <tr key={`${p.kind}-${p.month}`}><td>{p.month}</td><td>{p.kind === "actual" ? "实际" : "推算"}</td>
        <td>{yuan(p.received_amount)}</td><td>{yuan(p.cost_amount)}</td><td className={marginTone(p.margin_percent)}>{percentText(p.margin_percent)}</td></tr>)}</tbody>
    </table></div>
      : <svg className="margin-chart" viewBox={`0 0 ${width} ${height}`} role="img"
        aria-label={`当前毛利率从 ${first.month} 的 ${percentText(first.value)} 到 ${last.month} 的 ${percentText(last.value)}`}>
        <line className="zero" x1={0} x2={width} y1={chart.zero} y2={chart.zero} />
        <text className="zero-label" x={width} y={chart.zero - 4} textAnchor="end">0%</text>
        {chart.actual && <path className="actual" d={chart.actual} />}
        {forecast.length > 0 && <path className="forecast" d={chart.forecast} />}
        {chart.points.map(p => <circle key={`${p.kind}-${p.month}`} className={p.kind} cx={p.x} cy={p.y} r={p.kind === "actual" ? 4 : 3}>
          <title>{`${p.month} ${p.kind === "actual" ? "实际" : "推算"} ${percentText(p.value)}`}</title></circle>)}
      </svg>}
    {!table && <div className="margin-chart-axis"><span>{first.month} {percentText(first.value)}</span><span>{lowest !== first && lowest !== last ? `最低 ${lowest.month} ${percentText(lowest.value)}` : ""}</span><span>{last.month} {percentText(last.value)}</span></div>}
  </div>;
}

/** D97, R4: the manager's estimate of the person-days still needed, with a reason; empty withdraws it. */
function EstimateForm({ margin, saving, save, cancel }: { margin: ProjectMargin; saving: boolean;
  save: (days: string | null, reason: string) => Promise<void>; cancel: () => void }) {
  const [days, setDays] = useState(margin.estimate?.remaining_person_days ?? "");
  const [reason, setReason] = useState("");
  const withdraw = days.trim() === "";
  return <form className="margin-estimate-form" onSubmit={event => { event.preventDefault(); void save(withdraw ? null : days.trim(), reason); }}>
    <label><span>从今天起还需要</span><input type="number" min="0" step="0.5" inputMode="decimal" value={days} onChange={event => setDays(event.target.value)} placeholder="留空为取消估算" /><span>人天</span></label>
    <label className="grow"><span>原因</span><input value={reason} maxLength={500} required minLength={2} onChange={event => setReason(event.target.value)} placeholder="例如：客户追加两个模块" /></label>
    <div className="form-actions"><button type="submit" className="button primary" disabled={saving || reason.trim().length < 2}>{withdraw ? "取消估算" : "保存估算"}</button>
      <button type="button" className="button secondary" onClick={cancel}>取消</button></div>
  </form>;
}

/** D102: the sheet is filled in by hand — say which sheet left this project out or blank, instead of a margin. */
export function costStatusText(project: ProjectDetail): string | null {
  const status = project.project_cost_status;
  if (!status || project.project_margin) return null;
  if (status.status === "notEntered") return `财务成本表（截至 ${status.listed_cutoff_date}）列出了本项目，但没有录入成本，暂不计算毛利率。`;
  if (status.status === "notListed" && project.contract_count > 0) return `已上传的财务成本表（最新截至 ${status.latest_sheet_cutoff_date}）都没有列出本项目，暂不计算毛利率。`;
  return null;  // entered or stale with the margin hidden (no FINANCE): show nothing
}

/** 概览 · 成本与毛利 (D95–D102): two margins side by side, the three forecast cases, how they were made, the trend. */
/** D111: where the 基线毛利率 comes from and how far the base forecast is from it (a reference, never an alert). */
export function baselineGapText(margin: ProjectMargin): string {
  const source = margin.baseline_margin_source === "project" ? "项目调整" : "部门默认";
  const gap = margin.forecast_vs_baseline_points;
  if (gap == null) return source;
  if (Math.abs(gap) < 0.005) return `${source} · 预计完工与基线持平`;
  return `${source} · 预计完工${gap > 0 ? "高于" : "低于"}基线 ${Math.abs(gap).toFixed(2)} 个百分点`;
}

export function MarginCard({ project, saving, estimate }: { project: ProjectDetail; saving: boolean;
  estimate?: (days: string | null, reason: string) => Promise<void> }) {
  const margin = project.project_margin;
  const [editing, setEditing] = useState(false);
  const [detail, setDetail] = useState(false);
  const estimateId = margin?.estimate?.estimate_id;
  useEffect(() => { setEditing(false); }, [estimateId]);  // closes once the estimate is saved; stays open on failure
  if (!margin) {
    const text = costStatusText(project);
    return text ? <section className="detail-card margin-card margin-card-empty" aria-label="成本与毛利">
      <h3>成本与毛利</h3><span className="muted">{text}</span></section> : null;
  }
  const breakdown = margin.cost_breakdown;
  const caseText = (item: MarginCase) => item.remaining_person_days == null ? "—"
    : `剩余 ${Number(item.remaining_person_days).toFixed(1)} 人天 · ${yuan(item.remaining_cost_amount)}`;
  return <section className="detail-card margin-card" aria-labelledby="detail-margin-title">
    <div className="detail-card-head"><h3 id="detail-margin-title">成本与毛利</h3>
      <small>财务成本表截至 {margin.cutoff_date} · 收入 ÷ (1+{margin.tax_rate_percent}%) 去税</small></div>
    <div className="margin-figures">
      <div className="detail-figure"><span>已发生成本</span><strong>{yuan(margin.incurred_cost_amount)}</strong>
        <small>同期已回款 {yuan(margin.received_at_cutoff_amount)}</small></div>
      <div className="detail-figure"><span>当前毛利率 · 回款口径</span><Margin value={margin.current_margin_percent} />
        <small>（已回款去税 − 已发生成本）÷ 已回款去税</small></div>
      <div className="detail-figure"><span>预计完工毛利率 · 基准</span><Margin value={margin.forecast_margin_percent} />
        <small>{margin.margin_ceiling_percent != null ? `即使不再发生成本最多 ${percentText(margin.margin_ceiling_percent)}` : "没有完工口径"}</small></div>
      {margin.baseline_margin_percent != null ? <div className="detail-figure"><span>基线毛利率 · 目标参考</span>
        <strong className="margin-value">{percentText(margin.baseline_margin_percent)}</strong>
        <small>{baselineGapText(margin)}</small></div> : null}
    </div>

    {margin.forecast_margin_percent != null || margin.forecast.base.remaining_person_days != null ? <div className="margin-cases" role="table" aria-label="预计完工三档">
      {CASES.map(([key, label, how]) => <div role="row" key={key} className={key === "base" ? "base" : ""}>
        <span role="cell" className="case-name">{label}</span>
        <span role="cell" className="case-how">{key === "base" ? baseCaseText(margin) : how}</span>
        <span role="cell">{caseText(margin.forecast[key])}</span>
        <span role="cell" className={`case-margin ${marginTone(margin.forecast[key].margin_percent)}`}>{percentText(margin.forecast[key].margin_percent)}</span>
      </div>)}
    </div> : null}

    <p className="margin-basis">剩余成本 = 剩余人天 × 人工成本单价 × (1 + 非人工成本比例)；单价按{margin.rate_basis === "department" ? "部门平均（工时不全）" : margin.rate_basis === "project" ? "本项目：工资及社保公积金 ÷ 截止日期前已填报人天" : "—"}
      {breakdown?.labor_rate_amount ? `，${yuan(breakdown.labor_rate_amount)} / 人天，非人工成本比例 ${percentText(breakdown.non_labor_ratio_percent)}` : ""}。</p>
    {margin.notes.length > 0 && <ul className="margin-notes">{margin.notes.map(note => <li key={note}>{note}</li>)}</ul>}

    <div className="margin-estimate">
      {margin.estimate?.remaining_person_days != null
        ? <span>项目经理估算：从 {margin.estimate.estimated_on} 起还需 <b>{Number(margin.estimate.remaining_person_days).toFixed(1)} 人天</b>（{margin.estimate.reason}，{margin.estimate.estimated_by}）</span>
        : <span className="muted">基准档按系统估算{margin.estimate ? `（${margin.estimate.estimated_by} 于 ${margin.estimate.estimated_on} 取消了估算：${margin.estimate.reason}）` : ""}</span>}
      {estimate && !editing && <button type="button" className="button secondary" disabled={saving} onClick={() => setEditing(true)}>{margin.estimate?.remaining_person_days != null ? "修改估算" : "录入预计剩余人天"}</button>}
    </div>
    {estimate && editing && <EstimateForm margin={margin} saving={saving} save={estimate} cancel={() => setEditing(false)} />}

    <Trend margin={margin} />

    {breakdown && <div className="margin-breakdown">
      <button type="button" className="link-button" aria-expanded={detail} onClick={() => setDetail(!detail)}>{detail ? "收起成本明细" : `成本明细（${margin.snapshot_count} 期）`}</button>
      {detail && <div className="margin-breakdown-body">
        <dl>{CATEGORIES.filter(([key]) => Number(breakdown[key] ?? 0) !== 0).map(([key, label]) => <div key={key}><dt>{label}</dt><dd>{yuan(breakdown[key] as string | null)}</dd></div>)}</dl>
        {breakdown.periods.length > 1 && <dl>{breakdown.periods.map(period => <div key={period.cutoff_date}><dt>截至 {period.cutoff_date}</dt>
          <dd>{period.period_cost_amount == null ? "第一期" : `本期 ${yuan(period.period_cost_amount)}`}</dd></div>)}</dl>}
      </div>}
    </div>}
  </section>;
}
