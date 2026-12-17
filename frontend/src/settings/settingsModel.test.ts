import { describe, expect, it } from "vitest";
import {
  budgetBands, changedKeys, opportunityBudgetBands, menuDifference, orderProblems, ownerCounts, PAUSED_FIELDS, plain, POLICY_GROUPS, roleMatrix, sortOwners, utilizationBands
} from "./settingsModel";
import type { FinanceOwnerRow, PolicyValues } from "./settingsModel";

const saved: PolicyValues = {
  standard_hours_per_day: "8.00", attention_utilization_percent: "60.00", minimum_utilization_percent: "75.00",
  excellent_utilization_percent: "95.00", overload_utilization_percent: "100.00", budget_attention_percent: "80.00", budget_high_risk_percent: "95.00", opportunity_budget_attention_percent: "70.00", opportunity_budget_high_risk_percent: "90.00"
};

describe("operating parameters", () => {
  it("lists every parameter once, and none of the paused ones", () => {
    const keys = POLICY_GROUPS.flatMap(g => g.fields.map(f => f.key));
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toHaveLength(23); // 10.5.0: 商机预算关注线、高风险线 (D92); 10.12.0: 零星池上限 (D110), 默认基线毛利率 (D111)
    expect(keys).toContain("default_target_margin_percent");  // D111: in effect again as 默认基线毛利率
    expect(PAUSED_FIELDS.map(f => f.key)).not.toContain("default_target_margin_percent");
  });

  it("counts a change by value, not by formatting", () => {
    expect(plain("60.00")).toBe("60");
    expect(plain("0.75")).toBe("0.75");
    expect(changedKeys(saved, { ...saved, attention_utilization_percent: "60", budget_attention_percent: "75" })).toEqual(["budget_attention_percent"]);
  });

  it("flags a broken threshold order the way the server does", () => {
    expect(orderProblems(saved).message).toBeNull();
    const util = orderProblems({ ...saved, minimum_utilization_percent: "96" });
    expect([...util.fields]).toEqual(["attention_utilization_percent", "minimum_utilization_percent", "excellent_utilization_percent", "overload_utilization_percent"]);
    expect(util.message).toContain("调剂优先 < 适度支持");
    expect(orderProblems({ ...saved, budget_high_risk_percent: "100" }).message).toContain("关注线 < 高风险线 < 100%");
    expect(orderProblems({ ...saved, standard_hours_per_day: "" }).fields.has("standard_hours_per_day")).toBe(true);
  });

  it("cuts the utilization and budget bars at the thresholds", () => {
    const u = utilizationBands(saved);
    expect(u.bands.map(b => Math.round(b.width))).toEqual([50, 13, 17, 4, 17]);  // 0–60–75–95–100–120
    expect(u.ticks.map(t => t.text)).toEqual(["60%", "75%", "95%", "100%"]);
    const b = budgetBands(saved);
    expect(b.bands.map(x => x.label)).toEqual(["正常", "需关注", "高风险", "已超预算"]);
    expect(Math.round(b.bands[0].width)).toBe(73);  // 80 of 110
  });
});

describe("finance owners", () => {
  const rows: FinanceOwnerRow[] = [
    { ownerName: "程龙玉", crmOwner: null, suggestedCrmOwner: "Cheng Longyu", lineCount: 47 },
    { ownerName: "张强", crmOwner: null, suggestedCrmOwner: null, lineCount: 1 },
    { ownerName: "陆红梅", crmOwner: null, suggestedCrmOwner: null, lineCount: 4 },
    { ownerName: "李强", crmOwner: "Li Qiang", suggestedCrmOwner: "Li Qiang", lineCount: 41 }
  ];
  it("puts people without a suggestion first, then by invoices", () => {
    expect(sortOwners(rows).map(r => r.ownerName)).toEqual(["陆红梅", "张强", "程龙玉", "李强"]);
    expect(ownerCounts(rows)).toEqual({ total: 4, confirmed: 1, suggested: 1, missing: 2, invoices: 93 });
  });
});

describe("accounts", () => {
  it("says how an account's menus differ from its role", () => {
    expect(menuDifference("pmo", ["projects", "investment", "department", "resource", "crm", "employeeWorktime", "sync"]).text).toBe("与PMO默认一致");
    expect(menuDifference("pmo", ["projects", "ontology"]).text).toBe("比PMO默认多 1 个、少 6 个");
    expect(menuDifference("project_manager", ["projects", "health"]).extra).toEqual(["health"]);
  });

  it("builds the role × menu table: project managers only get the project menus, only administrators get settings", () => {
    const matrix = roleMatrix();
    const row = (menu: string) => matrix.find(r => r.menu.value === menu)!.cells;
    // Columns: 管理员, PMO, 部门负责人, 项目经理, 分析人员
    expect(row("projects")).toEqual(["default", "default", "optional", "default", "optional"]);
    expect(row("crm")).toEqual(["default", "default", "default", "none", "default"]);
    expect(row("settings")).toEqual(["default", "none", "none", "none", "none"]);
  });
});

describe("商机预算线 (D92)", () => {
  it("must stay 0 < attention < high < 100, and only the opportunity pair is flagged", () => {
    expect(orderProblems(saved).message).toBeNull();
    const wrong = orderProblems({ ...saved, opportunity_budget_attention_percent: "95" });
    expect([...wrong.fields]).toEqual(["opportunity_budget_attention_percent", "opportunity_budget_high_risk_percent"]);
    expect(wrong.message).toContain("商机预算须满足");
    expect(orderProblems({ ...saved, opportunity_budget_high_risk_percent: "100" }).fields.has("opportunity_budget_high_risk_percent")).toBe(true);
  });

  it("draws the opportunity bar with its own lines and 已超预算 from 100%", () => {
    const { bands, ticks } = opportunityBudgetBands(saved);
    expect(bands.map(b => b.label)).toEqual(["正常", "需关注", "高风险", "已超预算 · 待处理"]);
    expect(ticks.map(t => t.text)).toEqual(["70%", "90%", "100%"]);
    expect(bands.reduce((sum, b) => sum + b.width, 0)).toBeCloseTo(100);
  });
});

