// Pure helpers for the ontology browser (v1.55.0): grouping, labels, audit merging and readable version diffs.
import type { ActionLogEntry, OntologyActionType, OntologyFunction, OntologyObjectType, OntologySchema, VersionChange, VersionDiff } from "./types";

/** Menu permission → the menu name people see in the sidebar. */
export const PERMISSION_LABEL: Record<string, string> = {
  projects: "项目", health: "监控", resource: "资源", department: "部门经营", crm: "CRM",
  employeeWorktime: "员工工时", investment: "投入成本", settings: "设置", sync: "数据维护"
};

export function permissionText(permissions: string[]): string {
  if (!permissions.length) return "所有登录用户";
  return `${permissions.map(p => PERMISSION_LABEL[p] ?? p).join("、")}菜单`;
}

export const DATA_TYPE_LABEL: Record<string, string> = {
  string: "文本", integer: "整数", decimal: "数值", money: "金额", percent: "百分比", date: "日期",
  datetime: "时间", boolean: "是/否", enum: "枚举", json: "列表", object_ref: "对象"
};

export const SOURCE_KIND_SHORT: Record<string, string> = { system: "系统", manual: "人工", derived: "派生" };

export interface Group<T> { label: string; items: T[] }

/** Business areas for functions; a function not listed falls under 其他 so new ones still show up. */
export const FUNCTION_GROUPS: Array<[string, string[]]> = [
  ["项目", ["projectOverview", "projectRiskAssessment", "projectBudgetStatus", "projectPaymentStatus", "projectHealthForPeriod",
    "projectList", "portfolioHealth", "portfolioSummary", "maintenanceWorklist", "workbench"]],
  ["人员与资源", ["resourceHealth", "resourceOperations", "resourceForecast", "employeeLoadForecast", "employeeUtilization",
    "employeeWorktimeAssessment", "workingCalendar"]],
  ["经营与投入", ["departmentOperatingReview", "customerAnnualSummary", "portfolioInvestmentAnalysis", "costObjectInvestment"]],
  ["AI 与干预", ["aiSuggestionOverview", "interventionHistory"]]
];

/** Pages that call a function (checked against the page code and the REST wrappers in main.py, 2026-12-12). PM Assistant
 *  can call any permitted function. */
export const FUNCTION_PAGES: Record<string, string[]> = {
  workbench: ["首页"],
  projectList: ["项目管理"],
  portfolioHealth: ["项目管理"],
  projectOverview: ["项目详情"],
  aiSuggestionOverview: ["项目详情"],
  interventionHistory: ["项目详情"],
  employeeWorktimeAssessment: ["员工工时数据"],
  resourceOperations: ["资源运营监控"],
  resourceHealth: ["资源运营监控"],
  employeeLoadForecast: ["资源运营监控"],
  departmentOperatingReview: ["部门经营"]
};

export function functionPages(apiName: string): string[] {
  return [...(FUNCTION_PAGES[apiName] ?? []), "PM Assistant"];
}

function groupBy<T>(items: T[], key: (item: T) => string, order: Array<[string, string[]]>): Group<T>[] {
  const byKey = new Map(items.map(item => [key(item), item]));
  const used = new Set<string>();
  const groups = order.map(([label, keys]) => {
    const members = keys.map(k => byKey.get(k)).filter((item): item is T => Boolean(item));
    members.forEach(item => used.add(key(item)));
    return { label, items: members };
  });
  const rest = items.filter(item => !used.has(key(item)));
  return [...groups, { label: "其他", items: rest }].filter(group => group.items.length);
}

export function groupFunctions(functions: OntologyFunction[]): Group<OntologyFunction>[] {
  return groupBy(functions, fn => fn.apiName, FUNCTION_GROUPS);
}

