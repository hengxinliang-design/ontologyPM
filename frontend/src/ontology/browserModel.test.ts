import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  breakingLines, functionPages, functionsForType, groupActions, groupFunctions, mergeAuditRows, PRODUCT_RELEASES, permissionText,
  readableChanges, sourceMix, typeGroups, typeMatches
} from "./browserModel";
import type { ActionLogEntry, OntologyActionType, OntologyFunction, OntologyObjectType, OntologyProperty, OntologySchema, SourceKind, VersionDiff } from "./types";

function prop(apiName: string, displayName: string, sourceKind: SourceKind = "system", editedBy: string[] = []): OntologyProperty {
  return { apiName, displayName, dataType: "string", sourceKind, source: "", description: "", marking: null, readable: true, enumValues: [], editedBy, derivedFrom: null, searchable: false };
}

const project = {
  apiName: "Project", displayName: "项目",
  properties: [
    prop("projectNumber", "项目编号"), prop("projectManager", "项目经理", "manual", ["configureProject", "completeProjectSetup"]),
    prop("lifecycleStatus", "项目状态", "manual", ["configureProject"]), prop("riskLevel", "风险等级", "derived"),
    prop("receivableAmount", "应收账款", "derived")
  ]
} as unknown as OntologyObjectType;

const fn = (apiName: string, objectType?: string): OntologyFunction => ({
  apiName, displayName: apiName, description: "", outputType: "X", requiredPermissions: [], permitted: true,
  parameters: objectType ? [{ apiName: "o", displayName: "o", dataType: "object_ref", objectType, required: true } as never] : []
});

const schema = {
  objectTypes: [project, { apiName: "FinanceReceivable", displayName: "财务应收", properties: [] }, { apiName: "FinanceOwner", displayName: "财务责任人", properties: [] }],
  linkTypes: [{ apiName: "financeReceivables", sourceObjectType: "Project", targetObjectType: "FinanceReceivable" },
    { apiName: "receivables", sourceObjectType: "FinanceOwner", targetObjectType: "FinanceReceivable" }],
  actionTypes: [{ apiName: "setFinanceOwnerMapping", displayName: "确认财务责任人对照" }],
  functions: [fn("projectOverview", "Project"), fn("resourceHealth"), fn("brandNewFunction"), fn("employeeUtilization", "Employee")],
  valueTypes: [{ apiName: "FinanceAgingBucket", displayName: "财务账龄档" }],
  markings: [],
  objectTypeGroups: [{ apiName: "deliveryPayment", displayName: "交付与回款", members: [] }]
} as unknown as OntologySchema;

describe("labels and grouping", () => {
  it("names read permissions by menu and groups unknown functions under 其他", () => {
    expect(permissionText(["projects", "health", "resource", "department"])).toBe("项目、监控、资源、部门经营菜单");
    expect(groupFunctions(schema.functions).map(g => [g.label, g.items.map(f => f.apiName)])).toEqual([
      ["项目", ["projectOverview"]], ["人员与资源", ["resourceHealth", "employeeUtilization"]], ["其他", ["brandNewFunction"]]
    ]);
    expect(functionPages("resourceHealth")).toEqual(["资源运营监控", "PM Assistant"]);
    expect(functionPages("workingCalendar")).toEqual(["PM Assistant"]);
  });

  it("groups actions by the object type group of the object they act on", () => {
    const actions = [["a", "Project"], ["b", "PaymentNode"], ["c", "FinanceDroppedInvoice"], ["d", "AiStrategyNote"], ["e", "Somewhere"]]
      .map(([apiName, objectType]) => ({ apiName, objectType }) as OntologyActionType);
    const typeGroups = [
      { apiName: "projectContract", displayName: "项目与合同", description: "", members: ["Project"] },
      { apiName: "deliveryPayment", displayName: "交付与回款", description: "", members: ["PaymentNode", "FinanceDroppedInvoice"] },
      { apiName: "aiWriteback", displayName: "AI 写回", description: "", members: ["AiStrategyNote"] }
    ];
    expect(groupActions(actions, typeGroups).map(g => [g.label, g.items.length])).toEqual([["项目与合同", 1], ["交付与回款", 2], ["AI 写回", 1], ["其他", 1]]);
  });

  it("names the product release of every ontology version in CHANGELOG.md", () => {
    const changelog = readFileSync(decodeURIComponent(new URL("../../../CHANGELOG.md", import.meta.url).pathname), "utf8");
    const first = new Map<string, string>();
    const rows = [...changelog.matchAll(/^\| (v1\.\d+\.\d+) \| (\d+\.\d+\.\d+) \|/gm)].map(m => [m[2], m[1]] as const);
    const order = (v: string) => v.replace(/^v/, "").split(".").map(Number);
    const earlier = (a: string, b: string) => { const [x, y] = [order(a), order(b)]; return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]; };
    for (const [ontology, product] of rows) if (!first.has(ontology) || earlier(product, first.get(ontology)!) < 0) first.set(ontology, product);
    expect(first.size).toBeGreaterThan(20);
    expect(Object.fromEntries([...first].filter(([v]) => earlier(v, "7.4.0") >= 0))).toEqual(PRODUCT_RELEASES);
    expect(functionPages("projectList")).toEqual(["项目管理", "PM Assistant"]);
  });

  it("counts sources, the actions that edit manual data, and the functions about a type", () => {
    expect(sourceMix(project)).toEqual({ system: 1, manual: 2, derived: 2, editors: 2 });
    expect(functionsForType(schema, project).map(f => f.apiName)).toEqual(["projectOverview"]);
    expect(typeMatches(project, "应收")).toBe(true);
    expect(typeMatches(project, "工时")).toBe(false);
  });

  it("lists types by group with the ungrouped ones last", () => {
    const grouped = { ...schema, objectTypeGroups: [{ apiName: "g", displayName: "交付与回款", members: ["FinanceReceivable", "Missing"] }] } as OntologySchema;
    expect(typeGroups(grouped).map(g => [g.label, g.items.map(t => t.apiName)])).toEqual([
      ["交付与回款", ["FinanceReceivable"]], ["其他", ["Project", "FinanceOwner"]]
    ]);
  });
});

