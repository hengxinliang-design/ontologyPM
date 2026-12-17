import { useState } from "react";
import type { BaselineChangeRow, BudgetAlertEventRow, ProjectDetail } from "../types";

/** D91: the baseline fields and their labels (the same list as the backend's maintenance_rules.BASELINE_FIELDS). */
export const BASELINE_FIELDS: Record<string, string> = {
  contract_type: "项目类型",
  lifecycle_status: "项目状态",
  planned_person_days: "初始预算人天",
  hours_per_person_day: "每人天小时数",
  planned_start: "计划开始",
  planned_end: "计划结束",
  project_manager: "项目经理",
  target_gross_margin_percent: "基线毛利率",
};

const VALUE_LABELS: Record<string, Record<string, string>> = {
  contract_type: { construction: "系统实施", maintenance: "TSnT365", open_ended: "开口合同", sales: "售前阶段" },
  lifecycle_status: { planned: "计划中", active: "执行中", on_hold: "已暂停", completed: "结束", closed: "已关闭" },
};

const KIND_LABELS: Record<BaselineChangeRow["kind"], string> = {
  established: "建立基线",
  changed: "变更",
  restated: "重新录入（商机转合同）",
  overrun_accepted: "接受超支",
  migrated: "上线时的基线",
};

const STAGE_LABELS = { opportunity: "商机阶段", contract: "合同阶段" } as const;
const LEVEL_LABELS = { none: "未达关注线", attention: "关注", high: "高风险", over: "已超预算" } as const;

export interface BaselineDraft {
  contract_type: string;
  lifecycle_status: string;
  planned_person_days: string;
  hours_per_person_day: string;
  planned_start: string;
  planned_end: string;
  project_manager: string;
  /** D111: empty follows the department default. */
  target_gross_margin_percent?: string;
}

/** A baseline value in one comparable form, as the backend compares them: numbers by value, 未分类 and blanks empty. */
export function baselineValue(field: string, value: unknown): string | null {
  if (value == null) return null;
  const text = String(value).trim();
  if (text === "" || (field === "contract_type" && text === "unknown")) return null;
  if (field === "planned_person_days" || field === "hours_per_person_day" || field === "target_gross_margin_percent") {
    const number = Number(text);
    return Number.isFinite(number) ? number.toFixed(2) : text;
  }
  return field === "planned_start" || field === "planned_end" ? text.slice(0, 10) : text;
}

export function shownValue(field: string, value: string | null): string {
  if (value == null) return "空";
  if (field === "target_gross_margin_percent") return `${value}%`;
  return VALUE_LABELS[field]?.[value] ?? value;
}

export interface BaselineEdit { field: string; label: string; old: string | null; next: string | null }

/** What saving ``draft`` changes in the project's baseline; ``old`` null means the field is being established. */
export function baselineEdits(project: ProjectDetail, draft: BaselineDraft): BaselineEdit[] {
  const saved: Record<string, unknown> = {
    contract_type: project.contract_type,
    lifecycle_status: project.lifecycle_source === "manual" ? project.lifecycle_status : null,
    planned_person_days: project.planned_person_days,
    hours_per_person_day: project.settings?.hours_per_person_day ?? "8.00",
    planned_start: project.planned_start,
    planned_end: project.planned_end,
    project_manager: project.project_manager,
    target_gross_margin_percent: project.settings?.target_gross_margin_percent ?? null,
  };
  const values: Record<string, unknown> = { ...draft };
  // D111: an empty 基线毛利率 is the department default, so leaving it and returning to it compare against that value.
  const defaultMargin = project.default_baseline_margin_percent ?? null;
  return Object.entries(BASELINE_FIELDS).flatMap(([field, label]) => {
    if (field === "target_gross_margin_percent" && !("target_gross_margin_percent" in draft)) return [];
    let old = baselineValue(field, saved[field]);
    let next = baselineValue(field, values[field]);
    if (field === "target_gross_margin_percent" && defaultMargin != null) {
      old = old ?? baselineValue(field, defaultMargin);
      next = next ?? baselineValue(field, defaultMargin);
    }
    if (field === "hours_per_person_day" && next == null) return [];
    return old === next ? [] : [{ field, label, old, next }];
  });
}

/** D91: a reason is needed when a value that was set changes; never for a contract restating its baseline (D94). */
export function needsReason(project: ProjectDetail, edits: BaselineEdit[]): boolean {
  return !project.contract_baseline_pending && edits.some(edit => edit.old != null);
}

