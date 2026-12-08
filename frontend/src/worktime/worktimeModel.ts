import type { EmployeeWorktimeRow, ResourceOperationRow, TimeEntryStatusChange, TimesheetImportResult, WorktimeBaseline } from "../types";

// 员工工时数据 (v1.58): who filled in how much of their capacity. The rating itself comes from the server
// (resources.worktime_status); these helpers only count, order and explain it. No model call happens here.

export type WorktimeStatus = EmployeeWorktimeRow["status"];
export const STATUS_ORDER: WorktimeStatus[] = ["工时充足", "基本达标", "需要关注", "严重不足"];
export const STATUS_TONE: Record<WorktimeStatus, string> = { 工时充足: "full", 基本达标: "ok", 需要关注: "warn", 严重不足: "bad" };

const pct = (value: string | undefined, fallback: string) => `${Number(value ?? fallback)}%`;

/** The thresholds behind each rating, from 系统设置 (> 高负荷起点 充足, > 适度支持 达标, > 调剂优先 关注, else 不足). */
export function statusRules(baseline: Pick<WorktimeBaseline, "attention_utilization_percent" | "minimum_utilization_percent" | "excellent_utilization_percent"> | null): Record<WorktimeStatus, string> {
  const att = pct(baseline?.attention_utilization_percent, "60"), min = pct(baseline?.minimum_utilization_percent, "75"), exc = pct(baseline?.excellent_utilization_percent, "95");
  return { 工时充足: `> ${exc}`, 基本达标: `${min.replace("%", "")}–${exc}`, 需要关注: `${att.replace("%", "")}–${min}`, 严重不足: `≤ ${att}` };
}

export function statusCounts(rows: EmployeeWorktimeRow[]): Record<WorktimeStatus, number> {
  const counts = { 工时充足: 0, 基本达标: 0, 需要关注: 0, 严重不足: 0 } as Record<WorktimeStatus, number>;
  rows.forEach(row => { counts[row.status] = (counts[row.status] ?? 0) + 1; });
  return counts;
}

export type WorktimeSort = "low" | "high";

/** Filter by rating and name, then order by utilization (lowest first by default: the people to look at). */
export function visibleRows(rows: EmployeeWorktimeRow[], status: WorktimeStatus | null, query: string, sort: WorktimeSort): EmployeeWorktimeRow[] {
  const needle = query.trim();
  return rows
    .filter(row => (!status || row.status === status) && (!needle || row.employee_name.includes(needle)))
    .sort((a, b) => (Number(a.utilization_percent) - Number(b.utilization_percent)) * (sort === "low" ? 1 : -1) || a.employee_name.localeCompare(b.employee_name, "zh-CN"));
}

/** Columns worth a column: overtime and the approval gap only when someone has them this period. */
export function shownExtras(rows: EmployeeWorktimeRow[]): { overtime: boolean; gap: boolean } {
  return { overtime: rows.some(row => Number(row.overtime_hours) > 0), gap: rows.some(row => Number(row.confirmation_gap_hours) > 0) };
}

/** People above the overload line (单月); whether that is a problem is for 资源运营监控. */
export function aboveOverload(rows: EmployeeWorktimeRow[], overloadPercent: string | undefined): number {
  const line = Number(overloadPercent ?? 100);
  return rows.filter(row => Number(row.utilization_percent) > line).length;
}

export interface ProjectShare { code: string; name: string; days: number; width: number }

/** One person's project person-days, largest first, as a share of their baseline; internal non-project time apart. */
export function projectSplit(row: ResourceOperationRow | undefined, baselineDays: number): { projects: ProjectShare[]; internalDays: number; internalEntries: number } {
  if (!row) return { projects: [], internalDays: 0, internalEntries: 0 };
  const scale = Math.max(baselineDays, ...row.assignments.map(a => Number(a.reported_person_days)), 1);
  const projects = row.assignments
    .filter(a => !a.is_internal_nonproject)
    .map(a => ({ code: a.project_number, name: a.project_name, days: Number(a.reported_person_days), width: (Number(a.reported_person_days) / scale) * 100 }))
    .sort((a, b) => b.days - a.days);
  return { projects, internalDays: Number(row.internal_nonproject_person_days ?? 0), internalEntries: row.internal_nonproject_entry_count ?? 0 };
}

/** People with internal non-project time, which does not count toward utilization. */
export function internalTime(rows: ResourceOperationRow[]): Array<{ name: string; days: number; entries: number }> {
  return rows.filter(row => Number(row.internal_nonproject_person_days) > 0)
    .map(row => ({ name: row.employee_name, days: Number(row.internal_nonproject_person_days), entries: row.internal_nonproject_entry_count }));
}

export const days = (hours: string | number | null | undefined) => (Number(hours ?? 0) / 8);
export const fixed = (value: number) => value.toFixed(2);

const APPROVAL_LABEL: Record<string, string> = { approved: "已审批", submitted: "审批中", rejected: "已驳回" };
export const approvalLabel = (status: string) => APPROVAL_LABEL[status] ?? status;

// D88: the OA 流程状态 follows the latest export. The notice says what the upload changed, in plain counts.
export function importSummary(result: TimesheetImportResult): string {
  const parts = [`新增 ${result.imported} 条记录`];
  const statusTotal = Object.values(result.status_changes ?? {}).reduce((sum, n) => sum + n, 0);
  if (statusTotal > 0) parts.push(`${statusTotal} 条审批状态有变化（${Object.entries(result.status_changes ?? {}).filter(([, n]) => n > 0).map(([status, n]) => `${n} 条变为${approvalLabel(status)}`).join("、")}）`);
  if (result.reappeared) parts.push(`${result.reappeared} 条重新出现，恢复计入`);
  if (result.missing) parts.push(`${result.missing} 条审批中的记录在这份导出中不再出现，暂不计入`);
  if (result.unchanged > 0) parts.push(`${result.unchanged} 条已存在保持不变`);
  return parts.join("，") + (result.date_range ? `；数据范围 ${result.date_range.start} 至 ${result.date_range.end}` : "");
}

export function changeLine(change: TimeEntryStatusChange): string {
  const who = `${change.work_date} ${change.employee_name} · ${change.project_number}`;
  if (change.kind === "missing") return `${who}：${approvalLabel(change.from_status)}，最新导出中不再出现`;
  const from = change.kind === "reappeared" ? "不再出现" : (change.from_text || approvalLabel(change.from_status));
  return `${who}：${from} → ${change.to_text || approvalLabel(change.to_status)}`;
}
