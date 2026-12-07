// 财务应收 · 本期与上期对比 (D82–D85, ontology 10.1.0). Every figure comes from the ontology (departmentOperatingReview's
// finance_receivables.week_change, the project's finance_week_change); this file only words them and lays out the bridge.
import { FINANCE_AGING_LABELS, type FinanceAgingBucket } from "../types";

export type WeekChangeKind = "paid" | "increased" | "unchanged" | "new" | "moved_to_bad_debt" | "moved_from_bad_debt" | "dropped_owing" | "dropped_settled";
export type DroppedStatus = "open" | "checked" | "reappeared";
export type DroppedOutcome = "paid" | "reversed" | "moved" | "other";

export const DROPPED_OUTCOME_LABELS: Record<DroppedOutcome, string> = { paid: "已回款", reversed: "作废或红冲", moved: "转到其他表", other: "其他" };

export interface WeekChangeLine {
  change: WeekChangeKind;
  line_id: string | null;
  previous_line_id: string | null;
  sheet: "receivable" | "bad_debt";
  previous_sheet: "receivable" | "bad_debt" | null;
  customer: string | null;
  project_code: string | null;
  project_numbers: string[];
  invoice_date: string | null;
  invoiced_amount: string | null;
  previous_outstanding_amount: string | null;
  outstanding_amount: string | null;
  previous_aging_bucket: FinanceAgingBucket | null;
  aging_bucket: FinanceAgingBucket | null;
  week_received_amount: string | null;
  owner_name: string | null;
  notes: string | null;
  aging_changed?: boolean;
  dropped_id?: string;
  review_status?: DroppedStatus;
  review_outcome?: DroppedOutcome | null;
  review_note?: string | null;
}

export interface DepartmentWeekChange {
  report_date: string;
  previous_report_date: string;
  report_count?: number;
  days_between: number;
  previous_amount: string | null;
  new_amount: string | null;
  paid_amount: string | null;
  increased_amount: string | null;
  dropped_amount: string | null;
  moved_to_bad_debt_amount: string | null;
  moved_from_bad_debt_amount: string | null;
  current_amount: string | null;
  change_amount: string | null;
  previous_bad_debt_amount: string | null;
  new_week_received_amount: string | null;
  counts: Record<WeekChangeKind, number>;
  aging: Array<{ bucket: "normal" | "1_30" | "31_60" | "61_90" | "91_plus"; previous_amount: string | null; current_amount: string | null; dropped_amount: string | null }>;
  lines: WeekChangeLine[];
  older_open_dropped: number;
  older_open_dropped_amount: string | null;
}

/** An invoice that left the report still owing (D84), as the project detail carries it. */
export interface DroppedInvoice {
  dropped_id: string;
  project_code: string | null;
  project_numbers: string[];
  customer: string | null;
  sheet: "receivable" | "bad_debt";
  invoice_date: string | null;
  invoiced_amount: string | null;
  outstanding_amount: string | null;
  aging_bucket: FinanceAgingBucket | null;
  owner_name: string | null;
  notes: string | null;
  last_report_date: string;
  missing_from_report_date: string;
  status: DroppedStatus;
  outcome: DroppedOutcome | null;
  note: string | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
}

export interface ProjectWeekChange {
  report_date: string | null;
  previous_report_date: string | null;
  in_previous: boolean;
  previous_amount: string | null;
  change_amount: string | null;
  lines: WeekChangeLine[];
  dropped: DroppedInvoice[];
  open_dropped: number;
}

const num = (value: string | number | null | undefined) => { const parsed = Number(value ?? NaN); return Number.isFinite(parsed) ? parsed : null; };

/** 万元 with two decimals, as finance writes them (815.07 万). */
export const wan2 = (value: string | number | null | undefined) => {
  const n = num(value);
  return n == null ? "—" : `${(n / 10000).toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} 万`;
};
export const yuan2 = (value: string | number | null | undefined) => {
  const n = num(value);
  return n == null ? "—" : n.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
};
const aging = (bucket: FinanceAgingBucket | null | undefined) => (bucket ? FINANCE_AGING_LABELS[bucket] : "—");
export const shortDate = (day: string | null | undefined) => (day ? day.slice(5) : "—");

/** 「比上期少 73.21 万」; null when the amount is hidden. */
export function changeText(change: string | null | undefined, format = wan2): { text: string; tone: "down" | "up" | "same" } | null {
  const n = num(change);
  if (n == null) return null;
  if (Math.abs(n) < 0.005) return { text: "与上期相同", tone: "same" };
  return n < 0 ? { text: `比上期少 ${format(-n)}`, tone: "down" } : { text: `比上期多 ${format(n)}`, tone: "up" };
}

