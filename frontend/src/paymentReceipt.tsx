import { FormEvent, useState } from "react";
import { CalendarDatePicker } from "./components/CalendarDatePicker";
import type { PaymentReceipt } from "./api";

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
export function ReceiptForm({ outstanding, today, saving, money, onSubmit, onCancel }: {
  outstanding: string | null;
  today: string;
  saving: boolean;
  money: (value: string | null) => string;
  onSubmit: (receipt: PaymentReceipt) => void;
  onCancel: () => void;
}) {
  const [amount, setAmount] = useState(outstanding ?? "");
  const [date, setDate] = useState(today);
  const [due, setDue] = useState("");
  const shortfall = receiptShortfall(outstanding, amount);
  const partial = shortfall != null && shortfall > 0;
  const over = shortfall != null && shortfall < 0;
  function submit(event: FormEvent) {
    event.preventDefault();
    if (over || (partial && !due)) return;
    onSubmit({ actualAmount: amount.trim() || undefined, actualDate: date, remainingDueDate: partial ? due : undefined });
  }
  return <form className="receipt-form" onSubmit={submit} aria-label="确认到账">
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
    <strong>{check === "crm_behind" ? "CRM 尚未更新" : "系统未确认到账"}</strong>
    {figures}{check === "crm_behind" ? "CRM 由人工线下维护、更新滞后，经营收入以 CRM 为准；请提醒 CRM 补录。" : "CRM 已记录的回款在系统中还没有确认，请核对后在「计划与回款」中确认到账。"}
  </p>;
}
