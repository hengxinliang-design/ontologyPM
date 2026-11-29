import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { ApiError } from "../api";
import { aggregateObjectSet, applyAction, fetchActionLog, fetchLinkedObjects, fetchObject, fetchObjectActions, fetchObjects, fetchOntologySchema, fetchOntologyVersions } from "./api";
import "./ontology.css";
import { ObjectSetWorkbench } from "./ObjectSetWorkbench";
import { ActionsView } from "./ActionsView";
import { FunctionsView } from "./FunctionsView";
import { VersionsView } from "./VersionsView";
import { FunctionRunner, parameterHint } from "./FunctionRunner";
import { DATA_TYPE_LABEL, functionsForType, permissionText, sourceMix, SOURCE_KIND_SHORT, typeGroups, typeMatches } from "./browserModel";
import { displayColumns, errorMessage, formatTime, periodParams, PropertyValue } from "./shared";
import { money } from "./functionResults";
import { GroupGraph } from "./GroupGraph";
import { isEmptyValue, isWideProperty, propertySections } from "./objectSections";
import type { ActionLogEntry, ActionResult, CriterionResult, ObjectActionAvailability, ObjectPage, ObjectReference, OntologyObjectDetail, OntologyObjectType, OntologyParameter, OntologySchema } from "./types";

type Tab = "model" | "objects" | "objectSets" | "functions" | "actions" | "versions";
type Focus = { objectType: string; primaryKey: string };

const TABS: Array<[Tab, string]> = [["model", "模型"], ["objects", "对象"], ["objectSets", "对象集查询"], ["functions", "函数"], ["actions", "动作与审计"], ["versions", "版本"]];
const SOURCE_KIND_LABEL: Record<string, string> = { system: "系统接口", manual: "人工维护", derived: "派生计算" };
const CARDINALITY_LABEL: Record<string, string> = { one_to_one: "1:1", one_to_many: "1:N", many_to_one: "N:1", many_to_many: "M:N" };
const STATUS_LABEL: Record<string, string> = { succeeded: "成功", rejected: "被拒绝", failed: "失败" };
const PAGE_SIZE = 15;
const LINK_PAGE_SIZE = 10;
const PROPERTY_PREVIEW = 12;

/** Object counts per type for the navigators (one page-size-1 request each, refreshed after an action). */
function useTypeCounts(schema: OntologySchema | null, revision: number): Record<string, number> {
  const [counts, setCounts] = useState<Record<string, number>>({});
  useEffect(() => {
    if (!schema) return;
    let live = true;
    for (const type of schema.objectTypes) {
      fetchObjects(type.apiName, { page: 1, pageSize: 1 })
        .then(page => { if (live) setCounts(all => ({ ...all, [type.apiName]: page.meta.totalObjects })); })
        .catch(() => undefined);
    }
    return () => { live = false; };
  }, [schema, revision]);
  return counts;
}

function count(value: number | undefined): string {
  return value === undefined ? "…" : value.toLocaleString("zh-CN");
}

export function OntologyExplorer() {
  const [schema, setSchema] = useState<OntologySchema | null>(null);
  const [registeredAt, setRegisteredAt] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("model");
  const [error, setError] = useState<string | null>(null);
  const [selectedType, setSelectedType] = useState("Project");
  const [focus, setFocus] = useState<Focus | null>(null);
  const [selectedFunction, setSelectedFunction] = useState<string | null>(null);
  const [selectedAction, setSelectedAction] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const counts = useTypeCounts(schema, revision);

  useEffect(() => {
    fetchOntologySchema()
      .then(data => {
        setSchema(data);
        if (data.objectTypes.length && !data.objectTypes.some(t => t.apiName === "Project")) setSelectedType(data.objectTypes[0].apiName);
      })
      .catch(err => setError(errorMessage(err, "本体模型加载失败")));
    fetchOntologyVersions().then(list => setRegisteredAt(list.find(v => v.active)?.registeredAt ?? null)).catch(() => undefined);
  }, []);

  const openObject = useCallback((objectType: string, primaryKey: string) => {
    setSelectedType(objectType);
    setFocus({ objectType, primaryKey });
    setTab("objects");
  }, []);
  const openFunction = useCallback((apiName: string) => { setSelectedFunction(apiName); setTab("functions"); }, []);
  const openAction = useCallback((apiName: string) => { setSelectedAction(apiName); setTab("actions"); }, []);
  const [routeQuery, setRouteQuery] = useState<{ start: string; links: string[]; key: number } | null>(null);
  const openRoute = useCallback((start: string, links: string[]) => { setRouteQuery(previous => ({ start, links, key: (previous?.key ?? 0) + 1 })); setTab("objectSets"); }, []);

  if (error) return <div className="error-banner">{error}</div>;
  if (!schema) return <section className="panel"><p className="empty">正在加载本体模型…</p></section>;

  return <div className="ontology">
    <header className="onto-header">
      <p className="onto-identity"><b>{schema.displayName}</b> · v{schema.version}{registeredAt && ` · ${registeredAt.slice(0, 10)} 登记`}</p>
      <p className="onto-counts">{schema.objectTypes.length} 个对象类型 · {schema.linkTypes.length} 种关系 · {schema.actionTypes.length} 个动作 · {schema.functions.length} 个函数 · {schema.valueTypes.length} 个值类型 · {schema.markings.length} 个安全标记</p>
    </header>

    <div className="onto-tabs" role="tablist" aria-label="本体浏览器">
      {TABS.map(([value, label]) => <button key={value} type="button" role="tab" aria-selected={tab === value} className={tab === value ? "active" : ""} onClick={() => setTab(value)}>{label}</button>)}
    </div>

    {tab === "model" && <ModelView schema={schema} counts={counts} selectedType={selectedType} setSelectedType={setSelectedType}
      browse={type => { setSelectedType(type); setFocus(null); setTab("objects"); }} openFunction={openFunction} openAction={openAction} openRoute={openRoute} />}
    {tab === "objects" && <ObjectsView schema={schema} counts={counts} objectType={selectedType}
      setObjectType={type => { setSelectedType(type); setFocus(null); }}
      focus={focus} openObject={openObject} close={() => setFocus(null)} revision={revision} bump={() => setRevision(value => value + 1)} />}
    {tab === "objectSets" && <ObjectSetWorkbench key={routeQuery?.key ?? 0} schema={schema} openObject={openObject}
      initialStart={routeQuery?.start} initialSteps={routeQuery?.links.map(link => ({ kind: "searchAround" as const, link }))} />}
    {tab === "functions" && <FunctionsView schema={schema} selected={selectedFunction} select={setSelectedFunction} />}
    {tab === "actions" && <ActionsView schema={schema} selected={selectedAction} select={setSelectedAction} openObject={openObject} revision={revision} />}
    {tab === "versions" && <VersionsView schema={schema} />}
  </div>;
}

