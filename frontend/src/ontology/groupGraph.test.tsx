import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { boxSize, CANVAS, cardinalityFrom, findPath, graphEdges, GroupGraph, placeTypes } from "./GroupGraph";
import type { OntologyLinkType, OntologyObjectType, OntologySchema } from "./types";

// D67 (user 2026-11-16), reworked in v1.55: the ontology map with a fixed area per object type group.
const type = (apiName: string, displayName: string) => ({
  apiName, displayName, pluralDisplayName: displayName, description: `${displayName}说明`, primaryKey: "id", titleProperty: "id",
  icon: "", listProperties: [], backingDatasets: [], readPermissions: [], metadataSource: "", datasource: "", properties: []
}) as unknown as OntologyObjectType;
const link = (apiName: string, source: string, target: string, cardinality = "one_to_many", displayName = apiName, reverseDisplayName = `${apiName} 反向`): OntologyLinkType => ({
  apiName, reverseApiName: `${apiName}Of`, displayName, reverseDisplayName, sourceObjectType: source, targetObjectType: target,
  cardinality, description: "", sourceKey: null, targetKey: null, via: null
});
const base = { apiName: "tsg", displayName: "TSG", version: "10.0.0", checksum: "", description: "", valueTypes: [], markings: [], actionTypes: [], functions: [] };

const small = {
  ...base,
  objectTypes: [type("Project", "项目"), type("Contract", "合同/订单"), type("Milestone", "里程碑"), type("Employee", "员工"), type("TimeEntry", "工时记录"), type("Lonely", "孤立")],
  objectTypeGroups: [
    { apiName: "projectContract", displayName: "项目与合同", description: "项目与合同。", members: ["Project", "Contract"] },
    { apiName: "deliveryPayment", displayName: "交付与回款", description: "交付。", members: ["Milestone"] },
    { apiName: "workResource", displayName: "工时与资源", description: "工时。", members: ["Employee", "TimeEntry"] }
  ],
  linkTypes: [
    link("contracts", "Project", "Contract"), link("milestones", "Project", "Milestone"), link("team", "Project", "Employee", "many_to_many", "项目团队", "参与项目"),
    link("timeEntries", "Project", "TimeEntry"), link("entries", "Employee", "TimeEntry"), link("employee", "TimeEntry", "Employee", "many_to_one")
  ]
} satisfies OntologySchema;

// The registered ontology (10.0.0): 21 types in 5 groups and its 32 link types.
const REAL_GROUPS: Array<[string, string[]]> = [
  ["projectContract", ["Project", "Contract", "Opportunity", "Customer", "CostObject"]],
  ["deliveryPayment", ["Milestone", "PaymentTerm", "PaymentNode", "Intervention", "CrmReceiptChange", "FinanceReceivable", "FinanceOwner"]],
  ["workResource", ["Employee", "TimeEntry", "LoadForecastModel"]],
  ["operatingBasis", ["OperatingPolicy", "AnnualOperatingPlan", "OperatingCost"]],
  ["aiWriteback", ["AiProposal", "AiRiskFlag", "AiStrategyNote"]]
];
const NAMES: Record<string, string> = {
  Project: "项目", Contract: "合同/订单", Opportunity: "销售机会", Customer: "客户", CostObject: "成本对象", Milestone: "里程碑", PaymentTerm: "回款约定",
  PaymentNode: "回款节点", Intervention: "管理干预", CrmReceiptChange: "CRM 回款变动", FinanceReceivable: "财务应收", FinanceOwner: "财务责任人", Employee: "员工",
  TimeEntry: "工时记录", LoadForecastModel: "负荷预测模型版本", OperatingPolicy: "运营口径参数", AnnualOperatingPlan: "年度经营计划", OperatingCost: "经营成本",
  AiProposal: "AI 提案", AiRiskFlag: "AI 风险标记", AiStrategyNote: "部门策略（AI）"
};
const REAL_LINKS = [
  ["Project", "Contract"], ["Project", "Opportunity"], ["Project", "Customer"], ["Customer", "Contract"], ["Customer", "Opportunity"], ["Project", "TimeEntry"],
  ["Employee", "TimeEntry"], ["Project", "Employee"], ["Project", "Milestone"], ["Project", "PaymentNode"], ["Milestone", "PaymentNode"], ["Project", "Intervention"],
  ["CostObject", "Project"], ["CostObject", "TimeEntry"], ["CostObject", "Employee"], ["Project", "PaymentTerm"], ["PaymentTerm", "Milestone"], ["PaymentTerm", "PaymentNode"],
  ["AnnualOperatingPlan", "OperatingCost"], ["AnnualOperatingPlan", "Contract"], ["AnnualOperatingPlan", "PaymentNode"], ["Project", "AiProposal"], ["Project", "AiRiskFlag"],
  ["Intervention", "AiProposal"], ["AiRiskFlag", "AiProposal"], ["AiStrategyNote", "AiProposal"], ["AiStrategyNote", "Intervention"], ["Contract", "CrmReceiptChange"],
  ["Project", "CrmReceiptChange"], ["AnnualOperatingPlan", "CrmReceiptChange"], ["Project", "FinanceReceivable"], ["FinanceOwner", "FinanceReceivable"]
];
const real = {
  ...base,
  objectTypes: Object.entries(NAMES).map(([apiName, name]) => type(apiName, name)),
  objectTypeGroups: REAL_GROUPS.map(([apiName, members]) => ({ apiName, displayName: apiName, description: "", members })),
  linkTypes: REAL_LINKS.map(([a, b], i) => link(`l${i}`, a, b))
} satisfies OntologySchema;

