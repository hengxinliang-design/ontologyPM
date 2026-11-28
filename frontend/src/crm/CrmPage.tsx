// CRM 数据查询 (v1.54 redesign): two cards pick contracts or opportunities; each has the statuses CRM really uses,
// its own filters and columns. Open opportunities whose expected date has passed, or that CRM has not updated for
// 90 days, are flagged so sales can update CRM.
import { useCallback, useEffect, useMemo, useState } from "react";
import { fetchRecords } from "../api";
import type { CrmRecord } from "../types";
import {
  STALE_DAYS, STATUS_LABEL, STATUS_ORDER, STATUS_TONE, contractTotals, countBy, daysBetween, filterRecords, isPastDue, isStale, owners, pipeline,
  receivedShare, stageLabel, stages, wan, years, yuan, type CrmFilters, type CrmTab,
} from "./crmModel";
import "./crm.css";

const PAGE_SIZE = 20;
const DEFAULTS: Record<CrmTab, CrmFilters> = {
  contract_order: { status: "执行中", owner: "", year: "", stage: "", query: "", flag: "" },
  sales_opportunity: { status: "跟踪", owner: "", year: "", stage: "", query: "", flag: "" },
};
const STAGE_TONES = ["#c9d6ea", "#8fa9d6", "#4f78c4", "#2858b8", "#1d3f86"];

async function loadAll(): Promise<CrmRecord[]> {
  const rows: CrmRecord[] = [];
  let cursor: string | undefined;
  do {
    const page = await fetchRecords({ page: 1, pageSize: 200, cursor });
    rows.push(...page.data);
    cursor = page.meta.next_cursor ?? undefined;
  } while (cursor);
  return rows;
}

