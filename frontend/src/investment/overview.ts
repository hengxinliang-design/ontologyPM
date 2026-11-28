// 投入成本分析 (v1.51 redesign): how the page arranges what the server computes. Nothing here changes a figure;
// it picks the non-delivery part to enlarge, the lists' "had effort in this period" rows, and what needs action.
import type { CostObjectInvestment, CostPhase, InvestmentAnalysis } from "./types";

/** The five phases besides 履约成本, in the fixed color order. */
export const NON_DELIVERY: CostPhase[] = ["presales_converted", "at_risk", "sunk", "internal", "unregistered"];

const n = (value: string | number | null | undefined) => { const parsed = Number(value ?? 0); return Number.isFinite(parsed) ? parsed : 0; };

export function nonDeliveryTotal(analysis: InvestmentAnalysis): number {
  return NON_DELIVERY.reduce((sum, phase) => sum + n(analysis.totals[`${phase}_person_days`]), 0);
}

/** Each list shows only the rows with effort in the period; the rest are counted, not listed. */
export function withEffort(analysis: InvestmentAnalysis) {
  const open = analysis.open_opportunities.filter(item => n(item.at_risk_person_days) > 0);
  const won = analysis.won_items.filter(item => n(item.total_person_days) > 0)
    .sort((left, right) => n(right.presales_converted_person_days) - n(left.presales_converted_person_days));
  const sunk = analysis.sunk_items.filter(item => n(item.sunk_person_days) > 0)
    .sort((left, right) => n(right.sunk_person_days) - n(left.sunk_person_days));
  const unregistered = [...analysis.unregistered].sort((left, right) => n(right.unregistered_person_days) - n(left.unregistered_person_days));
  return {
    open, won, sunk, unregistered,
    openWithout: analysis.open_opportunities.length - open.length,
    sunkWithout: analysis.sunk_items.length - sunk.length,
  };
}

/** Days from an ISO date to today (for "N 天没有投入"). */
export function daysSince(date: string | null | undefined, today = new Date().toLocaleDateString("sv-SE")): number | null {
  if (!date) return null;
  const value = Math.round((Date.parse(today) - Date.parse(date)) / 86_400_000);
  return Number.isFinite(value) ? value : null;
}

export type ActionTab = "open" | "won" | "sunk" | "unregistered";
export interface ActionItem {
  key: string;
  title: string;
  amount: string;
  detail: string;
  tab: ActionTab;
  stalledOnly?: boolean;
  button: string;
}

const fmt = (value: number) => value.toLocaleString("zh-CN", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const shortCode = (items: CostObjectInvestment[]) => items.map(item => item.code).join("、");

/** 需要处理: unregistered codes, wins that cost more to get than to deliver, and stalled opportunities; largest first. */
export function actionItems(analysis: InvestmentAnalysis): ActionItem[] {
  const lists = withEffort(analysis);
  const items: Array<ActionItem & { weight: number }> = [];

  const unregisteredDays = n(analysis.totals.unregistered_person_days);
  if (lists.unregistered.length && unregisteredDays > 0) {
    const top = lists.unregistered[0];
    const topDays = n(top.unregistered_person_days);
    const share = topDays / unregisteredDays;
    items.push({
      key: "unregistered", weight: unregisteredDays, tab: "unregistered", button: `查看 ${lists.unregistered.length} 个代码`,
      title: `${lists.unregistered.length} 个代码有工时但 CRM 没有记录`, amount: `${fmt(unregisteredDays)} 人天`,
      detail: share >= 0.3
        ? `其中 ${top.code} 一个代码就有 ${fmt(topDays)} 人天（${top.employee_count} 人，${top.first_work_date ?? "—"} 至 ${top.last_work_date ?? "—"}）。补录 CRM 后会自动归到履约或在途。`
        : `投入最多的是 ${top.code}（${fmt(topDays)} 人天）。补录 CRM 后会自动归到履约或在途。`,
    });
  }

  const costly = lists.won.filter(item => (item.cost_to_win_share ?? 0) > 50)
    .sort((left, right) => (right.cost_to_win_share ?? 0) - (left.cost_to_win_share ?? 0));
  if (costly.length) {
    const biggest = lists.won[0];
    const shares = costly.slice(0, 5).map(item => `${item.code} ${item.cost_to_win_share}%`).join("，");
    items.push({
      key: "costly-wins", weight: costly.reduce((sum, item) => sum + n(item.presales_converted_person_days), 0), tab: "won", button: "查看获客成本",
      title: "获客投入超过一半的赢单", amount: `${costly.length} 个项目`,
      detail: `${shares}${costly.length > 5 ? " 等" : ""}${biggest && !costly.includes(biggest) ? `；售前投入最大的 ${biggest.code} 为 ${fmt(n(biggest.presales_converted_person_days))} 人天（${biggest.cost_to_win_share ?? "—"}%）` : ""}。`,
    });
  }

  const stalled = lists.open.filter(item => item.stalled);
  if (stalled.length) {
    const stalledDays = stalled.reduce((sum, item) => sum + n(item.at_risk_person_days), 0);
    items.push({
      key: "stalled", weight: stalledDays, tab: "open", stalledOnly: true, button: "逐个记录结论",
      title: `${stalled.length} 个商机超过 ${analysis.settings.stall_days} 天没有新投入`, amount: `${fmt(stalledDays)} 人天`,
      detail: `${shortCode(stalled.slice(0, 6))}${stalled.length > 6 ? " 等" : ""}。还在跟就继续，不跟了就记录结论，投入转为沉没成本。`,
    });
  }

  return items.sort((left, right) => right.weight - left.weight).map(({ weight: _weight, ...item }) => item);
}
