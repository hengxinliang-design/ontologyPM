import { describe, expect, it } from "vitest";
import type { CostObjectInvestment, InvestmentAnalysis } from "./types";
import { actionItems, daysSince, nonDeliveryTotal, withEffort } from "./overview";

function item(code: string, values: Partial<CostObjectInvestment>): CostObjectInvestment {
  return { code, subject: code, customer: null, employee_count: 1, first_work_date: "2026-01-04", last_work_date: "2026-10-30", stalled: false,
    total_person_days: "0", presales_converted_person_days: "0", delivery_person_days: "0", at_risk_person_days: "0", sunk_person_days: "0",
    unregistered_person_days: "0", cost_to_win_share: null, ...values } as CostObjectInvestment;
}

// The 2026 year-to-date figures from the preview data.
function analysis(): InvestmentAnalysis {
  return {
    settings: { stall_days: 90 },
    totals: { total_person_days: "6061.69", delivery_person_days: "5123.53", presales_converted_person_days: "245.49", at_risk_person_days: "39.74",
      sunk_person_days: "14.00", internal_person_days: "315.75", unregistered_person_days: "323.18" },
    open_opportunities: [
      item("APH163", { at_risk_person_days: "11.38" }),
      item("DBY106", { at_risk_person_days: "3.00", stalled: true }),
      item("APH151", { at_risk_person_days: "1.75", stalled: true }),
      item("APG101", { at_risk_person_days: "0.00" }),
    ],
    won_items: [
      item("APH158", { total_person_days: "15.25", presales_converted_person_days: "15.25", cost_to_win_share: 100 }),
      item("JAC10S", { total_person_days: "235.75", presales_converted_person_days: "110.00", cost_to_win_share: 46.7 }),
      item("JJY118", { total_person_days: "25.00", presales_converted_person_days: "22.00", cost_to_win_share: 88 }),
      item("OLD101", { total_person_days: "0" }),
    ],
    sunk_items: [item("ZMJ183", { sunk_person_days: "14.00" }), item("AHL101", { sunk_person_days: "0.00" })],
    unregistered: [
      item("ASF102", { unregistered_person_days: "47.81" }),
      item("TST365", { unregistered_person_days: "222.00", employee_count: 2 }),
    ],
  } as unknown as InvestmentAnalysis;
}

describe("investment overview", () => {
  it("enlarges the 938.2 person-days that are not delivery", () => {
    expect(nonDeliveryTotal(analysis())).toBeCloseTo(938.16, 2);
  });

  it("lists only rows with effort in the period and counts the rest", () => {
    const lists = withEffort(analysis());
    expect(lists.open.map(row => row.code)).toEqual(["APH163", "DBY106", "APH151"]);
    expect(lists.openWithout).toBe(1);
    expect(lists.won.map(row => row.code)).toEqual(["JAC10S", "JJY118", "APH158"]);
    expect(lists.sunk.map(row => row.code)).toEqual(["ZMJ183"]);
    expect(lists.sunkWithout).toBe(1);
    expect(lists.unregistered[0].code).toBe("TST365");
  });

  it("puts what needs action first, largest effort first", () => {
    const items = actionItems(analysis());
    expect(items.map(row => row.key)).toEqual(["unregistered", "costly-wins", "stalled"]);
    expect(items[0].title).toBe("2 个代码有工时但 CRM 没有记录");
    expect(items[0].detail).toContain("TST365 一个代码就有 222.0 人天");
    expect(items[1].amount).toBe("2 个项目");
    expect(items[1].detail).toContain("JAC10S 为 110.0 人天");
    expect(items[2]).toMatchObject({ title: "2 个商机超过 90 天没有新投入", amount: "4.8 人天", tab: "open", stalledOnly: true });
  });

  it("counts the days since the last effort", () => {
    expect(daysSince("2026-04-22", "2026-11-28")).toBe(220);
    expect(daysSince(null)).toBeNull();
  });
});