export interface BridgeBar { key: string; label: string; value: string; bottom: number; height: number; tone: "base" | "new" | "paid" | "up" | "gone" | "moved" | "total" }

/** The waterfall from last week's 待收 to this week's (D83): only the steps that moved something, totals at both ends. */
export function bridgeBars(week: DepartmentWeekChange): BridgeBar[] | null {
  const start = num(week.previous_amount);
  const end = num(week.current_amount);
  if (start == null || end == null) return null;
  const steps: Array<[string, string, number, BridgeBar["tone"]]> = [
    ["new", "新开票", num(week.new_amount) ?? 0, "new"],
    ["paid", "已有发票回款", -(num(week.paid_amount) ?? 0), "paid"],
    ["increased", "待收增加", num(week.increased_amount) ?? 0, "up"],
    ["gone", "不再列出（上期仍有待收）", -(num(week.dropped_amount) ?? 0), "gone"],
    ["moved_out", "转入已计提坏账", -(num(week.moved_to_bad_debt_amount) ?? 0), "moved"],
    ["moved_in", "从坏账转回", num(week.moved_from_bad_debt_amount) ?? 0, "moved"],
  ];
  let running = start;
  const points: Array<{ key: string; label: string; from: number; to: number; tone: BridgeBar["tone"]; value: string }> = [
    { key: "previous", label: `上期待收（${shortDate(week.previous_report_date)}）`, from: 0, to: start, tone: "base", value: (start / 10000).toFixed(2) },
  ];
  for (const [key, label, delta, tone] of steps) {
    if (Math.abs(delta) < 0.005 && key !== "new" && key !== "paid" && key !== "gone") continue;
    points.push({ key, label, from: running, to: running + delta, tone, value: `${delta < 0 ? "−" : "+"}${(Math.abs(delta) / 10000).toFixed(2)}` });
    running += delta;
  }
  points.push({ key: "current", label: `本期待收（${shortDate(week.report_date)}）`, from: 0, to: end, tone: "total", value: (end / 10000).toFixed(2) });
  const top = Math.max(...points.map(p => Math.max(p.from, p.to)), 1) * 1.06;
  return points.map(p => ({ key: p.key, label: p.label, value: p.value, tone: p.tone,
    bottom: Math.min(p.from, p.to) / top * 100, height: Math.max(Math.abs(p.to - p.from) / top * 100, 0.6) }));
}

const BAND_LABELS: Record<string, string> = { normal: "未到期", "1_30": "逾期 1–30 天", "31_60": "逾期 31–60 天", "61_90": "逾期 61–90 天", "91_plus": "逾期 91 天以上" };

/** Aging bands of both reports; a band that is empty in both is left out. The note says how much left with dropped invoices. */
export function agingCards(week: DepartmentWeekChange) {
  return week.aging
    .filter(band => (num(band.previous_amount) ?? 0) !== 0 || (num(band.current_amount) ?? 0) !== 0)
    .map(band => {
      const before = num(band.previous_amount);
      const now = num(band.current_amount);
      const dropped = num(band.dropped_amount) ?? 0;
      let note: string;
      if (before == null || now == null) note = "金额已隐藏";
      else if (Math.abs(now - before) < 0.005) note = dropped > 0 ? `不再列出 ${wan2(dropped)}，被其他变化抵消` : "没有变化";
      else if (now < before && dropped > 0 && Math.abs(before - now - dropped) < 0.005) note = "减少全部来自发票不再列出，不是回款";
      else if (dropped > 0) note = `${now < before ? "减少" : "变化"}中有 ${wan2(dropped)} 来自发票不再列出`;
      else note = now < before ? `比上期少 ${wan2(before - now)}` : `比上期多 ${wan2(now - before)}`;
      return { bucket: band.bucket, label: BAND_LABELS[band.bucket], before: wan2(band.previous_amount), now: wan2(band.current_amount),
        warn: band.bucket === "91_plus", note, droppedShare: dropped > 0 && now != null && before != null && now < before };
    });
}