const box = (apiName: string) => boxSize(NAMES[apiName], apiName === "Project");

describe("placement", () => {
  it("uses the checked layout for the registered ontology: inside its group area, apart, and no link under an unrelated box", () => {
    const placed = placeTypes(real);
    expect(placed.fixed).toBe(true);
    const ids = Object.keys(NAMES);
    for (const id of ids) {
      const p = placed.at.get(id)!, z = placed.zones.find(zone => zone.apiName === placed.groupOf.get(id))!, b = box(id);
      expect(p.x - b.w / 2, `${id} left`).toBeGreaterThanOrEqual(z.x);
      expect(p.x + b.w / 2, `${id} right`).toBeLessThanOrEqual(z.x + z.w);
      expect(p.y + b.h / 2, `${id} bottom`).toBeLessThanOrEqual(z.y + z.h);
    }
    for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
      const a = placed.at.get(ids[i])!, b = placed.at.get(ids[j])!;
      const apart = Math.abs(a.x - b.x) >= (box(ids[i]).w + box(ids[j]).w) / 2 + 8 || Math.abs(a.y - b.y) >= (box(ids[i]).h + box(ids[j]).h) / 2 + 8;
      expect(apart, `${ids[i]} touches ${ids[j]}`).toBe(true);
    }
    for (const [s, t] of REAL_LINKS) {
      const a = placed.at.get(s)!, b = placed.at.get(t)!;
      for (const id of ids) {
        if (id === s || id === t) continue;
        const c = placed.at.get(id)!, size = box(id);
        for (let k = 1; k < 40; k++) {
          const x = a.x + ((b.x - a.x) * k) / 40, y = a.y + ((b.y - a.y) * k) / 40;
          const under = Math.abs(x - c.x) < size.w / 2 + 4 && Math.abs(y - c.y) < size.h / 2 + 4;
          expect(under, `${s} → ${t} runs under ${id}`).toBe(false);
        }
      }
    }
  });

  it("falls back to a grid of group areas when the ontology no longer matches, keeping every type inside the canvas", () => {
    const placed = placeTypes(small);
    expect(placed.fixed).toBe(false);
    expect(placed.zones.map(z => z.label)).toEqual(["项目与合同", "交付与回款", "工时与资源", "未分组"]);
    expect(placed.groupOf.get("Lonely")).toBe("__other");
    for (const t of small.objectTypes) {
      const p = placed.at.get(t.apiName)!, z = placed.zones.find(zone => zone.members.includes(t.apiName))!;
      expect(p.x).toBeGreaterThan(z.x); expect(p.x).toBeLessThan(z.x + z.w);
      expect(p.y).toBeGreaterThan(z.y); expect(p.y).toBeLessThan(z.y + z.h);
      expect(z.x + z.w).toBeLessThanOrEqual(CANVAS.w); expect(z.y + z.h).toBeLessThanOrEqual(CANVAS.h);
    }
  });
});

describe("links and routes", () => {
  it("draws one edge per linked pair with every link type between them", () => {
    const edges = graphEdges(small.linkTypes, new Set(small.objectTypes.map(t => t.apiName)));
    expect(edges.find(e => e.key === "Employee|TimeEntry")?.links.length).toBe(2);
    expect(edges).toHaveLength(5);
  });

  it("finds the shortest route either way along links, and none to a type without links", () => {
    const customer = { ...real, linkTypes: real.linkTypes.map(l => l.sourceObjectType === "Project" && l.targetObjectType === "Customer" ? { ...l, cardinality: "many_to_one" } : l) };
    const route = findPath(customer, "Customer", "PaymentNode")!;
    expect(route.map(s => s.type)).toEqual(["Customer", "Project", "PaymentNode"]);
    expect(route[1].forward).toBe(false);  // 客户 → 项目 goes against the link 项目 → 客户
    expect(cardinalityFrom(route[1].link!, route[1].forward)).toBe("一对多");
    expect(findPath(real, "Customer", "OperatingPolicy")).toBeNull();
    expect(findPath(real, "Project", "Project")).toEqual([{ type: "Project", link: null, forward: true }]);
  });

  it("reads cardinality from either end", () => {
    const team = small.linkTypes[2];
    expect(cardinalityFrom(small.linkTypes[0], true)).toBe("一对多");
    expect(cardinalityFrom(small.linkTypes[0], false)).toBe("多对一");
    expect(cardinalityFrom(team, false)).toBe("多对多");
  });
});

describe("GroupGraph", () => {
  it("renders the group chips, object counts and legend, and no 「↔ N」 badges", () => {
    const html = renderToStaticMarkup(<GroupGraph schema={small} counts={{ Project: 832, Milestone: 0 }} onSelect={() => undefined} onExplore={() => undefined} />);
    expect(html).toContain("项目与合同");
    expect(html).toContain("832");
    expect(html).toContain("gg-node gg-empty");
    expect(html).toContain("gg-node gg-lone");
    expect(html).toContain("找路径");
    expect(html).toContain("没有关系：全局对象，由函数直接读取");
    expect(html).not.toContain("↔");
    expect(html).not.toContain("重新布局");
  });
});
