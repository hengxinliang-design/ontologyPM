import { useState } from "react";
import type { InvoiceAssignment } from "../api";
import type { FinanceInvoice, InvoiceMatchBasis } from "../types";

/*
 * D105 (user 2026-12-14): finance's weekly report does not say which contract payment an invoice is for, and has no
 * running total. The system only decides when one node can fit; otherwise the project manager chooses here.
 */
export interface InvoiceNodeOption { payment_node_id: string; name: string; status: string; planned_date: string; planned_amount: string }
export type AssignInvoice = (invoiceKey: string, assignment: InvoiceAssignment) => Promise<boolean>;

const BASIS_TEXT: Record<InvoiceMatchBasis, string> = {
  manual: "手工对应", receipt: "已按这张发票确认到账", amount: "金额唯一相符", ambiguous: "待选择", settled: "同额节点均已到账",
  excluded: "不对应回款节点", none: "没有同额回款节点",
};
const NODE_STATE: Record<string, string> = { paid: "已到账", partially_paid: "部分到账" };
const NO_NODE = "none";

const yuan = (value: string | null) => value == null ? "—"
  : new Intl.NumberFormat("zh-CN", { style: "currency", currency: "CNY", minimumFractionDigits: 2 }).format(Number(value));
export const nodeLabel = (node: InvoiceNodeOption) =>
  `${node.name} · ${yuan(node.planned_amount)} · ${NODE_STATE[node.status] ?? "未到账"} · 计划 ${node.planned_date}`;

/** The node an invoice belongs to and why, in one line; opens the form to choose or change it. */
export function InvoiceNode({ invoice, nodes, saving, onAssign }: {
  invoice: FinanceInvoice; nodes: InvoiceNodeOption[]; saving: boolean; onAssign?: AssignInvoice;
}) {
  const [editing, setEditing] = useState(false);
  const node = nodes.find(item => item.payment_node_id === invoice.payment_node_id);
  const waiting = invoice.basis === "ambiguous";
  const detail = [node ? BASIS_TEXT[invoice.basis] : null, invoice.assignment_note,
    invoice.assigned_by ? `${invoice.assigned_by} ${invoice.assigned_at?.slice(0, 10) ?? ""}`.trim() : null].filter(Boolean).join(" · ");
  return <div className={`invoice-node ${waiting ? "waiting" : ""}`}>
    {!waiting && <small>对应节点：<b>{node ? node.name : BASIS_TEXT[invoice.basis]}</b>{detail ? `（${detail}）` : ""}
      {onAssign && nodes.length > 0 && !editing && <> <button type="button" className="fw-link" disabled={saving} onClick={() => setEditing(true)}>{node ? "改对应" : "选择节点"}</button></>}</small>}
    {waiting && <small><b>有 {invoice.candidates.length} 个回款节点金额相符</b>，财务周报没有写是哪一笔，请选择</small>}
    {onAssign && (waiting || editing) && <InvoiceNodeForm invoice={invoice} nodes={nodes} saving={saving} onAssign={onAssign}
      onDone={() => setEditing(false)} onCancel={waiting ? undefined : () => setEditing(false)} />}
  </div>;
}

export function InvoiceNodeForm({ invoice, nodes, saving, onAssign, onDone, onCancel }: {
  invoice: FinanceInvoice; nodes: InvoiceNodeOption[]; saving: boolean; onAssign: AssignInvoice; onDone?: () => void; onCancel?: () => void;
}) {
  const [choice, setChoice] = useState(invoice.payment_node_id ?? (invoice.basis === "excluded" ? NO_NODE : ""));
  const [note, setNote] = useState(invoice.assignment_note ?? "");
  const fits = nodes.filter(node => invoice.candidates.includes(node.payment_node_id));
  const others = nodes.filter(node => !fits.includes(node));
  const byHand = invoice.basis === "manual" || invoice.basis === "excluded";
  const save = async (assignment: InvoiceAssignment) => { if (await onAssign(invoice.invoice_key, assignment)) onDone?.(); };
  const option = (node: InvoiceNodeOption) => <option key={node.payment_node_id} value={node.payment_node_id}>{nodeLabel(node)}</option>;
  return <form className="fw-review invoice-node-form" aria-label="对应回款节点" onSubmit={event => {
    event.preventDefault();
    void save(choice === NO_NODE ? { noNode: true, note: note.trim() } : { paymentNode: choice, note: note.trim() || undefined });
  }}>
    <select aria-label="这张发票对应的回款节点" required value={choice} onChange={event => setChoice(event.target.value)}>
      <option value="" disabled>选择回款节点</option>
      {fits.length > 0 ? <><optgroup label="金额相符">{fits.map(option)}</optgroup>{others.length > 0 && <optgroup label="其他节点">{others.map(option)}</optgroup>}</>
        : others.map(option)}
      <option value={NO_NODE}>不对应回款节点</option>
    </select>
    <input aria-label="说明" value={note} maxLength={500} required={choice === NO_NODE} onChange={event => setNote(event.target.value)}
      placeholder={choice === NO_NODE ? "必填：这张发票是什么款" : "说明（可选）"} />
    <button type="submit" className="button primary" disabled={saving || !choice}>保存对应</button>
    {byHand && <button type="button" className="button secondary" disabled={saving} onClick={() => void save({})}>恢复系统判断</button>}
    {onCancel && <button type="button" className="button secondary" disabled={saving} onClick={onCancel}>取消</button>}
  </form>;
}
