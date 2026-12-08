import { Fragment, useEffect, useMemo, useState } from "react";
import type { ChangeEvent } from "react";
import { fetchResourceOperations, importTimeEntriesXlsx } from "../api";
import { MonthPicker } from "../components/MonthPicker";
import type { EmployeeWorktimeResponse, ResourceOperationRow, TimeEntryStatusChange, WorktimeBaseline } from "../types";
import {
  aboveOverload, changeLine, days, fixed, importSummary, internalTime, projectSplit, shownExtras, STATUS_ORDER, STATUS_TONE, statusCounts, statusRules, visibleRows
} from "./worktimeModel";
import type { WorktimeSort, WorktimeStatus } from "./worktimeModel";
import "./worktime.css";

/**
 * 员工工时数据 (v1.58): how many people filled their capacity this period, who to look at first, and where each
 * person's days went. Ratings come from the server; per-project days from the 资源运营监控 data for the same period.
 */
export function EmployeeWorktimePage(props: {
  assessment: EmployeeWorktimeResponse | null;
  loading: boolean;
  period: "month" | "year";
  setPeriod: (value: "month" | "year") => void;
  month: string;
  setMonth: (value: string) => void;
  year: string;
  setYear: (value: string) => void;
  refresh: () => Promise<void>;
  baseline: WorktimeBaseline | null;
  openResource?: () => void;
  openSettings?: () => void;
  /** Per-project days come from 资源运营监控 data, which needs that menu (resource). */
  canSeeProjects?: boolean;
}) {
  const { assessment, period } = props;
  const [status, setStatus] = useState<WorktimeStatus | null>(null);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<WorktimeSort>("low");
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const [importing, setImporting] = useState(false);
  const [notice, setNotice] = useState<{ kind: "success" | "error"; text: string; changes?: TimeEntryStatusChange[] } | null>(null);
  const [resources, setResources] = useState<ResourceOperationRow[] | null>(null);

  // Per-project days and internal time: the same period's 资源运营监控 rows (a year is its months as a range).
  const canSeeProjects = props.canSeeProjects ?? true;
  useEffect(() => {
    if (!assessment || !canSeeProjects) return;
    let live = true;
    setResources(null);
    const filters = period === "month" ? { month: props.month || assessment.meta.period_label } : { startMonth: `${props.year}-01`, endMonth: `${props.year}-12` };
    fetchResourceOperations({ ...filters, pageSize: 200 }).then(page => { if (live) setResources(page.data); }).catch(() => { if (live) setResources([]); });
    return () => { live = false; };
  }, [assessment, period, props.month, props.year, canSeeProjects]);

  const rows = useMemo(() => assessment?.data ?? [], [assessment]);
  const counts = statusCounts(rows);
  const rules = statusRules(props.baseline ?? assessment?.baseline ?? null);
  const extras = shownExtras(rows);
  const overload = props.baseline?.overload_utilization_percent ?? assessment?.baseline?.overload_utilization_percent;
  const above = aboveOverload(rows, overload);
  const internal = resources ? internalTime(resources) : [];
  const byName = useMemo(() => new Map((resources ?? []).map(row => [row.employee_name, row])), [resources]);
  const shown = visibleRows(rows, status, query, sort);
  const baselineDays = days(assessment?.meta.baseline_hours);
  const entries = rows.reduce((sum, row) => sum + row.entry_count, 0);
  const meta = assessment?.meta;
  const total = rows.length;
  const columns = 6 + (extras.overtime ? 1 : 0) + (extras.gap ? 1 : 0);
  const barScale = Math.max(120, Number(overload ?? 100) + 20);

  async function upload(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    setImporting(true); setNotice(null);
    try {
      const result = await importTimeEntriesXlsx(file);
      await props.refresh();
      const latestMonth = result.date_range?.end.slice(0, 7);
      if (latestMonth) { props.setPeriod("month"); props.setMonth(latestMonth); }
      setNotice({ kind: "success", text: `${importSummary(result)}。${latestMonth ? `已切换到 ${latestMonth}。` : ""}`, changes: result.changes });
    } catch (err) {
      setNotice({ kind: "error", text: err instanceof Error ? err.message : "请检查 Excel 格式后重试" });
    } finally {
      setImporting(false);
      event.target.value = "";
    }
  }

  const toggle = (name: string) => setOpen(current => { const next = new Set(current); if (next.has(name)) next.delete(name); else next.add(name); return next; });

  return <div className="wt-page">
    <div className="wt-top">
      <p>{meta?.latest_work_month ? `最新工时数据：${meta.latest_work_month}` : "还没有工时数据"}{total ? ` · 本期 ${entries.toLocaleString("zh-CN")} 条记录` : ""}</p>
      <label className={`button primary wt-import ${importing ? "disabled" : ""}`}>
        <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M8 11V3M4.5 6.5 8 3l3.5 3.5M3 13h10" /></svg>
        {importing ? "导入中…" : "导入工时 Excel"}<input type="file" accept=".xlsx" onChange={upload} disabled={importing} hidden /></label>
    </div>

    {notice && <div className={`wt-notice ${notice.kind}`} role="status">
      <div><b>{notice.kind === "success" ? "导入完成" : "导入未完成"}</b><p>{notice.text}</p>
        {notice.changes && notice.changes.length > 0 && <details className="wt-changes"><summary>查看 {notice.changes.length} 条审批状态变化</summary>
          <ul>{notice.changes.map(change => <li key={`${change.kind}-${change.project_number}-${change.employee_name}-${change.work_date}-${change.from_status}-${change.to_status}`}>{changeLine(change)}</li>)}</ul></details>}</div>
      <button type="button" aria-label="关闭导入提示" onClick={() => setNotice(null)}>×</button>
    </div>}

    <section className="panel wt-panel" aria-labelledby="wt-period">
      <div className="wt-period-row">
        <div className="wt-controls">
          <div className="wt-seg" role="group" aria-label="统计方式">
            <button type="button" className={period === "month" ? "active" : ""} aria-pressed={period === "month"} onClick={() => props.setPeriod("month")}>按月</button>
            <button type="button" className={period === "year" ? "active" : ""} aria-pressed={period === "year"} onClick={() => props.setPeriod("year")}>年度汇总</button>
          </div>
          {period === "month" ? <label>月份<MonthPicker value={props.month} onChange={props.setMonth} label="选择员工工时统计月份" /></label>
            : <label>年度<input type="number" min="2000" max="2100" value={props.year} onChange={event => props.setYear(event.target.value)} /></label>}
        </div>
        <p id="wt-period">{meta ? <>{meta.start_date} 至 {meta.end_date} · <b>{meta.working_days} 个工作日</b>
          {meta.holiday_excluded_days || meta.makeup_workdays ? `（${[meta.holiday_excluded_days && `已扣公休 ${meta.holiday_excluded_days} 天`, meta.makeup_workdays && `含补班 ${meta.makeup_workdays} 天`].filter(Boolean).join("，")}）` : ""}
          {" · "}每人基线 <b>{fixed(baselineDays)} 人天</b>{!meta.calendar_available ? "（节假日订阅暂不可用，按周末排除）" : ""}</> : "正在加载…"}</p>
      </div>

      {total > 0 && <div className="wt-summary">
        <div className="wt-summary-main">
          <div className="wt-total"><b>{total}</b><span>人填了工时，按项目工时利用率评价</span></div>
          <div className="wt-dist" role="img" aria-label={`${total} 人：${STATUS_ORDER.map(s => `${s} ${counts[s]}`).join("，")}`}>
            {STATUS_ORDER.map(s => counts[s] > 0 && <div key={s} className={STATUS_TONE[s]} style={{ width: `${(counts[s] / total) * 100}%` }} />)}
          </div>
          <p>{above > 0 && <>其中 <b>{above} 人超过 {Number(overload ?? 100)}%</b>，负荷是否过高看{props.openResource ? <button type="button" className="wt-link" onClick={props.openResource}>资源运营监控</button> : "资源运营监控"}。</>}
            {internal.length > 0 && <>{internal.map(p => `${p.name} ${fixed(p.days)} 人天`).join("、")}内部非项目工时（{internal.reduce((s, p) => s + p.entries, 0)} 条）不计入利用率。</>}</p>
        </div>
        <div className="wt-legend" role="group" aria-label="按评价筛选">
          {STATUS_ORDER.map(s => <button key={s} type="button" className={`${STATUS_TONE[s]} ${status === s ? "active" : ""} ${counts[s] ? "" : "zero"}`} aria-pressed={status === s}
            onClick={() => setStatus(status === s ? null : s)}><i /><b>{counts[s]}</b><span>{s}</span><small>{rules[s]}</small></button>)}
        </div>
      </div>}
    </section>

    <section className="panel wt-panel" aria-labelledby="wt-list">
      <div className="wt-list-head">
        <div><h2 id="wt-list">{status ? `${status} ${counts[status]} 人` : `全部 ${total} 人`}</h2>
          <p>{[!extras.overtime && !extras.gap ? "本期没有加班和审批中的工时，相关列已隐藏" : "", canSeeProjects ? "点姓名看各项目的人天" : "各项目人天在资源运营监控中查看（需要该菜单权限）"].filter(Boolean).join("；")}。</p></div>
        <div className="wt-list-tools">
          <input type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="搜索员工姓名" aria-label="搜索员工姓名" />
          <div className="wt-seg" role="group" aria-label="排序">
            <button type="button" className={sort === "low" ? "active" : ""} aria-pressed={sort === "low"} onClick={() => setSort("low")}>利用率从低到高</button>
            <button type="button" className={sort === "high" ? "active" : ""} aria-pressed={sort === "high"} onClick={() => setSort("high")}>从高到低</button>
          </div>
        </div>
      </div>
      <div className="table-wrap"><table className="wt-table">
        <thead><tr><th>员工</th><th className="wt-bar-col">项目工时利用率</th><th className="num">填报人天</th>
          {extras.overtime && <th className="num">加班人天</th>}{extras.gap && <th className="num">审批中人天</th>}
          <th className="num">项目</th><th className="num">记录</th><th>评价</th></tr></thead>
        <tbody>
          {props.loading && !rows.length ? <tr><td colSpan={columns} className="wt-muted">正在加载…</td></tr> : shown.map(row => {
            const isOpen = open.has(row.employee_name);
            const resource = byName.get(row.employee_name);
            const split = projectSplit(resource, baselineDays);
            const util = Number(row.utilization_percent);
            const tone = STATUS_TONE[row.status];
            return <Fragment key={row.employee_id || row.employee_name}>
              <tr className={tone === "warn" || tone === "bad" ? "wt-attention" : ""}>
                <td>{canSeeProjects ? <button type="button" className={`wt-name ${isOpen ? "open" : ""}`} aria-expanded={isOpen} onClick={() => toggle(row.employee_name)}>
                  <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path d="M6 3.5 10.5 8 6 12.5" /></svg>{row.employee_name}</button> : <b className="wt-name-plain">{row.employee_name}</b>}
                  {split.internalDays > 0 && <span className="wt-chip">内部工时 {fixed(split.internalDays)} 天</span>}</td>
                <td><div className="wt-util"><div className="wt-track"><div className={tone} style={{ width: `${Math.min(100, (util / barScale) * 100)}%` }} />
                  <i style={{ left: `${(100 / barScale) * 100}%` }} aria-hidden="true" /></div><b>{row.utilization_percent}%</b></div></td>
                <td className="num">{row.reported_person_days}</td>
                {extras.overtime && <td className="num">{row.overtime_person_days}</td>}
                {extras.gap && <td className={`num ${Number(row.confirmation_gap_hours) > 0 ? "danger-text" : ""}`}>{fixed(days(row.confirmation_gap_hours))}</td>}
                <td className="num">{row.project_count}</td>
                <td className="num">{row.entry_count}</td>
                <td><span className={`wt-tag ${tone}`}>{row.status}</span></td>
              </tr>
              {isOpen && canSeeProjects && <tr className="wt-split-row"><td colSpan={columns}>
                <div className="wt-split">
                  <span>{row.employee_name} {meta?.period_label} 各项目人天（共 {row.reported_person_days} 人天，基线 {fixed(baselineDays)}）</span>
                  {resources === null ? <p className="wt-muted">正在加载…</p> : !split.projects.length ? <p className="wt-muted">没有分项目的工时。</p>
                    : split.projects.map((p, i) => <div key={p.code} className="wt-split-line" title={p.name}><b>{p.code}</b>
                      <div className="wt-track"><div className={`p${Math.min(i, 3)}`} style={{ width: `${p.width}%` }} /></div><span>{fixed(p.days)}</span></div>)}
                  {split.internalDays > 0 && <p className="wt-muted">另有内部非项目工时 {fixed(split.internalDays)} 人天（{split.internalEntries} 条），不计入利用率。</p>}
                </div>
              </td></tr>}
            </Fragment>;
          })}
        </tbody>
      </table></div>
      {!props.loading && total > 0 && !shown.length && <p className="wt-muted">没有符合条件的员工。</p>}
      {!props.loading && !total && <p className="wt-muted">这段时间没有员工工时。导入工时 Excel 后按月查看。</p>}
      <p className="wt-foot"><span>竖线 = 100%（填满基线）</span>
        <span>评价口径来自系统设置：{STATUS_ORDER.map(s => `${rules[s]} ${s}`).join(" · ")}</span>
        {props.openSettings && <button type="button" className="wt-link" onClick={props.openSettings}>在系统设置修改</button>}</p>
    </section>
  </div>;
}
