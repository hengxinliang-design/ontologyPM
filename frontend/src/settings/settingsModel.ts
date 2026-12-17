import { ROLE_OPTIONS, menuAllowed } from "../roles";
import type { MenuPermission, UserRole, WorktimeBaseline } from "../types";

// 系统设置 (v1.56): the operating parameters grouped by the page that uses them, the finance owner mapping with a
// status per person, and accounts with role defaults. Pure helpers, so the rules behind the page are testable.

export type PolicyKey = Exclude<keyof WorktimeBaseline, "config_id" | "notes" | "updated_at">;

export interface PolicyField { key: PolicyKey; label: string; unit: string; help: string; step?: string }
export interface PolicyGroup { id: string; title: string; intro: string; usedIn: string[]; fields: PolicyField[]; folded?: boolean }

/** Parameters the system uses, by page. The server accepts all of them (POLICY_RANGES); ranges and order are checked there too. */
export const POLICY_GROUPS: PolicyGroup[] = [
  {
    id: "utilization", title: "工时与利用率", usedIn: ["资源运营监控", "员工工时数据"],
    intro: "利用率 = 填报工时 ÷ 当期产能；当期产能 = 当月中国法定工作日（含调休补班） × 标准工时/天。",
    fields: [
      { key: "standard_hours_per_day", label: "标准工时/天", unit: "小时", step: "0.5", help: "员工统计用；项目人天换算用项目自己的每人天小时数" },
      { key: "attention_utilization_percent", label: "调剂优先", unit: "%", help: "≤ 此值：可优先调剂（严重不足）" },
      { key: "minimum_utilization_percent", label: "适度支持", unit: "%", help: "可调剂人天按补足到此值计算" },
      { key: "excellent_utilization_percent", label: "高负荷起点", unit: "%", help: "> 此值：负荷较高" },
      { key: "overload_utilization_percent", label: "超负荷起点", unit: "%", help: "> 此值：本月负荷过高" }
    ]
  },
  {
    id: "health", title: "资源健康", usedIn: ["资源运营监控 · 需要关注"],
    intro: "看连续几个月的负荷，而不是单月：持续过载、加班多、同时做的项目太多。",
    fields: [
      { key: "overload_consecutive_months", label: "连续过载月数", unit: "个月", help: "连续这么多个月高于超负荷起点 → 持续过载" },
      { key: "overtime_share_attention_percent", label: "加班占比关注线", unit: "%", help: "加班占比高于此值 → 加班多（疲劳风险）" },
      { key: "max_concurrent_projects", label: "同期项目数上限", unit: "个", help: "同时参与的项目超过此数 → 项目太多" }
    ]
  },
  {
    id: "budget", title: "项目预算", usedIn: ["项目管理 · 风险等级", "资源运营监控"],
    intro: "按项目的预算使用率判定风险，项目管理与资源运营监控共用。合同项目与商机各一组线；预算人天小于零星池上限的只提醒超预算；按人天计费的项目不参与预算规则。",
    fields: [
      { key: "budget_attention_percent", label: "预算关注线", unit: "%", help: "合同项目 ≥ 此值：需关注，项目风险同为关注" },
      { key: "budget_high_risk_percent", label: "预算高风险线", unit: "%", help: "合同项目 ≥ 此值：高风险；超过 100% 为已超预算" },
      { key: "opportunity_budget_attention_percent", label: "商机预算关注线", unit: "%", help: "商机 ≥ 此值：工时预算接近上限（关注）" },
      { key: "opportunity_budget_high_risk_percent", label: "商机预算高风险线", unit: "%", help: "商机 ≥ 此值：高风险；达到 100% 即已超预算，须追加预算或登记接受超支" },
      { key: "small_order_person_days", label: "零星池上限", unit: "人天", step: "1", help: "预算人天小于此值的商机和合同为运维及零星支持池：不亮关注、高风险，超预算仍提醒；0 为不设" },
      { key: "default_target_margin_percent", label: "默认基线毛利率", unit: "%", step: "0.01", help: "项目没有调整时的基线毛利率；项目详情对照预计完工毛利率，只作参考、不提醒" }
    ]
  },
  {
    id: "department", title: "部门经营", usedIn: ["部门经营"],
    intro: "年度指标对照时间进度，经营收入按 CRM 回款计算。",
    fields: [
      { key: "plan_lag_tolerance_points", label: "年度计划落后容差", unit: "个百分点", help: "完成率落后时间进度超过此值 → 落后；成本超出 → 超支" },
      { key: "default_tax_rate_percent", label: "增值税率", unit: "%", step: "0.01", help: "经营收入·不含税 = 回款（含税）÷（1 + 税率）" }
    ]
  },
  {
    id: "ai", title: "AI 提案与结论", usedIn: ["项目详情", "部门经营 · 策略信号", "PM Assistant"],
    intro: "AI 给出的提案要人批准；批准后的 AI 风险标记、部门策略（AI）到期自动关闭。",
    fields: [
      { key: "ai_proposal_pending_days", label: "AI 提案待批天数", unit: "天", help: "提交后超过这么多天未批准，自动过期" },
      { key: "ai_finding_valid_days", label: "AI 结论有效天数", unit: "天", help: "批准或续期后的有效天数，到期自动关闭" }
    ]
  },
  {
    id: "forecast", title: "负荷预测启用门槛", usedIn: ["资源运营监控 · 负荷预测"], folded: true,
    intro: "数据量够、回测准，预测才显示。",
    fields: [
      { key: "forecast_min_history_months", label: "最少历史月数", unit: "个月", help: "有工时的月份少于此数不训练" },
      { key: "forecast_min_person_months", label: "最少「人 × 月」", unit: "个", help: "有项目工时的员工 × 月份少于此数不训练" },
      { key: "forecast_mae_improvement_percent", label: "误差改进门槛", unit: "%", help: "回测误差须比「照抄上月」低这么多" },
      { key: "forecast_min_auc", label: "最低 AUC", unit: "", step: "0.01", help: "过载、闲置概率的判别能力（0.5 等于瞎猜）" },
      { key: "forecast_max_calibration_error", label: "最大校准误差", unit: "", step: "0.01", help: "说七成过载的人，实际约七成过载" }
    ]
  }
];

