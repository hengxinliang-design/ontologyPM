import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError } from "../api";
import { applyAction } from "../ontology/api";
import { fetchInvestmentAnalysis, updateInvestmentSettings } from "./api";
import { CalendarDatePicker } from "../components/CalendarDatePicker";
import { MonthPicker } from "../components/MonthPicker";
import { ListToolbar, Pager, useListQuery } from "./ListTools";
import { PAGE_SIZE } from "./listQuery";
import { NON_DELIVERY, actionItems, daysSince, nonDeliveryTotal, withEffort, type ActionTab } from "./overview";
import { PERIOD_LABELS, currentMonth, periodRange, periodText, previousMonth, type PeriodMode } from "./period";
import "./investment.css";
import type { CostObjectInvestment, CostPhase, InvestmentAnalysis as Analysis, InvestmentSettings } from "./types";

// Fixed categorical order (reference palette slots 1–6, validated for adjacent
// CVD separation). Color follows the phase, never its rank.
export const PHASE_ORDER: CostPhase[] = ["delivery", "presales_converted", "at_risk", "sunk", "internal", "unregistered"];
export const PHASE_LABEL: Record<CostPhase, string> = {
  delivery: "履约成本", presales_converted: "获客成本", at_risk: "在途投入",
  sunk: "沉没成本", internal: "内部投入", unregistered: "未建档投入"
};
const PHASE_HINT: Record<CostPhase, string> = {
  delivery: "赢单项目签约日及之后的投入",
  presales_converted: "赢单项目签约日之前的售前投入",
  at_risk: "进行中商机的投入（风险敞口）",
  sunk: "已丢单 / 已放弃商机的投入",
  internal: "内部代码（如 TSG999）的投入",
  unregistered: "CRM 中没有记录的项目代码"
};
const OUTCOME_LABEL: Record<CostObjectInvestment["outcome"], string> = { won: "已赢单", open: "进行中", lost: "已丢单", abandoned: "已放弃", na: "—" };
const REASONS = ["竞争失败", "客户取消", "预算不足", "主动放弃", "其他"];

