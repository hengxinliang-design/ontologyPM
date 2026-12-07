import { useState } from "react";
import { agingCards, bridgeBars, changeText, lineNote, shortDate, wan2, weekTabs, yuan2, type DepartmentWeekChange } from "./weekModel";
import "./finance-week.css";

/*
 * 部门经营 · 应收账款 (D82–D84, v1.60): last week's 待收 → this week's, as a bridge; invoices that left the report still
 * owing, as a warning; the aging bands of both weeks; and the invoices behind each step. Classes are fw- prefixed.
 */

/** The chip beside the department total: 「比上期少 73.21 万」. */
export function WeekChangeChip({ week }: { week?: DepartmentWeekChange | null }) {
  const words = week ? changeText(week.change_amount) : null;
  if (!words) return null;
  return <span className={`fw-chip ${words.tone}`}>{words.text}</span>;
}

/** 「上期 2026-11-27 · 共 2 期」, with a warning when a week seems to be missing. */
export function WeekPeriod({ week }: { week?: DepartmentWeekChange | null }) {
  if (!week) return <span className="fw-period">只有一期周报，下次上传后显示与上期的对比</span>;
  return <span className={`fw-period ${week.days_between > 7 ? "gap" : ""}`}>
    上期 {week.previous_report_date}{week.report_count ? ` · 共 ${week.report_count} 期` : ""}
    {week.days_between > 7 && `；两期相隔 ${week.days_between} 天，中间可能少传了一期`}
  </span>;
}

export function FinanceWeekChange({ week, weekReceived }: { week: DepartmentWeekChange; weekReceived: string | null }) {
  const tabs = weekTabs(week);
  const [tab, setTab] = useState(() => tabs.find(t => t.warn)?.key ?? "paid");
  const current = tabs.find(t => t.key === tab) ?? tabs[0];
  const bars = bridgeBars(week);
  const cards = agingCards(week);
  const sameWeek = Number(week.new_week_received_amount ?? 0);
  const gone = week.lines.filter(line => line.change === "dropped_owing");
  const oldGone = gone.filter(line => line.previous_aging_bucket === "91_plus").map(line => line.project_code).filter(Boolean);
  const droppedFrom91 = Number(week.aging.find(band => band.bucket === "91_plus")?.dropped_amount ?? 0);
  const goneOpen = gone.filter(line => line.review_status !== "checked" && line.review_status !== "reappeared").length;

  return <div className="fw-root">
    {bars && <figure className="fw-bridge" aria-labelledby="fw-bridge-title">
      <figcaption><b id="fw-bridge-title">上期待收怎样变成本期待收</b><span>单位：万元</span></figcaption>
      <div className="fw-bars" role="img" aria-label={bars.map(bar => `${bar.label} ${bar.value} 万`).join("，")}>
        {bars.map(bar => <div className="fw-col" key={bar.key} title={`${bar.label}：${bar.value} 万元`}>
          <div className="fw-plot">
            <i className={`fw-bar ${bar.tone}`} style={{ bottom: `${bar.bottom}%`, height: `${bar.height}%` }} />
            <b className={`fw-value ${bar.tone}`} style={{ bottom: `calc(${bar.bottom + bar.height}% + 4px)` }}>{bar.value}</b>
          </div>
          <span className="fw-label">{bar.label}</span>
        </div>)}
      </div>
      {Number(weekReceived ?? 0) > 0 && <p className="fw-foot">财务「本周回款」共 {wan2(weekReceived)}
        {sameWeek > 0 ? `，其中 ${wan2(sameWeek)} 是本周新开、当周收回的发票，不影响待收。` : "。"}</p>}
    </figure>}

    {(week.counts.dropped_owing > 0 || week.older_open_dropped > 0) && <div className="fw-warning" role="note">
      <div>
        {week.counts.dropped_owing > 0 && <b>{week.counts.dropped_owing} 张发票本期不再列出，上期仍有待收 {wan2(week.dropped_amount)}，周报里没有对应回款</b>}
        <p>请向财务确认是已回款、作废红冲还是转到别的表，然后在项目详情中标记已核对
          {goneOpen < week.counts.dropped_owing ? `（已核对 ${week.counts.dropped_owing - goneOpen} 张）` : ""}。
          {oldGone.length > 0 && droppedFrom91 > 0 && ` 其中 ${[...new Set(oldGone)].join("、")} 原本逾期 91 天以上：逾期 91 天以上因此减少 ${wan2(droppedFrom91)}，不是回款。`}
          {week.older_open_dropped > 0 && ` 更早不再列出、仍未核对的还有 ${week.older_open_dropped} 张（${wan2(week.older_open_dropped_amount)}）。`}</p>
      </div>
      {week.counts.dropped_owing > 0 && <button type="button" className="fw-link" onClick={() => setTab("gone")}>查看这 {week.counts.dropped_owing} 张</button>}
    </div>}

    {cards.length > 0 && <div className="fw-aging">{cards.map(card => <div key={card.bucket} className={`fw-aging-card ${card.warn ? "warn" : ""}`}>
      <span>{card.label}</span>
      <b>{card.now}<small> ← {card.before}</small></b>
      <em className={card.droppedShare ? "gone" : ""}>{card.note}</em>
    </div>)}</div>}

    <div className="fw-lists">
      <div className="fw-tabs" role="tablist" aria-label="与上期相比的发票">
        {tabs.map(t => <button key={t.key} type="button" role="tab" aria-selected={t.key === tab}
          className={`fw-tab ${t.key === tab ? "on" : ""} ${t.warn ? "warn" : ""}`} onClick={() => setTab(t.key)}>{t.label}</button>)}
      </div>
      <p className="fw-note">{current.note}</p>
      {current.rows.length === 0 ? <p className="fw-empty">本期没有这类发票。</p> : <div className="table-wrap fw-table-wrap"><table className="fw-table">
        <thead><tr><th>项目</th><th>客户</th><th>开票日期</th><th>责任人</th><th className="num">上期待收</th><th className="num">本期待收</th><th>说明</th></tr></thead>
        <tbody>{current.rows.map((line, index) => <tr key={`${line.line_id ?? line.previous_line_id}-${index}`}
          className={line.change === "dropped_owing" && line.review_status !== "checked" && line.review_status !== "reappeared" ? "fw-open" : ""}>
          <td className="fw-code">{line.project_code ?? "—"}</td><td className="fw-customer">{line.customer ?? "—"}</td><td>{line.invoice_date ?? "—"}</td><td>{line.owner_name ?? "—"}</td>
          <td className="num">{line.change === "new" ? "—" : yuan2(line.previous_outstanding_amount)}</td>
          <td className="num">{line.change === "dropped_owing" || line.change === "dropped_settled" ? "—" : yuan2(line.outstanding_amount)}</td>
          <td className="fw-why">{lineNote(line)}</td>
        </tr>)}</tbody>
      </table></div>}
      <p className="fw-foot">同一张发票按「项目代码 + 开票日期 + 开票合计」认定（周报没有发票号）；只和紧邻的上一期 {shortDate(week.previous_report_date)} 比较。</p>
    </div>
  </div>;
}