export function CrmPage({ openProject }: { openProject: (projectNumber: string) => void }) {
  const [records, setRecords] = useState<CrmRecord[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<CrmTab>("contract_order");
  const [filters, setFilters] = useState<Record<CrmTab, CrmFilters>>(DEFAULTS);
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const today = new Date().toLocaleDateString("sv-SE");

  const reload = useCallback(() => { setError(null); loadAll().then(setRecords).catch(err => setError(err instanceof Error ? err.message : "CRM 记录加载失败")); }, []);
  useEffect(() => { reload(); }, [reload]);

  const current = { ...filters[tab], query };
  const set = (patch: Partial<CrmFilters>) => { setFilters(all => ({ ...all, [tab]: { ...all[tab], ...patch } })); setPage(1); };
  const all = records ?? [];
  const rows = useMemo(() => filterRecords(all, tab, current, today), [all, tab, current.status, current.owner, current.year, current.stage, current.flag, query, today]); // eslint-disable-line react-hooks/exhaustive-deps
  const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const visible = rows.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const contracts = countBy(all, "contract_order");
  const opportunities = countBy(all, "sales_opportunity");
  const open = pipeline(all, today);
  const merged = all.filter(record => record.merged_from_opportunity).length;
  const thisYear = today.slice(0, 4);
  const signedThisYear = all.filter(record => record.data_type === "contract_order" && record.signed_at?.startsWith(thisYear)).length;
  const counts = tab === "contract_order" ? contracts : opportunities;

  if (error) return <section className="panel"><p className="crm-empty">{error} <button type="button" className="link-button" onClick={reload}>重试</button></p></section>;
  if (!records) return <section className="panel"><p className="crm-empty">正在加载 CRM 记录…</p></section>;

  return <div className="crm-page">
    <div className="crm-toolbar">
      <p>成功入库的 CRM 记录 {records.length.toLocaleString("zh-CN")} 条{merged ? `；其中 ${merged} 份合同由销售机会转来（已合并到项目）` : ""}</p>
      <input type="search" value={query} onChange={event => { setQuery(event.target.value); setPage(1); }} placeholder="搜索项目编号、主题、客户或所有者" aria-label="搜索项目编号、主题、客户或所有者" />
    </div>

    <div className="crm-cards" role="tablist" aria-label="记录类型">
      <button type="button" role="tab" aria-selected={tab === "contract_order"} className={tab === "contract_order" ? "active" : ""} onClick={() => { setTab("contract_order"); setPage(1); }}>
        <span><b>合同 / 订单</b><strong>{contracts.total}</strong></span>
        <small>{contracts.statuses.map(item => `${STATUS_LABEL[item.status] ?? item.status} ${item.count}`).join(" · ")} · {thisYear} 年签约 {signedThisYear} 份</small>
      </button>
      <button type="button" role="tab" aria-selected={tab === "sales_opportunity"} className={tab === "sales_opportunity" ? "active" : ""} onClick={() => { setTab("sales_opportunity"); setPage(1); }}>
        <span><b>销售机会</b><strong>{opportunities.total}</strong></span>
        <small>{opportunities.statuses.map(item => `${STATUS_LABEL[item.status] ?? item.status} ${item.count}`).join(" · ")}{open.pastDue ? <> · <em>{open.pastDue} 个已过预计签单日</em></> : null}</small>
      </button>
    </div>

    <section className="panel crm-list" aria-label={tab === "contract_order" ? "合同 / 订单" : "销售机会"}>
      <div className="crm-filters">
        <div className="crm-chips" role="group" aria-label="状态">
          <button type="button" className={!current.status ? "active" : ""} onClick={() => set({ status: "", flag: "" })}>全部 {counts.total}</button>
          {counts.statuses.map(item => <button key={item.status} type="button" className={current.status === item.status ? "active" : ""} onClick={() => set({ status: item.status, flag: item.status === "跟踪" ? current.flag : "" })}>{STATUS_LABEL[item.status] ?? item.status} {item.count}</button>)}
        </div>
        <div className="crm-selects">
          {tab === "contract_order"
            ? <label>签约年度<select value={current.year} onChange={event => set({ year: event.target.value })}><option value="">全部</option>{years(records, tab).map(year => <option key={year}>{year}</option>)}</select></label>
            : <label>阶段<select value={current.stage} onChange={event => set({ stage: event.target.value })}><option value="">全部</option>{stages(records).map(stage => <option key={stage} value={stage}>{stageLabel(stage)}</option>)}</select></label>}
          <label>所有者<select value={current.owner} onChange={event => set({ owner: event.target.value })}><option value="">全部</option>{owners(records, tab).map(owner => <option key={owner}>{owner}</option>)}</select></label>
        </div>
      </div>

      {tab === "contract_order" ? <ContractSummary rows={rows} /> : <PipelineSummary open={open} flag={current.flag} setFlag={flag => set({ status: "跟踪", flag })} />}

      <div className="table-wrap"><table className="crm-table">
        {tab === "contract_order"
          ? <thead><tr><th>项目编号 / 主题</th><th>客户</th><th>签约日期</th><th>所有者</th><th className="num">合同额</th><th className="crm-share">回款</th><th className="num">已开票</th><th>状态</th></tr></thead>
          : <thead><tr><th>项目编号 / 主题</th><th>客户</th><th>预计签单</th><th>所有者</th><th className="num">预期金额</th><th className="num">可能性</th><th>阶段</th><th>CRM 更新</th><th>状态</th></tr></thead>}
        <tbody>{visible.map(record => tab === "contract_order" ? <ContractRow key={record.record_id} record={record} openProject={openProject} /> : <OpportunityRow key={record.record_id} record={record} today={today} openProject={openProject} />)}
          {!visible.length && <tr><td className="empty-cell" colSpan={9}>没有符合条件的记录</td></tr>}</tbody>
      </table></div>
      <div className="crm-pager">
        <span>{tab === "contract_order" ? "按签约日期从新到旧" : current.status === "跟踪" ? "按预计签单日期排序，已过日期的排在前面" : "按预计签单日期从新到旧"} · 共 {rows.length} {tab === "contract_order" ? "份" : "个"}</span>
        {pages > 1 && <span className="pagination"><button type="button" disabled={page <= 1} onClick={() => setPage(page - 1)}>上一页</button><span>第 {page} / {pages} 页</span><button type="button" disabled={page >= pages} onClick={() => setPage(page + 1)}>下一页</button></span>}
      </div>
    </section>
    <p className="crm-footnote">合同记录没有「源更新时间」（CRM 合同列表不带这一列），所以合同表不显示该列；销售机会的「CRM 更新」来自源数据。数据通过「项目/商机数据维护」上传。</p>
  </div>;
}

function ContractSummary({ rows }: { rows: CrmRecord[] }) {
  const totals = contractTotals(rows);
  return <div className="crm-summary">
    <span>{totals.count} 份</span>
    <span>合同额 <b>{wan(totals.total)}</b></span>
    <span>已开票 <b>{wan(totals.invoiced)}</b></span>
    <span>已回款 <b>{wan(totals.received)}</b></span>
    <small>按当前筛选的 CRM 记录直接相加</small>
  </div>;
}

function PipelineSummary({ open, flag, setFlag }: { open: ReturnType<typeof pipeline>; flag: CrmFilters["flag"]; setFlag: (flag: CrmFilters["flag"]) => void }) {
  return <div className="crm-pipeline">
    <div className="pipeline-main">
      <div className="pipeline-head"><span>跟踪中 {open.count} 个，按阶段</span><span>预期金额 <b>{wan(open.amount)}</b> · 按可能性加权 <b>{wan(open.weighted)}</b></span></div>
      {open.count > 0 && <div className="pipeline-bar" role="img" aria-label={`跟踪中商机的阶段：${open.stages.map(item => `${stageLabel(item.stage)} ${item.count}`).join("，")}`}>
        {open.stages.map((item, index) => <i key={item.stage} style={{ flexGrow: item.count, background: STAGE_TONES[Math.min(index, STAGE_TONES.length - 1)] }} />)}
      </div>}
      <ul className="pipeline-legend">{open.stages.map((item, index) => <li key={item.stage}><i style={{ background: STAGE_TONES[Math.min(index, STAGE_TONES.length - 1)] }} />{stageLabel(item.stage)} <b>{item.count}</b></li>)}</ul>
    </div>
    {(open.pastDue > 0 || open.stale > 0) && <div className="pipeline-alert">
      <b>需要销售更新 CRM</b>
      <span>{[open.pastDue ? `${open.pastDue} 个跟踪中的商机已过预计签单日期` : "", open.stale ? `${open.stale} 个超过 ${STALE_DAYS} 天没有在 CRM 更新` : ""].filter(Boolean).join("；")}。</span>
      <span className="crm-chips">
        {open.pastDue > 0 && <button type="button" className={flag === "past_due" ? "active" : ""} onClick={() => setFlag(flag === "past_due" ? "" : "past_due")}>只看已过预计签单 {open.pastDue}</button>}
        {open.stale > 0 && <button type="button" className={flag === "stale" ? "active" : ""} onClick={() => setFlag(flag === "stale" ? "" : "stale")}>只看超过 {STALE_DAYS} 天未更新 {open.stale}</button>}
      </span>
    </div>}
  </div>;
}

function Code({ record, openProject }: { record: CrmRecord; openProject: (code: string) => void }) {
  const subject = record.project_number ? record.subject.replace(new RegExp(`^${record.project_number}\\s*[-—–_：:]\\s*`), "") : record.subject;
  return <td>{record.project_number ? <button type="button" className="link-button crm-code" onClick={() => openProject(record.project_number!)}>{record.project_number}</button> : <span className="muted">无项目编号</span>}
    <small className="crm-subject" title={record.subject}>{subject}</small></td>;
}

function Status({ status }: { status: string | null }) {
  return status ? <span className={`crm-status ${STATUS_TONE[status] ?? "done"}`}>{STATUS_LABEL[status] ?? status}</span> : <span className="muted">—</span>;
}

function ContractRow({ record, openProject }: { record: CrmRecord; openProject: (code: string) => void }) {
  const share = receivedShare(record);
  return <tr>
    <Code record={record} openProject={openProject} />
    <td>{record.customer ?? "—"}{record.category && <small>{record.category}</small>}</td>
    <td>{record.signed_at ?? "—"}</td>
    <td>{record.owner}</td>
    <td className="num"><b>{yuan(record.total_amount)}</b></td>
    <td className="crm-share">{share != null ? <><span className="share-line"><i><em style={{ width: `${share}%` }} /></i><span>{Math.round(share)}%</span></span><small>{yuan(record.received_amount)}</small></> : <small>{yuan(record.received_amount)}</small>}</td>
    <td className="num">{yuan(record.invoiced_amount)}</td>
    <td><Status status={record.status} /></td>
  </tr>;
}

function OpportunityRow({ record, today, openProject }: { record: CrmRecord; today: string; openProject: (code: string) => void }) {
  const pastDue = isPastDue(record, today);
  const stale = isStale(record, today);
  const open = record.status === "跟踪";
  return <tr className={pastDue ? "row-flag" : ""}>
    <Code record={record} openProject={openProject} />
    <td>{record.customer ?? "—"}</td>
    <td>{record.signed_at ?? "—"}{open && record.signed_at && <small className={pastDue ? "warn-text" : ""}>{pastDue ? `已过 ${daysBetween(record.signed_at, today)} 天` : `还有 ${daysBetween(today, record.signed_at)} 天`}</small>}</td>
    <td>{record.owner}</td>
    <td className="num">{yuan(record.total_amount)}</td>
    <td className="num">{record.probability == null ? "—" : `${record.probability}%`}</td>
    <td>{stageLabel(record.sales_stage)}</td>
    <td>{record.source_updated_at ?? "—"}{stale && record.source_updated_at && <small className="warn-text">{daysBetween(record.source_updated_at, today)} 天未更新</small>}</td>
    <td><Status status={record.status} /></td>
  </tr>;
}
