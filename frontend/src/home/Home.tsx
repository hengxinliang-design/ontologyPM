import { FormEvent, useEffect, useState } from "react";
import { executeFunction } from "../ontology/api";
import { fetchDepartmentReview } from "../department/api";
import { fetchResourceOperations } from "../api";
import type { DepartmentReview, KpiKey, PlanCompletion } from "../department/types";
import type { ResourceOperationsResponse } from "../types";
import { displayProjectName, shortProjectName } from "../projectName";
import { yuan2 } from "../finance/weekModel";
import "./home.css";

/** D73: the ontology function workbench — what needs attention today, setup progress and data freshness. */
export interface WorkbenchItem {
  severity: "critical" | "warning" | "info";
  kind: "project" | "confirmation_gap" | "crm_difference" | "operating_cost";
  project_number: string | null;
  title: string;
  detail: string;
  /** A project item in parts: the CRM subject, what is wrong, what else, and the number behind it. */
  subject?: string;
  issue?: string;
  note?: string;
  figure?: { amount: string | null; person_days: string | null; label: string } | null;
  alert_count: number;
  action: { view: "project"; project_number: string } | { view: "projects"; filter?: Record<string, string> } | { view: "department" };
}

export interface Workbench {
  items: WorkbenchItem[];
  total_items: number;
  severity_counts: Record<WorkbenchItem["severity"], number>;
  setup: { total: number; complete: number; commission_projects: number; no_workload_projects?: number;
    requirements: Array<{ requirement: string; label: string; applicable: number; maintained: number; missing: number }>;
    contract_baselines_pending?: ContractBaselinePending[] };
  payments: { shortfall_amount: string | null; shortfall_projects: number; overdue_shortfall_projects: number;
    crm_difference_projects: number; receivable_amount: string | null; unbilled_amount: string | null };
  freshness: { contracts_uploaded_at: string | null; opportunities_uploaded_at: string | null; worktime_until: string | null };
  today: string;
}