/** Actions by the object type group (D67) of the object they act on, so a new object type needs no list here. */
export function groupActions(actions: OntologyActionType[], typeGroups: OntologySchema["objectTypeGroups"]): Group<OntologyActionType>[] {
  const order = new Map(typeGroups.flatMap(group => group.members.map(type => [type, group.displayName] as const)));
  const groups = new Map<string, OntologyActionType[]>(typeGroups.map(group => [group.displayName, []]));
  for (const action of actions) {
    const label = order.get(action.objectType) ?? "其他";
    groups.set(label, [...(groups.get(label) ?? []), action]);
  }
  return [...groups.entries()].map(([label, items]) => ({ label, items })).filter(group => group.items.length);
}

/** Functions that take this type as their object, or that define one of its derived properties. */
export function functionsForType(schema: OntologySchema, type: OntologyObjectType): OntologyFunction[] {
  const derived = new Set(type.properties.map(p => p.derivedFrom).filter(Boolean));
  return schema.functions.filter(fn => derived.has(fn.apiName)
    || fn.parameters.some(p => p.dataType === "object_ref" && p.objectType === type.apiName));
}

export interface SourceMix { system: number; manual: number; derived: number; editors: number }

export function sourceMix(type: OntologyObjectType): SourceMix {
  const count = (kind: string) => type.properties.filter(p => p.sourceKind === kind).length;
  const editors = new Set(type.properties.flatMap(p => p.editedBy));
  return { system: count("system"), manual: count("manual"), derived: count("derived"), editors: editors.size };
}

/** Object types by object type group (D67), the ungrouped ones under 其他. */
export function typeGroups(schema: OntologySchema): Group<OntologyObjectType>[] {
  const byName = new Map(schema.objectTypes.map(t => [t.apiName, t]));
  const grouped = new Set(schema.objectTypeGroups.flatMap(g => g.members));
  return [
    ...schema.objectTypeGroups.map(g => ({ label: g.displayName, items: g.members.map(m => byName.get(m)).filter((t): t is OntologyObjectType => Boolean(t)) })),
    { label: "其他", items: schema.objectTypes.filter(t => !grouped.has(t.apiName)) }
  ].filter(group => group.items.length);
}

/** Types or properties matching a search, so the model navigator can filter by property name too. */
export function typeMatches(type: OntologyObjectType, needle: string): boolean {
  const q = needle.trim().toLowerCase();
  if (!q) return true;
  return `${type.displayName} ${type.apiName}`.toLowerCase().includes(q)
    || type.properties.some(p => `${p.displayName} ${p.apiName}`.toLowerCase().includes(q));
}

// ------------------------------------------------------------------ audit
export interface AuditRow { entries: ActionLogEntry[]; first: ActionLogEntry }

const MERGE_GAP_MS = 60_000;

/**
 * Consecutive entries of the same action, actor and result, each within a minute of the one before, become one row
 * (editing five milestones in a row reads as 编辑里程碑 × 5). The log is newest first.
 */
export function mergeAuditRows(entries: ActionLogEntry[]): AuditRow[] {
  const rows: AuditRow[] = [];
  for (const entry of entries) {
    const last = rows[rows.length - 1];
    const previous = last?.entries[last.entries.length - 1];
    if (last && previous && previous.actionType === entry.actionType && previous.actor === entry.actor
      && previous.status === entry.status
      && Math.abs(Date.parse(previous.executedAt) - Date.parse(entry.executedAt)) <= MERGE_GAP_MS) {
      last.entries.push(entry);
    } else {
      rows.push({ entries: [entry], first: entry });
    }
  }
  return rows;
}

// --------------------------------------------------------------- versions
/** Ontology version → the first product release that shipped it. Must match CHANGELOG.md: a test reads the table, so a
 *  release that adds an ontology version without adding it here fails. */