// ------------------------------------------------------------------ model view
function ModelView({ schema, counts, selectedType, setSelectedType, browse, openFunction, openAction, openRoute }: {
  schema: OntologySchema; counts: Record<string, number>; selectedType: string; setSelectedType: (type: string) => void;
  browse: (type: string) => void; openFunction: (apiName: string) => void; openAction: (apiName: string) => void;
  openRoute: (start: string, links: string[]) => void;
}) {
  const [query, setQuery] = useState("");
  // A type picked on the graph opens its 关系 tab, since that is what the graph was showing.
  const [fromGraph, setFromGraph] = useState(false);
  const pickType = (apiName: string) => { setSelectedType(apiName); setFromGraph(false); };
  const type = schema.objectTypes.find(t => t.apiName === selectedType) ?? schema.objectTypes[0];
  const groups = typeGroups(schema);
  const group = groups.find(g => g.items.includes(type));
  // A search that matched a property (not the type's name) carries on as the property filter.
  const needle = query.trim().toLowerCase();
  const nameMatch = !needle || `${type?.displayName} ${type?.apiName}`.toLowerCase().includes(needle);

  return <>
    <section className="panel graph-panel" aria-label="对象类型关系图">
      <GroupGraph schema={schema} counts={counts} onExplore={browse} onOpenPath={openRoute}
        onSelect={apiName => { setSelectedType(apiName); setFromGraph(true); }}
        onShowDetail={() => document.getElementById("type-title")?.scrollIntoView({ behavior: "smooth", block: "start" })} />
    </section>
  <div className="onto-split">
    <aside className="panel onto-nav" aria-label="对象类型">
      <input type="search" value={query} onChange={e => setQuery(e.target.value)} placeholder="搜索对象类型或属性" aria-label="搜索对象类型或属性" />
      {groups.map(g => {
        const visible = g.items.filter(t => typeMatches(t, query));
        if (!visible.length) return null;
        return <div key={g.label} className="onto-nav-group">
          <div className="onto-nav-label">{g.label}</div>
          {visible.map(t => <button key={t.apiName} type="button" className={`onto-nav-item ${t.apiName === type?.apiName ? "active" : ""}`}
            aria-current={t.apiName === type?.apiName || undefined} onClick={() => pickType(t.apiName)}>
            {t.displayName}<small>{t.properties.length} 属性</small>
          </button>)}
        </div>;
      })}
      {!groups.some(g => g.items.some(t => typeMatches(t, query))) && <p className="onto-nav-empty">没有匹配的对象类型或属性。</p>}
    </aside>

    <div className="onto-main">
      {type && <TypeDetail key={`${type.apiName}:${nameMatch ? "" : needle}:${fromGraph}`} schema={schema} type={type} group={group?.label} objectCount={counts[type.apiName]}
        initialQuery={nameMatch ? "" : query.trim()} initialTab={fromGraph ? "links" : "properties"} browse={browse} openFunction={openFunction} openAction={openAction}
        selectType={pickType} />}
      <section className="panel onto-markings" aria-label="安全标记">
        <b>安全标记</b>
        {schema.markings.map(marking => <span key={marking.apiName} title={marking.description}>
          <span className={`marking ${marking.granted ? "" : "locked"}`}>{marking.apiName}</span> {marking.displayName} · {marking.granted ? "你可以查看" : "你无权查看"}
        </span>)}
        <span className="muted">没有权限的人看到脱敏值</span>
      </section>
    </div>
  </div>
  </>;
}

type DetailTab = "properties" | "links" | "actions" | "functions";
const SOURCE_FILTERS: Array<["all" | "system" | "manual" | "derived", string]> = [["all", "全部"], ["system", "系统"], ["manual", "人工"], ["derived", "派生"]];

