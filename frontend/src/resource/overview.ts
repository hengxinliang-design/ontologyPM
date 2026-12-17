// 资源运营监控 (v1.53 redesign): how the page reads the resource operations, resource health and load forecast
// functions. Every status comes from the ontology; this file adds them up for the page and words them.
import type { ResourceHealthResponse, ResourceHealthRow, ResourceHealthStatus } from "../department/types";
import type { ResourceOperationRow, ResourceOperationsResponse } from "../types";

export type Allocation = ResourceOperationRow["allocation_status"];
/** The allocation statuses from busiest to freest, each with its tone (the same order the bar uses). */
export const ALLOCATION_ORDER: Allocation[] = ["本月负荷过高", "负荷较高", "安排基本均衡", "可适度支持", "可优先调剂", "期末无工时"];
export const ALLOCATION_TONE: Record<Allocation, "hot" | "high" | "ok" | "free" | "none"> = {
  本月负荷过高: "hot", 负荷较高: "high", 安排基本均衡: "ok", 可适度支持: "free", 可优先调剂: "free", 期末无工时: "none",
};
/** Plain words for the health statuses on this page; 碎片化 is said as what it is. */
export const HEALTH_WORDS: Record<ResourceHealthStatus, string> = {
  overloaded: "持续过载", fatigue: "加班偏多", fragmented: "项目太多", idle: "闲置", first_month: "本月首次出现", healthy: "健康",
};