export const PRODUCT_RELEASES: Record<string, string> = {
  "10.12.0": "v1.73.0", "10.11.0": "v1.72.0", "10.10.1": "v1.71.0", "10.10.0": "v1.69.0", "10.9.0": "v1.68.0", "10.6.0": "v1.67.0", "10.5.0": "v1.66.0", "10.4.0": "v1.63.0", "10.3.0": "v1.62.0", "10.2.0": "v1.61.0", "10.1.0": "v1.60.0",
  "10.0.0": "v1.49.0", "9.4.1": "v1.48.0", "9.3.0": "v1.47.0", "9.2.0": "v1.46.0", "9.1.0": "v1.45.0", "9.0.0": "v1.44.0",
  "8.10.0": "v1.43.0", "8.9.1": "v1.42.0", "8.8.2": "v1.41.1", "8.8.0": "v1.41.0", "8.7.0": "v1.40.0", "8.6.0": "v1.39.0",
  "8.5.0": "v1.37.0", "8.4.0": "v1.36.0", "8.3.0": "v1.35.1", "8.2.0": "v1.34.0", "8.1.0": "v1.31.0", "8.0.0": "v1.30.0",
  "7.11.0": "v1.28.0", "7.10.0": "v1.27.0", "7.9.0": "v1.26.0", "7.8.0": "v1.24.0", "7.7.0": "v1.23.0", "7.6.0": "v1.22.0",
  "7.5.0": "v1.21.0", "7.4.0": "v1.20.0"
};
/** Registered during development and replaced before release. */
export const UNRELEASED_VERSIONS = new Set(["9.4.0"]);

export const DETAIL_KEY_LABEL: Record<string, string> = {
  source: "口径", displayName: "显示名", description: "说明", type: "类型", dataType: "类型", enumValues: "枚举值",
  marking: "安全标记", sourceKind: "来源", unit: "单位", derivedFrom: "计算函数", required: "必填", members: "成员",
  submissionCriteria: "提交条件", parameters: "参数", edits: "修改范围", writebackDatasets: "写回数据集",
  backingDatasets: "数据来源", requiredPermissions: "所需权限", readPermissions: "可见权限", values: "取值"
};

const KIND_NAME: Record<string, string> = {
  ObjectType: "对象类型", LinkType: "关系", ActionType: "动作", Function: "函数", ValueType: "值类型",
  Marking: "安全标记", ObjectTypeGroup: "对象类型组", Ontology: "本体"
};

export interface ChangeLine { text: string; code?: string; breaking?: boolean }
export interface ChangeGroup { label: string; tone: "added" | "removed" | "changed"; lines: ChangeLine[] }

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function items(value: unknown): string[] {
  return Array.isArray(value) ? value.map(String) : [];
}

/** How a change is named: display names from the schema where it still has them. */
export function changeName(change: VersionChange, schema: OntologySchema): string {
  const typeName = (api: string) => schema.objectTypes.find(t => t.apiName === api)?.displayName ?? api;
  switch (change.kind) {
    case "ObjectType": return typeName(change.apiName);
    case "LinkType": {
      const [source, name] = change.apiName.split(".");
      const link = schema.linkTypes.find(l => l.sourceObjectType === source && l.apiName === name);
      return link ? `${typeName(link.sourceObjectType)} → ${typeName(link.targetObjectType)}` : change.apiName;
    }
    case "ActionType": return schema.actionTypes.find(a => a.apiName === change.apiName)?.displayName ?? change.apiName;
    case "Function": return schema.functions.find(f => f.apiName === change.apiName)?.displayName ?? change.apiName;
    case "ValueType": return schema.valueTypes.find(v => v.apiName === change.apiName)?.displayName ?? change.apiName;
    case "Marking": return schema.markings.find(m => m.apiName === change.apiName)?.displayName ?? change.apiName;
    case "ObjectTypeGroup": return schema.objectTypeGroups.find(g => g.apiName === change.apiName)?.displayName ?? change.apiName;
    default: return change.apiName;
  }
}