/** Shown inside the 项目档案 form: what the save changes, and the reason when one is needed. */
export function BaselineReasonField({ project, edits, reason, setReason }: {
  project: ProjectDetail; edits: BaselineEdit[]; reason: string; setReason: (value: string) => void;
}) {
  if (project.contract_baseline_pending) {
    return <div className="baseline-note span-2 restate">
      <strong>商机已转为合同：这次保存即为合同基线</strong>
      <small>当前的预算人天、计划起止是商机阶段录入的；请按合同确认后保存。商机阶段的记录会保留。</small>
      <label>原因（可不填，缺省为「商机转合同」）<input value={reason} maxLength={500} onChange={e => setReason(e.target.value)} placeholder="商机转合同" /></label>
    </div>;
  }
  const changed = edits.filter(edit => edit.old != null);
  if (!changed.length) return null;
  return <div className="baseline-note span-2">
    <strong>将修改基线</strong>
    <ul>{changed.map(edit => <li key={edit.field}>{edit.label} {shownValue(edit.field, edit.old)} → <b>{shownValue(edit.field, edit.next)}</b></li>)}</ul>
    <label>变更原因<textarea required minLength={2} maxLength={500} rows={2} value={reason} onChange={e => setReason(e.target.value)} placeholder="例如：客户追加报表范围，预算增加 20 人天" /></label>
    <small>修改会记入基线变更，供查阅和 AI 分析。</small>
  </div>;
}

/** D93: the two ways to handle an opportunity over budget, inside its 需要处理 item. The form stays open (with the
 * reason) until the save succeeds: then the overrun is no longer pending and this item is not shown. */
export function OverrunActions({ saving, raiseBudget, accept }: {
  saving: boolean; raiseBudget: () => void; accept: (reason: string) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  return <>
    <div className="attention-actions">
      <button type="button" className="button primary" disabled={saving} onClick={raiseBudget}>追加预算</button>
      <button type="button" className="button secondary" disabled={saving} aria-expanded={open} onClick={() => setOpen(!open)}>登记接受超支</button>
    </div>
    {open && <form className="overrun-form" onSubmit={event => { event.preventDefault(); void accept(reason); }}>
      <label>为什么接受超支<textarea required minLength={2} maxLength={500} rows={2} value={reason} onChange={e => setReason(e.target.value)} placeholder="例如：客户确认先做方案验证，签约后从合同预算中列支" /></label>
      <div className="form-actions"><button className="button primary" disabled={saving || reason.trim().length < 2}>登记</button><button type="button" className="button secondary" onClick={() => setOpen(false)}>取消</button></div>
      <small>工时照常导入；登记后不再是待处理，预算改了之后再超出需要重新处理。</small>
    </form>}
  </>;
}

interface Batch { id: string; at: string; actor: string; stage: BaselineChangeRow["stage"]; kind: BaselineChangeRow["kind"]; reason: string | null; rows: BaselineChangeRow[] }

/** Rows of one save together, newest first (the rows arrive newest first). */
export function baselineBatches(rows: BaselineChangeRow[]): Batch[] {
  const batches: Batch[] = [];
  for (const row of rows) {
    const last = batches[batches.length - 1];
    if (last && last.id === row.batch_id) { last.rows.push(row); continue; }
    batches.push({ id: row.batch_id, at: row.changed_at, actor: row.actor, stage: row.stage, kind: row.kind, reason: row.reason, rows: [row] });
  }
  return batches;
}

const when = (value: string) => value.slice(0, 16).replace("T", " ");

function batchLine(batch: Batch): string {
  if (batch.kind === "overrun_accepted") {
    const row = batch.rows[0];
    return `接受超支：预算 ${row.new_value} 人天，当时实耗 ${row.used_person_days ?? "—"} 人天${row.utilization_percent ? `（${Number(row.utilization_percent).toFixed(0)}%）` : ""}`;
  }
  return batch.rows.map(row => batch.kind === "changed"
    ? `${BASELINE_FIELDS[row.field] ?? row.field} ${shownValue(row.field, row.old_value)} → ${shownValue(row.field, row.new_value)}`
    : `${BASELINE_FIELDS[row.field] ?? row.field} ${shownValue(row.field, row.new_value)}`).join("；");
}

function eventLine(event: BudgetAlertEventRow): string {
  const from = event.previous_level ? LEVEL_LABELS[event.previous_level] : "—";
  return `${from} → ${LEVEL_LABELS[event.level]}：实耗 ${event.used_person_days ?? "—"} / 预算 ${event.budget_person_days ?? "—"} 人天`
    + `${event.utilization_percent ? `（${Number(event.utilization_percent).toFixed(0)}%）` : ""} · ${event.trigger}`;
}

/** Records shown when the history is opened; the rest behind 「显示全部」 (build package R8). */
export const HISTORY_SHOWN = 5;

/** D91, D94: the baseline's history and the budget alert records, collapsed to one line until opened. */
export function BaselineHistory({ project, initiallyOpen = false }: { project: ProjectDetail; initiallyOpen?: boolean }) {
  const [open, setOpen] = useState(initiallyOpen);
  const [all, setAll] = useState(false);
  const batches = baselineBatches(project.baseline_changes ?? []);
  const events = project.budget_alert_events ?? [];
  if (!batches.length && !events.length) return null;
  const changed = batches.filter(batch => batch.kind !== "migrated" && batch.kind !== "established").length;
  const first = batches[batches.length - 1];
  const summary = [
    first ? `${first.kind === "migrated" ? "10.5.0 上线时已有基线" : `基线建立于 ${first.at.slice(0, 10)}`}` : null,
    changed ? `之后变更 ${changed} 次` : "之后没有变更",
    events.length ? `预警记录 ${events.length} 条` : null,
  ].filter(Boolean).join(" · ");
  const stages = new Set([...batches.map(b => b.stage), ...events.map(e => e.stage)].filter(Boolean));
  const hidden = Math.max(batches.length, events.length) - HISTORY_SHOWN;
  const shownBatches = all ? batches : batches.slice(0, HISTORY_SHOWN);
  const shownEvents = all ? events : events.slice(0, HISTORY_SHOWN);
  return <section className="detail-section baseline-history" id="baseline-history">
    <div className="section-title"><div><h3>基线与预警记录</h3><small>{summary}</small></div>
      <button type="button" className="link-button" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "收起" : "展开"}</button></div>
    {open && <div className="baseline-columns">
      <div>
        <h4>基线变更</h4>
        <ol className="baseline-list">{shownBatches.map(batch => <li key={batch.id} className={batch.kind}>
          <div><b>{KIND_LABELS[batch.kind]}</b>{stages.size > 1 && batch.stage && <span className="stage-tag">{STAGE_LABELS[batch.stage]}</span>}<small>{when(batch.at)} · {batch.actor}</small></div>
          <p>{batchLine(batch)}</p>
          {batch.reason && batch.kind !== "migrated" && <small className="baseline-reason">原因：{batch.reason}</small>}
        </li>)}</ol>
        {first?.kind === "migrated" && (all || batches.length <= HISTORY_SHOWN) && <small className="muted">10.5.0 之前的修改过程没有记录。</small>}
      </div>
      <div>
        <h4>预算预警记录</h4>
        {events.length ? <ol className="baseline-list">{shownEvents.map(event => <li key={event.event_id} className={`level-${event.level}`}>
          <div><b>{LEVEL_LABELS[event.level]}</b>{stages.size > 1 && <span className="stage-tag">{STAGE_LABELS[event.stage]}</span>}<small>{when(event.recorded_at)}</small></div>
          <p>{eventLine(event)}</p>
        </li>)}</ol> : <p className="muted">还没有越过预算线。</p>}
      </div>
      {hidden > 0 && <button type="button" className="link-button baseline-more" aria-expanded={all} onClick={() => setAll(!all)}>
        {all ? `只看最近 ${HISTORY_SHOWN} 条` : `显示全部（基线变更 ${batches.length} 次、预警记录 ${events.length} 条）`}</button>}
    </div>}
  </section>;
}

