import { useCallback, useEffect, useState } from "react";
import type { ChangeEvent } from "react";
import { fetchCostImports, fetchCrmImportLogs, fetchEmployeeWorktime, fetchFinanceImports, importCrmFile, importFinanceReceivables, importProjectCosts } from "../api";
import type { CostImportResult, FinanceImportResult } from "../api";
import type { CrmImportLog, SyncStatus } from "../types";
import { ageText, costPeriodText, daysSince, isStale, latestByType, mergeHistory, shortTime, STALE_DAYS, yuan } from "./syncModel";
import type { CostImport, FinanceImport, SourceId } from "./syncModel";
import "./sync.css";

type CrmResult = Awaited<ReturnType<typeof importCrmFile>>;
type Filter = "all" | SourceId;
const LOG_PAGE = 50;
const SHOWN = 20;

/**
 * 项目/商机数据维护 (v1.59): every data source in one row (what it feeds, how old its last upload is, the last result,
 * its own upload button and file format), then one upload history for CRM files and the finance weekly report.
 */
export function DataMaintenancePage({ sync, refresh, reportError, openWorktime, canSeeWorktime = true }: {
  sync: SyncStatus | null;
  refresh: () => Promise<void>;
  reportError: (message: string | null) => void;
  openWorktime?: () => void;
  /** The worktime row reads 员工工时数据, which needs that menu (employeeWorktime). */
  canSeeWorktime?: boolean;
}) {
  const [crmLogs, setCrmLogs] = useState<CrmImportLog[]>([]);
  const [crmPages, setCrmPages] = useState({ loaded: 0, total: 0 });
  const [finance, setFinance] = useState<FinanceImport[]>([]);
  // undefined while loading, null when it cannot be read.
  const [worktime, setWorktime] = useState<{ month: string | null; people: number; entries: number } | null | undefined>(canSeeWorktime ? undefined : null);
  const [busy, setBusy] = useState<SourceId | null>(null);
  const [crmResult, setCrmResult] = useState<{ source: SourceId; value: CrmResult } | null>(null);
  const [financeResult, setFinanceResult] = useState<FinanceImportResult | null>(null);
  const [costs, setCosts] = useState<CostImport[]>([]);
  const [costResult, setCostResult] = useState<CostImportResult | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [shown, setShown] = useState(SHOWN);

  const loadLogs = useCallback(async () => {
    const [page, reports, sheets] = await Promise.all([
      fetchCrmImportLogs({ page: 1, pageSize: LOG_PAGE }).catch(() => null),
      fetchFinanceImports().catch(() => [] as FinanceImport[]),
      fetchCostImports().catch(() => [] as CostImport[])
    ]);
    setCosts(sheets);
    setCrmLogs(page?.data ?? []);
    setCrmPages({ loaded: page ? 1 : 0, total: page?.meta.total_pages ?? 0 });
    setFinance(reports);
  }, []);
  useEffect(() => { void loadLogs(); }, [loadLogs]);
  useEffect(() => {
    if (!canSeeWorktime) { setWorktime(null); return; }
    let live = true;
    fetchEmployeeWorktime({ period: "month" }).then(async first => {
      const latest = first.meta.latest_work_month;
      const data = latest && first.meta.period_label !== latest ? await fetchEmployeeWorktime({ period: "month", month: latest }) : first;
      if (live) setWorktime({ month: latest, people: data.data.length, entries: data.data.reduce((sum, row) => sum + row.entry_count, 0) });
    }).catch(() => { if (live) setWorktime(null); });
    return () => { live = false; };
  }, [canSeeWorktime]);

  async function loadOlder() {
    const next = crmPages.loaded + 1;
    const page = await fetchCrmImportLogs({ page: next, pageSize: LOG_PAGE }).catch(() => null);
    if (page) { setCrmLogs(current => [...current, ...page.data]); setCrmPages({ loaded: next, total: page.meta.total_pages }); }
  }

  async function uploadCrm(source: "contract" | "opportunity", event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setBusy(source); reportError(null);
    try {
      const value = await importCrmFile(source === "contract" ? "contract_order" : "sales_opportunity", file);
      setCrmResult({ source, value });
      await Promise.all([refresh(), loadLogs()]);
    } catch (err) {
      reportError(err instanceof Error ? err.message : "CRM 数据导入失败");
    } finally { setBusy(null); }
  }

  async function uploadFinance(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setBusy("finance"); reportError(null);
    try {
      setFinanceResult(await importFinanceReceivables(file));
      await Promise.all([refresh(), loadLogs()]);
    } catch (err) {
      reportError(err instanceof Error ? err.message : "财务应收导入失败");
    } finally { setBusy(null); }
  }

  async function uploadCosts(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setBusy("cost"); reportError(null);
    try {
      setCostResult(await importProjectCosts(file));
      await Promise.all([refresh(), loadLogs()]);
    } catch (err) {
      reportError(err instanceof Error ? err.message : "项目成本导入失败");
    } finally { setBusy(null); }
  }

  const latest = latestByType(crmLogs);
  const sheet = [...costs].sort((a, b) => b.cutoff_date.localeCompare(a.cutoff_date))[0];
  const report = [...finance].sort((a, b) => b.report_date.localeCompare(a.report_date))[0];
  const history = mergeHistory(crmLogs, finance, costs).filter(row => filter === "all" || row.source === filter);
  const merged = sync?.validation.merged_opportunities;

  const age = (iso: string | undefined, label?: string) => {
    if (!iso) return <span className="dm-age none"><i />还没有上传</span>;
    const days = daysSince(iso);
    return <span className={`dm-age ${isStale(days) ? "stale" : "fresh"}`}><i />{label ?? ageText(days)}</span>;
  };
  const lastResult = (log?: CrmImportLog) => log ? `上次：${[`新增 ${log.inserted_records}`, `更新 ${log.updated_records}`, `无变化 ${log.unchanged_records}`].join(" · ")}` : "";
  const upload = (source: SourceId, label: string, primary: boolean, onChange: (event: ChangeEvent<HTMLInputElement>) => void, accept: string) =>
    <label className={`button ${primary ? "primary" : "secondary"} dm-upload ${busy ? "disabled" : ""}`}>
      <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M8 11V3M4.5 6.5 8 3l3.5 3.5M3 13h10" /></svg>
      {busy === source ? "导入中…" : label}<input type="file" accept={accept} hidden disabled={busy !== null} onChange={onChange} /></label>;

  const crmDone = (source: SourceId) => crmResult?.source === source && <div className="dm-result" role="status">
    <b>已导入 {crmResult.value.filename}</b>
    <span>解析 {crmResult.value.parsed_rows} 行 · 新增 {crmResult.value.validation.inserted_records ?? 0} · 更新 {crmResult.value.validation.updated_records ?? 0} · 无变化 {crmResult.value.validation.unchanged_records ?? 0}</span>
    {crmResult.value.project_codes != null && <span>识别项目代码 {crmResult.value.project_codes} 个</span>}
    {crmResult.value.unmatched_project_rows > 0 && <em>待补充项目编号 {crmResult.value.unmatched_project_rows} 条</em>}
    {crmResult.value.receipt_changes && (crmResult.value.receipt_changes.changes > 0 || crmResult.value.receipt_changes.opening_estimates > 0) && <em title="合同 CRM 累计回款相对上次上传的变化，计入经营收入（D68）">
      回款变动 {crmResult.value.receipt_changes.changes} 条（{Number(crmResult.value.receipt_changes.change_amount).toLocaleString("zh-CN")} 元）{crmResult.value.receipt_changes.opening_estimates > 0 ? `，期初估算 ${crmResult.value.receipt_changes.opening_estimates} 条` : ""}</em>}
    {(crmResult.value.thousand_yuan_amounts ?? 0) > 0 && <em>预期金额按千元换算 {crmResult.value.thousand_yuan_amounts} 条</em>}
    {(crmResult.value.unreadable_amounts ?? []).length > 0 && <em title={(crmResult.value.unreadable_amounts ?? []).join("\n")}>无法识别的预期金额 {crmResult.value.unreadable_amounts?.length} 条（保留原值）</em>}
    {(crmResult.value.relative_dates ?? 0) > 0 && <em title={(crmResult.value.relative_date_examples ?? []).join("\n")}>相对日期按导入日换算 {crmResult.value.relative_dates} 条</em>}
    {(crmResult.value.unreadable_dates ?? 0) > 0 && <em title={(crmResult.value.unreadable_date_examples ?? []).join("\n")}>无法识别的日期 {crmResult.value.unreadable_dates} 条（已留空）</em>}
    <button type="button" aria-label="关闭导入结果" onClick={() => setCrmResult(null)}>×</button>
  </div>;

  return <div className="dm-page">
    <p className="dm-lead">系统的数据靠手工上传。导入只更新来源字段；项目类型、预算人天、项目经理、里程碑、回款确认等人工维护的内容不会被覆盖。</p>

    <section className="panel dm-sources" aria-labelledby="dm-sources-title">
      <div className="dm-sources-head"><h2 id="dm-sources-title">数据来源</h2><span>按最近一次上传计算，超过 {STALE_DAYS} 天标为橙色</span></div>

      <article className="dm-source">
        <div className="dm-source-main">
          <div className="dm-source-name"><h3>合同 / 订单</h3><span>XToolsCRM 合同订单列表导出 · Excel、CSV 或 JSON</span></div>
          <div className="dm-feeds"><span>项目管理</span><span>CRM 数据查询</span><span>部门经营 · 新签与经营收入</span></div>
        </div>
        <div className="dm-source-state">
          {age(latest.contract?.imported_at)}
          <span>{latest.contract ? `${shortTime(latest.contract.imported_at)} · ${latest.contract.filename}` : "上传 XToolsCRM 导出的合同订单列表"}{sync ? ` · ${sync.source_stats.contract_order} 条合同` : ""}</span>
          <small>{lastResult(latest.contract)}</small>
        </div>
        <div className="dm-source-actions">{upload("contract", "上传合同文件", true, event => void uploadCrm("contract", event), ".xlsx,.csv,.json")}</div>
        {crmDone("contract")}
        <Format rows={[
          ["必填", "主题、所有者（或负责人、我方签约人）"],
          ["建议保留", "ID（CRM 内部 ID：重复导入时据此识别同一条记录）、对应客户、分类、签约时间、总金额、回款金额、开票金额、状态"],
          ["项目代码", "不需要单独一列：从主题开头的代码识别，例如「HJA114-鸿基伟业……补充协议第3号」→ HJA114；同一代码的多份合同、补充协议归到同一个项目。有「项目编号」列时以该列为准。"],
          ["金额", "按元读取。"],
          ["日期", "2026-11-10、2026/11/10、2026年11月10日、Excel 日期；「今天 / 昨天 / 前天 / N天前」按上传当天换算，无法识别的留空并提示。"],
          ["客户", "「〖HJA〗」这类括号会去掉，按 HJA 归到同一客户。"]
        ]} />
      </article>

      <article className="dm-source">
        <div className="dm-source-main">
          <div className="dm-source-name"><h3>销售机会</h3><span>XToolsCRM 销售机会列表导出 · Excel、CSV 或 JSON</span></div>
          <div className="dm-feeds"><span>CRM 数据查询</span><span>投入成本分析</span></div>
        </div>
        <div className="dm-source-state">
          {age(latest.opportunity?.imported_at)}
          <span>{latest.opportunity ? `${shortTime(latest.opportunity.imported_at)} · ${latest.opportunity.filename}` : "上传 XToolsCRM 导出的销售机会列表"}{sync ? ` · ${sync.source_stats.sales_opportunity} 条商机` : ""}{merged ? `，${merged} 条已转项目` : ""}</span>
          <small>{lastResult(latest.opportunity)}</small>
        </div>
        <div className="dm-source-actions">{upload("opportunity", "上传商机文件", false, event => void uploadCrm("opportunity", event), ".xlsx,.csv,.json")}</div>
        {crmDone("opportunity")}
        <Format rows={[
          ["必填", "主题、所有者（或负责人、我方签约人）"],
          ["建议保留", "ID、项目编号、对应客户、机会主题、预期金额、预计签单日期、可能性、阶段、状态、更新日期"],
          ["金额", "「预期金额」是千元，导入时乘以 1000 换算为元（例如 550 → 550,000.00），导入结果中显示换算了多少条。"],
          ["日期", "预计签单日期的「明天 / 后天 / N天后」按上传当天换算。"]
        ]} />
      </article>

      <article className="dm-source">
        <div className="dm-source-main">
          <div className="dm-source-name"><h3>财务应收周报</h3><span>财务每周发出的《应收账款明细表》xlsx</span></div>
          <div className="dm-feeds"><span>项目详情 · 应收账款</span><span>部门经营 · 财务应收</span></div>
        </div>
        <div className="dm-source-state">
          {report ? age(report.report_date, `截至 ${report.report_date} · ${ageText(daysSince(report.imported_at))}上传`) : age(undefined)}
          <span>{report ? `${report.filename ?? "—"} · ${report.line_count} 张发票 · 待收 ${yuan(report.outstanding_total)}` : "上传财务每周的应收账款明细表"}</span>
          <small>{finance.length ? `共 ${finance.length} 期 · 同一表头日期重复上传会替换` : ""}</small>
        </div>
        <div className="dm-source-actions">{upload("finance", "上传周报", false, event => void uploadFinance(event), ".xlsx")}</div>
        {financeResult && <div className="dm-result" role="status">
          <b>已导入 {financeResult.filename}（截至 {financeResult.report_date}{financeResult.replaced ? "，已替换同日旧数据" : ""}）</b>
          <span>发票 {financeResult.receivable_lines} 张，待收 {yuan(financeResult.outstanding_total)}{financeResult.bad_debt_lines ? `；已计提坏账 ${financeResult.bad_debt_lines} 张 ${yuan(financeResult.bad_debt_total)}` : ""}</span>
          <span>项目代码 {financeResult.codes} 个，对上 {financeResult.matched_codes} 个</span>
          {financeResult.unmatched_codes.length > 0 && <em title={financeResult.unmatched_codes.join("、")}>未匹配 {financeResult.unmatched_codes.length} 个（仍计入部门合计）：{financeResult.unmatched_codes.slice(0, 8).join("、")}{financeResult.unmatched_codes.length > 8 ? " 等" : ""}</em>}
          <button type="button" aria-label="关闭导入结果" onClick={() => setFinanceResult(null)}>×</button>
        </div>}
        <Format rows={[
          ["读取", "应收账款明细、已计提坏账、已回款未开票三张表。"],
          ["期次", "按表头日期保存为一期，同一日期重复上传会替换。"],
          ["对照", "责任人是中文名，与 CRM 所有者的对照在 系统设置 › 财务责任人对照 确认。"]
        ]} />
      </article>

      <article className="dm-source">
        <div className="dm-source-main">
          <div className="dm-source-name"><h3>项目成本</h3><span>财务每月按项目提取的已发生成本表 xlsx</span></div>
          <div className="dm-feeds"><span>项目详情 · 成本与毛利</span></div>
        </div>
        <div className="dm-source-state">
          {sheet ? age(sheet.cutoff_date, `截至 ${sheet.cutoff_date} · ${ageText(daysSince(sheet.imported_at))}上传`) : age(undefined)}
          <span>{sheet ? `截至 ${sheet.cutoff_date} · ${sheet.period_line_count ?? sheet.line_count} 个项目 · 已发生成本 ${yuan(sheet.period_cost_total ?? sheet.cost_total)}` : "上传财务按项目提取的成本表"}</span>
          <small>{costs.length ? `共 ${new Set(costs.map(item => item.cutoff_date)).size} 期 · 同一截止日期再上传，只替换文件里列出的项目` : ""}</small>
        </div>
        <div className="dm-source-actions">{upload("cost", "上传成本表", false, event => void uploadCosts(event), ".xlsx")}</div>
        {costResult && <div className="dm-result" role="status">
          <b>已导入 {costResult.filename}（截至 {costResult.cutoff_date}）</b>
          {costResult.period_lines !== undefined && <span>{costPeriodText(costResult)}</span>}
          <span>{(costResult.sheets ?? []).length > 1 ? <span title={costResult.sheets!.join("、")}>读取 {costResult.sheets!.length} 张工作表，</span> : null}{costResult.lines} 个项目，已发生成本 {yuan(costResult.cost_total)}；对上项目 {costResult.matched_codes} 个</span>
          {costResult.unmatched_codes.length > 0 && <em title={costResult.unmatched_codes.join("、")}>未建档 {costResult.unmatched_codes.length} 个：{costResult.unmatched_codes.slice(0, 8).join("、")}{costResult.unmatched_codes.length > 8 ? " 等" : ""}</em>}
          {(costResult.not_entered_codes ?? []).length > 0 && <em title={costResult.not_entered_codes!.join("、")}>列出但没有录入成本 {costResult.not_entered_codes!.length} 个（各类成本全空，不算毛利率；没有成本请填 0 或「-」）：{costResult.not_entered_codes!.slice(0, 8).join("、")}{costResult.not_entered_codes!.length > 8 ? " 等" : ""}</em>}
          {costResult.skipped_codes.length > 0 && <em title={costResult.skipped_codes.join("、")}>多个项目代码写在一行、无法拆分，未导入：{costResult.skipped_codes.join("、")}</em>}
          {costResult.warnings.map(text => <em key={text}>{text}</em>)}
          <button type="button" aria-label="关闭导入结果" onClick={() => setCostResult(null)}>×</button>
        </div>}
        <Format rows={[
          ["读取", "表头「截止日期：2026年9月30日」，列 项目代码、合同金额、已开票、已回款，已发生成本下的 工资及社保公积金、差旅费、外包成本、业务招待费、房租费、商务费用、小计；合计行不导入。"],
          ["未录入", "某个项目各类成本格全部为空（小计为公式 0）记为未录入，不当作 0 成本、不算毛利率；没有发生成本请在任一格填 0 或「-」。最新一期没有某个项目时，沿用它最近一期已录入的成本。"],
          ["期次", "每月一期、累计到月末；同一截止日期重复上传以最新文件为准，相邻两期之差为当月成本。"],
          ["金额", "按财务入账金额使用，不换算税额；小计与各类之和不一致时列出，以小计为准。"]
        ]} />
      </article>

      <article className="dm-source">
        <div className="dm-source-main">
          <div className="dm-source-name"><h3>员工工时</h3><span>工时系统导出的每日项目工时 Excel</span></div>
          <div className="dm-feeds"><span>员工工时数据</span><span>资源运营监控</span><span>项目管理 · 预算使用率</span></div>
        </div>
        <div className="dm-source-state">
          <span className="dm-age plain"><i />{worktime === undefined ? "正在读取…" : worktime === null ? (canSeeWorktime ? "暂时读不到工时数据" : "需要员工工时数据权限才能查看") : worktime.month ? `最新到 ${worktime.month}` : "还没有工时数据"}</span>
          <span>{worktime?.month ? `${worktime.month} · ${worktime.people} 人 · ${worktime.entries.toLocaleString("zh-CN")} 条记录` : ""}</span>
          <small>在员工工时数据页导入，结果也在那里显示</small>
        </div>
        <div className="dm-source-actions">{openWorktime && <button type="button" className="button secondary" onClick={openWorktime}>去员工工时数据导入</button>}</div>
      </article>
    </section>

    <section className="panel dm-history" aria-labelledby="dm-history-title">
      <div className="dm-history-head">
        <div><h2 id="dm-history-title">上传记录</h2><p>只记录成功保存的文件，最新的在前。员工工时的导入记录在员工工时数据页。</p></div>
        <div className="dm-seg" role="group" aria-label="按来源筛选">
          {([["all", "全部"], ["contract", "合同"], ["opportunity", "商机"], ["finance", "财务"], ["cost", "成本"]] as Array<[Filter, string]>).map(([value, label]) =>
            <button key={value} type="button" className={filter === value ? "active" : ""} aria-pressed={filter === value} onClick={() => { setFilter(value); setShown(SHOWN); }}>{label}</button>)}
        </div>
      </div>
      <div className="table-wrap"><table className="dm-table">
        <thead><tr><th>上传时间</th><th>来源</th><th>文件</th><th>结果</th></tr></thead>
        <tbody>{history.slice(0, shown).map(row => <tr key={row.key}>
          <td className="dm-time">{shortTime(row.time)}</td>
          <td><span className={`dm-src ${row.source}`}>{row.source === "contract" ? "合同 / 订单" : row.source === "opportunity" ? "销售机会" : row.source === "cost" ? "项目成本" : "财务应收"}</span></td>
          <td className="dm-file">{row.file}</td>
          <td>{row.result}</td>
        </tr>)}</tbody>
      </table></div>
      {!history.length && <p className="dm-muted">还没有上传记录。</p>}
      {(history.length > shown || crmPages.loaded < crmPages.total) && <div className="dm-more">
        {history.length > shown ? <button type="button" className="button secondary" onClick={() => setShown(n => n + SHOWN)}>显示更多</button>
          : <button type="button" className="button secondary" onClick={() => void loadOlder()}>加载更早的 CRM 记录</button>}
      </div>}
    </section>
  </div>;
}

function Format({ rows }: { rows: Array<[string, string]> }) {
  return <details className="dm-format">
    <summary>文件格式说明</summary>
    <dl>{rows.map(([term, text]) => <div key={term}><dt>{term}</dt><dd>{text}</dd></div>)}</dl>
  </details>;
}