/** The selected object type: what it is, where its data comes from, then 属性 / 关系 / 动作 / 用到它的函数 one at a time. */
function TypeDetail({ schema, type, group, objectCount, initialQuery, initialTab = "properties", browse, openFunction, openAction, selectType }: {
  schema: OntologySchema; type: OntologyObjectType; group?: string; objectCount?: number; initialQuery: string; initialTab?: DetailTab;
  browse: (type: string) => void; openFunction: (apiName: string) => void; openAction: (apiName: string) => void;
  selectType: (type: string) => void;
}) {
  const [tab, setTab] = useState<DetailTab>(initialTab);
  const [source, setSource] = useState<(typeof SOURCE_FILTERS)[number][0]>("all");
  const [query, setQuery] = useState(initialQuery);
  const [showAll, setShowAll] = useState(false);
  const links = schema.linkTypes.filter(l => l.sourceObjectType === type.apiName || l.targetObjectType === type.apiName);
  const actions = schema.actionTypes.filter(a => a.objectType === type.apiName);
  const functions = functionsForType(schema, type);
  const mix = sourceMix(type);
  const typeName = (api: string) => schema.objectTypes.find(t => t.apiName === api)?.displayName ?? api;
  const actionName = (api: string) => schema.actionTypes.find(a => a.apiName === api)?.displayName ?? api;
  const needle = query.trim().toLowerCase();
  const properties = type.properties.filter(prop => (source === "all" || prop.sourceKind === source)
    && (!needle || `${prop.displayName} ${prop.apiName} ${prop.source}`.toLowerCase().includes(needle)));
  const limited = !showAll && !needle && source === "all" && properties.length > PROPERTY_PREVIEW;
  const shown = limited ? properties.slice(0, PROPERTY_PREVIEW) : properties;
  const kindCount = (kind: string) => kind === "all" ? type.properties.length : type.properties.filter(p => p.sourceKind === kind).length;
  const total = type.properties.length || 1;

  return <section className="panel type-detail" aria-labelledby="type-title">
    <div className="onto-detail-head with-actions">
      <div>
        <div className="onto-title-line"><h2 id="type-title">{type.displayName}</h2><code>{type.apiName}</code>
          <span>{[group, objectCount !== undefined && `${count(objectCount)} 个对象`].filter(Boolean).join(" · ")}</span></div>
        <p>{type.description}</p>
      </div>
      <div className="onto-head-actions">
        <button type="button" className="button primary" onClick={() => browse(type.apiName)}>浏览{objectCount !== undefined ? ` ${count(objectCount)} 个` : ""}对象</button>
      </div>
    </div>
    <dl className="onto-facts">
      <div><dt>主键 / 标题</dt><dd><code>{type.primaryKey}</code> / <code>{type.titleProperty}</code></dd></div>
      <div><dt>谁能看</dt><dd>{permissionText(type.readPermissions)}</dd></div>
      <div><dt>定义文件</dt><dd><code>{type.metadataSource}</code></dd></div>
      <div><dt>数据来自</dt><dd><details className="inline-details"><summary>{type.backingDatasets.length} 个数据集</summary>
        <p>{type.backingDatasets.map(d => <code key={d}>{d}</code>)}</p><p className="muted">数据源规则 <code>{type.datasource}</code></p></details></dd></div>
    </dl>
    <div className="source-mix">
      <div className="source-bar" role="img" aria-label={`${type.properties.length} 个属性：系统接口 ${mix.system}，人工维护 ${mix.manual}，派生计算 ${mix.derived}`}>
        {(["system", "manual", "derived"] as const).map(kind => mix[kind] > 0 && <span key={kind} className={kind} style={{ width: `${(mix[kind] / total) * 100}%` }} />)}
      </div>
      <div className="source-legend">
        <span><i className="source-dot system" />系统接口 <b>{mix.system}</b></span>
        <span><i className="source-dot manual" />人工维护 <b>{mix.manual}</b>{mix.editors > 0 && ` · 由 ${mix.editors} 个动作修改`}</span>
        <span><i className="source-dot derived" />派生计算 <b>{mix.derived}</b></span>
      </div>
    </div>
    <div className="type-detail-bar">
      <div className="ontology-chips" role="tablist" aria-label="定义">
        {([["properties", "属性", type.properties.length], ["links", "关系", links.length], ["actions", "动作", actions.length], ["functions", "用到它的函数", functions.length]] as Array<[DetailTab, string, number]>).map(([value, label, n]) =>
          <button key={value} type="button" role="tab" aria-selected={tab === value} className={tab === value ? "active" : ""} onClick={() => setTab(value)}>{label}<b>{n}</b></button>)}
      </div>
      {tab === "properties" && <div className="type-detail-filters">
        <div className="ontology-chips small" role="group" aria-label="按来源筛选">
          {SOURCE_FILTERS.map(([value, label]) => <button key={value} type="button" aria-pressed={source === value} className={source === value ? "active" : ""}
            onClick={() => setSource(value)}>{label}<b>{kindCount(value)}</b></button>)}
        </div>
        <input type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="搜索属性或口径" aria-label="搜索属性或口径" />
      </div>}
    </div>
    {tab === "properties" && (shown.length ? <>
      <div className="table-wrap ontology-props"><table>
        <thead><tr><th>属性</th><th>类型</th><th>口径</th><th>由谁修改</th></tr></thead>
        <tbody>{shown.map(prop => <tr key={prop.apiName}>
          <td><strong>{prop.displayName}</strong>{prop.apiName === type.primaryKey && <span className="prop-tag">主键</span>}
            {prop.marking && <span className={`marking ${prop.readable ? "" : "locked"}`}>{prop.marking}</span>}<small><code>{prop.apiName}</code></small></td>
          <td className="nowrap">{DATA_TYPE_LABEL[prop.dataType] ?? prop.dataType}{prop.unitLabel ? ` · ${prop.unitLabel}` : ""}
            <small><span className={`source-kind ${prop.sourceKind}`}>{SOURCE_KIND_LABEL[prop.sourceKind]}</span></small></td>
          <td className="ontology-source">{prop.source || "—"}
            {prop.enumValues.length > 0 && <small>取值：{prop.enumValues.map(v => v.label).join(" / ")}</small>}
            {prop.derivedFrom && <small>计算函数：{prop.derivedFrom}</small>}</td>
          <td>{prop.editedBy.length ? prop.editedBy.map(actionName).join("、") : <span className="muted">只读</span>}</td>
        </tr>)}</tbody>
      </table></div>
      {limited && <p className="type-detail-more">显示 {shown.length} / {properties.length} 个 · <button type="button" className="link-button" onClick={() => setShowAll(true)}>显示全部</button></p>}
    </> : <p className="empty type-detail-empty">没有符合条件的属性。<button type="button" className="link-button" onClick={() => { setSource("all"); setQuery(""); }}>清除筛选</button></p>)}
    {tab === "links" && (links.length ? <ul className="ontology-list padded two-columns">{links.map(link => {
      const forward = link.sourceObjectType === type.apiName;
      const target = forward ? link.targetObjectType : link.sourceObjectType;
      return <li key={`${link.sourceObjectType}-${link.apiName}`}>
        <strong>{forward ? link.displayName : link.reverseDisplayName}</strong>
        <code>{forward ? link.apiName : link.reverseApiName}</code>
        <span>→ <button type="button" className="link-button" onClick={() => selectType(target)}>{typeName(target)}</button> · {CARDINALITY_LABEL[forward ? link.cardinality : reverseCardinality(link.cardinality)]}{link.via ? ` · 经由 ${link.via}` : ""}</span>
      </li>;
    })}</ul> : <p className="empty type-detail-empty">该对象类型没有关系。</p>)}
    {tab === "actions" && (actions.length ? <ul className="ontology-list padded two-columns">{actions.map(action => <li key={action.apiName}>
      <strong><button type="button" className="link-button" onClick={() => openAction(action.apiName)}>{action.displayName}</button></strong><code>{action.apiName}</code>
      <span>{action.submissionCriteria.length} 个提交条件 · 写回 {action.writebackDatasets.join("、")}{action.permitted ? "" : " · 当前用户无权执行"}</span>
    </li>)}</ul> : <p className="empty type-detail-empty">该对象类型只读，没有动作。</p>)}
    {tab === "functions" && (functions.length ? <ul className="ontology-list padded two-columns">{functions.map(fn => <li key={fn.apiName}>
      <strong><button type="button" className="link-button" onClick={() => openFunction(fn.apiName)}>{fn.displayName}</button></strong><code>{fn.apiName} → {fn.outputType}</code>
      <span>{fn.description}</span>
    </li>)}</ul> : <p className="empty type-detail-empty">没有以它为对象的函数。</p>)}
  </section>;
}