/** D107: 预算类型 is the settlement basis — 开口合同 is 按人天计费; invoiced or received above the contract value is judged so too. */
export function budgetTypeLabel(project: Pick<ProjectDetail, "revenue_settlement_basis">) {
  return project.revenue_settlement_basis === "workload" ? "按人天计费" : "固定总价";
}

export function budgetTypeNote(project: Pick<ProjectDetail, "revenue_settlement_basis" | "contract_type">) {
  return project.revenue_settlement_basis === "workload" && project.contract_type !== "open_ended"
    ? "系统判断：开票或回款已超过合同额" : null;
}

/** The 项目档案 form's starting values. 基线毛利率 (D111) only for someone who can see margins. */
export type SettingsDraft = BaselineDraft & { contract_type: ProjectDetail["contract_type"]; lifecycle_status: ProjectDetail["lifecycle_status"] };

export function settingsDraft(project: ProjectDetail): SettingsDraft {
  const draft: SettingsDraft = {
    contract_type: project.contract_type, lifecycle_status: project.lifecycle_status,
    planned_person_days: project.planned_person_days ?? "", hours_per_person_day: project.settings.hours_per_person_day ?? "8.00",
    planned_start: project.planned_start ?? "", planned_end: project.planned_end ?? "", project_manager: project.project_manager ?? "",
  };
  if (!(project.redacted_markings ?? []).includes("FINANCE")) draft.target_gross_margin_percent = project.settings.target_gross_margin_percent ?? "";
  return draft;
}
