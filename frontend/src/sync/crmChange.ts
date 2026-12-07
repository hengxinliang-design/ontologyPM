import { wan2 } from "../finance/weekModel";
import type { CrmFieldChange, CrmLatestChange } from "../types";
import { shortTime } from "./syncModel";

/*
 * 项目管理 · CRM 有更新 (D86–D87): one line under the project name — 「更新 12-07 11:32 · 合同：回款金额 0.00 万 → 5.00 万、状态
 * 执行中 → 结束」. The full wording goes in the tooltip; the row shows the first two fields of each kind.
 */

const TYPES: Array<[CrmFieldChange["data_type"], string]> = [["contract_order", "合同"], ["sales_opportunity", "商机"]];
const SHOWN = 2;

const text = (value: unknown) => (value == null || value === "" ? "空" : String(value));

/** 「状态 执行中 → 结束」; an amount without FINANCE (null on both sides) or the CRM 更新时间 is named without values. */
export function fieldText(change: CrmFieldChange): string {
  if (change.field === "source_updated_at") return change.label;
  if ("before_amount" in change || "after_amount" in change) {
    if (change.before_amount == null && change.after_amount == null) return change.label;
    return `${change.label} ${change.before_amount == null ? "空" : wan2(change.before_amount)} → ${change.after_amount == null ? "空" : wan2(change.after_amount)}`;
  }
  if (change.field === "probability") return `${change.label} ${change.before ?? "空"}% → ${change.after ?? "空"}%`;
  return `${change.label} ${text(change.before)} → ${text(change.after)}`;
}

function kindText(change: CrmLatestChange, limit: number | null): string {
  const summaryParts = change.summary.split("；");
  return TYPES.map(([type, label]) => {
    const parts: string[] = [];
    if (summaryParts.includes(`新增${label}`)) parts.push(`新增${label}`);
    const fields = change.fields.filter(field => field.data_type === type);
    if (fields.length) {
      const shown = (limit == null ? fields : fields.slice(0, limit)).map(fieldText).join("、");
      parts.push(`${label}：${shown}${limit != null && fields.length > limit ? ` 等 ${fields.length} 项` : ""}`);
    }
    return parts.join("；");
  }).filter(Boolean).join("；");
}

/** The row's line and its tooltip. */
export function crmChangeLine(change: CrmLatestChange): { tag: string; time: string; short: string; full: string } {
  const time = shortTime(change.changed_at).slice(5);
  return {
    tag: change.kind === "new" ? "新增" : "更新",
    time,
    short: kindText(change, SHOWN),
    full: `CRM ${shortTime(change.changed_at)} 导入：${kindText(change, null)}`,
  };
}
