import { useState } from "react";
import type { FormEvent } from "react";
import { CalendarDatePicker } from "../components/CalendarDatePicker";
import type { Milestone, PaymentTerm } from "./detailModel";

// 待关联的回款约定（user 2026-12-10）：作为虚线节点排在节点序列里，直接「添加里程碑并关联」或「关联已有里程碑」；
// 编辑约定、删除约定降为文字按钮。原来是列表底下一块黄色横幅，只有编辑、删除，要关联得去里程碑的编辑表单里找。

export interface NewLinkedMilestone { name: string; start: string; end: string }

export function UnlinkedTermRow({ term, sequence, candidates, suggested, money, saving, onCreate, onLink, onEdit, onRemove }: {
  term: PaymentTerm; sequence: number; candidates: Milestone[]; suggested: { start: string; end: string };
  money: (value: string | null) => string; saving: boolean;
  onCreate: (input: NewLinkedMilestone) => Promise<boolean>; onLink: (milestone: Milestone) => Promise<boolean>;
  onEdit: () => void; onRemove: () => void;
}) {
  const [formOpen, setFormOpen] = useState(false);
  const [draft, setDraft] = useState<NewLinkedMilestone>({ name: term.name, start: suggested.start, end: suggested.end });
  const [linkTo, setLinkTo] = useState("");
  const ratio = term.payment_ratio ? `${Number(term.payment_ratio)}%` : "";
  async function create(event: FormEvent) {
    event.preventDefault();
    if (await onCreate({ ...draft, name: draft.name.trim() })) setFormOpen(false);
  }
  async function link() {
    const milestone = candidates.find(item => item.milestone_id === linkTo);
    if (milestone && await onLink(milestone)) setLinkTo("");
  }
  return <article className="plan-row unlinked" id={`unlinked-${term.payment_term_id}`}>
    <span className="plan-seq" aria-hidden="true">{sequence}</span>
    <div className="plan-main">
      <div className="plan-title">
        <div><strong>{term.name}</strong><small className="unlinked-note">还没有里程碑，回款不会被跟踪</small></div>
        <span className="unlinked-text-actions">
          <button type="button" className="link-button" disabled={saving} onClick={onEdit}>编辑约定</button>
          <button type="button" className="link-button danger" disabled={saving} onClick={onRemove}>删除约定</button>
        </span>
      </div>
      <div className="plan-cells">
        <div className="plan-cell pending-link"><span>里程碑</span><b>待关联</b></div>
        <div className="plan-cell"><span>{ratio ? `回款 ${ratio}` : "回款"}</span><b>{money(term.planned_amount)}</b>{term.notes && <small>{term.notes}</small>}</div>
      </div>
      <div className="plan-actions">
        {!formOpen && <button type="button" className={`button ${candidates.length ? "secondary" : "primary"}`} disabled={saving} onClick={() => setFormOpen(true)}>添加「{term.name}」里程碑并关联</button>}
        <label className="unlinked-pick">或关联已有里程碑
          <select value={linkTo} disabled={saving || !candidates.length} onChange={event => setLinkTo(event.target.value)}>
            <option value="">{candidates.length ? "选择里程碑" : "没有未关联回款的里程碑"}</option>
            {candidates.map(item => <option key={item.milestone_id} value={item.milestone_id}>{item.name} · {item.planned_start} 至 {item.planned_end}</option>)}
          </select>
        </label>
        {linkTo && <button type="button" className="button primary" disabled={saving} onClick={() => void link()}>关联</button>}
      </div>
      {formOpen && <form className="milestone-form inline-form three unlinked-form" onSubmit={create}>
        <label>里程碑名称<input required maxLength={80} value={draft.name} onChange={event => setDraft({ ...draft, name: event.target.value })} /></label>
        <label>开始日期<CalendarDatePicker value={draft.start} onChange={start => setDraft({ ...draft, start })} label="选择里程碑开始日期" /></label>
        <label>结束日期 · 回款跟踪日<CalendarDatePicker value={draft.end} onChange={end => setDraft({ ...draft, end })} label="选择里程碑结束日期" minDate={draft.start} /></label>
        <p className="span-2 unlinked-form-note">保存后关联回款约定「{term.name}{ratio ? ` · ${ratio}` : ""} · {money(term.planned_amount)}」，按结束日期跟踪回款。</p>
        <div className="form-actions span-2">
          <button type="button" className="button secondary" disabled={saving} onClick={() => setFormOpen(false)}>取消</button>
          <button className="button primary" disabled={saving || !draft.name.trim() || !draft.start || !draft.end}>添加并关联</button>
        </div>
      </form>}
    </div>
  </article>;
}