const SEVERITY_LABEL: Record<WorkbenchItem["severity"], string> = { critical: "严重", warning: "关注", info: "提醒" };
const ACTION_LABEL: Record<WorkbenchItem["kind"], string> = { project: "打开项目", confirmation_gap: "查看项目", crm_difference: "核对回款", operating_cost: "录入成本" };
const WEEKDAYS = ["星期日", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六"];
/** The annual targets drawn against one shared time-progress line: cumulative ones only (a rate has no time progress). */
const TIMELINE_KPIS: Array<{ key: KpiKey; note?: (kpi: PlanCompletion, review: DepartmentReview) => string | null }> = [
  { key: "new_contracts", note: kpi => kpi.commission_amount && Number(kpi.commission_amount) ? `其中软件佣金 ${wan(kpi.commission_amount)}` : null },
  { key: "revenue_excl_tax", note: (_kpi, review) => review.kpis.collections?.actual ? `CRM 回款 ${wan(review.kpis.collections.actual)} ÷ 1.06` : "以 CRM 回款为准" },
  { key: "capacity_used", note: () => "按已导入的工时" },
  { key: "operating_cost", note: kpi => kpi.actual == null ? "录入后才能算出毛利" : null },
];

export function dayLabel(iso: string): string {
  const [year, month, day] = iso.slice(0, 10).split("-").map(Number);
  const date = new Date(year, month - 1, day);
  return `${month} 月 ${day} 日，${WEEKDAYS[date.getDay()]}`;
}

/** A timestamp with an offset, read as the viewer's local calendar day ("11 月 20 日"). */
export function shortDay(value: string | null | undefined): string | null {
  if (!value) return null;
  const date = value.length > 10 ? new Date(value) : new Date(`${value}T00:00:00`);
  return Number.isNaN(date.getTime()) ? null : `${date.getMonth() + 1} 月 ${date.getDate()} 日`;
}

export function wan(value: string | null | undefined): string {
  if (value == null) return "—";
  return `${(Number(value) / 10000).toLocaleString("zh-CN", { maximumFractionDigits: 1 })} 万`;
}

function kpiFigure(key: KpiKey, value: string | null): string {
  if (value == null) return "—";
  return key === "capacity_used" ? Number(value).toLocaleString("zh-CN", { maximumFractionDigits: 1 }) : wan(value);
}

export function kpiStatus(kpi: PlanCompletion): { text: string; tone: "good" | "behind" | "muted" } {
  if (kpi.status === "no_data" || kpi.actual == null) return { text: "尚未录入", tone: "muted" };
  if (kpi.completion_percent == null) return { text: "未设目标", tone: "muted" };
  const done = `完成 ${kpi.completion_percent.toLocaleString("zh-CN", { maximumFractionDigits: 1 })}%`;
  if (kpi.status === "behind" || kpi.status === "over_budget") {
    const lag = kpi.lag_points != null ? `，${kpi.status === "over_budget" ? "超出" : "落后"} ${kpi.lag_points.toFixed(1)} 个百分点` : "";
    return { text: done + lag, tone: "behind" };
  }
  return { text: `${done}，进度正常`, tone: "good" };
}

/** The function's own maximum: the full list page shows everything up to here. */
const QUEUE_LIMIT = 50;
/** The home page shows 严重 only (user 2026-12-14), and never grows past this many rows. */
const HOME_ROWS = 8;

/** What is left for the full list, in words: "另有 32 件关注、2 件提醒". Null when the home page already shows everything. */
export function restLabel(counts: Workbench["severity_counts"], shown: number): string | null {
  const parts = [[counts.critical - shown, "严重"], [counts.warning, "关注"], [counts.info, "提醒"]]
    .filter(([count]) => Number(count) > 0).map(([count, label]) => `${count} 件${label}`);
  return parts.length ? `另有 ${parts.join("、")}` : null;
}

function Figure({ figure }: { figure: WorkbenchItem["figure"] }) {
  if (!figure) return null;
  return <><strong>{figure.amount != null ? `¥${yuan2(figure.amount)}` : `${figure.person_days} 人天`}</strong><small>{figure.label}</small></>;
}

function QueueRows({ items, act }: { items: WorkbenchItem[]; act: (item: WorkbenchItem) => void }) {
  return <table className="home-queue-table">
    <thead><tr><th scope="col" className="name">项目</th><th scope="col" className="issue">问题</th><th scope="col" className="figure">涉及</th>
      <th scope="col" className="open"><span className="visually-hidden">操作</span></th></tr></thead>
    <tbody>{items.map(item => <tr key={`${item.kind}-${item.project_number ?? ""}`}>
      {item.project_number && item.subject
        ? <><th scope="row" className="name"><strong title={displayProjectName(item.project_number, item.subject)}>{shortProjectName(item.project_number, item.subject)}</strong><small>{item.project_number}</small></th>
          <td className={`issue ${item.severity}`}><strong>{item.issue}</strong>{item.note && <small>{item.note}</small>}</td>
          <td className="figure"><Figure figure={item.figure} /></td></>
        : <th scope="row" className="name" colSpan={3}><strong>{item.title}</strong>{item.detail && <small>{item.detail}</small>}</th>}
      <td className="open"><button type="button" className="row-action" aria-label={item.project_number ? `${ACTION_LABEL[item.kind]} ${item.project_number}` : undefined}
        onClick={() => act(item)}>{ACTION_LABEL[item.kind]}</button></td>
    </tr>)}</tbody>
  </table>;
}

/** The home page's queue: 严重 only, with a way to the full list. */
export function CriticalQueue({ workbench, act, onShowAll }: { workbench: Workbench; act: (item: WorkbenchItem) => void; onShowAll: () => void }) {
  const items = workbench.items.filter(item => item.severity === "critical").slice(0, HOME_ROWS);
  const rest = restLabel(workbench.severity_counts, items.length);
  return <>
    {items.length ? <QueueRows items={items} act={act} />
      : <p className="home-empty">{rest ? "没有严重事项。" : "没有逾期或临近到期的里程碑、回款，也没有其他提醒。"}</p>}
    {rest && <p className="home-more">{rest}，<button type="button" className="link-button" onClick={onShowAll}>查看详情</button></p>}
  </>;
}

/** Hours are imported by month: more than a month behind means at least one month is missing. */
export function worktimeLag(until: string | null | undefined, today: string): number | null {
  if (!until) return null;
  const days = Math.round((Date.parse(today.slice(0, 10)) - Date.parse(until.slice(0, 10))) / 86400000);
  return days > 31 ? days : null;
}

const SETUP_NOUN: Record<string, string> = { setContractType: "项目类型", setPlannedPersonDays: "初始预算人天", assignProjectManager: "项目经理",
  setPlannedStart: "计划开始日期", setPlannedEnd: "计划结束日期", planMilestones: "里程碑计划" };

/** What setup still lacks, largest first; finished requirements are left out, and equal start / end dates are one line. */
export function setupGaps(requirements: Workbench["setup"]["requirements"]): Array<{ label: string; missing: number }> {
  const open = requirements.filter(row => row.missing > 0);
  const start = open.find(row => row.requirement === "setPlannedStart"), end = open.find(row => row.requirement === "setPlannedEnd");
  const joined = start && end && start.missing === end.missing;
  return open.filter(row => !(joined && row === end))
    .map(row => ({ label: joined && row === start ? "计划起止日期" : SETUP_NOUN[row.requirement] ?? row.label, missing: row.missing }))
    .sort((a, b) => b.missing - a.missing);
}

function FollowUpRow({ label, note, value, onOpen }: { label: string; note: string; value: string; onOpen?: () => void }) {
  return <div className="home-line"><span>{onOpen ? <button type="button" className="link-button" onClick={onOpen}>{label}</button> : label}<small>{note}</small></span><strong>{value}</strong></div>;
}

/** Every item, grouped by severity — where 「查看详情」 leads. */
export type ContractBaselinePending = { project_number: string; subject: string; project_manager: string | null; seen_on: string | null };

/** D70 / D108: who needs no baseline, in one line. */
export function noBaselineNote(setup: Workbench["setup"]): string | null {
  const parts = [
    setup.commission_projects > 0 ? `${setup.commission_projects} 个软件佣金项目` : "",
    (setup.no_workload_projects ?? 0) > 0 ? `${setup.no_workload_projects} 个不产生工作量的销售类项目` : "",
  ].filter(Boolean);
  return parts.length ? `另有 ${parts.join("、")}不需要录入基线` : null;
}

export function FullQueue({ workbench, act, onBack, onOpenProjects }: {
  workbench: Workbench; act: (item: WorkbenchItem) => void; onBack: () => void; onOpenProjects: () => void;
}) {
  const hidden = workbench.total_items - workbench.items.length;
  return <div className="home">
    <header className="home-head"><div>
      <button type="button" className="link-button" onClick={onBack}>返回首页</button>
      <h1>全部需要处理</h1>
      <p className="home-fresh">共 {workbench.total_items} 件，按紧急程度排列</p>
    </div></header>
    {(["critical", "warning", "info"] as const).map(severity => {
      const items = workbench.items.filter(item => item.severity === severity);
      return items.length > 0 && <section className="home-panel home-queue" key={severity} aria-labelledby={`queue-${severity}`}>
        <div className="home-panel-head"><h2 id={`queue-${severity}`}>{SEVERITY_LABEL[severity]}</h2><span>{workbench.severity_counts[severity]} 件</span></div>
        <QueueRows items={items} act={act} />
      </section>;
    })}
    {hidden > 0 && <p className="home-more">这里列出最紧急的 {workbench.items.length} 件，还有 {hidden} 件，<button type="button" className="link-button" onClick={onOpenProjects}>在项目管理中查看</button></p>}
  </div>;
}

export function Home({ canDepartment, canResource, showAll, setShowAll, onOpenProject, onOpenProjects, onOpenView, onAsk }: {
  canDepartment: boolean;
  canResource: boolean;
  showAll: boolean;
  setShowAll: (showAll: boolean) => void;
  onOpenProject: (projectNumber: string) => void;
  onOpenProjects: (filter: Record<string, string>) => void;
  onOpenView: (view: "department" | "resource" | "sync") => void;
  onAsk: (question: string) => void;
}) {
  const [workbench, setWorkbench] = useState<Workbench | null>(null);
  const [review, setReview] = useState<DepartmentReview | null>(null);
  const [resources, setResources] = useState<ResourceOperationsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [question, setQuestion] = useState("");

  useEffect(() => {
    let live = true;
    executeFunction("workbench", { limit: QUEUE_LIMIT }).then(result => { if (live) setWorkbench(result as Workbench); })
      .catch(err => { if (live) setError(err instanceof Error ? err.message : "首页数据加载失败"); });
    if (canDepartment) fetchDepartmentReview().then(data => { if (live) setReview(data); }).catch(() => undefined);
    if (canResource) fetchResourceOperations({ pageSize: 1 }).then(data => { if (live) setResources(data); }).catch(() => undefined);
    return () => { live = false; };
  }, [canDepartment, canResource]);

  function act(item: WorkbenchItem) {
    if (item.action.view === "project") onOpenProject(item.action.project_number);
    else if (item.action.view === "projects") onOpenProjects(item.action.filter ?? {});
    else onOpenView("department");
  }

  function ask(event: FormEvent) {
    event.preventDefault();
    if (question.trim()) onAsk(question.trim());
  }

  if (showAll && workbench) return <FullQueue workbench={workbench} act={act} onBack={() => setShowAll(false)} onOpenProjects={() => onOpenProjects({})} />;

  const critical = workbench?.severity_counts.critical ?? 0;
  const contracts = shortDay(workbench?.freshness.contracts_uploaded_at);
  const worktime = shortDay(workbench?.freshness.worktime_until);
  const lag = workbench ? worktimeLag(workbench.freshness.worktime_until, workbench.today) : null;
  // The time progress is that of the latest month with data, not of today (10 月 = 83.3%).
  const progress = review?.kpis.new_contracts?.time_progress_percent ?? 0;
  const progressText = `${progress.toLocaleString("zh-CN", { maximumFractionDigits: 1 })}%`;
  const payments = workbench?.payments;
  const gaps = workbench ? setupGaps(workbench.setup.requirements) : [];
  const pendingBaselines = workbench?.setup.contract_baselines_pending ?? [];
  const utilization = review?.kpis.utilization;

  return <div className="home">
    <header className="home-head">
      <div>
        <p className="home-date">{workbench ? dayLabel(workbench.today) : " "}</p>
        <h1>{!workbench ? "首页" : critical ? `今天先处理 ${critical} 件严重事项` : workbench.total_items ? "今天没有严重事项" : "今天没有需要处理的事"}</h1>
        <p className="home-fresh">{contracts ? `CRM 合同 ${contracts}上传` : "还没有上传 CRM 合同"}，{!worktime ? "还没有工时数据" : lag ? <strong>工时数据只到 {worktime}，距今 {lag} 天</strong> : `工时数据截至 ${worktime}`}。
          <button type="button" className="link-button" onClick={() => onOpenView("sync")}>上传新数据</button></p>
      </div>
      <form className="home-ask" role="search" aria-label="问 PM Assistant" onSubmit={ask}>
        <label htmlFor="home-ask-input" className="visually-hidden">问 PM Assistant</label>
        <input id="home-ask-input" value={question} maxLength={2000} placeholder="问 PM Assistant，例如：哪些项目回款已逾期？" onChange={event => setQuestion(event.target.value)} />
        <button type="submit" className="button primary" disabled={!question.trim()}>提问</button>
      </form>
    </header>
    {error && <div className="error-banner">{error}</div>}

    <section className="home-panel home-queue" aria-labelledby="home-todo">
      <div className="home-panel-head"><h2 id="home-todo">需要处理</h2>{workbench && critical > 0 && <span>严重 {critical} 件</span>}</div>
      {!workbench ? <p className="home-empty">正在读取…</p> : <CriticalQueue workbench={workbench} act={act} onShowAll={() => setShowAll(true)} />}
    </section>

    {review && <section className="home-panel" aria-labelledby="home-year">
      <div className="home-panel-head"><h2 id="home-year">{review.year} 年度经营，截至 {Number(review.month.slice(5, 7))} 月</h2>
        <button type="button" className="link-button" onClick={() => onOpenView("department")}>打开部门经营</button></div>
      <div className="home-timeline-wrap"><div className="home-timeline" style={{ ["--progress" as string]: `${Math.min(100, progress)}%` }}>
        <div className="home-timeline-axis" aria-hidden="true"><span /><div><b>{Number(review.month.slice(5, 7))} 月底应到 {progressText}</b></div><span /></div>
        {TIMELINE_KPIS.filter(({ key }) => review.kpis[key]).map(({ key, note }) => {
          const kpi = review.kpis[key];
          const status = kpiStatus(kpi);
          const missing = kpi.actual == null;
          const line = note?.(kpi, review);
          return <div className="home-timeline-row" key={key}>
            <div><strong>{kpi.label}</strong>{line && <small>{line}</small>}</div>
            <div className="home-bar" role="img" aria-label={`${kpi.label}：${status.text}，时间进度 ${progressText}`}>
              <div className={`home-bar-track ${missing ? "missing" : ""}`}>{!missing && <i className={status.tone} style={{ width: `${Math.min(100, Math.max(0, kpi.completion_percent ?? 0))}%` }} />}</div>
              <span className="home-bar-mark" />
            </div>
            <div className="home-kpi-figure"><strong>{missing ? "尚未录入" : kpiFigure(key, kpi.actual)} <span>/ {kpiFigure(key, kpi.target)}{key === "capacity_used" ? " 人天" : ""}</span></strong>
              {missing ? key === "operating_cost" && <button type="button" className="link-button" onClick={() => onOpenView("department")}>录入经营成本</button>
                : <small className={status.tone}>{status.text}</small>}
            </div>
          </div>;
        })}
      </div></div>
    </section>}

    <div className="home-columns">
      {workbench && payments && <section className="home-panel" aria-labelledby="home-pay">
        <div className="home-panel-head"><h2 id="home-pay">回款跟进</h2></div>
        {payments.receivable_amount != null && <>
          <FollowUpRow label="应收账款" note="CRM 已开票未回款" value={`¥${wan(payments.receivable_amount)}`} />
          <FollowUpRow label="未开票" note="按 CRM 合同" value={`¥${wan(payments.unbilled_amount)}`} /></>}
        <FollowUpRow label="部分到账缺口" value={payments.shortfall_projects && payments.shortfall_amount != null ? `¥${wan(payments.shortfall_amount)}` : `${payments.shortfall_projects} 个项目`}
          note={!payments.shortfall_projects ? "没有部分到账的回款" : [payments.shortfall_amount != null && `${payments.shortfall_projects} 个项目`,
            payments.overdue_shortfall_projects > 0 && `${payments.overdue_shortfall_projects} 个已逾期`].filter(Boolean).join("，")}
          onOpen={payments.shortfall_projects ? () => onOpenProjects({ paymentFollowUp: "shortfall" }) : undefined} />
        <FollowUpRow label="与 CRM 不一致" note="不计入风险" value={`${payments.crm_difference_projects} 个项目`}
          onOpen={payments.crm_difference_projects ? () => onOpenProjects({ paymentFollowUp: "crm_difference" }) : undefined} />
      </section>}

      {resources && <section className="home-panel" aria-labelledby="home-res">
        <div className="home-panel-head"><h2 id="home-res">人员负荷，{Number(resources.meta.month.slice(5, 7))} 月</h2>
          <button type="button" className="link-button" onClick={() => onOpenView("resource")}>资源运营</button></div>
        {utilization?.actual && <>
          <p className="home-big"><strong>{Number(utilization.actual).toLocaleString("zh-CN", { maximumFractionDigits: 1 })}%</strong>
            <span>产能利用率{utilization.target ? `，目标 ${Number(utilization.target)}%` : ""}</span></p>
          <div className="home-meter" aria-hidden="true"><div className="home-bar-track"><i style={{ width: `${Math.min(100, Number(utilization.actual))}%` }} /></div>
            {utilization.target && <span style={{ left: `${Math.min(100, Number(utilization.target))}%` }} />}</div></>}
        <div className="home-triple">
          <div><strong className={resources.summary.overloaded_count ? "danger" : ""}>{resources.summary.overloaded_count}</strong><small>过载人员</small></div>
          <div><strong>{resources.summary.high_load_count}</strong><small>高负荷人员</small></div>
          <div><strong>{Number(resources.summary.available_person_days).toLocaleString("zh-CN", { maximumFractionDigits: 1 })}</strong><small>可调剂人天</small></div>
        </div>
        <p className="home-note">纳入监控 {resources.summary.total_employees} 人</p>
      </section>}

      {workbench && workbench.setup.requirements.length > 0 && <section className="home-panel" aria-labelledby="home-setup">
        <div className="home-panel-head"><h2 id="home-setup">项目建档</h2>
          {gaps.length > 0 && <button type="button" className="link-button" onClick={() => onOpenProjects({ maintenance: "missing" })}>去项目管理补齐</button>}</div>
        <p className="home-big"><strong>{workbench.setup.complete}</strong><span>/ {workbench.setup.total} 个项目与商机已完成基础配置</span></p>
        {gaps.length > 0 && <>
          <div className="home-meter" aria-hidden="true"><div className="home-bar-track"><i style={{ width: `${workbench.setup.complete / workbench.setup.total * 100}%` }} /></div></div>
          <dl className="home-gaps">{gaps.map(gap => <div key={gap.label}><dt>缺{gap.label}</dt><dd>{gap.missing} 个</dd></div>)}</dl></>}
        {pendingBaselines.length > 0 && <div className="home-converted" aria-label="商机转合同，待确认合同基线">
          <h3>商机转合同 · 待确认合同基线 {pendingBaselines.length} 个</h3>
          <ul>{pendingBaselines.slice(0, 5).map(item => <li key={item.project_number}>
            <button type="button" className="link-button" onClick={() => onOpenProject(item.project_number)}>{item.project_number} {item.subject}</button>
            <span>{item.seen_on ? `${item.seen_on.slice(5)} 转合同` : "已转合同"} · {item.project_manager || "未指定项目经理"}</span></li>)}</ul>
          {pendingBaselines.length > 5 && <p className="home-note">还有 {pendingBaselines.length - 5} 个，在项目详情「设置项目」中确认后不再列出</p>}
        </div>}
        {noBaselineNote(workbench.setup) && <p className="home-note">{noBaselineNote(workbench.setup)}</p>}
      </section>}
    </div>
  </div>;
}
