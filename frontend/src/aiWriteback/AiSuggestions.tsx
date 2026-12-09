import { useState } from "react";
import type { FormEvent } from "react";
import { CalendarDatePicker } from "../components/CalendarDatePicker";
import { submitAiProposal } from "./api";
import { INTERVENTION_TYPE_LABELS } from "./types";
import "./ai.css";
import type { AiOverview } from "./types";

// AI 分析之后（user 2026-12-09）：每件待处理事项下的处理建议收在一个小框里，字号与事实同级；
// 提交按钮在同一行右侧，表单就地展开；可以勾选多条一次提交。提交审批之前叫「AI 建议」，提交后才是「AI 提案」。

type Act = (action: () => Promise<void>, success: string) => Promise<boolean>;

/** One suggested action the project review attached to a pending item (alert). */
export interface AiSuggestion {
  key: string;
  action: string;
  /** The alert code it answers; AI_* alerts and alerts without a code cannot be submitted (no basis to cite). */
  code?: string;
  alertTitle: string;
}

export type SuggestionState = "pending" | "approved" | null;

export function addDays(days: number, from = new Date()): string {
  const date = new Date(from);
  date.setDate(date.getDate() + days);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export const canSubmit = (suggestion: AiSuggestion) => !!suggestion.code && !suggestion.code.startsWith("AI_");

/** Whether this suggestion was already submitted: an intervention proposal of this project with the same title. */
export function suggestionState(suggestion: AiSuggestion, project: string, overview: AiOverview | null): SuggestionState {
  const same = (item: AiOverview["pending"][number]) => item.kind === "intervention" && item.projectNumber === project && item.title.trim() === suggestion.action.trim();
  if (overview?.pending.some(same)) return "pending";
  if (overview?.recent.some(item => same(item) && item.status === "approved")) return "approved";
  return null;
}

export interface SuggestionDraft { title: string; dueDate: string; interventionType: string; owner: string }

export function proposalFor(project: string, suggestion: AiSuggestion, draft: SuggestionDraft) {
  return {
    kind: "intervention" as const, project, title: draft.title.trim(), detail: `来自 AI 分析：${suggestion.alertTitle}`, dueDate: draft.dueDate,
    interventionType: draft.interventionType, owner: draft.owner.trim() || undefined, source: "projectAnalysis" as const,
    basis: [{ type: "alert" as const, project, code: suggestion.code! }]
  };
}

/** The intervention type that fits the alert, so a batch submit (no form) still lands in the right category. */
export function interventionTypeFor(code?: string): string {
  if (!code) return "management";
  if (code.startsWith("PAYMENT") || code.startsWith("FINANCE")) return "payment";
  if (code.startsWith("MILESTONE")) return "schedule";
  if (code.startsWith("BUDGET")) return "resource";
  return "management";
}

export const defaultDraft = (suggestion: AiSuggestion, owner: string): SuggestionDraft =>
  ({ title: suggestion.action, dueDate: addDays(14), interventionType: interventionTypeFor(suggestion.code), owner });

/** Submit several suggestions at once with the default deadline (14 days), type and owner (the project manager). */
export async function submitSuggestions(project: string, suggestions: AiSuggestion[], owner: string): Promise<void> {
  for (const suggestion of suggestions) await submitAiProposal(proposalFor(project, suggestion, defaultDraft(suggestion, owner)));
}

export function AiSuggestionBox({ suggestions, project, owner, overview, selected, toggle, act, saving }: {
  suggestions: AiSuggestion[]; project: string; owner: string; overview: AiOverview | null;
  selected: Set<string>; toggle: (key: string) => void; act: Act; saving: boolean;
}) {
  const [open, setOpen] = useState<string | null>(null);
  if (!suggestions.length) return null;
  return <div className="ai-suggestions" aria-label="AI 建议">
    <div className="ai-suggestions-head">AI 建议 · {suggestions.length} 条</div>
    {suggestions.map(suggestion => {
      const state = suggestionState(suggestion, project, overview);
      const submittable = !!overview && canSubmit(suggestion) && !state;
      const id = `ai-suggestion-${suggestion.key}`;
      return <div className="ai-suggestion" key={suggestion.key}>
        <div className="ai-suggestion-row">
          {submittable ? <input type="checkbox" id={id} checked={selected.has(suggestion.key)} onChange={() => toggle(suggestion.key)} />
            : <span className="ai-suggestion-dot" aria-hidden="true" />}
          <label htmlFor={submittable ? id : undefined} className={state ? "done" : ""}>{suggestion.action}</label>
          {state === "pending" && <span className="ai-suggestion-state">已提交 · 等待批准</span>}
          {state === "approved" && <span className="ai-suggestion-state">已批准 · 已成为管理干预</span>}
          {submittable && open !== suggestion.key && <button type="button" className="row-action" disabled={saving} onClick={() => setOpen(suggestion.key)}>提交为干预建议</button>}
        </div>
        {submittable && open === suggestion.key && <SuggestionForm project={project} suggestion={suggestion} owner={owner} act={act} saving={saving} close={() => setOpen(null)} />}
      </div>;
    })}
  </div>;
}

function SuggestionForm({ project, suggestion, owner, act, saving, close }: {
  project: string; suggestion: AiSuggestion; owner: string; act: Act; saving: boolean; close: () => void;
}) {
  const [draft, setDraft] = useState(() => defaultDraft(suggestion, owner));
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (await act(() => submitAiProposal(proposalFor(project, suggestion, draft)), "已提交，等待批准")) close();
  }
  return <form className="milestone-form inline-form ai-suggestion-form" onSubmit={submit}>
    <label className="span-2">事项<input required maxLength={120} value={draft.title} onChange={event => setDraft({ ...draft, title: event.target.value })} /></label>
    <label>截止日期<CalendarDatePicker value={draft.dueDate} onChange={dueDate => setDraft({ ...draft, dueDate })} label="选择干预截止日期" minDate={addDays(0)} /></label>
    <label>类型<select value={draft.interventionType} onChange={event => setDraft({ ...draft, interventionType: event.target.value })}>
      {Object.entries(INTERVENTION_TYPE_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
    <label className="span-2">负责人<input value={draft.owner} placeholder="不填则为项目经理" onChange={event => setDraft({ ...draft, owner: event.target.value })} /></label>
    <p className="span-2 ai-suggestion-basis">依据：本项提醒「{suggestion.alertTitle}」。批准后成为一条管理干预。</p>
    <div className="form-actions span-2"><button type="button" className="button secondary" disabled={saving} onClick={close}>取消</button>
      <button className="button primary" disabled={saving || !draft.title.trim() || !draft.dueDate}>提交审批</button></div>
  </form>;
}