const n = (value: string | number | null | undefined) => { const parsed = Number(value ?? 0); return Number.isFinite(parsed) ? parsed : 0; };
const days = (value: number) => value.toLocaleString("zh-CN", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const key = (row: { employee_id: string | null; employee_name: string }) => row.employee_id ?? row.employee_name;

export interface Capacity {
  people: number;
  reported: number;
  capacity: number | null;
  utilization: number | null;
  overtime: number;
  counts: Array<{ status: Allocation; count: number }>;
  available: number;
  availablePeople: ResourceOperationRow[];
  busy: number;
  partial: boolean;
}

/** 本月产能: the loaded people's effort against their working days (one month), and how many sit in each allocation. */
export function capacity(data: ResourceOperationsResponse, monthMode: boolean): Capacity {
  const rows = data.data;
  const reported = rows.reduce((sum, row) => sum + n(row.reported_person_days), 0);
  const capacityDays = monthMode ? rows.length * data.meta.working_days : null;
  const counts = ALLOCATION_ORDER.map(status => ({ status, count: rows.filter(row => row.allocation_status === status).length })).filter(item => item.count > 0);
  const availablePeople = rows.filter(row => n(row.available_person_days) > 0).sort((left, right) => n(right.available_person_days) - n(left.available_person_days));
  return {
    people: rows.length, reported, capacity: capacityDays,
    utilization: capacityDays ? reported / capacityDays * 100 : rows.length ? rows.reduce((sum, row) => sum + n(row.utilization_percent), 0) / rows.length : null,
    overtime: rows.reduce((sum, row) => sum + n(row.overtime_person_days), 0),
    counts, available: n(data.summary.available_person_days), availablePeople,
    busy: rows.filter(row => row.allocation_status === "本月负荷过高" || row.allocation_status === "负荷较高").length,
    partial: Boolean(data.meta.next_cursor),
  };
}

/** The one-line conclusion: the finding, then what it means. ``withNames`` false when the page lists the people
 * who can be moved next to it (v1.74.0). */
export function capacityConclusion(cap: Capacity, withNames = true): string {
  const { finding, advice } = conclusionParts(cap, withNames);
  return advice ? `${finding}${advice}` : finding;
}

export function conclusionParts(cap: Capacity, withNames = true): { finding: string; advice: string } {
  if (!cap.people) return { finding: "", advice: "" };
  const names = cap.availablePeople.slice(0, 3).map(row => row.employee_name).join("、");
  const who = withNames && names ? `（${names}${cap.availablePeople.length > 3 ? " 等" : ""}）` : "";
  const free = cap.available > 0 ? `全部门只有 ${days(cap.available)} 人天可调剂${who}` : "全部门没有可调剂的人天";
  if (cap.busy / cap.people >= 0.6) return { finding: `${cap.people} 人里 ${cap.busy} 人负荷较高或过高，${free}。`, advice: "新项目或插单需要先释放人，或从外部支援。" };
  return { finding: `${cap.busy} 人负荷较高或过高；${cap.available > 0 ? `可调剂 ${days(cap.available)} 人天${who}` : "暂无可调剂的人天"}。`, advice: "" };
}

export interface HealthItem { status: ResourceHealthStatus; title: string; badge: string; tone: "bad" | "warn" | "muted"; lines: string[] }

/** 需要关注: each health status that has people, with who and why (from the ontology's reasons). */
export function healthItems(health: ResourceHealthResponse | null, rows: ResourceOperationRow[]): HealthItem[] {
  if (!health) return [];
  const projects = new Map(rows.map(row => [key(row), row.assignments.filter(item => !item.is_internal_nonproject).map(item => item.project_number)]));
  const of = (status: ResourceHealthStatus) => health.data.filter(row => row.statuses.includes(status));
  const items: HealthItem[] = [];
  const over = of("overloaded").sort((left, right) => right.consecutive_overload_months - left.consecutive_overload_months || right.utilization_percent - left.utilization_percent);
  if (over.length) items.push({ status: "overloaded", tone: "bad", title: `持续过载 ${over.length} 人`, badge: "连续超过过载线",
    lines: over.map(row => `${row.employee_name} ${row.utilization_percent}% · 连续 ${row.consecutive_overload_months} 个月${projectsOf(projects, row)}`) });
  const fatigue = of("fatigue").sort((left, right) => right.overtime_share_percent - left.overtime_share_percent);
  if (fatigue.length) items.push({ status: "fatigue", tone: "warn", title: `加班偏多 ${fatigue.length} 人`, badge: "加班占比高",
    lines: fatigue.map(row => `${row.employee_name} 加班占比 ${row.overtime_share_percent}%`) });
  const fragmented = of("fragmented").sort((left, right) => right.concurrent_project_count - left.concurrent_project_count);
  if (fragmented.length) {
    const groups = new Map<number, string[]>();
    for (const row of fragmented) groups.set(row.concurrent_project_count, [...(groups.get(row.concurrent_project_count) ?? []), row.employee_name]);
    items.push({ status: "fragmented", tone: "warn", title: `同时做的项目太多 ${fragmented.length} 人`, badge: "同期项目超过上限",
      lines: [[...groups.entries()].map(([count, names]) => names.length > 1 ? `${names.join("、")}各 ${count} 个` : `${names[0]} ${count} 个`).join("；")] });
  }
  const idle = of("idle").sort((left, right) => left.utilization_percent - right.utilization_percent);
  if (idle.length) items.push({ status: "idle", tone: "warn", title: `闲置 ${idle.length} 人`, badge: "利用率过低",
    lines: idle.map(row => `${row.employee_name} ${row.utilization_percent}%`) });
  const first = of("first_month");
  if (first.length) items.push({ status: "first_month", tone: "muted", title: `本月首次出现 ${first.length} 人`, badge: "不评价闲置",
    lines: [`${first.map(row => `${row.employee_name}（${row.utilization_percent}%${projectsOf(projects, row, "，")}）`).join("、")}是统计窗口内第一个有工时的月份。`] });
  return items;
}

function projectsOf(projects: Map<string, string[]>, row: ResourceHealthRow, lead = " · "): string {
  const list = projects.get(key(row)) ?? projects.get(row.employee_name) ?? [];
  return list.length ? `${lead}${list.slice(0, 2).join("、")}${list.length > 2 ? " 等" : ""}` : "";
}

/** 人力集中在哪些项目: person-days per project code (internal codes left out), largest first. */
export function projectConcentration(rows: ResourceOperationRow[], top = 5) {
  const totals = new Map<string, { days: number; people: number }>();
  for (const row of rows) for (const item of row.assignments) {
    if (item.is_internal_nonproject) continue;
    const entry = totals.get(item.project_number) ?? { days: 0, people: 0 };
    entry.days += n(item.reported_person_days); entry.people += 1;
    totals.set(item.project_number, entry);
  }
  const all = [...totals.values()].reduce((sum, item) => sum + item.days, 0);
  const list = [...totals.entries()].map(([code, item]) => ({ code, ...item })).sort((left, right) => right.days - left.days).slice(0, top);
  const shown = list.reduce((sum, item) => sum + item.days, 0);
  return { list, share: all > 0 ? shown / all * 100 : 0, total: all };
}

/** People busiest first. */
export function byUtilization(rows: ResourceOperationRow[]): ResourceOperationRow[] {
  return [...rows].sort((left, right) => n(right.utilization_percent) - n(left.utilization_percent) || left.employee_name.localeCompare(right.employee_name, "zh-CN"));
}