function reverseCardinality(value: string): string {
  return value === "one_to_many" ? "many_to_one" : value === "many_to_one" ? "one_to_many" : value;
}

// ---------------------------------------------------------------- object view
// Types that carry a signing year (contracts, projects) get a year filter; the options are the years in the data.
const YEAR_FIELD = "signedYear";
const STATUS_COLUMNS = ["riskLevel", "status", "lifecycleStatus"];

function ObjectsView({ schema, counts, objectType, setObjectType, focus, openObject, close, revision, bump }: {
  schema: OntologySchema; counts: Record<string, number>; objectType: string; setObjectType: (type: string) => void;
  focus: Focus | null; openObject: (type: string, pk: string) => void; close: () => void; revision: number; bump: () => void;
}) {
  const type = schema.objectTypes.find(t => t.apiName === objectType) ?? schema.objectTypes[0];
  const [queryInput, setQueryInput] = useState("");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [year, setYear] = useState("");
  const [years, setYears] = useState<string[]>([]);
  // Statistics period (ontology 7.2.0): "" = all months; the detail panel follows the same month.
  const [month, setMonth] = useState("");
  const [monthTo, setMonthTo] = useState("");
  const [months, setMonths] = useState<string[]>([]);
  // Types whose period defaults to the latest month start there; "全部月份" stays selectable afterwards.
  const [monthReady, setMonthReady] = useState("");
  const [result, setResult] = useState<ObjectPage | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const hasYear = Boolean(type?.properties.some(p => p.apiName === YEAR_FIELD));

  useEffect(() => { setPage(1); setQuery(""); setQueryInput(""); setYear(""); setMonth(""); setMonthTo(""); setMonths([]); setMonthReady(""); }, [objectType]);
  useEffect(() => {
    setYears([]);
    if (!type || !hasYear) return;
    aggregateObjectSet({ type: "base", objectType: type.apiName }, [{ type: "count", name: "value" }], [{ type: "exact", field: YEAR_FIELD }])
      .then(res => setYears(res.data.map(row => row.group[YEAR_FIELD]).filter(v => v != null).map(String).sort().reverse()))
      .catch(() => setYears([]));
  }, [type, hasYear, revision]);
  useEffect(() => {
    if (!type) return;
    setLoading(true); setError(null);
    if (type.period?.defaultView === "latest" && monthReady !== type.apiName) {
      fetchObjects(type.apiName, { page: 1, pageSize: 1 })
        .then(first => { setMonths(first.meta.period?.options ?? []); setMonth(first.meta.period?.defaultMonth ?? ""); setMonthReady(type.apiName); })
        .catch(err => { setError(errorMessage(err, "对象加载失败")); setLoading(false); });
      return;
    }
    const period = periodParams(type, month, monthTo);
    fetchObjects(type.apiName, { q: query || undefined, page, pageSize: PAGE_SIZE, where: year ? { [YEAR_FIELD]: year } : undefined, ...period })
      .then(page => { setResult(page); if (page.meta.period) setMonths(page.meta.period.options); })
      .catch(err => setError(errorMessage(err, "对象加载失败")))
      .finally(() => setLoading(false));
  }, [type, query, year, month, monthTo, monthReady, page, revision]);

  if (!type) return null;
  // Beside an open object the list is narrow: the title plus the status or risk column (if the type has one) only.
  const allColumns = displayColumns(type, Boolean(month) && type.properties.some(p => p.periodic));
  const statusColumn = STATUS_COLUMNS.flatMap(name => type.properties.filter(p => p.apiName === name)).slice(0, 1);
  const columns = focus ? statusColumn : allColumns;
  const totalPages = Math.max(1, Math.ceil((result?.meta.totalObjects ?? 0) / PAGE_SIZE));
  const total = counts[type.apiName];
  const filtered = Boolean(query || year);

  return <div className={`onto-objects ${focus ? "with-detail" : ""}`}>
    <aside className="panel onto-nav objects-nav" aria-label="对象类型">
      {typeGroups(schema).map(g => <div key={g.label} className="onto-nav-group">
        <div className="onto-nav-label">{g.label}</div>
        {g.items.map(t => <button key={t.apiName} type="button" className={`onto-nav-item ${t.apiName === type.apiName ? "active" : ""} ${counts[t.apiName] === 0 ? "zero" : ""}`}
          aria-current={t.apiName === type.apiName || undefined} onClick={() => setObjectType(t.apiName)}>
          {t.displayName}<small>{count(counts[t.apiName])}</small>
        </button>)}
      </div>)}
    </aside>

    <section className="panel objects-list" aria-labelledby="list-title">
      <div className="panel-head">
        <div><h2 id="list-title">{type.pluralDisplayName}</h2>
          <p>{result ? filtered && total !== undefined ? `搜索到 ${count(result.meta.totalObjects)} / ${count(total)} 个` : `共 ${count(result.meta.totalObjects)} 个对象` : "加载中"}</p></div>
        <div className="objects-tools">
          <form className="search" onSubmit={(event: FormEvent) => { event.preventDefault(); setPage(1); setQuery(queryInput.trim()); }}>
            <input value={queryInput} onChange={e => setQueryInput(e.target.value)} placeholder={`搜索${type.displayName}`} aria-label={`搜索${type.displayName}`} />
            <button type="submit">搜索</button>
          </form>
          {type.period && <label className="year-filter" title={type.period.description}>{type.period.range ? "起始月份" : type.period.displayName}<select value={month} onChange={e => { setPage(1); setMonth(e.target.value); if (!e.target.value || e.target.value > monthTo) setMonthTo(""); }}>
            <option value="">全部月份</option>{(type.period.range ? [...months].reverse() : months).map(m => <option key={m} value={m}>{m}</option>)}
          </select></label>}
          {type.period?.range && <label className="year-filter" title="不选则只看起始月份">结束月份<select value={monthTo} disabled={!month} onChange={e => { setPage(1); setMonthTo(e.target.value); }}>
            <option value="">同起始月份</option>{[...months].reverse().filter(m => m >= month).map(m => <option key={m} value={m}>{m}</option>)}
          </select></label>}
          {hasYear && <label className="year-filter">签约年度<select value={year} onChange={e => { setPage(1); setYear(e.target.value); }}>
            <option value="">全部年度</option>{years.map(y => <option key={y} value={y}>{y} 年</option>)}
          </select></label>}
        </div>
      </div>
      {error && <div className="error-banner inset">{error}</div>}
      <div className="table-wrap"><table>
        <thead><tr><th>{type.displayName}</th>{columns.map(c => <th key={c.apiName}>{c.displayName}</th>)}</tr></thead>
        <tbody>
          {loading && !result ? <tr><td colSpan={columns.length + 1} className="empty-cell">加载中…</td></tr>
            : result?.data.length ? result.data.map(obj => <tr key={obj.primaryKey}
              className={`clickable ${focus?.primaryKey === obj.primaryKey && focus.objectType === obj.objectType ? "selected-row" : ""}`}
              onClick={() => openObject(obj.objectType, obj.primaryKey)} tabIndex={0}
              aria-selected={focus?.primaryKey === obj.primaryKey && focus.objectType === obj.objectType}
              onKeyDown={event => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); openObject(obj.objectType, obj.primaryKey); } }}>
              <td><strong className="ontology-title">{obj.title}</strong><small>{obj.primaryKey}</small></td>
              {columns.map(c => <td key={c.apiName}>{obj.references?.[c.apiName] && !obj.redactedProperties.includes(c.apiName)
                ? <span className="reference-cell"><strong>{obj.references[c.apiName].title || obj.references[c.apiName].primaryKey}</strong><small>{obj.references[c.apiName].primaryKey}</small></span>
                : <PropertyValue property={c} value={obj.properties[c.apiName]} redacted={obj.redactedProperties.includes(c.apiName)} />}</td>)}
            </tr>)
            : <tr><td colSpan={columns.length + 1} className="empty-cell">{filtered ? "没有匹配的对象" : `还没有${type.displayName}`}</td></tr>}
        </tbody>
      </table></div>
      {totalPages > 1 && <div className="pagination">
        <button disabled={page <= 1} onClick={() => setPage(p => p - 1)}>上一页</button>
        <span>第 {page} / {totalPages} 页</span>
        <button disabled={page >= totalPages} onClick={() => setPage(p => p + 1)}>下一页</button>
      </div>}
    </section>
    {focus && <ObjectDetail key={`${focus.objectType}:${focus.primaryKey}:${revision}:${month}`} schema={schema} focus={focus} openObject={openObject} changed={bump} close={close}
      month={focus.objectType === type.apiName && type.period ? month || undefined : undefined} />}
  </div>;
}