export function num(value: string | number | null | undefined): number {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function days(value: string | null | undefined): string {
  return value == null ? "—" : `${num(value).toLocaleString("zh-CN", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} 人天`;
}

function pct(value: number | null | undefined): string {
  return value == null ? "—" : `${value}%`;
}

function money(value: string | null | undefined): string | null {
  return value == null ? null : `¥${num(value).toLocaleString("zh-CN", { maximumFractionDigits: 0 })}`;
}

// What the table search looks at: code, name and customer.
const itemText = (item: CostObjectInvestment) => `${item.code} ${item.subject ?? ""} ${item.customer ?? ""}`;
const SEARCH_HINT = "搜索代码、名称或客户";
// CRM subjects repeat the code ("APH163-杭州…"); the code is already in its own line.
const subjectOf = (item: CostObjectInvestment) => (item.subject ?? "").replace(new RegExp(`^${item.code}\\s*[-—–_：:]\\s*`), "") || "—";

function errorMessage(err: unknown, fallback: string): string {
  return err instanceof Error ? err.message : fallback;
}

export function InvestmentAnalysisPage({ canSeeCost, canEditOutcome }: { canSeeCost: boolean; canEditOutcome: boolean }) {
  const now = currentMonth();
  const [mode, setMode] = useState<PeriodMode>("ytd");
  const [month, setMonth] = useState(previousMonth(now));
  const [startMonth, setStartMonth] = useState(`${now.slice(0, 4)}-01`);
  const [endMonth, setEndMonth] = useState(now);
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  // v1.51: the four lists are tabs; 需要处理 opens the right one (and 只看停滞 for stalled opportunities).
  const [tab, setTab] = useState<ActionTab>("open");
  const [stalledOnly, setStalledOnly] = useState(false);
  const detailsRef = useRef<HTMLElement>(null);

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      setAnalysis(await fetchInvestmentAnalysis(periodRange(mode, month, startMonth, endMonth)));
    } catch (err) {
      setError(errorMessage(err, "投入分析加载失败"));
    } finally {
      setLoading(false);
    }
  }, [mode, month, startMonth, endMonth]);

  useEffect(() => { void load(); }, [load]);

  function openTab(next: ActionTab, stalled = false) {
    setTab(next);
    setStalledOnly(stalled);
    detailsRef.current?.scrollIntoView({ block: "start", behavior: "smooth" });
  }

  return <div className="investment">
    <section className="panel investment-intro">
      <div className="panel-head">
        <div>
          <p>全部工时按项目代码归集（人天），按商机结论分为履约、获客、在途、沉没等。这是管理口径，用于复盘获单效率；会计上售前人工仍按当期费用处理。</p>
        </div>
        <div className="investment-period">
          <label>统计期间<select value={mode} onChange={e => setMode(e.target.value as PeriodMode)}>
            {(Object.keys(PERIOD_LABELS) as PeriodMode[]).map(key => <option key={key} value={key}>{PERIOD_LABELS[key]}</option>)}
          </select></label>
          {mode === "month" && <MonthPicker value={month} onChange={setMonth} label="统计月份" max={now} />}
          {mode === "range" && <>
            <MonthPicker value={startMonth} onChange={setStartMonth} label="开始月份" max={endMonth || now} />
            <span>至</span>
            <MonthPicker value={endMonth} onChange={setEndMonth} label="结束月份" min={startMonth} max={now} />
          </>}
          <button type="button" className="button secondary" onClick={() => setShowSettings(value => !value)}>{showSettings ? "收起设置" : "分析设置"}</button>
        </div>
      </div>
      {showSettings && analysis && <SettingsForm settings={analysis.settings} canSeeCost={canSeeCost} saved={() => void load()} />}
    </section>

    {error && <div className="error-banner">{error}</div>}
    {loading && !analysis ? <section className="panel"><p className="empty">正在计算投入结构…</p></section> : analysis && <>
      <Overview analysis={analysis} periodLabel={periodText(mode, analysis.period)} />
      <div className="investment-columns">
        <ActionList analysis={analysis} open={openTab} />
        <NonDeliveryChart analysis={analysis} />
      </div>
      <Details analysis={analysis} canEdit={canEditOutcome} changed={() => void load()} tab={tab} setTab={next => { setTab(next); setStalledOnly(false); }}
        stalledOnly={stalledOnly} setStalledOnly={setStalledOnly} sectionRef={detailsRef} />
    </>}
  </div>;
}