/** The details of one changed definition as sentences: property adds and removals, changed fields, list edits. */
export function changedLines(change: VersionChange, schema: OntologySchema): ChangeLine[] {
  const type = change.kind === "ObjectType" ? schema.objectTypes.find(t => t.apiName === change.apiName) : undefined;
  const propName = (api: string) => type?.properties.find(p => p.apiName === api)?.displayName ?? api;
  const typeName = (api: string) => schema.objectTypes.find(t => t.apiName === api)?.displayName ?? api;
  const added: string[] = [];
  const removed: ChangeLine[] = [];
  const lines: ChangeLine[] = [];
  for (const detail of change.details) {
    const [head, name] = detail.path.split(".");
    if (head === "properties" && name && detail.change === "added") {
      added.push(String(asRecord(detail.after)?.displayName ?? name));
    } else if (head === "properties" && name && detail.change === "removed") {
      removed.push({ text: `删除属性「${String(asRecord(detail.before)?.displayName ?? name)}」`, code: name, breaking: detail.breaking });
    } else if (head === "properties" && name) {
      const keys = Object.keys(asRecord(detail.after) ?? asRecord(detail.before) ?? {});
      const what = keys.map(k => DETAIL_KEY_LABEL[k] ?? k).join("、") || "定义";
      lines.push({ text: `${propName(name)}的${what}改了`, code: name, breaking: detail.breaking });
    } else if (Array.isArray(detail.before) || Array.isArray(detail.after) || detail.before === null) {
      // List fields: before holds what was removed, after what was added.
      const label = DETAIL_KEY_LABEL[detail.path] ?? detail.path;
      const named = (values: string[]) => values.map(v => detail.path === "members" ? typeName(v) : v).join("、");
      const plus = items(detail.after);
      const minus = items(detail.before);
      if (plus.length) lines.push({ text: `${label}增加 ${named(plus)}`, breaking: detail.breaking });
      if (minus.length) lines.push({ text: `${label}移除 ${named(minus)}`, breaking: detail.breaking });
      if (!plus.length && !minus.length) lines.push({ text: `${label}改了`, breaking: detail.breaking });
    } else {
      lines.push({ text: `${DETAIL_KEY_LABEL[detail.path] ?? detail.path}改了`, breaking: detail.breaking });
    }
  }
  const head: ChangeLine[] = added.length ? [{ text: `新增 ${added.length} 个属性：${added.join("、")}` }] : [];
  return [...head, ...removed, ...lines];
}

/** A diff as a few readable groups: 新增对象类型, 新增关系 … then one group per changed definition. */
export function readableChanges(diff: VersionDiff, schema: OntologySchema): ChangeGroup[] {
  const groups: ChangeGroup[] = [];
  for (const tone of ["added", "removed"] as const) {
    const kinds = [...new Set(diff.changes.filter(c => c.change === tone).map(c => c.kind))];
    for (const kind of kinds) {
      const lines = diff.changes.filter(c => c.change === tone && c.kind === kind)
        .map(c => ({ text: changeName(c, schema), code: c.kind === "LinkType" ? undefined : c.apiName, breaking: c.breaking }));
      groups.push({ label: `${tone === "added" ? "新增" : "删除"}${KIND_NAME[kind] ?? kind}`, tone, lines });
    }
  }
  for (const change of diff.changes.filter(c => c.change === "changed")) {
    groups.push({ label: `修改 ${changeName(change, schema)}`, tone: "changed", lines: changedLines(change, schema) });
  }
  return groups;
}

/** The breaking parts of a diff, named, for the callout above the list. */
export function breakingLines(diff: VersionDiff, schema: OntologySchema): ChangeLine[] {
  const lines: ChangeLine[] = [];
  for (const change of diff.changes) {
    if (change.change === "removed" && change.breaking) {
      lines.push({ text: `删除了${KIND_NAME[change.kind] ?? change.kind}「${changeName(change, schema)}」`, code: change.apiName, breaking: true });
      continue;
    }
    for (const line of change.change === "changed" ? changedLines(change, schema) : []) {
      if (line.breaking) lines.push({ ...line, text: `${changeName(change, schema)}${line.text}` });
    }
  }
  return lines;
}
