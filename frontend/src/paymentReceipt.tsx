import { FormEvent, useState } from "react";
import { CalendarDatePicker } from "./components/CalendarDatePicker";
import type { PaymentReceipt } from "./api";
import type { NodeReceipt, ShortfallChange } from "./types";

/** D71: what would still be missing after this receipt (0 when it covers everything, null when it cannot be told). */
export function receiptShortfall(outstanding: string | null | undefined, amount: string): number | null {
  if (outstanding == null || outstanding === "" || amount.trim() === "") return null;
  const left = Number(outstanding) - Number(amount);
  return Number.isFinite(left) ? Math.round(left * 100) / 100 : null;
}

/**
 * D71 (user 2026-11-23): the customer may pay only part of a node, e.g. when implementation ran into problems.
 * The manager enters what actually arrived; a shortfall needs the date it is expected and is then followed up.
 */
export function ReceiptForm({ outstanding, today, saving, money, onSubmit, onCancel, finance }: {
  outstanding: string | null;
  today: string;
  saving: boolean;
  money: (value: string | null) => string;
  onSubmit: (receipt: PaymentReceipt) => void;
  onCancel: () => void;
  /** D103: opened from finance's report — the amount it shows unconfirmed and the report that showed it. */
  finance?: { amount: string; reportDate: string; invoiceKey?: string } | null;
}) {
  const [amount, setAmount] = useState(finance?.amount ?? outstanding ?? "");
  const [date, setDate] = useState(finance?.reportDate && finance.reportDate <= today ? finance.reportDate : today);
  const [due, setDue] = useState("");
  const shortfall = receiptShortfall(outstanding, amount);
  const partial = shortfall != null && shortfall > 0;
  const over = shortfall != null && shortfall < 0;
  function submit(event: FormEvent) {
    event.preventDefault();
    if (over || (partial && !due)) return;
    onSubmit({ actualAmount: amount.trim() || undefined, actualDate: date, remainingDueDate: partial ? due : undefined,
      ...(finance ? { receiptSource: "financeReport" as const, financeReportDate: finance.reportDate, financeInvoiceKey: finance.invoiceKey } : {}) });
  }
  return <form className="receipt-form" onSubmit={submit} aria-label="确认到账">
    {finance && <p className="receipt-note basis">按 {finance.reportDate} 财务周报预填；到账日期请按实际改</p>}
    <label>本次到账金额<input inputMode="decimal" required value={amount} onChange={e => setAmount(e.target.value)} aria-label="本次到账金额" /></label>
    <label>到账日期<CalendarDatePicker value={date} onChange={setDate} label="选择到账日期" /></label>
    {partial && <label>缺口预计到账日期<CalendarDatePicker value={due} onChange={setDue} label="选择缺口预计到账日期" /></label>}
    <p className={`receipt-note ${over ? "error" : partial ? "partial" : ""}`}>
      {over ? `超过未到账金额 ${money(outstanding)}`
        : partial ? `部分到账：缺口 ${money(shortfall.toFixed(2))} 将纳入跟踪，请填写预计到账日期`
        : `全部到账${outstanding != null ? `（${money(outstanding)}）` : ""}，确认后锁定`}
    </p>
    <div className="receipt-actions">
      <button type="button" className="row-action" disabled={saving} onClick={onCancel}>取消</button>
      <button type="submit" className="row-action primary" disabled={saving || over || (partial && !due)}>确认到账</button>
    </div>
  </form>;
}

const SOURCE_LABEL: Record<NodeReceipt["source"], string> = { manual: "手工确认", financeReport: "按财务周报", migrated: "迁移", correction: "更正" };

