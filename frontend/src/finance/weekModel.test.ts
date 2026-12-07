import { describe, expect, it } from "vitest";
import { agingCards, bridgeBars, changeText, lineNote, projectChange, weekTabs, type DepartmentWeekChange, type WeekChangeLine } from "./weekModel";

// The real 11-27 → 12-04 reports (D82–D84), reduced to what the page reads.
const line = (overrides: Partial<WeekChangeLine>): WeekChangeLine => ({
  change: "unchanged", line_id: "l", previous_line_id: "p", sheet: "receivable", previous_sheet: "receivable", customer: "客户",
  project_code: "SEY101", project_numbers: ["SEY101"], invoice_date: "2026-10-08", invoiced_amount: "376225.80",
  previous_outstanding_amount: "376225.80", outstanding_amount: "376225.80", previous_aging_bucket: "normal", aging_bucket: "normal",
  week_received_amount: "0.00", owner_name: "程龙玉", notes: null, aging_changed: false, ...overrides,
});

const week: DepartmentWeekChange = {
  report_date: "2026-12-04", previous_report_date: "2026-11-27", report_count: 2, days_between: 7,
  previous_amount: "8882777.42", new_amount: "572004.36", paid_amount: "666957.30", increased_amount: "0.00", dropped_amount: "637117.50",
  moved_to_bad_debt_amount: "0.00", moved_from_bad_debt_amount: "0.00", current_amount: "8150706.98", change_amount: "-732070.44",
  previous_bad_debt_amount: "3011457.85", new_week_received_amount: "60000.00",
  counts: { dropped_owing: 1, paid: 1, moved_to_bad_debt: 0, increased: 0, new: 2, moved_from_bad_debt: 0, unchanged: 97, dropped_settled: 1 },
  aging: [
    { bucket: "normal", previous_amount: "3538719.57", current_amount: "3261943.28", dropped_amount: "369936.25" },
    { bucket: "1_30", previous_amount: "3139131.17", current_amount: "2553505.37", dropped_amount: "209400.00" },
    { bucket: "31_60", previous_amount: "187950.90", current_amount: "187950.90", dropped_amount: "0.00" },
    { bucket: "61_90", previous_amount: "0.00", current_amount: "0.00", dropped_amount: "0.00" },
    { bucket: "91_plus", previous_amount: "2016975.78", current_amount: "1959194.53", dropped_amount: "57781.25" },
  ],
  lines: [
    line({ change: "dropped_owing", project_code: "APH161", outstanding_amount: null, previous_outstanding_amount: "17245.00", previous_aging_bucket: "91_plus", aging_bucket: null, review_status: "open" }),
    line({ change: "paid", outstanding_amount: "188112.90", previous_aging_bucket: "1_30", aging_bucket: "normal", aging_changed: true }),
    line({ change: "new", project_code: "YKD108", invoiced_amount: "60000.00", previous_outstanding_amount: null, outstanding_amount: "0.00", week_received_amount: "60000.00", previous_aging_bucket: null, aging_bucket: "none" }),
    line({ change: "new", project_code: "CMS136", invoiced_amount: "40000.00", previous_outstanding_amount: null, outstanding_amount: "20000.00", previous_aging_bucket: null }),
    line({ change: "dropped_settled", project_code: "GAC42V", invoiced_amount: "213000.00", previous_outstanding_amount: "0.00", outstanding_amount: null }),
  ],
  older_open_dropped: 0, older_open_dropped_amount: "0.00",
};

describe("finance week change", () => {
  it("builds the bridge from last week's 待收 to this week's", () => {
    const bars = bridgeBars(week)!;
    expect(bars.map(bar => [bar.key, bar.value])).toEqual([
      ["previous", "888.28"], ["new", "+57.20"], ["paid", "−66.70"], ["gone", "−63.71"], ["current", "815.07"],
    ]);
    const gone = bars.find(bar => bar.key === "gone")!;
    const total = bars.find(bar => bar.key === "current")!;
    expect(gone.bottom).toBeCloseTo(total.height, 5);
    expect(bridgeBars({ ...week, previous_amount: null, current_amount: null })).toBeNull();
  });

  it("says the change and why the 91-day band went down", () => {
    expect(changeText(week.change_amount)).toEqual({ text: "比上期少 73.21 万", tone: "down" });
    const cards = agingCards(week);
    expect(cards.map(card => card.bucket)).toEqual(["normal", "1_30", "31_60", "91_plus"]);
    expect(cards.find(card => card.bucket === "91_plus")!.note).toBe("减少全部来自发票不再列出，不是回款");
    expect(cards.find(card => card.bucket === "31_60")!.note).toBe("没有变化");
    expect(cards.find(card => card.bucket === "1_30")!.note).toContain("20.94 万 来自发票不再列出");
  });

  it("words each invoice and fills the four lists", () => {
    expect(lineNote(week.lines[1])).toBe("回款 188,112.90；账龄 逾期 1–30 天 → 未到期");
    expect(lineNote(week.lines[2])).toBe("开票 60,000.00，当周收回");
    expect(lineNote(week.lines[3])).toBe("开票 40,000.00，已收 20,000.00");
    expect(lineNote(week.lines[0])).toBe("上期逾期 91 天以上 · 待核对");
    expect(lineNote({ ...week.lines[0], review_status: "checked", review_outcome: "reversed", review_note: "红冲重开" })).toBe("上期逾期 91 天以上 · 已核对：作废或红冲，红冲重开");
    const tabs = weekTabs(week);
    expect(tabs.map(tab => [tab.key, tab.rows.length, tab.warn])).toEqual([["paid", 1, false], ["new", 2, false], ["gone", 1, true], ["settled", 1, false]]);
    expect(tabs[1].note).toBe("本期新出现的发票，合计开票 10.00 万，待收 57.20 万。");
  });

  it("gives a project one phrase against last week", () => {
    const base = { report_date: "2026-12-04", previous_report_date: "2026-11-27", in_previous: true, previous_amount: "376225.80",
      change_amount: "-188112.90", lines: [week.lines[1]], dropped: [], open_dropped: 0 };
    const format = (value: number) => `¥${value.toFixed(2)}`;
    expect(projectChange(base, true, format)).toEqual({ text: "比上期少 ¥188112.90 · 本周回款", tone: "down" });
    expect(projectChange({ ...base, in_previous: false, previous_amount: null, change_amount: "20000.00" }, true, format)).toEqual({ text: "本期新开票", tone: "new" });
    const dropped = { ...week.lines[0], project_code: "APH160" };
    expect(projectChange({ ...base, lines: [dropped], change_amount: "-81072.50" }, false, format)).toEqual({ text: "比上期少 ¥81072.50 · 发票不再列出", tone: "gone" });
    expect(projectChange({ ...base, previous_report_date: null }, true, format)).toBeNull();
    expect(projectChange({ ...base, change_amount: null }, true, format)).toBeNull();
  });
});