describe("mergeAuditRows", () => {
  const entry = (logId: string, actionType: string, executedAt: string, status: ActionLogEntry["status"] = "succeeded"): ActionLogEntry => ({
    logId, actionType, actionDisplayName: actionType, objectType: "Milestone", primaryKey: logId, parameters: {}, edits: [],
    status, message: null, actor: "test", channel: "ontology", executedAt
  });

  it("merges a run of the same action a minute apart at most, and nothing else", () => {
    const rows = mergeAuditRows([
      entry("1", "confirmPaymentReceived", "2026-11-23T03:07:24Z"),
      entry("2", "editMilestone", "2026-11-23T03:06:59Z"), entry("3", "editMilestone", "2026-11-23T03:06:54Z"),
      entry("4", "editMilestone", "2026-11-23T03:06:30Z"),
      entry("5", "editMilestone", "2026-11-23T03:04:00Z"),
      entry("6", "editMilestone", "2026-11-23T03:03:50Z", "rejected")
    ]);
    expect(rows.map(r => r.entries.map(e => e.logId))).toEqual([["1"], ["2", "3", "4"], ["5"], ["6"]]);
  });
});

describe("readable version diff (9.4.1 → 10.0.0 shape)", () => {
  const diff: VersionDiff = {
    from: "9.4.1", to: "10.0.0", summary: { added: 4, removed: 0, changed: 2, breaking: 1 },
    changes: [
      { kind: "ActionType", apiName: "setFinanceOwnerMapping", change: "added", breaking: false, source: null, details: [] },
      { kind: "LinkType", apiName: "Project.financeReceivables", change: "added", breaking: false, source: null, details: [] },
      { kind: "ObjectType", apiName: "FinanceReceivable", change: "added", breaking: false, source: null, details: [] },
      { kind: "ObjectType", apiName: "Project", change: "changed", breaking: true, source: null, details: [
        { path: "backingDatasets", change: "changed", before: null, after: ["finance_receivables"], breaking: false },
        { path: "properties.receivableAmount", change: "added", before: null, after: { displayName: "应收账款" }, breaking: false },
        { path: "properties.unbilledAmount", change: "added", before: null, after: { displayName: "未开票" }, breaking: false },
        { path: "properties.outstandingReceivableAmount", change: "removed", before: { displayName: "待回款" }, after: null, breaking: true },
        { path: "properties.riskLevel", change: "changed", before: { source: "旧" }, after: { source: "新" }, breaking: false }
      ] },
      { kind: "ObjectTypeGroup", apiName: "deliveryPayment", change: "changed", breaking: false, source: null, details: [
        { path: "members", change: "changed", before: null, after: ["FinanceReceivable", "FinanceOwner"], breaking: false }
      ] }
    ]
  };

  it("names additions by display name and spells out what changed", () => {
    const groups = readableChanges(diff, schema);
    expect(groups.map(g => g.label)).toEqual(["新增动作", "新增关系", "新增对象类型", "修改 项目", "修改 交付与回款"]);
    expect(groups[1].lines[0].text).toBe("项目 → 财务应收");
    expect(groups[3].lines.map(l => l.text)).toEqual([
      "新增 2 个属性：应收账款、未开票", "删除属性「待回款」", "数据来源增加 finance_receivables", "风险等级的口径改了"
    ]);
    expect(groups[4].lines[0].text).toBe("成员增加 财务应收、财务责任人");
  });

  it("lists the breaking parts on their own", () => {
    expect(breakingLines(diff, schema)).toEqual([{ text: "项目删除属性「待回款」", code: "outstandingReceivableAmount", breaking: true }]);
  });
});