/** D103: one line per receipt and per shortfall date, oldest first — what happened on a node, in order. */
export function nodeTimeline(receipts: NodeReceipt[] = [], changes: ShortfallChange[] = [], money: (value: string | null) => string) {
  const lines = [
    ...receipts.map(r => r.source === "correction" ? { key: r.receipt_id, at: `${r.received_on} ${r.confirmed_at}`, date: r.received_on,
      text: `更正 ${money(r.amount)}`, detail: [Number(r.shortfall_after ?? 0) > 0 ? `更正后缺口 ${money(r.shortfall_after)}` : null, r.notes, r.confirmed_by]
        .filter(Boolean).join(" · ") } : ({ key: r.receipt_id, at: `${r.received_on} ${r.confirmed_at}`, date: r.received_on,
      text: `到账 ${money(r.amount)}`, detail: [Number(r.shortfall_after ?? 0) > 0 ? `剩余缺口 ${money(r.shortfall_after)}` : "全部到账",
        SOURCE_LABEL[r.source] + (r.finance_report_date ? `（${r.finance_report_date} 周报）` : ""), r.confirmed_by, r.notes].filter(Boolean).join(" · ") })),
    ...changes.map(c => ({ key: c.change_id, at: `${c.changed_at.slice(0, 10)} ${c.changed_at}`, date: c.changed_at.slice(0, 10),
      text: c.from_date ? `缺口预计 ${c.from_date} → ${c.to_date}` : `缺口 ${money(c.shortfall_amount)} 预计 ${c.to_date} 到账`,
      detail: [c.from_date ? `缺口 ${money(c.shortfall_amount)}` : null, c.reason, c.changed_by].filter(Boolean).join(" · ") })),
  ];
  return lines.sort((a, b) => a.at.localeCompare(b.at));
}

/** D103: the node's receipts and shortfall dates, folded to one line until opened. */
export function NodeHistory({ receipts, changes, money }: {
  receipts?: NodeReceipt[];
  changes?: ShortfallChange[];
  money: (value: string | null) => string;
}) {
  const lines = nodeTimeline(receipts, changes, money);
  if (!lines.length) return null;
  const corrections = (receipts ?? []).filter(r => r.source === "correction").length;
  return <details className="node-history">
    <summary>回款过程 · {(receipts?.length ?? 0) - corrections} 次到账{corrections ? ` · ${corrections} 次更正` : ""}{changes?.length ? ` · ${changes.length} 次缺口日期` : ""}</summary>
    <ol>{lines.map(line => <li key={line.key}><span>{line.date}</span><b>{line.text}</b>{line.detail && <small>{line.detail}</small>}</li>)}</ol>
  </details>;
}

/**
 * D104 (user 2026-12-12, 新宏昌): a node confirmed for more than arrived goes back to what actually arrived. The first
 * receipt stays on record; a reason is required, and a remaining shortfall needs its expected date.
 */
export function CorrectionForm({ planned, current, suggested, today, saving, money, onSubmit, onCancel }: {
  planned: string;
  current: string;
  /** What CRM's received total would cover on this node (D104), as a starting value. */
  suggested?: string | null;
  today: string;
  saving: boolean;
  money: (value: string | null) => string;
  onSubmit: (correction: { receivedAmount: string; reason: string; remainingDueDate?: string }) => void;
  onCancel: () => void;
}) {
  const [amount, setAmount] = useState(suggested ?? "");
  const [reason, setReason] = useState("");
  const [due, setDue] = useState("");
  const value = amount.trim() === "" ? null : Number(amount);
  const invalid = value == null || !Number.isFinite(value) || value < 0 || value >= Number(current);
  const shortfall = value == null || invalid ? null : Math.round((Number(planned) - value) * 100) / 100;
  const needsDue = value != null && !invalid && value > 0;
  const ready = !invalid && reason.trim() !== "" && (!needsDue || (due !== "" && due >= today));
  return <form className="receipt-form" aria-label="更正到账" onSubmit={event => { event.preventDefault(); if (ready) onSubmit({
    receivedAmount: amount.trim(), reason: reason.trim(), remainingDueDate: needsDue ? due : undefined }); }}>
    {suggested != null && <p className="receipt-note basis">按 CRM 已回款依次分配推算的应到账 {money(suggested)}，请核对后填写实际金额</p>}
    <label>更正后累计到账<input inputMode="decimal" required value={amount} onChange={e => setAmount(e.target.value)} aria-label="更正后累计到账" /></label>
    {needsDue && <label>缺口预计到账日期<CalendarDatePicker value={due} onChange={setDue} label="选择缺口预计到账日期" /></label>}
    <label className="receipt-reason">原因<input required maxLength={500} value={reason} placeholder="如：蓝图款客户只付 35 万，原按全额确认" onChange={e => setReason(e.target.value)} /></label>
    <p className={`receipt-note ${invalid && value != null ? "error" : "partial"}`}>
      {value == null ? `当前已到账 ${money(current)}，填写实际到账的累计金额`
        : invalid ? `须小于当前已到账 ${money(current)}、不小于 0；又到了钱请用「确认到账」`
        : value === 0 ? "更正为 0：节点回到未到账，原到账记录保留"
        : `更正后缺口 ${money(shortfall?.toFixed(2) ?? null)}，纳入跟踪；原到账记录保留`}
    </p>
    <div className="receipt-actions">
      <button type="button" className="row-action" disabled={saving} onClick={onCancel}>取消</button>
      <button type="submit" className="row-action primary" disabled={saving || !ready}>更正到账</button>
    </div>
  </form>;
}