/** Kept but not in effect: the person-day economics paused in v1.4, and the yearly reference figures. */
export const PAUSED_FIELDS: Array<{ key: PolicyKey; label: string; unit: string }> = [
  { key: "cost_ahead_warning_points", label: "成本超前预警线", unit: " 个百分点" },
  { key: "backlog_coverage_percent", label: "在手合同覆盖线", unit: "%" },
  { key: "control_cost_exceeded_projects", label: "控制成本的超标项目数", unit: " 个" },
  { key: "standard_work_days_per_year", label: "年度参考工作日", unit: " 天" },
  { key: "annual_baseline_hours", label: "年度参考工时", unit: " h" },
  { key: "effective_baseline_hours", label: "有效参考工时", unit: " h" },
  { key: "monthly_baseline_hours", label: "月均参考工时", unit: " h" },
  { key: "quarterly_baseline_hours", label: "季度参考工时", unit: " h" }
];

export type PolicyValues = Partial<Record<PolicyKey, string>>;

/** "60.00" → "60", "0.75" → "0.75": stored values are fixed-point text. */
export function plain(value: string | undefined | null): string {
  if (value === undefined || value === null || value === "") return "";
  const n = Number(value);
  return Number.isFinite(n) ? String(n) : value;
}

/** Keys whose draft differs in value (not in formatting) from what is saved. */
export function changedKeys(saved: PolicyValues, draft: PolicyValues): PolicyKey[] {
  return (Object.keys(draft) as PolicyKey[]).filter(key => draft[key] !== undefined && Number(draft[key]) !== Number(saved[key]));
}

/** The two order rules the server enforces, checked as you type. */
export function orderProblems(values: PolicyValues): { fields: Set<PolicyKey>; message: string | null } {
  const n = (key: PolicyKey) => Number(values[key]);
  const fields = new Set<PolicyKey>();
  let message: string | null = null;
  const utilization: PolicyKey[] = ["attention_utilization_percent", "minimum_utilization_percent", "excellent_utilization_percent", "overload_utilization_percent"];
  if (!(n(utilization[0]) < n(utilization[1]) && n(utilization[1]) < n(utilization[2]) && n(utilization[2]) < n(utilization[3]))) {
    utilization.forEach(key => fields.add(key));
    message = "利用率须满足：调剂优先 < 适度支持 < 高负荷起点 < 超负荷起点。";
  }
  if (!(0 < n("budget_attention_percent") && n("budget_attention_percent") < n("budget_high_risk_percent") && n("budget_high_risk_percent") < 100)) {
    fields.add("budget_attention_percent"); fields.add("budget_high_risk_percent");
    message = message ?? "预算须满足：0 < 关注线 < 高风险线 < 100%。";
  }
  if (!(0 < n("opportunity_budget_attention_percent") && n("opportunity_budget_attention_percent") < n("opportunity_budget_high_risk_percent") && n("opportunity_budget_high_risk_percent") < 100)) {
    fields.add("opportunity_budget_attention_percent"); fields.add("opportunity_budget_high_risk_percent");
    message = message ?? "商机预算须满足：0 < 商机关注线 < 商机高风险线 < 100%。";
  }
  const empty = (Object.keys(values) as PolicyKey[]).filter(key => values[key] === "" || !Number.isFinite(Number(values[key])));
  if (empty.length) { empty.forEach(key => fields.add(key)); message = message ?? "有参数没有填或不是数字。"; }
  return { fields, message };
}

export interface Band { label: string; tone: string; width: number }
export interface Tick { at: number; text: string }

/** Segments of a 0–scale bar cut at the thresholds; a segment of a broken order collapses to zero width. */
function bands(cuts: number[], scale: number, labels: Array<[string, string]>): { bands: Band[]; ticks: Tick[] } {
  const points = [0, ...cuts, scale];
  return {
    bands: labels.map(([label, tone], i) => ({ label, tone, width: Math.max(0, ((points[i + 1] - points[i]) / scale) * 100) })),
    ticks: cuts.map(cut => ({ at: Math.min(100, Math.max(0, (cut / scale) * 100)), text: `${plain(String(cut))}%` }))
  };
}