type ObjectTab = "properties" | "links" | "functions" | "actions" | "history";

function ObjectDetail({ schema, focus, openObject, changed, close, month }: {
  schema: OntologySchema; focus: Focus; openObject: (type: string, pk: string) => void; changed: () => void; close: () => void; month?: string;
}) {
  const type = schema.objectTypes.find(t => t.apiName === focus.objectType);
  const [object, setObject] = useState<OntologyObjectDetail | null>(null);
  const [actions, setActions] = useState<ObjectActionAvailability[]>([]);
  const [history, setHistory] = useState<ActionLogEntry[]>([]);
  const [historyTotal, setHistoryTotal] = useState(0);
  const [tab, setTab] = useState<ObjectTab>("properties");
  const [activeLink, setActiveLink] = useState<string | null>(null);
  const [linked, setLinked] = useState<ObjectPage | null>(null);
  const [linkPage, setLinkPage] = useState(1);
  const [activeAction, setActiveAction] = useState<ObjectActionAvailability | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [hideEmpty, setHideEmpty] = useState(true);
  const [expandAll, setExpandAll] = useState(false);

  useEffect(() => {
    setError(null);
    Promise.all([
      fetchObject(focus.objectType, focus.primaryKey, month),
      fetchObjectActions(focus.objectType, focus.primaryKey),
      fetchActionLog({ objectType: focus.objectType, primaryKey: focus.primaryKey, page: 1, pageSize: 10 })
    ]).then(([obj, available, log]) => { setObject(obj); setActions(available); setHistory(log.data); setHistoryTotal(log.meta.totalEntries); })
      .catch(err => setError(errorMessage(err, "对象加载失败")));
  }, [focus]);

  useEffect(() => { setLinkPage(1); }, [focus, activeLink]);
  useEffect(() => {
    if (!activeLink) { setLinked(null); return; }
    fetchLinkedObjects(focus.objectType, focus.primaryKey, activeLink, linkPage, LINK_PAGE_SIZE, month)
      .then(setLinked)
      .catch(err => setError(errorMessage(err, "关系加载失败")));
  }, [focus, activeLink, linkPage, month]);
  const linkPages = Math.max(1, Math.ceil((linked?.meta.totalObjects ?? 0) / LINK_PAGE_SIZE));

  const functions = schema.functions.filter(fn => fn.parameters.some(p => p.dataType === "object_ref" && p.objectType === focus.objectType));
  const permitted = actions.filter(action => action.permitted);

  if (error) return <section className="panel ontology-detail"><div className="error-banner inset">{error}</div></section>;
  if (!object || !type) return <section className="panel ontology-detail"><p className="empty">加载中…</p></section>;
  const statMonth = type.period ? (month ?? object.period?.defaultMonth ?? null) : null;
  const withObjects = object.links.filter(link => link.count > 0);
  const withoutObjects = object.links.filter(link => link.count === 0);
  const summary = displayColumns(type, false).slice(0, 4);
  const sections = propertySections(type);
  const tabs: Array<[ObjectTab, string, string | number | null]> = [
    ["properties", "属性", type.properties.length],
    ["links", "关系", withObjects.length ? `${withObjects.length} 类` : 0],
    ...(functions.length ? [["functions", "函数", functions.length] as [ObjectTab, string, number]] : []),
    ...(permitted.length ? [["actions", "动作", permitted.length] as [ObjectTab, string, number]] : []),
    ["history", "动作历史", historyTotal || null]
  ];

  return <section className="panel ontology-detail" aria-labelledby="object-title">
    <div className="onto-detail-head with-actions">
      <div>
        <div className="onto-title-line"><h2 id="object-title">{object.title || object.primaryKey}</h2><span>{type.displayName} · <code>{object.primaryKey}</code></span></div>
        {summary.length > 0 && <div className="object-summary">{summary.map(prop => <span key={prop.apiName}>{prop.displayName}{" "}
          <b>{object.references?.[prop.apiName] && !object.redactedProperties.includes(prop.apiName)
            ? <ReferenceValue reference={object.references[prop.apiName]} openObject={openObject} compact />
            : <PropertyValue property={prop} value={object.properties[prop.apiName]} redacted={object.redactedProperties.includes(prop.apiName)} />}</b></span>)}</div>}
      </div>
      <button type="button" className="link-button" onClick={close} aria-label="关闭对象详情">关闭</button>
    </div>
    <div className="ontology-chips object-tabs" role="tablist" aria-label="对象内容">
      {tabs.map(([value, label, n]) => <button key={value} type="button" role="tab" aria-selected={tab === value} className={tab === value ? "active" : ""}
        onClick={() => setTab(value)}>{label}{n ? <b>{n}</b> : null}</button>)}
    </div>

    {tab === "properties" && <div className="detail-block">
      <div className="property-head">
        <p className="legend"><span className="source-dot system" />系统 <span className="source-dot manual" />人工 <span className="source-dot derived" />派生</p>
        <label className="hide-empty"><input type="checkbox" checked={hideEmpty} onChange={e => setHideEmpty(e.target.checked)} />隐藏空值</label>
        {sections.length > 1 && <button type="button" className="link-button" onClick={() => setExpandAll(value => !value)}>{expandAll ? "只展开第一组" : "全部展开"}</button>}
      </div>
      {sections.map((section, index) => {
        const rows = section.properties.filter(prop => !hideEmpty || object.redactedProperties.includes(prop.apiName) || !isEmptyValue(object.properties[prop.apiName]));
        if (!rows.length) return null;
        const periodic = section.properties.every(prop => prop.periodic);
        return <details key={`${section.title}:${expandAll}`} className="property-section" open={expandAll || index === 0}>
          <summary>{section.title}{periodic && statMonth && <em className="period-tag">{month ? statMonth : `${statMonth}（最近有工时的月份）`}</em>}<small>{rows.length}</small></summary>
          <dl className="property-rows">{rows.map(prop => <div key={prop.apiName} className={isWideProperty(prop, object.properties[prop.apiName]) ? "wide" : undefined}>
            <dt title={`${SOURCE_KIND_LABEL[prop.sourceKind]} · ${prop.apiName}${prop.source ? `\n${prop.source}` : ""}`}><span className={`source-dot ${prop.sourceKind}`} aria-label={SOURCE_KIND_SHORT[prop.sourceKind]} />{prop.displayName}</dt>
            <dd>{object.references?.[prop.apiName] && !object.redactedProperties.includes(prop.apiName)
              ? <ReferenceValue reference={object.references[prop.apiName]} openObject={openObject} />
              : <PropertyValue property={prop} value={object.properties[prop.apiName]} redacted={object.redactedProperties.includes(prop.apiName)} />}</dd>
          </div>)}</dl>
        </details>;
      })}
    </div>}

    {tab === "links" && <div className="detail-block">
      {withObjects.length ? <div className="ontology-chips small">{withObjects.map(link =>
        <button key={link.apiName} type="button" className={activeLink === link.apiName ? "active" : ""} aria-pressed={activeLink === link.apiName}
          onClick={() => setActiveLink(activeLink === link.apiName ? null : link.apiName)}>
          {link.displayName} <b>{link.count.toLocaleString("zh-CN")}</b>
        </button>)}</div> : <p className="muted">没有关联的对象。</p>}
      {withoutObjects.length > 0 && <p className="link-note">没有对象的关系（{withoutObjects.map(link => link.displayName).join("、")}）不显示</p>}
      {linked && <div className="linked-panel">
        <ul className="linked-list">{linked.data.map(item =>
          <li key={item.primaryKey}><button type="button" onClick={() => openObject(item.objectType, item.primaryKey)}>
            <strong>{item.title}</strong><small>{schema.objectTypes.find(t => t.apiName === item.objectType)?.displayName ?? item.objectType} · {item.primaryKey}</small>
          </button></li>)}</ul>
        {linkPages > 1 && <div className="pagination compact">
          <button disabled={linkPage <= 1} onClick={() => setLinkPage(p => p - 1)}>上一页</button>
          <span>共 {linked.meta.totalObjects} 条 · 第 {linkPage} / {linkPages} 页</span>
          <button disabled={linkPage >= linkPages} onClick={() => setLinkPage(p => p + 1)}>下一页</button>
        </div>}
      </div>}
    </div>}

    {tab === "functions" && <div className="detail-block">
      {functions.map(fn => <FunctionRunner key={fn.apiName} fn={fn} objectType={focus.objectType} primaryKey={focus.primaryKey} valueTypes={schema.valueTypes} month={month} />)}
    </div>}

    {tab === "actions" && <div className="detail-block">
      <div className="action-buttons">{permitted.map(action =>
        <button key={action.apiName} type="button" className={`action-button ${action.tone} ${activeAction?.apiName === action.apiName ? "active" : ""}`}
          title={action.available ? action.description : action.criteria.filter(c => !c.passed).map(c => c.reason).join("；") || "当前用户无权执行"}
          onClick={() => setActiveAction(activeAction?.apiName === action.apiName ? null : action)}>
          {action.displayName}{!action.available && <span className="blocked">受限</span>}
        </button>)}</div>
      {activeAction && <ActionForm key={activeAction.apiName} action={activeAction} type={type} object={object}
        close={() => setActiveAction(null)}
        done={result => {
          setActiveAction(null);
          const deleted = result.edits?.some(e => e.operation === "delete" && e.primaryKey === object.primaryKey);
          const created = result.edits?.find(e => e.operation === "create");
          changed();
          if (deleted) return;
          if (created) openObject(created.objectType, created.primaryKey);
        }} />}
    </div>}

    {tab === "history" && <div className="detail-block">
      {actions.length > 0 && !permitted.length && <p className="detail-empty">本体浏览器只读：动作仅管理员可在这里执行，日常维护请在业务页面进行。</p>}
      {history.length ? <ul className="history-list">{history.map(entry => <li key={entry.logId}>
        <span className={`log-status ${entry.status}`}>{STATUS_LABEL[entry.status]}</span>
        <div><strong>{entry.actionDisplayName}</strong><small>{entry.actor} · {formatTime(entry.executedAt)}{entry.channel === "legacy_api" ? " · 原有接口" : ""}</small>
          {entry.message && <small>{entry.message}</small>}</div>
      </li>)}</ul> : <p className="muted">暂无动作记录。</p>}
      {historyTotal > history.length && <p className="muted">只显示最近 {history.length} 条，共 {historyTotal} 条。</p>}
    </div>}
  </section>;
}

