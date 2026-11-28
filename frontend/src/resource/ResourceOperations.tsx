// 资源运营监控 (v1.53 redesign): this month's capacity first, then the health findings, then each person's load as
// one row (busiest first), where the people go by project, the forecast's state and, folded, the method.
import { useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";
import { MonthPicker } from "../components/MonthPicker";
import type { ResourceHealthResponse, ResourceHealthStatus } from "../department/types";
import { forecastCell, forecastEnabled, forecastOutputLines, type LoadForecastResult } from "../loadForecast";
import type { ResourceOperationRow, ResourceOperationsResponse } from "../types";
import { ALLOCATION_TONE, HEALTH_WORDS, byUtilization, capacity, capacityConclusion, healthItems, projectConcentration } from "./overview";
import "./resource.css";

type Filter = "all" | "hot" | "available" | ResourceHealthStatus;
const FOLD_AT = 10;
const n = (value: string | number | null | undefined) => { const parsed = Number(value ?? 0); return Number.isFinite(parsed) ? parsed : 0; };
const oneDecimal = (value: number) => value.toLocaleString("zh-CN", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const hoursToDays = (value?: string | null) => value == null || value === "" ? "—" : (Number(value) / 8).toFixed(2);

export function ResourceOperations({ data, health, forecast, loading, month, setMonth, periodMode, setPeriodMode, startMonth, setStartMonth, endMonth, setEndMonth, employeeInput, setEmployeeInput, submitEmployeeSearch, clearEmployeeSearch, openProject, loadMore }: {
  data: ResourceOperationsResponse | null;
  health: ResourceHealthResponse | null;
  forecast: LoadForecastResult | null;
  loading: boolean;
  month: string;
  setMonth: (value: string) => void;
  periodMode: "month" | "range";
  setPeriodMode: (value: "month" | "range") => void;
  startMonth: string;
  setStartMonth: (value: string) => void;
  endMonth: string;
  setEndMonth: (value: string) => void;
  employeeInput: string;
  setEmployeeInput: (value: string) => void;
  submitEmployeeSearch: (event: FormEvent) => void;
  clearEmployeeSearch: () => void;
  openProject: (projectNumber: string) => void;
  loadMore: () => Promise<void>;
}) {
  const [filter, setFilter] = useState<Filter>("all");
  const [expanded, setExpanded] = useState(false);
  useEffect(() => { setFilter("all"); setExpanded(false); }, [health, data?.meta.start_month, data?.meta.end_month]);
  const monthMode = periodMode === "month";
  const rows = data?.data ?? [];
  const healthByEmployee = useMemo(() => new Map((health?.data ?? []).map(row => [row.employee_id ?? row.employee_name, row])), [health]);
  const healthOf = (row: ResourceOperationRow) => healthByEmployee.get(row.employee_id ?? row.employee_name) ?? healthByEmployee.get(row.employee_name);
  const forecastByEmployee = useMemo(() => new Map((forecast?.data ?? []).map(row => [row.employee_id ?? row.employee_name, row])), [forecast]);
  const showForecast = forecastEnabled(forecast);
  const cap = data ? capacity(data, monthMode) : null;
  const items = monthMode ? healthItems(health, rows) : [];
  const concentration = projectConcentration(rows);
  const sorted = byUtilization(rows);
  const filtered = sorted.filter(row => filter === "all" ? true
    : filter === "hot" ? row.allocation_status === "本月负荷过高"
      : filter === "available" ? n(row.available_person_days) > 0
        : healthOf(row)?.statuses.includes(filter));
  const visible = filter === "all" && !expanded ? filtered.slice(0, FOLD_AT) : filtered;
  const top = Math.max(140, ...rows.map(row => n(row.utilization_percent)));
  const pick = (next: Filter) => { setFilter(next); setExpanded(false); };
  const chips: Array<{ key: Filter; label: string; count: number; tone?: string }> = [
    { key: "all", label: "全部", count: rows.length },
    { key: "hot", label: "负荷过高", count: rows.filter(row => row.allocation_status === "本月负荷过高").length, tone: "hot" },
    ...(monthMode ? items.filter(item => item.status !== "first_month").map(item => ({ key: item.status as Filter, label: HEALTH_WORDS[item.status], count: health?.summary[item.status] ?? 0 })) : []),
    { key: "available", label: "可调剂", count: cap?.availablePeople.length ?? 0, tone: "free" },
  ];
  const calendarNotes = [
    data?.meta.holiday_excluded_days ? `已扣公休 ${data.meta.holiday_excluded_days} 天` : "",
    data?.meta.makeup_workdays ? `含补班 ${data.meta.makeup_workdays} 天` : "",
    data && !data.meta.calendar_available ? "节假日订阅暂不可用，按周末排除" : "",
  ].filter(Boolean).join("，");
  const period = data ? (monthMode ? `${data.meta.month.slice(0, 4)} 年 ${Number(data.meta.month.slice(5))} 月` : `${data.meta.start_month} 至 ${data.meta.end_month}`) : "";

  return <div className="resource-page">
    <section className="resource-toolbar" aria-label="统计范围">
      <p>{period}{data ? ` · ${data.meta.working_days} 个工作日${calendarNotes ? `（${calendarNotes}）` : ""}` : ""}{data?.meta.employee_name ? ` · 人员：${data.meta.employee_name}` : ""}</p>
      <div className="resource-controls">
        <select value={periodMode} aria-label="选择统计周期" onChange={event => {
          const nextMode = event.target.value as "month" | "range";
          setPeriodMode(nextMode);
          if (nextMode === "range" && !startMonth && !endMonth) { setStartMonth(month); setEndMonth(month); }
        }}><option value="month">按单月</option><option value="range">按时间范围</option></select>
        {monthMode ? <MonthPicker value={month} onChange={setMonth} label="选择资源运营监控月份" />
          : <span className="resource-month-range"><MonthPicker value={startMonth} onChange={setStartMonth} label="选择资源投入开始月份" /><span>至</span><MonthPicker value={endMonth} onChange={setEndMonth} label="选择资源投入结束月份" /></span>}
        <form className="resource-search" onSubmit={submitEmployeeSearch}>
          <input value={employeeInput} onChange={event => setEmployeeInput(event.target.value)} placeholder="输入姓名" aria-label="按人员姓名筛选" />
          <button type="submit" className="button secondary">查询</button>
          {data?.meta.employee_name && <button type="button" className="link-button" onClick={clearEmployeeSearch}>清除</button>}
        </form>
      </div>
    </section>

    {loading && !data ? <section className="panel"><p className="resource-loading">正在汇总资源数据…</p></section> : !rows.length ? <section className="panel"><p className="resource-loading">该筛选条件下暂无已导入员工工时，无法生成资源安排分析。</p></section> : cap && <>
      <section className="panel resource-capacity" aria-labelledby="resource-capacity-title">
        <div className="capacity-head">
          <div><h2 id="resource-capacity-title">{monthMode ? "本月产能" : "期间投入"}</h2>
            <div className="capacity-figure"><strong>{cap.utilization != null ? `${oneDecimal(cap.utilization)}%` : "—"}</strong>
              <span>{cap.capacity != null ? `投入 ${oneDecimal(cap.reported)} / 产能 ${oneDecimal(cap.capacity)} 人天（${cap.people} 人 × ${data!.meta.working_days} 天）` : `在岗月均利用率 · 投入 ${oneDecimal(cap.reported)} 人天`}</span></div></div>
          <dl className="capacity-side">
            <div><dt>可调剂{monthMode ? "" : "（按期末月）"}</dt><dd className={cap.available > 0 && cap.available < 20 ? "warn" : ""}>{oneDecimal(cap.available)} 人天</dd>
              <dd className="note">{cap.availablePeople.length ? `${cap.availablePeople.slice(0, 3).map(row => row.employee_name).join("、")}${cap.availablePeople.length > 3 ? " 等" : ""}` : "没有可调剂的人"}</dd></div>
            <div><dt>加班</dt><dd>{oneDecimal(cap.overtime)} 人天</dd><dd className="note">{cap.overtime > 0 ? `占投入 ${(cap.overtime / Math.max(cap.reported, 1) * 100).toFixed(1)}%` : "无人加班"}</dd></div>
          </dl>
        </div>
        <div className="allocation-bar" role="img" aria-label={`${cap.people} 人的调剂状态：${cap.counts.map(item => `${item.status} ${item.count} 人`).join("，")}`}>
          {cap.counts.map(item => <i key={item.status} className={ALLOCATION_TONE[item.status]} style={{ flexGrow: item.count }} />)}
        </div>
        <ul className="allocation-legend">{cap.counts.map(item => <li key={item.status}><i className={ALLOCATION_TONE[item.status]} />{item.status} <b>{item.count} 人</b></li>)}</ul>
        <p className="capacity-note">{capacityConclusion(cap)}{cap.partial ? "（按已加载的人员统计）" : ""}</p>
        {!monthMode && <p className="capacity-hint">跨月查询：调剂建议按 {data!.meta.end_month} 判定，利用率只算有工时的月份；资源健康请按单月查看。</p>}
      </section>

      {items.length > 0 && <section className="panel resource-attention" aria-labelledby="resource-attention-title">
        <div className="panel-head"><div><h2 id="resource-attention-title">需要关注 {items.length} 件</h2><p>资源健康按单月评估；阈值在系统设置的运营口径中维护</p></div></div>
        <div className="attention-grid">{items.map(item => <article key={item.status}>
          <div className="attention-title"><h3>{item.title}</h3><span className={`attention-badge ${item.tone}`}>{item.badge}</span></div>
          {item.lines.length > 1 ? <ul>{item.lines.map(line => <li key={line}>{line}</li>)}</ul> : <p>{item.lines[0]}</p>}
          {item.status !== "first_month" && <button type="button" className="button secondary" onClick={() => { pick(item.status); document.getElementById("resource-people")?.scrollIntoView({ block: "start", behavior: "smooth" }); }}>只看这 {health?.summary[item.status] ?? 0} 人</button>}
        </article>)}</div>
      </section>}

      <section className="panel resource-people" id="resource-people" aria-labelledby="resource-people-title">
        <div className="people-head">
          <div><h2 id="resource-people-title">人员负荷 {rows.length} 人</h2><p>按利用率从高到低；竖线为 100%。点项目代码打开项目详情</p></div>
          <div className="people-chips" role="group" aria-label="按状态筛选">{chips.map(chip => <button key={chip.key} type="button" className={filter === chip.key ? "active" : ""} disabled={chip.count === 0} onClick={() => pick(chip.key)}>
            {chip.tone && <i className={chip.tone} aria-hidden="true" />}{chip.label} {chip.count}</button>)}</div>
        </div>
        <div className="people-table-wrap"><div className="people-grid" role="table" aria-label="人员负荷">
          <div className="people-row head" role="row"><span role="columnheader">人员</span><span role="columnheader">利用率</span><span role="columnheader" className="num">{monthMode ? "本月投入" : "期间投入"}</span><span role="columnheader">项目</span><span role="columnheader">状态</span></div>
          {visible.map(row => {
            const util = n(row.utilization_percent);
            const state = healthOf(row);
            const cell = showForecast ? forecastCell(forecastByEmployee.get(row.employee_id ?? row.employee_name) ?? forecastByEmployee.get(row.employee_name)) : null;
            const projects = row.assignments.filter(item => !item.is_internal_nonproject);
            const shownProjects = projects.slice(0, 3);
            return <div className="people-row" role="row" key={`${row.employee_id}-${row.employee_name}`}>
              <span role="cell"><b>{row.employee_name}</b>{(row.total_months ?? 1) > 1 && <small>在岗 {row.present_months}/{row.total_months} 个月</small>}</span>
              <span role="cell" className="util-cell"><span className="util-track"><i className={ALLOCATION_TONE[row.allocation_status]} style={{ width: `${Math.min(100, util / top * 100)}%` }} /><b style={{ left: `${100 / top * 100}%` }} /></span><strong>{util.toFixed(1)}%</strong></span>
              <span role="cell" className="num">{n(row.reported_person_days).toFixed(1)} 人天{n(row.overtime_person_days) > 0 && <small className="warn-text">加班 {n(row.overtime_person_days).toFixed(1)}</small>}</span>
              <span role="cell" className="project-chips">{shownProjects.map(item => <button key={item.project_number} type="button" onClick={() => void openProject(item.project_number)}>{item.project_number}<small>{n(item.reported_person_days).toFixed(1)}</small></button>)}
                {projects.length > shownProjects.length && <small>另 {projects.length - shownProjects.length} 个</small>}
                {!projects.length && <small>无项目</small>}</span>
              <span role="cell" className="state-cell"><em className={`alloc-tag ${ALLOCATION_TONE[row.allocation_status]}`}>{row.allocation_status}</em>
                {n(row.available_person_days) > 0 && <small>可调剂 {n(row.available_person_days).toFixed(1)} 人天{n(row.basis_internal_person_days ?? row.internal_nonproject_person_days) > 0 ? "（含内部工时）" : ""}</small>}
                {state && state.statuses.filter(status => status !== "healthy").map(status => <small key={status} title={state.reasons.join("\n")}>{HEALTH_WORDS[status]}{status === "overloaded" ? ` ${state.consecutive_overload_months} 个月` : status === "fragmented" ? ` ${state.concurrent_project_count} 个` : ""}</small>)}
                {(row.total_months ?? 1) > 1 && (row.overload_months ?? 0) > 0 && <small className="warn-text">{row.overload_months} 个月超过过载线</small>}
                {cell?.main && <small>{cell.main}</small>}{cell?.detail && <small>{cell.detail}</small>}</span>
            </div>;
          })}
          {!visible.length && <p className="resource-loading">已加载的人员中没有符合条件的{data?.meta.next_cursor ? "，可加载更多人员后再看" : ""}</p>}
        </div></div>
        {filter === "all" && !expanded && filtered.length > FOLD_AT && <div className="people-more"><button type="button" className="button secondary" onClick={() => setExpanded(true)}>其余 {filtered.length - FOLD_AT} 人 · 展开</button></div>}
        {data?.meta.next_cursor && <div className="people-more"><button type="button" className="button secondary" onClick={() => void loadMore()}>加载更多人员</button></div>}
      </section>

      <div className="resource-columns">
        {concentration.list.length > 0 && <section className="panel resource-projects" aria-labelledby="resource-projects-title">
          <div className="panel-head"><div><h2 id="resource-projects-title">人力集中在哪些项目</h2><p>{monthMode ? "本月" : "期间内"}投入最多的 {concentration.list.length} 个项目，占全部门项目投入 {concentration.share.toFixed(1)}%</p></div></div>
          <ul className="project-bars">{concentration.list.map(item => <li key={item.code}>
            <button type="button" className="link-button" onClick={() => void openProject(item.code)}>{item.code}</button>
            <span className="project-track"><i style={{ width: `${item.days / concentration.list[0].days * 100}%` }} /></span>
            <span className="num">{oneDecimal(item.days)} 人天 · {item.people} 人</span>
          </li>)}</ul>
          <p className="resource-note">这几个项目快结束时，是释放人的主要来源；结束日期见项目管理。</p>
        </section>}
        <ForecastCard forecast={forecast} minMonths={n((data?.baseline as unknown as Record<string, string> | undefined)?.forecast_min_history_months) || 12}
          minPersonMonths={n((data?.baseline as unknown as Record<string, string> | undefined)?.forecast_min_person_months) || 600} />
      </div>

      <details className="panel resource-method-panel">
        <summary><span><b>计算口径</b><small>利用率、调剂建议、资源健康和跨月查询怎么算</small></span><span className="collapsible-toggle" /></summary>
        <ul>
          <li>统计范围：{data!.meta.start_date} 至 {data!.meta.end_date}，{data!.meta.working_days} 个工作日，基线 {hoursToDays(data!.meta.baseline_hours)} 人天{calendarNotes ? `（${calendarNotes}）` : ""}。</li>
          <li>{data!.meta.recommendation_limitations}</li>
          <li>资源健康按单月评估：持续过载、加班占比高、同期项目过多或利用率过低；阈值在系统设置的运营口径中维护，首次出现工时的月份不判闲置。</li>
          <li>跨月查询：调剂建议、可调剂人天按区间最后一个月判定（只有当下才能调剂）；利用率只算有工时的月份，没有工时的月份不算闲置。</li>
        </ul>
      </details>
    </>}
  </div>;
}

function ForecastCard({ forecast, minMonths, minPersonMonths }: { forecast: LoadForecastResult | null; minMonths: number; minPersonMonths: number }) {
  const model = forecast?.model;
  const enabled = forecastEnabled(forecast);
  const badge = !forecast ? "暂不可用" : !model ? "尚未训练" : enabled ? "已启用" : forecast.status === "insufficient_data" ? "数据还不够" : "回测未达门槛";
  return <section className="panel resource-forecast" aria-labelledby="resource-forecast-title">
    <div className="panel-head"><div><h2 id="resource-forecast-title">下月负荷预测</h2></div><span className={`alloc-tag ${enabled ? "free" : "none"}`}>{badge}</span></div>
    <div className="forecast-body">
      {enabled
        ? <p>已启用：{forecastOutputLines(forecast).filter(line => line.enabled).map(line => line.label).join("、")}，预计 {forecast?.target_month}；每人的预测写在人员负荷的状态里。</p>
        : <p>系统每月初用上月工时自动训练、回测，达到门槛才显示预测。{forecast?.status === "insufficient_data" ? "现在历史数据还不够：" : ""}</p>}
      {model && forecast?.status === "insufficient_data" && <div className="forecast-gates">
        <div><span>有工时的月份</span><b>{model.history_months} / {minMonths} 个月</b><i><em style={{ width: `${Math.min(100, model.history_months / minMonths * 100)}%` }} /></i></div>
        <div><span>「人 × 月」样本</span><b>{model.person_months} / {minPersonMonths}</b><i><em style={{ width: `${Math.min(100, model.person_months / minPersonMonths * 100)}%` }} /></i></div>
      </div>}
      {model && !enabled && forecast?.status !== "insufficient_data" && <ul>{forecastOutputLines(forecast).map(line => <li key={line.label}>{line.label}：{line.reason}</li>)}</ul>}
      <small>{model ? `模型版本 ${model.version}，数据截至 ${model.data_cutoff_month}。` : forecast?.message ?? ""}预测只用于提前安排工作，不用于排班和绩效评价。</small>
    </div>
  </section>;
}