export function utilizationBands(values: PolicyValues) {
  const cuts = (["attention_utilization_percent", "minimum_utilization_percent", "excellent_utilization_percent", "overload_utilization_percent"] as PolicyKey[]).map(k => Number(values[k]) || 0);
  return bands(cuts, Math.max(120, cuts[3] + 20), [["可优先调剂", "low"], ["可适度支持", "lowish"], ["基本均衡", "good"], ["负荷较高", "warn"], ["负荷过高", "bad"]]);
}

export function budgetBands(values: PolicyValues) {
  const cuts = [Number(values.budget_attention_percent) || 0, Number(values.budget_high_risk_percent) || 0, 100];
  return bands(cuts, 110, [["正常", "good"], ["需关注", "warn"], ["高风险", "bad"], ["已超预算", "worst"]]);
}

/** D92: an opportunity is over budget from 100% (a contract only above it). */
export function opportunityBudgetBands(values: PolicyValues) {
  const cuts = [Number(values.opportunity_budget_attention_percent) || 0, Number(values.opportunity_budget_high_risk_percent) || 0, 100];
  return bands(cuts, 110, [["正常", "good"], ["需关注", "warn"], ["高风险", "bad"], ["已超预算 · 待处理", "worst"]]);
}

// ------------------------------------------------------------------ finance owners (D80)

export interface FinanceOwnerRow { ownerName: string; crmOwner: string | null; suggestedCrmOwner: string | null; lineCount: number }
export type OwnerStatus = "confirmed" | "suggested" | "missing";

export function ownerStatus(row: FinanceOwnerRow): OwnerStatus {
  return row.crmOwner ? "confirmed" : row.suggestedCrmOwner ? "suggested" : "missing";
}

/** People without a suggestion first (they need typing), then those with one, then confirmed; more invoices first. */
export function sortOwners(rows: FinanceOwnerRow[]): FinanceOwnerRow[] {
  const rank: Record<OwnerStatus, number> = { missing: 0, suggested: 1, confirmed: 2 };
  return [...rows].sort((a, b) => rank[ownerStatus(a)] - rank[ownerStatus(b)] || b.lineCount - a.lineCount || a.ownerName.localeCompare(b.ownerName, "zh-CN"));
}

export function ownerCounts(rows: FinanceOwnerRow[]) {
  const count = (status: OwnerStatus) => rows.filter(row => ownerStatus(row) === status).length;
  return { total: rows.length, confirmed: count("confirmed"), suggested: count("suggested"), missing: count("missing"), invoices: rows.reduce((sum, row) => sum + row.lineCount, 0) };
}

// ------------------------------------------------------------------ accounts (D9)

export const MENU_OPTIONS: Array<{ value: MenuPermission; label: string; group: string }> = [
  { value: "projects", label: "项目管理（查看与维护）", group: "查询与运营监控" },
  { value: "health", label: "项目管理（只读查看）", group: "查询与运营监控" },
  { value: "resource", label: "资源运营监控（含资源健康）", group: "查询与运营监控" },
  { value: "investment", label: "投入成本分析", group: "查询与运营监控" },
  { value: "department", label: "部门经营（含金额）", group: "查询与运营监控" },
  { value: "crm", label: "CRM 数据查询", group: "查询与运营监控" },
  { value: "employeeWorktime", label: "员工工时数据", group: "数据维护" },
  { value: "sync", label: "项目/商机数据维护", group: "数据维护" },
  { value: "ontology", label: "本体浏览器", group: "语义层" },
  { value: "settings", label: "系统设置", group: "系统" }
];

/** How an account's menus differ from its role's defaults, e.g. 「比 PMO 默认多 1 个」. */
export function menuDifference(role: UserRole, chosen: MenuPermission[]): { extra: MenuPermission[]; missing: MenuPermission[]; text: string } {
  const option = ROLE_OPTIONS.find(r => r.value === role);
  const defaults = option?.menus ?? [];
  const extra = chosen.filter(m => !defaults.includes(m) && menuAllowed(role, m));
  const missing = defaults.filter(m => !chosen.includes(m));
  const label = option?.label ?? role;
  const parts = [extra.length && `多 ${extra.length} 个`, missing.length && `少 ${missing.length} 个`].filter(Boolean);
  return { extra, missing, text: parts.length ? `比${label}默认${parts.join("、")}` : `与${label}默认一致` };
}

/** Role × menu: default (dot), can be added (ring), not available (dash). The administrator has every menu. */
export function roleMatrix(): Array<{ menu: (typeof MENU_OPTIONS)[number]; cells: Array<"default" | "optional" | "none"> }> {
  return MENU_OPTIONS.map(menu => ({
    menu,
    cells: ROLE_OPTIONS.map(role => {
      if (role.value === "admin") return "default";
      if (menu.value === "settings") return "none";
      if (role.menus.includes(menu.value)) return "default";
      return menuAllowed(role.value, menu.value) ? "optional" : "none";
    })
  }));
}
