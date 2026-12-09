import type { ProjectHealthRow } from "./types";

// D90 (user 2026-12-09): 项目管理 tabs. 合同项目 has a contract; 商机 is being pursued or won without a contract yet;
// 佣金其他 is 软件佣金 plus lost / abandoned opportunities — nothing there needs delivery management.
export const LIST_TABS = ["全部", "合同项目", "商机", "佣金其他"] as const;
export const TAB_HINTS: Record<(typeof LIST_TABS)[number], string> = {
  全部: "全部项目编号", 合同项目: "CRM 里有合同的项目", 商机: "跟进中的商机，以及已赢单、合同还没录入 CRM 的", 佣金其他: "软件佣金项目，以及已丢单、已放弃的商机" };

/** What a row that is not a 合同项目 is — shown in every tab so 全部 stays readable. */
export function groupTag(row: Pick<ProjectHealthRow, "master_category" | "opportunity_outcome">): { text: string; tone: string } | null {
  if (row.master_category === "软件佣金") return { text: "软件佣金", tone: "muted" };
  if (row.master_category !== "商机") return null;
  if (row.opportunity_outcome === "won") return { text: "已赢单 · 待合同", tone: "won" };
  if (row.opportunity_outcome === "lost") return { text: "已丢单", tone: "muted" };
  if (row.opportunity_outcome === "abandoned") return { text: "已放弃", tone: "muted" };
  return { text: "商机跟进中", tone: "open" };
}