/** 总投入: one bar for 履约 vs the rest, then the rest enlarged with its five phases, then the four ratios. */
function Overview({ analysis, periodLabel }: { analysis: Analysis; periodLabel: string }) {
  const { totals, ratios } = analysis;
  const total = num(totals.total_person_days);
  const delivery = num(totals.delivery_person_days);
  const rest = nonDeliveryTotal(analysis);
  const share = (value: number) => total > 0 ? `${((value / total) * 100).toFixed(1)}%` : "—";
  const byPhase = new Map(analysis.structure.map(item => [item.phase, item]));
  const ratioTiles = [
    { label: "有效投入率", value: pct(ratios.effective_investment_share), note: "（履约 + 获客）÷ 总投入" },
    { label: "赢单率", value: pct(ratios.win_rate_by_count), note: `按投入加权 ${pct(ratios.win_rate_by_effort)} · 赢 ${ratios.won_count} / 丢 ${ratios.lost_count}` },
    { label: "沉没成本率", value: pct(ratios.sunk_rate), note: "沉没 ÷（沉没 + 获客）" },
    { label: "平均每单获客", value: ratios.average_cost_to_win_person_days == null ? "—" : `${num(ratios.average_cost_to_win_person_days).toFixed(2)} 人天`, note: `获客占赢单项目总投入 ${pct(ratios.cost_to_win_share)}` },
  ];
  return <section className="panel investment-overview" aria-labelledby="investment-total">
    <div className="overview-head">
      <div><h2 id="investment-total">总投入</h2><strong>{num(totals.total_person_days).toLocaleString("zh-CN", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}<em> 人天</em></strong>
        <small>{periodLabel}{totals.total_cost ? ` · ${money(totals.total_cost)}` : ""}</small></div>
      {total > 0 && <p>其中 <b>履约成本 {days(totals.delivery_person_days)}（{share(delivery)}）</b>；其余 <b>{days(String(rest))}（{share(rest)}）</b>放大在下方</p>}
    </div>
    {total > 0 ? <>
      <div className="overview-split">
        <div className="split-bar" role="img" aria-label={`履约成本 ${share(delivery)}，非履约 ${share(rest)}`}>
          {delivery > 0 && <span className="phase-delivery" style={{ flexGrow: delivery }} />}
          {rest > 0 && <span className="split-rest" style={{ flexGrow: rest }} />}
        </div>
        <div className="split-labels"><span>履约成本 {share(delivery)}</span><span>非履约 {share(rest)}</span></div>
      </div>
      {rest > 0 && <div className="overview-zoom">
        <div className="zoom-bar" role="img" aria-label={`非履约投入 ${days(String(rest))} 的构成`}>
          {NON_DELIVERY.map(phase => num(totals[`${phase}_person_days`]) > 0 && <span key={phase} className={`phase-${phase}`} style={{ flexGrow: num(totals[`${phase}_person_days`]) }}
            title={`${PHASE_LABEL[phase]}：${days(totals[`${phase}_person_days`])}`} />)}
        </div>
        <div className="zoom-legend">{NON_DELIVERY.map(phase => {
          const value = totals[`${phase}_person_days`];
          return <div key={phase} className={phase === "unregistered" && num(value) > 0 ? "warn" : ""}>
            <span><i className={`swatch phase-${phase}`} aria-hidden="true" />{PHASE_LABEL[phase]}</span>
            <b>{num(value).toLocaleString("zh-CN", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}<small> 人天 · {share(num(value))}</small></b>
            <small>{phaseNote(phase, analysis)}</small>
            {analysis.cost_enabled && byPhase.get(phase)?.cost && <small>{money(byPhase.get(phase)?.cost ?? null)}</small>}
          </div>;
        })}</div>
      </div>}
    </> : <p className="empty">该期间没有工时。</p>}
    <dl className="overview-ratios">{ratioTiles.map(tile => <div key={tile.label}><dt>{tile.label}</dt><dd>{tile.value}</dd><dd className="note">{tile.note}</dd></div>)}</dl>
  </section>;
}

function phaseNote(phase: CostPhase, analysis: Analysis): string {
  if (phase === "at_risk") return `${withEffort(analysis).open.length} 个进行中商机，预期沉没 ${days(analysis.totals.expected_sunk_person_days)}`;
  if (phase === "internal") return `内部代码 ${analysis.settings.internal_codes.join("、") || "—"}`;
  if (phase === "unregistered") return `${analysis.ratios.unregistered_count} 个代码在 CRM 没有记录`;
  return PHASE_HINT[phase];
}

function ActionList({ analysis, open }: { analysis: Analysis; open: (tab: ActionTab, stalled?: boolean) => void }) {
  const items = actionItems(analysis);
  return <section className="panel investment-actions" aria-labelledby="investment-actions-title">
    <div className="panel-head"><div><h2 id="investment-actions-title">{items.length ? `需要处理 ${items.length} 件` : "没有需要处理的事项"}</h2>{items.length > 0 && <p>按影响的人天排序</p>}</div></div>
    {items.map((item, index) => <article key={item.key}>
      <div className="action-title"><h3>{item.title}</h3><b>{item.amount}</b></div>
      <p>{item.detail}</p>
      <button type="button" className={`button ${index === 0 ? "primary" : "secondary"}`} onClick={() => open(item.tab, item.stalledOnly)}>{item.button}</button>
    </article>)}
  </section>;
}

/** 每月的非履约投入: delivery is ten times larger, so it is named in the caption instead of drawn. */
function NonDeliveryChart({ analysis }: { analysis: Analysis }) {
  const rows = analysis.monthly;
  if (!rows.length) return null;
  const totals = rows.map(row => NON_DELIVERY.reduce((sum, phase) => sum + num(row[phase]), 0));
  const max = Math.max(1, ...totals);
  const deliveries = rows.map(row => num(row.delivery));
  const peakIndex = totals.indexOf(Math.max(...totals));
  const presales = rows.map(row => num(row.presales_converted));
  const presalesPeak = presales.indexOf(Math.max(...presales));
  const label = (month: string) => `${Number(month.slice(5))}月`;
  return <section className="panel investment-monthly" aria-labelledby="investment-monthly-title">
    <div className="panel-head"><div><h2 id="investment-monthly-title">每月的非履约投入</h2>
      <p>履约成本每月 {Math.min(...deliveries).toFixed(0)}–{Math.max(...deliveries).toFixed(0)} 人天，量级不同，不画在这里{presales[presalesPeak] > 0 ? `；${Number(rows[presalesPeak].month.slice(5))} 月获客投入最多（${presales[presalesPeak].toFixed(1)} 人天）` : ""}</p></div></div>
    <div className="nd-chart" role="img" aria-label={`每月非履约投入：${rows.map((row, index) => `${row.month} ${totals[index].toFixed(0)} 人天`).join("，")}`}
      style={{ gridTemplateColumns: `repeat(${rows.length}, minmax(0, 1fr))` }}>
      {rows.map((row, index) => <div key={row.month} className="nd-col"
        title={`${row.month}\n${NON_DELIVERY.filter(phase => num(row[phase]) > 0).map(phase => `${PHASE_LABEL[phase]}：${days(row[phase])}`).join("\n")}\n履约成本：${days(row.delivery)}`}>
        <span className={index === peakIndex ? "peak" : ""}>{totals[index].toFixed(0)}</span>
        {NON_DELIVERY.slice().reverse().map(phase => num(row[phase]) > 0 && <i key={phase} className={`phase-${phase}`} style={{ height: `${(num(row[phase]) / max) * 85}%` }} />)}
      </div>)}
    </div>
    <div className="nd-axis" style={{ gridTemplateColumns: `repeat(${rows.length}, minmax(0, 1fr))` }}>{rows.map((row, index) => <span key={row.month}>{index === 0 || row.month.endsWith("-01") ? `${row.month.slice(2, 4)}年${label(row.month)}` : label(row.month)}</span>)}</div>
    <ul className="nd-legend">{NON_DELIVERY.map(phase => <li key={phase}><i className={`swatch phase-${phase}`} aria-hidden="true" />{PHASE_LABEL[phase].replace(/成本|投入/, "")}</li>)}</ul>
  </section>;
}

function Details({ analysis, canEdit, changed, tab, setTab, stalledOnly, setStalledOnly, sectionRef }: {
  analysis: Analysis; canEdit: boolean; changed: () => void; tab: ActionTab; setTab: (tab: ActionTab) => void;
  stalledOnly: boolean; setStalledOnly: (value: boolean) => void; sectionRef: React.RefObject<HTMLElement | null>;
}) {
  const lists = withEffort(analysis);
  const tabs: Array<{ key: ActionTab; label: string; count: number; warn?: boolean }> = [
    { key: "open", label: "在途商机", count: lists.open.length },
    { key: "won", label: "赢单的获客成本", count: lists.won.length },
    { key: "sunk", label: "沉没复盘", count: lists.sunk.length },
    { key: "unregistered", label: "未建档代码", count: lists.unregistered.length, warn: lists.unregistered.length > 0 },
  ];
  return <section className="panel investment-details" ref={sectionRef} aria-label="明细">
    <div className="investment-tabs" role="tablist" aria-label="明细分类">{tabs.map(item => <button key={item.key} type="button" role="tab" aria-selected={tab === item.key}
      className={tab === item.key ? "active" : ""} onClick={() => setTab(item.key)}>{item.label} <span className={item.warn ? "warn" : ""}>{item.count}</span></button>)}</div>
    {tab === "open" && <OpenOpportunities analysis={analysis} items={lists.open} without={lists.openWithout} canEdit={canEdit} changed={changed} stalledOnly={stalledOnly} setStalledOnly={setStalledOnly} />}
    {tab === "won" && <WonProjects items={lists.won} />}
    {tab === "sunk" && <SunkReview analysis={analysis} items={lists.sunk} without={lists.sunkWithout} canEdit={canEdit} changed={changed} />}
    {tab === "unregistered" && <Unregistered items={lists.unregistered} total={num(analysis.totals.unregistered_person_days)} canEdit={canEdit} changed={changed} />}
  </section>;
}

function OpenOpportunities({ analysis, items: all, without, canEdit, changed, stalledOnly, setStalledOnly }: {
  analysis: Analysis; items: CostObjectInvestment[]; without: number; canEdit: boolean; changed: () => void; stalledOnly: boolean; setStalledOnly: (value: boolean) => void;
}) {
  const [active, setActive] = useState<string | null>(null);
  const scoped = useMemo(() => stalledOnly ? all.filter(item => item.stalled) : all, [all, stalledOnly]);
  const list = useListQuery(scoped, itemText);
  const items = list.visible;
  return <>
    <p className="tab-note">本期有投入的 {all.length} 个进行中商机，按风险敞口排序；预期沉没 = 在途投入 ×（1 − 赢率），没有赢率时按历史赢单率估算。{without > 0 ? `另有 ${without} 个商机本期没有投入，不列出。` : ""}</p>
    <div className="aging-line">{analysis.aging.map(bucket => <span key={bucket.bucket}>账龄 {bucket.bucket} <b>{bucket.count} 个{bucket.count ? ` · ${days(bucket.person_days)}` : ""}</b></span>)}</div>
    <ListToolbar query={list.query} setQuery={list.setQuery} total={list.total} all={scoped.length} unit="个商机" placeholder={SEARCH_HINT}>
      <label className="list-tools-check"><input type="checkbox" checked={stalledOnly} onChange={e => setStalledOnly(e.target.checked)} />只看超过 {analysis.settings.stall_days} 天没有投入（{all.filter(item => item.stalled).length}）</label>
    </ListToolbar>
    <div className="table-wrap"><table>
      <thead><tr><th>项目代码 / 名称</th><th>客户</th><th className="num">赢率</th><th className="num">在途投入</th><th className="num">预期沉没</th><th className="num">账龄</th><th>最近投入</th><th className="num">人数</th>{canEdit && <th>操作</th>}</tr></thead>
      <tbody>{items.length ? items.map(item => <FragmentRow key={item.code} item={item} active={active === item.code} canEdit={canEdit}
        toggle={() => setActive(active === item.code ? null : item.code)} changed={() => { setActive(null); changed(); }} />)
        : <tr><td className="empty-cell" colSpan={canEdit ? 9 : 8}>{all.length ? "没有符合条件的商机" : "本期没有进行中商机的投入"}</td></tr>}</tbody>
    </table></div>
    <Pager page={list.page} pages={list.pages} setPage={list.setPage} />
  </>;
}

function FragmentRow({ item, active, canEdit, toggle, changed }: { item: CostObjectInvestment; active: boolean; canEdit: boolean; toggle: () => void; changed: () => void }) {
  const idle = daysSince(item.last_work_date);
  return <>
    <tr className={item.stalled ? "row-flag" : ""}>
      <td><strong className="project-code">{item.code}</strong><small className="subject">{subjectOf(item)}</small></td>
      <td>{item.customer ?? "—"}</td>
      <td className="num">{item.win_probability == null ? <span className="muted">未填写</span> : `${item.win_probability}%`}</td>
      <td className="num"><strong>{days(item.at_risk_person_days)}</strong></td>
      <td className="num">{days(item.expected_sunk_person_days)}{item.probability_source && item.probability_source !== "CRM 赢率" && <small>{item.probability_source}</small>}</td>
      <td className="num">{item.presales_age_days == null ? "—" : `${item.presales_age_days} 天`}</td>
      <td>{item.last_work_date ?? "—"}{item.stalled && idle != null && <small className="warn-text">{idle} 天没有投入</small>}</td>
      <td className="num">{item.employee_count}</td>
      {canEdit && <td><button type="button" className="link-button" onClick={toggle}>{active ? "取消" : "记录结论"}</button></td>}
    </tr>
    {active && <tr className="inline-form-row"><td colSpan={9}><OutcomeForm code={item.code} done={changed} cancel={toggle} /></td></tr>}
  </>;
}

// Inline form under a table row, in the drawer form style: a heading with what confirming does, labeled fields,
// then 确认 and 取消.
function OutcomeForm({ code, done, cancel }: { code: string; done: () => void; cancel: () => void }) {
  const [outcome, setOutcome] = useState("lost");
  const [reason, setReason] = useState(REASONS[0]);
  const [outcomeDate, setOutcomeDate] = useState("");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  async function submit() {
    setBusy(true); setMessage(null);
    try {
      await applyAction("recordOpportunityOutcome", { costObject: code, outcome, reason, outcomeDate: outcomeDate || undefined, notes: notes || undefined }, false, "business");
      done();
    } catch (err) {
      setMessage(err instanceof ApiError ? err.message : errorMessage(err, "记录失败"));
    } finally {
      setBusy(false);
    }
  }
  return <div className="row-form">
    <div className="row-form-head"><strong>记录 {code} 的商机结论</strong><small>确认后，该代码的售前投入计为沉没成本；记错了可在「沉没成本复盘」中重新激活。</small></div>
    <div className="row-form-fields">
      <label>结论<select value={outcome} onChange={e => setOutcome(e.target.value)}><option value="lost">已丢单</option><option value="abandoned">已放弃</option></select></label>
      <label>原因<select value={reason} onChange={e => setReason(e.target.value)}>{REASONS.map(r => <option key={r}>{r}</option>)}</select></label>
      <label>结论日期<CalendarDatePicker value={outcomeDate} onChange={setOutcomeDate} label="选择结论日期" clearable /><small>不填按今天记录</small></label>
      <label className="wide">备注<input type="text" placeholder="可选，例如：客户选择了竞品方案" value={notes} onChange={e => setNotes(e.target.value)} /></label>
    </div>
    {message && <p className="row-form-error">{message}</p>}
    <div className="row-form-actions"><button type="button" className="button primary" disabled={busy} onClick={() => void submit()}>{busy ? "提交中…" : "确认记录"}</button><button type="button" className="button secondary" disabled={busy} onClick={cancel}>取消</button></div>
  </div>;
}

function SunkReview({ analysis, items, without, canEdit, changed }: { analysis: Analysis; items: CostObjectInvestment[]; without: number; canEdit: boolean; changed: () => void }) {
  const [message, setMessage] = useState<string | null>(null);
  const [reopening, setReopening] = useState<string | null>(null);
  const [reopenReason, setReopenReason] = useState("");
  const sunk = useListQuery(items, itemText);
  const reasons = analysis.sunk_reasons.filter(reason => num(reason.person_days) > 0);
  const maxReason = Math.max(1, ...reasons.map(r => num(r.person_days)));
  async function reopen(code: string) {
    if (!reopenReason.trim()) { setMessage("请填写重新激活的理由"); return; }
    setMessage(null);
    try { await applyAction("reopenOpportunity", { costObject: code, reason: reopenReason.trim() }, false, "business"); setReopening(null); setReopenReason(""); changed(); }
    catch (err) { setMessage(errorMessage(err, "重新激活失败")); }
  }
  return <>
    <p className="tab-note">沉没成本只用于事后复盘：哪些商机不值得投入、原因是什么，不应作为“已经投了很多所以继续投”的依据。{without > 0 ? `另有 ${without} 个已丢单 / 已放弃的商机本期没有投入，不列出。` : ""}</p>
    {message && <div className="error-banner inset">{message}</div>}
    {items.length > 0 ? <>
      {reasons.length > 1 && <div className="reason-bars">{reasons.map(reason => <div key={reason.reason}>
        <span>{reason.reason}</span>
        <i><em style={{ width: `${(num(reason.person_days) / maxReason) * 100}%` }} /></i>
        <b>{days(reason.person_days)} · {reason.count} 个</b>
      </div>)}</div>}
      {items.length > PAGE_SIZE && <ListToolbar query={sunk.query} setQuery={sunk.setQuery} total={sunk.total} all={items.length} unit="个商机" placeholder={SEARCH_HINT} />}
      <div className="table-wrap"><table>
        <thead><tr><th>项目代码 / 名称</th><th>客户</th><th>结论</th><th className="num">沉没投入</th><th>原因</th><th>来源</th><th>结论日期</th>{canEdit && <th>操作</th>}</tr></thead>
        <tbody>{sunk.visible.length === 0 && <tr><td className="empty-cell" colSpan={canEdit ? 8 : 7}>没有符合条件的商机</td></tr>}{sunk.visible.map(item => <Fragment key={item.code}><tr>
          <td><strong className="project-code">{item.code}</strong><small className="subject">{subjectOf(item)}</small></td>
          <td>{item.customer ?? "—"}</td>
          <td><span className="flag bad">{OUTCOME_LABEL[item.outcome]}</span></td>
          <td className="num"><strong>{days(item.sunk_person_days)}</strong></td>
          <td>{item.outcome_reason ?? "—"}</td>
          <td>{item.outcome_source}{item.outcome_recorded_by && <small>{item.outcome_recorded_by}</small>}</td>
          <td>{item.outcome_date ?? "—"}</td>
          {canEdit && <td>{item.outcome_source === "人工确认" ? <button type="button" className="link-button" onClick={() => { setReopening(reopening === item.code ? null : item.code); setReopenReason(""); }}>{reopening === item.code ? "取消" : "重新激活"}</button> : <span className="muted">以 CRM 为准</span>}</td>}
        </tr>
        {reopening === item.code && <tr className="inline-form-row"><td colSpan={8}><div className="row-form">
          <div className="row-form-head"><strong>重新激活 {item.code}</strong><small>激活后，该代码的投入重新计为在途投入（商机）或未建档投入。</small></div>
          <div className="row-form-fields"><label className="wide">理由<input type="text" placeholder="例如：客户重启采购" value={reopenReason} onChange={e => setReopenReason(e.target.value)} /></label></div>
          <div className="row-form-actions"><button type="button" className="button primary" onClick={() => void reopen(item.code)}>确认激活</button><button type="button" className="button secondary" onClick={() => setReopening(null)}>取消</button></div>
        </div></td></tr>}
        </Fragment>)}</tbody>
      </table></div>
      <Pager page={sunk.page} pages={sunk.pages} setPage={sunk.setPage} />
    </> : <p className="empty">本期没有沉没成本。</p>}
  </>;
}

function WonProjects({ items }: { items: CostObjectInvestment[] }) {
  const won = useListQuery(items, itemText);
  const heavy = items.filter(item => (item.cost_to_win_share ?? 0) > 50).length;
  return <>
    <p className="tab-note">本期有投入的 {items.length} 个赢单项目，按获客成本（签约日前的售前投入）排序{heavy ? `；获客占比超过 50% 的 ${heavy} 个标出来` : ""}。</p>
    {items.length > 0 && <ListToolbar query={won.query} setQuery={won.setQuery} total={won.total} all={items.length} unit="个项目" placeholder={SEARCH_HINT} />}
    <div className="table-wrap"><table>
      <thead><tr><th>项目代码 / 名称</th><th>签约日</th><th className="num">获客成本</th><th className="num">履约成本</th><th className="share-col">获客占比</th></tr></thead>
      <tbody>{won.visible.length ? won.visible.map(item => {
        const share = item.cost_to_win_share;
        return <tr key={item.code} className={(share ?? 0) > 50 ? "row-flag" : ""}>
          <td><strong className="project-code">{item.code}</strong><small className="subject">{subjectOf(item)}</small></td>
          <td>{item.conversion_date ?? <span className="flag warn">缺少签约日</span>}</td>
          <td className="num"><strong>{days(item.presales_converted_person_days)}</strong></td>
          <td className="num">{days(item.delivery_person_days)}</td>
          <td className="share-col"><ShareBar value={share} phase="presales_converted" warn={(share ?? 0) > 50} /></td>
        </tr>;
      }) : <tr><td className="empty-cell" colSpan={5}>{items.length ? "没有符合条件的项目" : "本期没有赢单项目的投入"}</td></tr>}</tbody>
    </table></div>
    <Pager page={won.page} pages={won.pages} setPage={won.setPage} />
  </>;
}

function Unregistered({ items, total, canEdit, changed }: { items: CostObjectInvestment[]; total: number; canEdit: boolean; changed: () => void }) {
  const [active, setActive] = useState<string | null>(null);
  const codes = useListQuery(items, itemText);
  return <>
    <p className="tab-note">有工时但 CRM 没有记录的代码，按投入排序。请在 CRM 补录商机或合同；确定已放弃的可以直接记录结论。</p>
    {items.length > 0 && <ListToolbar query={codes.query} setQuery={codes.setQuery} total={codes.total} all={items.length} unit="个代码" placeholder="搜索代码" />}
    <div className="table-wrap"><table>
      <thead><tr><th>项目代码</th><th className="num">投入</th><th className="share-col">占未建档投入</th><th className="num">人数</th><th>投入期间</th>{canEdit && <th>操作</th>}</tr></thead>
      <tbody>{codes.visible.length ? codes.visible.map(item => {
        const share = total > 0 ? Math.round((num(item.unregistered_person_days) / total) * 1000) / 10 : null;
        return <Fragment key={item.code}>
          <tr className={(share ?? 0) >= 30 ? "row-flag" : ""}>
            <td><strong className="project-code">{item.code}</strong></td>
            <td className="num"><strong>{days(item.unregistered_person_days)}</strong></td>
            <td className="share-col"><ShareBar value={share} phase="unregistered" /></td>
            <td className="num">{item.employee_count}</td>
            <td>{item.first_work_date ?? "—"} ~ {item.last_work_date ?? "—"}</td>
            {canEdit && <td><button type="button" className="link-button" onClick={() => setActive(active === item.code ? null : item.code)}>{active === item.code ? "取消" : "记录结论"}</button></td>}
          </tr>
          {active === item.code && <tr className="inline-form-row"><td colSpan={6}><OutcomeForm code={item.code} done={() => { setActive(null); changed(); }} cancel={() => setActive(null)} /></td></tr>}
        </Fragment>;
      }) : <tr><td className="empty-cell" colSpan={canEdit ? 6 : 5}>{items.length ? "没有符合条件的代码" : "所有投入都已在 CRM 建档"}</td></tr>}</tbody>
    </table></div>
    <Pager page={codes.page} pages={codes.pages} setPage={codes.setPage} />
  </>;
}

function ShareBar({ value, phase, warn = false }: { value: number | null | undefined; phase: CostPhase; warn?: boolean }) {
  return <span className="share-line"><i><em className={`phase-${phase}`} style={{ width: `${Math.min(100, Math.max(0, value ?? 0))}%` }} /></i><b className={warn ? "warn-text" : ""}>{pct(value)}</b></span>;
}

function SettingsForm({ settings, canSeeCost, saved }: { settings: InvestmentSettings; canSeeCost: boolean; saved: () => void }) {
  const [cost, setCost] = useState(settings.standard_person_day_cost ?? "");
  const [stallDays, setStallDays] = useState(String(settings.stall_days));
  const [lost, setLost] = useState(settings.lost_statuses.join("，"));
  const [internal, setInternal] = useState(settings.internal_codes.join("，"));
  const [message, setMessage] = useState<string | null>(null);
  const split = (value: string) => value.split(/[,，\s]+/).map(v => v.trim()).filter(Boolean);
  const payload = useMemo(() => ({
    ...(canSeeCost ? { standard_person_day_cost: cost || null } : {}),
    stall_days: Number(stallDays), lost_statuses: split(lost), internal_codes: split(internal)
  }), [canSeeCost, cost, stallDays, lost, internal]);
  async function save() {
    setMessage(null);
    try { await updateInvestmentSettings(payload); setMessage("已保存"); saved(); }
    catch (err) { setMessage(errorMessage(err, "保存失败")); }
  }
  return <div className="investment-settings">
    {canSeeCost && <label>标准人天成本（元）<input inputMode="decimal" value={cost} placeholder="留空则只显示人天" onChange={e => setCost(e.target.value)} /></label>}
    <label>停滞判定天数<input inputMode="numeric" value={stallDays} onChange={e => setStallDays(e.target.value)} /></label>
    <label>CRM 中表示丢单的状态<input value={lost} onChange={e => setLost(e.target.value)} /></label>
    <label>内部代码<input value={internal} onChange={e => setInternal(e.target.value)} /></label>
    <button type="button" className="button primary" onClick={() => void save()}>保存设置</button>
    {message && <small>{message}</small>}
  </div>;
}
