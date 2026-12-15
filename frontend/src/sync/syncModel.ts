import type { CrmImportLog } from "../types";
import type { CostImportResult } from "../api";

// 项目/商机数据维护 (v1.59): one row per data source with how old its last upload is, and one upload history for
// CRM files and the finance weekly report. Pure helpers, so the rules behind the page are testable.

export type SourceId = "contract" | "opportunity" | "finance" | "cost";
export interface CostImport {
  import_id: string; cutoff_date: string; filename: string | null; imported_at: string; imported_by: string | null; line_count: number; cost_total: string | null;
  /** D106: the cutoff's whole snapshot, which several files may have built. */
  period_line_count?: number; period_cost_total?: string;
}
export interface FinanceImport { import_id: string; report_date: string; filename: string | null; imported_at: string; imported_by: string | null; line_count: number; outstanding_total: string | null }

/** Calendar days from a date (or timestamp) to today, in local time; 0 for today. */
export function daysSince(value: string, today = new Date()): number {
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const at = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T00:00:00`) : new Date(value);
  return Number.isNaN(at.getTime()) ? Number.NaN : Math.max(0, Math.round((day(today) - day(at)) / 86_400_000));
}

export function ageText(days: number): string {
  if (Number.isNaN(days)) return "日期未知";
  return days === 0 ? "今天" : days === 1 ? "昨天" : `${days} 天前`;
}

/** Older than a week is marked: the finance report is weekly, and a week is the bar used for the CRM files too. */
export const STALE_DAYS = 7;
export const isStale = (days: number) => !Number.isNaN(days) && days > STALE_DAYS;

/** The newest log of each CRM file type (the server lists newest first). */
export function latestByType(logs: CrmImportLog[]): { contract?: CrmImportLog; opportunity?: CrmImportLog } {
  return { contract: logs.find(log => log.data_type === "contract_order"), opportunity: logs.find(log => log.data_type === "sales_opportunity") };
}

export interface HistoryRow { key: string; time: string; source: SourceId; file: string; result: string }

const yuan = (value: string | null) => value === null ? "—" : `¥${Number(value).toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export { yuan };

/** CRM uploads and finance reports in one list, newest upload first. */
export function mergeHistory(crm: CrmImportLog[], finance: FinanceImport[], costs: CostImport[] = []): HistoryRow[] {
  const rows: HistoryRow[] = [
    ...crm.map(log => {
      const parts = [`${log.parsed_rows} 行`, log.inserted_records && `新增 ${log.inserted_records}`, log.updated_records && `更新 ${log.updated_records}`, log.unchanged_records && `无变化 ${log.unchanged_records}`].filter(Boolean);
      return { key: `crm-${log.log_id}`, time: log.imported_at, source: (log.data_type === "contract_order" ? "contract" : "opportunity") as SourceId, file: log.filename, result: parts.join(" · ") };
    }),
    ...finance.map(item => ({ key: `fin-${item.import_id}`, time: item.imported_at, source: "finance" as SourceId, file: item.filename ?? "—",
      result: `截至 ${item.report_date.slice(5)} · ${item.line_count} 张发票 · 待收 ${yuan(item.outstanding_total)}` })),
    ...costs.map(item => ({ key: `cost-${item.import_id}`, time: item.imported_at, source: "cost" as SourceId, file: item.filename ?? "—",
      result: `截至 ${item.cutoff_date} · ${item.line_count} 个项目 · 已发生成本 ${yuan(item.cost_total)}` }))
  ];
  return rows.sort((a, b) => new Date(b.time).getTime() - new Date(a.time).getTime());
}

/** "2026-11-19T22:05:14-05:00" → "2026-11-19 22:05" in local time. */
export function shortTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** D106: what the upload did to its cutoff's snapshot — replaced, added, and the projects it left alone. */
export function costPeriodText(result: CostImportResult): string {
  const parts = [
    (result.replaced_codes ?? []).length ? `替换 ${result.replaced_codes!.length} 个` : "",
    (result.added_codes ?? []).length ? `新增 ${result.added_codes!.length} 个` : "",
    (result.kept_codes ?? []).length ? `其他 ${result.kept_codes!.length} 个保留不变（${result.kept_codes!.slice(0, 6).join("、")}${result.kept_codes!.length > 6 ? " 等" : ""}）` : "",
  ].filter(Boolean);
  return `本期现有 ${result.period_lines} 个项目、已发生成本 ${yuan(result.period_cost_total ?? "0")}${parts.length ? `：${parts.join("，")}` : ""}`;
}