/** D71: the customer moved the date for the rest of a partly received node. */
export function ShortfallDateForm({ current, saving, onSubmit, onCancel }: {
  current: string;
  saving: boolean;
  onSubmit: (date: string, reason: string) => void;
  onCancel: () => void;
}) {
  const [due, setDue] = useState(current);
  const [reason, setReason] = useState("");
  return <form className="receipt-form" aria-label="调整缺口预计到账日期" onSubmit={event => { event.preventDefault(); if (due) onSubmit(due, reason.trim()); }}>
    <label>缺口预计到账日期<CalendarDatePicker value={due} onChange={setDue} label="选择缺口预计到账日期" /></label>
    <label className="receipt-reason">原因<input maxLength={500} value={reason} placeholder="如：客户验收后支付剩余款项" onChange={e => setReason(e.target.value)} /></label>
    <div className="receipt-actions">
      <button type="button" className="row-action" disabled={saving} onClick={onCancel}>取消</button>
      <button type="submit" className="row-action primary" disabled={saving || !due || due === current}>保存</button>
    </div>
  </form>;
}

/**
 * D72 (user 2026-11-23): CRM is the record of what was received, kept by hand and updated later. When the system's
 * confirmations differ from it, the project says so — a reminder to update one side, not a warning. The comparison is
 * the ontology's (Project.crmReceiptCheck); the page only words it. Amounts are null without finance access.
 */
export function CrmReceiptNote({ check, difference, crmReceived, money }: {
  check?: "matched" | "crm_behind" | "system_behind" | null;
  difference?: string | null;
  crmReceived?: string | null;
  money: (value: string | null) => string;
}) {
  if (check !== "crm_behind" && check !== "system_behind") return null;
  const gap = difference == null ? null : Math.abs(Number(difference)).toFixed(2);
  const confirmed = difference == null || crmReceived == null ? null : (Number(crmReceived) + Number(difference)).toFixed(2);
  const figures = confirmed != null ? `系统确认到账 ${money(confirmed)}，CRM 已回款 ${money(crmReceived ?? null)}，相差 ${money(gap)}。` : "";
  return <p className="crm-receipt-note" role="note">
    <strong>{check === "crm_behind" ? "系统多于 CRM" : "系统未确认到账"}</strong>
    {figures}{check === "crm_behind" ? "可能是 CRM 未更新（人工线下维护、更新滞后），也可能是按全额确认了实际只到一部分的回款；请在「计划与回款」逐个节点核对，需要时更正到账。经营收入以 CRM 为准。" : "CRM 已记录的回款在系统中还没有确认，请核对后在「计划与回款」中确认到账。"}
  </p>;
}