// --------------------------------------------------------------- action form
function ActionForm({ action, type, object, close, done }: {
  action: ObjectActionAvailability; type: OntologyObjectType; object: OntologyObjectDetail;
  close: () => void; done: (result: ActionResult) => void;
}) {
  const editable = action.parameters.filter(p => p.apiName !== action.targetParameter);
  const [values, setValues] = useState<Record<string, string>>(() => {
    const initial: Record<string, string> = {};
    for (const param of editable) if (param.currentValue) initial[param.apiName] = param.currentValue;
    if (action.createsObject) return initial;
    for (const param of editable) {
      const current = object.properties[param.apiName];
      if (current !== undefined && current !== null && type.properties.some(p => p.apiName === param.apiName)) {
        initial[param.apiName] = Array.isArray(current) ? current.join("、") : String(current);
      }
    }
    return initial;
  });
  const [dirty, setDirty] = useState<Set<string>>(new Set());
  const [criteria, setCriteria] = useState<CriterionResult[]>(action.criteria);
  const [paramErrors, setParamErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  // D40: a failed evaluation blocks 提交 until a field changes (a change may be what fixes it, e.g. a budget).
  const [changedSinceCheck, setChangedSinceCheck] = useState(false);
  const blocked = criteria.some(c => !c.passed) && !changedSinceCheck;
  // Failed conditions stay in view; the ones already met collapse to a count.
  const failedCriteria = criteria.filter(c => !c.passed);
  const passedCriteria = criteria.filter(c => c.passed);
  const formRef = useRef<HTMLFormElement>(null);

  useEffect(() => { formRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" }); }, []);

  function parameters(): Record<string, unknown> {
    const result: Record<string, unknown> = { [action.targetParameter]: object.primaryKey };
    for (const param of editable) {
      if (!dirty.has(param.apiName)) continue;
      const raw = values[param.apiName] ?? "";
      if (param.dataType === "boolean") { if (raw) result[param.apiName] = raw === "true"; continue; }
      if (param.options) { if (raw === CLEAR_REFERENCE) result[param.apiName] = null; else if (raw) result[param.apiName] = raw; continue; }
      result[param.apiName] = raw === "" ? null : raw;
    }
    return result;
  }

  async function run(validateOnly: boolean) {
    setBusy(true); setMessage(null); setParamErrors({});
    try {
      const result = await applyAction(action.apiName, parameters(), validateOnly);
      setCriteria(result.criteria);
      setParamErrors(Object.fromEntries(result.parameterErrors.map(e => [e.parameter, e.message])));
      if (validateOnly) setMessage(result.valid ? { text: "预检通过，可以提交。", ok: true } : { text: "预检未通过，请查看下方条件。", ok: false });
      else done(result);
    } catch (err) {
      const body = err instanceof ApiError ? err.body as { errors?: { criteria?: CriterionResult[]; parameterErrors?: { parameter: string; message: string }[] } } : undefined;
      if (body?.errors?.criteria?.length) setCriteria(body.errors.criteria);
      if (body?.errors?.parameterErrors) setParamErrors(Object.fromEntries(body.errors.parameterErrors.map(e => [e.parameter, e.message])));
      setMessage({ text: errorMessage(err, "动作执行失败"), ok: false });
    } finally {
      setChangedSinceCheck(false);
      setBusy(false);
    }
  }

  return <form ref={formRef} className="action-form" onSubmit={event => { event.preventDefault(); void run(false); }}>
    <div className="action-form-head">
      <div><strong>{action.displayName}</strong><p>{action.description}</p></div>
      <button type="button" className="link-button" onClick={close}>关闭</button>
    </div>
    {editable.length > 0 && <div className="action-fields">{editable.map(param =>
      <ParameterInput key={param.apiName} param={param} value={values[param.apiName] ?? ""} error={paramErrors[param.apiName]}
        onChange={value => { setValues(v => ({ ...v, [param.apiName]: value })); setDirty(d => new Set(d).add(param.apiName)); setChangedSinceCheck(true); }} />)}
    </div>}
    {failedCriteria.length > 0 && <ul className="criteria-list">{failedCriteria.map(c =>
      <li key={c.description} className="failed" title={c.description}>✕ {c.reason ?? c.description}</li>)}</ul>}
    {passedCriteria.length > 0 && <details className="collapsible criteria-passed">
      <summary>✓ {failedCriteria.length ? `另有 ${passedCriteria.length} 项条件已满足` : `提交条件全部满足（${passedCriteria.length} 项）`}<span className="collapsible-toggle" /></summary>
      <ul className="criteria-list">{passedCriteria.map(c => <li key={c.description} className="passed">✓ {c.description}</li>)}</ul>
    </details>}
    <details className="collapsible action-meta"><summary>写回与修改范围<span className="collapsible-toggle" /></summary>
      <p>写回：{action.writebackDatasets.join("、")} · 修改：{action.edits.join("、")}</p></details>
    {message && <p className={`action-message ${message.ok ? "ok" : "error"}`} role={message.ok ? "status" : "alert"}>{message.text}</p>}
    <div className="action-form-buttons">
      {blocked && <small className="action-blocked">提交条件未满足；修改参数后可再预检或提交</small>}
      <button type="button" className="button secondary" disabled={busy} onClick={() => void run(true)}>预检</button>
      <button type="submit" className={`button ${action.tone === "danger" ? "danger" : "primary"}`} disabled={busy || blocked}>{busy ? "执行中…" : "提交"}</button>
    </div>
  </form>;
}

/** A key pointing at another object: its title, with the key underneath, opening that object. */
function ReferenceValue({ reference, openObject, compact = false }: { reference: ObjectReference; openObject: (type: string, pk: string) => void; compact?: boolean }) {
  if (compact) return <button type="button" className="link-button" title={reference.title || undefined}
    onClick={() => openObject(reference.objectType, reference.primaryKey)}>{reference.primaryKey}</button>;
  return <button type="button" className="reference-value" onClick={() => openObject(reference.objectType, reference.primaryKey)}>
    <strong>{reference.title || reference.primaryKey}</strong>{reference.title && <small>{reference.primaryKey}</small>}
  </button>;
}

function detailText(value: unknown, unit: string | null): string {
  if (value === null || value === undefined || value === "") return "—";
  if (unit === "yuan") return money(value);
  return unit === "percent" ? `${value}%` : String(value);
}

// An object-reference choice that removes the link (sent as null); an empty choice leaves the parameter out.
const CLEAR_REFERENCE = "__clear__";

function ParameterInput({ param, value, error, onChange }: { param: OntologyParameter; value: string; error?: string; onChange: (value: string) => void }) {
  const label = <span>{param.displayName}{param.required && <em>*</em>}</span>;
  let control;
  if (param.options) {
    control = <select value={value} onChange={e => onChange(e.target.value)}>
      <option value="">{param.required ? "请选择" : param.currentValue ? "不修改" : "不关联"}</option>
      {!param.required && param.currentValue && <option value={CLEAR_REFERENCE}>解除关联</option>}
      {param.options.map(o => <option key={o.value} value={o.value}>{o.label}{o.value === param.currentValue ? "（当前）" : ""}</option>)}
    </select>;
    const chosen = param.options.find(o => o.value === value);
    if (param.options.length === 0) control = <>{control}<small className="action-hint">本项目还没有可选的{param.displayName.replace(/^关联/, "")}</small></>;
    else if (chosen?.details?.length) control = <>{control}<small className="action-hint">{chosen.details.map(d => `${d.label} ${detailText(d.value, d.unit)}`).join(" · ")}{param.description ? `；${param.description}` : ""}</small></>;
  } else if (param.dataType === "enum") {
    control = <select value={value} onChange={e => onChange(e.target.value)}>
      <option value="">{param.required ? "请选择" : "不修改"}</option>
      {param.enumValues.map(v => <option key={v.value} value={v.value}>{v.label}</option>)}
    </select>;
  } else if (param.dataType === "boolean") {
    control = <select value={value} onChange={e => onChange(e.target.value)}>
      <option value="">不修改</option><option value="true">是</option><option value="false">否</option>
    </select>;
  } else {
    const inputType = param.dataType === "date" ? "date" : "text";
    const mode = ["integer", "decimal", "money", "percent"].includes(param.dataType) ? "decimal" : undefined;
    control = <input type={inputType} inputMode={mode} value={value} maxLength={param.maxLength ?? undefined} placeholder={parameterHint(param) || undefined} onChange={e => onChange(e.target.value)} />;
  }
  return <label className={`action-field ${error ? "invalid" : ""}`}>{label}{control}{error && <small>{error}</small>}</label>;
}
