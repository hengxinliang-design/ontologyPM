// 部门经营 (v1.52 redesign): how the page reads the department review. Every figure comes from the ontology function
// departmentOperatingReview; this file only words the status, works out "where it should be by now" and picks what
// needs attention.
import type { DepartmentReview, PlanCompletion } from "./types";

export type Tone = "good" | "warn" | "bad" | "muted";
export interface StatusText { text: string; tone: Tone }

const n = (value: string | number | null | undefined) => { const parsed = Number(value ?? NaN); return Number.isFinite(parsed) ? parsed : null; };
const points = (value: number) => `${Math.abs(value).toLocaleString("zh-CN", { maximumFractionDigits: 1 })} 点`;
export const wan = (value: string | number | null | undefined) => {
  const number = n(value);
  return number == null ? "—" : `¥${(number / 10000).toLocaleString("zh-CN", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} 万`;
};

/** The chip beside an indicator: 领先 / 落后 for cumulative ones, 达成 for rates, 缺 N 人 for headcount. */
export function statusText(kpi: PlanCompletion): StatusText {
  if (kpi.status === "no_data") return { text: "未录入", tone: "muted" };
  if (kpi.status === "no_target") return { text: "无目标", tone: "muted" };
  if (kpi.measure === "count") {
    return kpi.shortfall && kpi.shortfall > 0 ? { text: `缺 ${kpi.shortfall.toLocaleString("zh-CN")} 人`, tone: "warn" } : { text: "满编", tone: "good" };
  }
  if (kpi.status === "over_budget") return { text: `超出进度 ${points(kpi.lag_points ?? 0)}`, tone: "bad" };
  if (kpi.measure === "rate") {
    return kpi.status === "on_track" ? { text: "达成", tone: "good" } : { text: `差 ${points(kpi.lag_points ?? 0)}`, tone: "warn" };
  }
  const lag = kpi.lag_points ?? 0;
  if (kpi.status === "behind") return { text: `落后 ${points(lag)}`, tone: lag >= 15 ? "bad" : "warn" };
  return lag < 0 ? { text: `领先 ${points(lag)}`, tone: "good" } : { text: "正常", tone: "good" };
}

/** Where a cumulative indicator should be by now: target × time progress (for cost, × the share of months with costs). */
export function expectedByNow(kpi: PlanCompletion, progressPercent = kpi.time_progress_percent): number | null {
  const target = n(kpi.target);
  return target == null ? null : target * progressPercent / 100;
}

/** Share of the year covered by the months with operating costs entered (D25: cost runs to the latest entered month). */
export function costProgress(review: DepartmentReview): number {
  const cutoff = review.operating.cost_cutoff_month;
  return cutoff ? Number(cutoff.slice(5)) / 12 * 100 : review.kpis.operating_cost.time_progress_percent;
}

export interface AttentionItem { key: string; title: string; badge: string; tone: Tone; detail: string; target: "receivables" | "utilization" | "settings" }

/** 需要关注: what the three goal cards do not already say. Receivables first (they turn into revenue), then effort, then setup. */
export function attentionItems(review: DepartmentReview): AttentionItem[] {
  const items: AttentionItem[] = [];
  const finance = review.finance_receivables;
  const revenue = review.kpis.revenue_excl_tax;
  if (finance) {
    const overdue = ["overdue_1_30_amount", "overdue_31_60_amount", "overdue_61_90_amount", "overdue_91_plus_amount"] as const;
    const overdueTotal = overdue.reduce((sum, key) => sum + (n(finance[key]) ?? 0), 0);
    const outstanding = n(finance.outstanding_amount) ?? 0;
    if (outstanding > 0) {
      const expected = expectedByNow(revenue);
      const actual = n(revenue.actual);
      const gap = expected != null && actual != null && revenue.status === "behind" ? expected - actual : null;
      const old = n(finance.overdue_91_plus_amount) ?? 0;
      items.push({
        key: "receivables", target: "receivables", tone: overdueTotal > 0 ? "bad" : "muted",
        title: `已开票未收 ${wan(outstanding)}`, badge: overdueTotal > 0 ? `逾期 ${wan(overdueTotal)}` : "均未到期",
        detail: [
          gap != null && gap > 0 ? `经营收入比进度少 ${wan(gap)}。` : "",
          overdueTotal > 0 ? `财务周报里逾期的应收 ${wan(overdueTotal)}${old > 0 ? `，其中 91 天以上 ${wan(old)}` : ""}；` : "",
          `收回后按回款 ÷ ${(1 + Number(review.operating.tax_rate_percent) / 100).toFixed(2)} 计入经营收入。`,
        ].join(""),
      });
    }
  }

  const effort = review.kpis.capacity_used;
  const utilization = review.kpis.utilization;
  const headcount = review.kpis.headcount;
  if (effort.status === "behind") {
    const expected = expectedByNow(effort);
    const actual = n(effort.actual);
    const short = expected != null && actual != null ? expected - actual : null;
    const parts: string[] = [];
    const util = n(utilization.actual);
    const utilTarget = n(utilization.target);
    if (util != null && utilTarget != null) parts.push(`利用率 ${util}% ${util >= utilTarget ? "已高于" : "低于"}目标 ${utilTarget}%`);
    if (headcount.shortfall && headcount.shortfall > 0) parts.push(`在岗 ${n(headcount.actual)} 人，比计划少 ${headcount.shortfall} 人`);
    items.push({
      key: "effort", target: "utilization", tone: "warn", badge: statusText(effort).text,
      title: short != null ? `项目投入比进度少 ${short.toLocaleString("zh-CN", { maximumFractionDigits: 1 })} 人天` : "项目投入落后时间进度",
      detail: parts.length ? `${parts.join("；")}。` : "按已导入的工时计算。",
    });
  }

  const unmapped = finance?.by_owner.filter(owner => !owner.crm_owner).length ?? 0;
  if (unmapped > 0) {
    items.push({
      key: "owners", target: "settings", tone: "muted", badge: "一次性设置",
      title: `${unmapped} 位财务责任人还没有对照 CRM 销售`,
      detail: "对照前，应收按财务表里的中文名汇总；对照后按 CRM 销售汇总，和项目管理一致。",
    });
  }
  return items;
}
