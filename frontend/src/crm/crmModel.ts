// CRM 数据查询 (v1.54 redesign): contracts and opportunities are two lists with their own statuses, filters and
// columns. The page loads every imported record once (about 1,300) and filters here, so counts and lists agree.
import type { CrmRecord, Money } from "../types";

export type CrmTab = "contract_order" | "sales_opportunity";
export interface CrmFilters { status: string; owner: string; year: string; stage: string; query: string; flag: "" | "past_due" | "stale" }

/** The statuses CRM really uses, in the order the chips show them. */
export const STATUS_ORDER: Record<CrmTab, string[]> = {
  contract_order: ["执行中", "结束", "意外中止"],
  sales_opportunity: ["跟踪", "成功", "失败"],
};
export const STATUS_LABEL: Record<string, string> = { 跟踪: "跟踪中" };
export const STATUS_TONE: Record<string, "active" | "done" | "stopped" | "won" | "lost"> = {
  执行中: "active", 结束: "done", 意外中止: "stopped", 跟踪: "active", 成功: "won", 失败: "lost",
};
/** Opportunities not updated in CRM for this many days are flagged. */
export const STALE_DAYS = 90;

const amountOf = (money: Money | null | undefined) => { const value = Number(money?.amount ?? NaN); return Number.isFinite(value) ? value : null; };

/** ¥ with thousands and two decimals (CRM sends "24910" or "800000.00"). */
export function yuan(money: Money | number | null | undefined): string {
  const value = typeof money === "number" ? money : amountOf(money);
  return value == null ? "—" : new Intl.NumberFormat("zh-CN", { style: "currency", currency: "CNY", minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value);
}
export function wan(value: number): string {
  return `¥${(value / 10000).toLocaleString("zh-CN", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} 万`;
}

/** "项目立项50%" → "项目立项 50%"; its percentage orders the stages. */
export function stageLabel(stage: string | null): string { return stage ? stage.replace(/(\d+%)$/, " $1") : "—"; }
const stagePercent = (stage: string | null) => Number(stage?.match(/(\d+)%$/)?.[1] ?? -1);

export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
}
export const isPastDue = (record: CrmRecord, today: string) => record.data_type === "sales_opportunity" && record.status === "跟踪" && Boolean(record.signed_at) && record.signed_at! < today;
export const isStale = (record: CrmRecord, today: string) => record.data_type === "sales_opportunity" && record.status === "跟踪" && Boolean(record.source_updated_at) && daysBetween(record.source_updated_at!, today) > STALE_DAYS;

export function countBy(records: CrmRecord[], tab: CrmTab) {
  const list = records.filter(record => record.data_type === tab);
  const statuses = new Map<string, number>();
  for (const record of list) if (record.status) statuses.set(record.status, (statuses.get(record.status) ?? 0) + 1);
  const known = STATUS_ORDER[tab].filter(status => statuses.has(status));
  const others = [...statuses.keys()].filter(status => !STATUS_ORDER[tab].includes(status));
  return { total: list.length, statuses: [...known, ...others].map(status => ({ status, count: statuses.get(status)! })) };
}

export function owners(records: CrmRecord[], tab: CrmTab): string[] {
  return [...new Set(records.filter(record => record.data_type === tab).map(record => record.owner).filter(Boolean))].sort((a, b) => a.localeCompare(b));
}
export function years(records: CrmRecord[], tab: CrmTab): string[] {
  return [...new Set(records.filter(record => record.data_type === tab && record.signed_at).map(record => record.signed_at!.slice(0, 4)))].sort().reverse();
}
export function stages(records: CrmRecord[]): string[] {
  return [...new Set(records.filter(record => record.data_type === "sales_opportunity" && record.sales_stage).map(record => record.sales_stage!))]
    .sort((left, right) => stagePercent(left) - stagePercent(right));
}

/** One tab's rows: filtered, then contracts newest first; open opportunities by expected date (overdue first). */
export function filterRecords(records: CrmRecord[], tab: CrmTab, filters: CrmFilters, today: string): CrmRecord[] {
  const words = filters.query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const rows = records.filter(record => record.data_type === tab
    && (!filters.status || record.status === filters.status)
    && (!filters.owner || record.owner === filters.owner)
    && (!filters.year || record.signed_at?.startsWith(filters.year))
    && (!filters.stage || record.sales_stage === filters.stage)
    && (filters.flag !== "past_due" || isPastDue(record, today))
    && (filters.flag !== "stale" || isStale(record, today))
    && words.every(word => `${record.project_number ?? ""} ${record.subject} ${record.customer ?? ""} ${record.owner}`.toLowerCase().includes(word)));
  const tracking = tab === "sales_opportunity" && filters.status === "跟踪";
  return rows.sort((left, right) => tracking
    ? (left.signed_at ?? "9999").localeCompare(right.signed_at ?? "9999")
    : (right.signed_at ?? "").localeCompare(left.signed_at ?? ""));
}

/** Contract amounts of the rows shown, added up as CRM has them. */
export function contractTotals(rows: CrmRecord[]) {
  const sum = (key: "total_amount" | "received_amount" | "invoiced_amount") => rows.reduce((total, row) => total + (amountOf(row[key]) ?? 0), 0);
  return { count: rows.length, total: sum("total_amount"), invoiced: sum("invoiced_amount"), received: sum("received_amount") };
}

/** Open opportunities: how many sit in each stage, their expected amount, and the amount weighted by probability. */
export function pipeline(records: CrmRecord[], today: string) {
  const open = records.filter(record => record.data_type === "sales_opportunity" && record.status === "跟踪");
  const byStage = new Map<string, number>();
  for (const record of open) byStage.set(record.sales_stage ?? "未填阶段", (byStage.get(record.sales_stage ?? "未填阶段") ?? 0) + 1);
  return {
    count: open.length,
    stages: [...byStage.entries()].sort((left, right) => stagePercent(left[0]) - stagePercent(right[0])).map(([stage, count]) => ({ stage, count })),
    amount: open.reduce((sum, record) => sum + (amountOf(record.total_amount) ?? 0), 0),
    weighted: open.reduce((sum, record) => sum + (amountOf(record.total_amount) ?? 0) * (record.probability ?? 0) / 100, 0),
    pastDue: open.filter(record => isPastDue(record, today)).length,
    stale: open.filter(record => isStale(record, today)).length,
  };
}

export function receivedShare(record: CrmRecord): number | null {
  const total = amountOf(record.total_amount);
  const received = amountOf(record.received_amount);
  return total && total > 0 && received != null ? Math.min(100, Math.max(0, received / total * 100)) : null;
}
