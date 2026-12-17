// 资源运营监控 (v1.53 redesign; v1.74.0 layout): the month's conclusion with its figures first; then each person's
// load as one row (busiest first), filtered by the health findings, beside who can be moved, where the people go by
// project and the forecast's state; the method folded last.
import { useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";
import { MonthPicker } from "../components/MonthPicker";
import type { ResourceHealthResponse, ResourceHealthStatus } from "../department/types";
import { forecastCell, forecastEnabled, forecastOutputLines, type LoadForecastResult } from "../loadForecast";
import type { ResourceOperationRow, ResourceOperationsResponse } from "../types";
import { ALLOCATION_TONE, HEALTH_WORDS, byUtilization, capacity, conclusionParts, healthItems, projectConcentration } from "./overview";
import "./resource.css";

type Filter = "all" | "hot" | "available" | ResourceHealthStatus;
const FOLD_AT = 10;
const PROJECTS_SHOWN = 2;
const CHIP_WORDS: Partial<Record<ResourceHealthStatus, string>> = { first_month: "首次出现" };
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
  const top = Math.max(140, ...rows.map(row => n(row.utilization_percent)));
  const pick = (next: Filter) => { setFilter(next); setExpanded(false); };
  const showOnly = (next: Filter) => { pick(next); document.getElementById("resource-people")?.scrollIntoView({ block: "start", behavior: "smooth" }); };
  // Each tab counts the people it shows (the health summary counts each person once, by the first status; v1.74.0).
  const matches = (row: ResourceOperationRow, key: Filter) => key === "all" ? true
    : key === "hot" ? row.allocation_status === "本月负荷过高"
      : key === "available" ? n(row.available_person_days) > 0
        : Boolean(healthOf(row)?.statuses.includes(key));
  const chips: Array<{ key: Filter; label: string; count: number; tone?: string }> = [
    { key: "all", label: "全部", count: rows.length },
    { key: "hot", label: "负荷过高", count: rows.filter(row => matches(row, "hot")).length, tone: "hot" },
    ...(monthMode ? items.map(item => ({ key: item.status as Filter, label: CHIP_WORDS[item.status] ?? HEALTH_WORDS[item.status],
      count: rows.filter(row => matches(row, item.status)).length, tone: item.tone === "bad" ? "hot" : item.tone === "warn" ? "high" : "ok" })) : []),
    { key: "available", label: "可调剂", count: cap?.availablePeople.length ?? 0, tone: "free" },
  ];
  const filtered = sorted.filter(row => matches(row, filter));
  const visible = filter === "all" && !expanded ? filtered.slice(0, FOLD_AT) : filtered;
  const picked = items.find(item => item.status === filter);
  const conclusion = cap ? conclusionParts(cap, false) : null;
  const calendarNotes = [
    data?.meta.holiday_excluded_days ? `已扣公休 ${data.meta.holiday_excluded_days} 天` : "",
    data?.meta.makeup_workdays ? `含补班 ${data.meta.makeup_workdays} 天` : "",
    data && !data.meta.calendar_available ? "节假日订阅暂不可用，按周末排除" : "",
  ].filter(Boolean).join("，");
  const period = data ? (monthMode ? `${data.meta.month.slice(0, 4)} 年 ${Number(data.meta.month.slice(5))} 月` : `${data.meta.start_month} 至 ${data.meta.end_month}`) : "";

  return <div className="resource-page">
    <section className="resource-toolbar" aria-label="统计范围">
      <p>{period}{data ? ` · ${data.meta.working_days} 个工作日${calendarNotes ? `（${calendarNotes}）` : ""}` : ""}{data && rows.length && !data.meta.employee_name ? ` · 纳入监控 ${rows.length}${data.meta.next_cursor ? "+" : ""} 人` : ""}{data?.meta.employee_name ? ` · 人员：${data.meta.employee_name}` : ""}</p>
      <div className="resource-controls">
        <div className="resource-period" role="group" aria-label="选择统计周期">
          {(["month", "range"] as const).map(mode => <button key={mode} type="button" aria-pressed={periodMode === mode} className={periodMode === mode ? "active" : ""} onClick={() => {
            setPeriodMode(mode);
            if (mode === "range" && !startMonth && !endMonth) { setStartMonth(month); setEndMonth(month); }
          }}>{mode === "month" ? "按单月" : "按时间范围"}</button>)}
        </div>
        {monthMode ? <MonthPicker value={month} onChange={setMonth} label="选择资源运营监控月份" />
          : <span className="resource-month-range"><MonthPicker value={startMonth} onChange={setStartMonth} label="选择资源投入开始月份" /><span>至</span><MonthPicker value={endMonth} onChange={setEndMonth} label="选择资源投入结束月份" /></span>}
        <form className="resource-search" onSubmit={submitEmployeeSearch}>
          <input value={employeeInput} onChange={event => setEmployeeInput(event.target.value)} placeholder="按姓名查找" aria-label="按人员姓名筛选" />
          <button type="submit" className="button secondary">查询</button>
          {data?.meta.employee_name && <button type="button" className="link-button" onClick={clearEmployeeSearch}>清除</button>}
        </form>
      </div>
    </section>

    {loading && !data ? <section className="panel"><p className="resource-loading">正在汇总资源数据…</p></section> : !rows.length ? <section className="panel"><p className="resource-loading">该筛选条件下暂无已导入员工工时，无法生成资源安排分析。</p></section> : cap && <>
      <section className="panel resource-capacity" aria-label={monthMode ? "本月结论" : "期间结论"}>
        {conclusion?.finding && <p className="capacity-conclusion"><b>{conclusion.finding}</b>{conclusion.advice && <span>{conclusion.advice}</span>}{cap.partial ? <span>（按已加载的人员统计）</span> : null}</p>}
        <div className="capacity-figures">
          <div><span>{monthMode ? "产能利用率" : "在岗月均利用率"}</span><strong>{cap.utilization != null ? `${oneDecimal(cap.utilization)}%` : "—"}</strong>
            <small>{cap.capacity != null ? `投入 ${oneDecimal(cap.reported)} / 产能 ${oneDecimal(cap.capacity)} 人天` : `投入 ${oneDecimal(cap.reported)} 人天`}</small></div>
          <div><span>可调剂{monthMode ? "" : "（按期末月）"}</span><strong className={cap.available > 0 ? "free-text" : ""}>{oneDecimal(cap.available)}<em> 人天</em></strong>
            <small>{cap.availablePeople.length ? `${cap.availablePeople.length} 人，见右侧` : "没有可调剂的人"}</small></div>
          <div><span>加班</span><strong>{oneDecimal(cap.overtime)}<em> 人天</em></strong><small>{cap.overtime > 0 ? `占投入 ${(cap.overtime / Math.max(cap.reported, 1) * 100).toFixed(1)}%` : "无人加班"}</small></div>
          <div className="capacity-spread"><span>负荷分布 · {cap.people} 人</span>
            <div className="allocation-bar" role="img" aria-label={`${cap.people} 人的调剂状态：${cap.counts.map(item => `${item.status} ${item.count} 人`).join("，")}`}>
              {cap.counts.map(item => <i key={item.status} className={ALLOCATION_TONE[item.status]} style={{ flexGrow: item.count }} />)}
            </div>
            <ul className="allocation-legend">{cap.counts.map(item => <li key={item.status}><i className={ALLOCATION_TONE[item.status]} />{item.status} <b>{item.count}</b></li>)}</ul></div>
        </div>
        {!monthMode && <p className="capacity-hint">跨月查询：调剂建议按 {data!.meta.end_month} 判定，利用率只算有工时的月份；资源健康请按单月查看。</p>}
      </section>

      <div className="resource-main">
      <section className="panel resource-people" id="resource-people" aria-labelledby="resource-people-title">
        <div className="people-head">
          <div className="people-title"><h2 id="resource-people-title">人员负荷 <span>{rows.length} 人</span></h2><p>按利用率从高到低 · 竖线为 100% · 点项目代码打开项目</p></div>
          <div className="people-chips" role="group" aria-label="按状态筛选">{chips.map(chip => <button key={chip.key} type="button" aria-pressed={filter === chip.key} className={filter === chip.key ? "active" : ""} disabled={chip.count === 0} onClick={() => pick(chip.key)}>
            {chip.tone && <i className={chip.tone} aria-hidden="true" />}{chip.label} {chip.count}</button>)}</div>
          {picked ? <p className="people-finding"><b>{picked.title}</b> · {picked.badge}：{picked.lines.join("；")}</p>
            : filter === "all" && items.length > 0 ? <p className="people-finding">需要关注 {items.length} 件：{items.map(item => `${item.title}（${item.badge}）`).join("、")}。点上方标签只看这些人；阈值在系统设置的运营口径中维护。</p> : null}
        </div>
        <div className="people-table-wrap"><div className="people-grid" role="table" aria-label="人员负荷">
          <div className="people-row head" role="row"><span role="columnheader">人员</span><span role="columnheader">利用率</span><span role="columnheader" className="num">{monthMode ? "本月投入" : "期间投入"}</span><span role="columnheader">主要项目（人天）</span><span role="columnheader">状态</span></div>
          {visible.map(row => {
            const util = n(row.utilization_percent);
            const state = healthOf(row);
            const cell = showForecast ? forecastCell(forecastByEmployee.get(row.employee_id ?? row.employee_name) ?? forecastByEmployee.get(row.employee_name)) : null;
            const projects = row.assignments.filter(item => !item.is_internal_nonproject);
            const shownProjects = projects.slice(0, PROJECTS_SHOWN);
            return <div className="people-row" role="row" key={`${row.employee_id}-${row.employee_name}`}>
              <span role="cell"><b>{row.employee_name}</b>{(row.total_months ?? 1) > 1 && <small>在岗 {row.present_months}/{row.total_months} 个月</small>}</span>
              <span role="cell" className="util-cell"><span className="util-track"><i className={ALLOCATION_TONE[row.allocation_status]} style={{ width: `${Math.min(100, util / top * 100)}%` }} /><b style={{ left: `${100 / top * 100}%` }} /></span><strong className={`${ALLOCATION_TONE[row.allocation_status]}-text`}>{util.toFixed(1)}%</strong></span>
              <span role="cell" className="num">{n(row.reported_person_days).toFixed(1)}{n(row.overtime_person_days) > 0 && <small className="warn-text">加班 {n(row.overtime_person_days).toFixed(1)}</small>}</span>
              <span role="cell" className="project-chips">{shownProjects.map(item => <button key={item.project_number} type="button" onClick={() => void openProject(item.project_number)}>{item.project_number}<small>{n(item.reported_person_days).toFixed(1)}</small></button>)}
                {projects.length > shownProjects.length && <small title={projects.slice(PROJECTS_SHOWN).map(item => `${item.project_number} ${n(item.reported_person_days).toFixed(1)}`).join("\n")}>另 {projects.length - shownProjects.length} 个</small>}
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

      <aside className="resource-aside" aria-label="调剂与项目">
        <section className="panel resource-pool" aria-labelledby="resource-pool-title">
          <div className="aside-head"><h2 id="resource-pool-title">可调剂的人{monthMode ? "" : "（按期末月）"}</h2>
            {cap.availablePeople.length > 0 && <span className="free-text">{cap.availablePeople.length} 人 · {oneDecimal(cap.available)} 人天</span>}</div>
          {cap.availablePeople.length ? <>
            <ul className="pool-list">{cap.availablePeople.slice(0, 5).map(row => {
              const first = healthOf(row)?.statuses.includes("first_month");
              return <li key={`${row.employee_id}-${row.employee_name}`}><span><b>{row.employee_name}</b>{first && <small>本月首次出现</small>}</span>
                <span className="pool-figures">利用率 {n(row.utilization_percent).toFixed(1)}% · <b className="free-text">可调剂 {n(row.available_person_days).toFixed(1)}</b></span></li>;
            })}</ul>
            {cap.availablePeople.length > 5 && <p className="aside-note">另 {cap.availablePeople.length - 5} 人</p>}
            <button type="button" className="link-button" onClick={() => showOnly("available")}>在人员负荷中只看这 {cap.availablePeople.length} 人</button>
          </> : <p className="aside-note">没有可调剂的人：新项目或插单需要先释放人，或从外部支援。</p>}
        </section>

        {concentration.list.length > 0 && <section className="panel resource-projects" aria-labelledby="resource-projects-title">
          <div className="aside-head stacked"><h2 id="resource-projects-title">人力集中在哪些项目</h2><p>{monthMode ? "本月" : "期间内"}投入最多的 {concentration.list.length} 个项目，占全部门项目投入 {concentration.share.toFixed(1)}%</p></div>
          <ul className="project-bars">{concentration.list.map(item => <li key={item.code}>
            <div><button type="button" className="link-button" onClick={() => void openProject(item.code)}>{item.code}</button><span className="num">{oneDecimal(item.days)} 人天 · {item.people} 人</span></div>
            <span className="project-track"><i style={{ width: `${item.days / concentration.list[0].days * 100}%` }} /></span>
          </li>)}</ul>
          <p className="aside-note">这几个项目快结束时，是释放人的主要来源；结束日期见项目管理。</p>
        </section>}

        <ForecastCard forecast={forecast} minMonths={n((data?.baseline as unknown as Record<string, string> | undefined)?.forecast_min_history_months) || 12}
          minPersonMonths={n((data?.baseline as unknown as Record<string, string> | undefined)?.forecast_min_person_months) || 600} />
      </aside>
      </div>

      <details className="panel resource-method-panel collapsible">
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
  const gates = model && forecast?.status === "insufficient_data" ? `工时月份 ${model.history_months}/${minMonths} · 样本 ${model.person_months}/${minPersonMonths}` : "";
  // Not running yet: one line, opened on demand (完成或不可用的内容折叠成一行).
  return <details className="panel resource-forecast collapsible" open={enabled}>
    <summary><span className="forecast-line"><b>下月负荷预测</b><em className={`alloc-tag ${enabled ? "free" : "none"}`}>{badge}</em>{gates && <small>{gates}</small>}</span><span className="collapsible-toggle" /></summary>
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
  </details>;
}