/** One line of a list, in words: what happened to this invoice since last week. */
export function lineNote(line: WeekChangeLine): string {
  const before = num(line.previous_outstanding_amount);
  const now = num(line.outstanding_amount);
  const invoiced = num(line.invoiced_amount);
  const agingMove = line.aging_changed && line.previous_aging_bucket && line.aging_bucket && line.aging_bucket !== "none"
    ? `账龄 ${aging(line.previous_aging_bucket)} → ${aging(line.aging_bucket)}` : "";
  switch (line.change) {
    case "paid":
      return [now === 0 ? "全额回款" : before != null && now != null ? `回款 ${yuan2(before - now)}` : "待收减少", agingMove].filter(Boolean).join("；");
    case "increased":
      return [before != null && now != null ? `待收增加 ${yuan2(now - before)}` : "待收增加", agingMove].filter(Boolean).join("；");
    case "unchanged":
      return agingMove || "没有变化";
    case "new": {
      const received = invoiced != null && now != null ? invoiced - now : null;
      if (now === 0 && invoiced) return `开票 ${yuan2(invoiced)}，当周收回`;
      if (received != null && received > 0.005) return `开票 ${yuan2(invoiced)}，已收 ${yuan2(received)}`;
      return line.sheet === "bad_debt" ? "新列入已计提坏账" : "";
    }
    case "moved_to_bad_debt":
      return "转入已计提坏账";
    case "moved_from_bad_debt":
      return "从已计提坏账转回";
    case "dropped_owing": {
      const status = line.review_status === "checked"
        ? `已核对：${line.review_outcome ? DROPPED_OUTCOME_LABELS[line.review_outcome] : ""}${line.review_note ? `，${line.review_note}` : ""}`
        : line.review_status === "reappeared" ? "之后又列出" : "待核对";
      return `上期${aging(line.previous_aging_bucket)} · ${status}`;
    }
    case "dropped_settled":
      return invoiced != null ? `开票 ${yuan2(invoiced)}` : "";
  }
}

export interface WeekTab { key: string; label: string; warn: boolean; note: string; rows: WeekChangeLine[] }

/** The four lists of the design, plus 其他变化 when an invoice moved sheets, grew, or only changed aging. */
export function weekTabs(week: DepartmentWeekChange): WeekTab[] {
  const of = (...kinds: WeekChangeKind[]) => week.lines.filter(line => kinds.includes(line.change));
  const newRows = of("new");
  const newInvoiced = newRows.reduce((sum, line) => sum + (num(line.invoiced_amount) ?? 0), 0);
  const tabs: WeekTab[] = [
    { key: "paid", label: `已有发票回款 ${week.counts.paid}`, warn: false, rows: of("paid"),
      note: "两期都在的发票，待收减少；周报「本周回款」有对应金额。" },
    { key: "new", label: `新开票 ${week.counts.new}`, warn: false, rows: newRows,
      note: `本期新出现的发票${num(week.new_amount) != null ? `，合计开票 ${wan2(newInvoiced)}，待收 ${wan2(week.new_amount)}` : ""}。` },
    { key: "gone", label: `不再列出 · 上期仍有待收 ${week.counts.dropped_owing}`, warn: week.counts.dropped_owing > 0, rows: of("dropped_owing"),
      note: "上期还有待收、本期周报里找不到，也没有回款记录。需要向财务确认，在项目详情中标记已核对。" },
    { key: "settled", label: `不再列出 · 上期已结清 ${week.counts.dropped_settled}`, warn: false, rows: of("dropped_settled"),
      note: "上期已经收齐（待收 0）的发票，本期从周报中移出，属于正常清理。" },
  ];
  const other = of("increased", "moved_to_bad_debt", "moved_from_bad_debt", "unchanged");
  if (other.length) tabs.push({ key: "other", label: `其他变化 ${other.length}`, warn: false, rows: other,
    note: "待收增加、在应收与坏账两张表之间移动，或只是账龄变了的发票。" });
  return tabs;
}

/** The one-line comparison for a project: 「比上期少 ¥188,112.90 · 本周回款」 or 「本期新开票」. */
export function projectChange(change: ProjectWeekChange | null | undefined, inReport: boolean, format: (v: number) => string): { text: string; tone: "down" | "up" | "same" | "new" | "gone" } | null {
  if (!change || !change.previous_report_date) return null;
  if (!change.in_previous && inReport) return { text: "本期新开票", tone: "new" };
  const words = changeText(change.change_amount, value => format(Number(value)));
  if (!words) return null;
  const kinds = new Set(change.lines.map(line => line.change));
  if (words.tone === "down" && kinds.has("dropped_owing") && !kinds.has("paid")) return { text: `${words.text} · 发票不再列出`, tone: "gone" };
  return { text: words.text + (words.tone === "down" && kinds.size === 1 && kinds.has("paid") ? " · 本周回款" : ""), tone: words.tone };
}
