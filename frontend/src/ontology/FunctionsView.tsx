import { useState } from "react";
import { functionPages, groupFunctions, permissionText } from "./browserModel";
import { FunctionRunner } from "./FunctionRunner";
import type { OntologyParameter, OntologySchema } from "./types";

function paramText(param: OntologyParameter, schema: OntologySchema): string {
  const target = param.dataType === "object_ref" ? schema.objectTypes.find(t => t.apiName === param.objectType)?.displayName : null;
  return `${param.displayName}${target && target !== param.displayName ? `（${target}）` : ""}${param.required ? "" : "（可不填）"}`;
}

/** 函数: every reusable business rule by area, what it answers, where it is used, and a runner for it. */
export function FunctionsView({ schema, selected, select }: { schema: OntologySchema; selected: string | null; select: (apiName: string) => void }) {
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const groups = groupFunctions(schema.functions)
    .map(group => ({ ...group, items: group.items.filter(fn => !needle || `${fn.displayName} ${fn.apiName} ${fn.description}`.toLowerCase().includes(needle)) }))
    .filter(group => group.items.length);
  const fn = schema.functions.find(f => f.apiName === selected) ?? groupFunctions(schema.functions)[0]?.items[0];

  return <div className="onto-split">
    <aside className="panel onto-nav" aria-label="函数">
      <input type="search" value={query} onChange={e => setQuery(e.target.value)} placeholder="搜索函数" aria-label="搜索函数" />
      {groups.map(group => <div key={group.label} className="onto-nav-group">
        <div className="onto-nav-label">{group.label} · {group.items.length}</div>
        {group.items.map(item => <button key={item.apiName} type="button" className={`onto-nav-item stacked ${item.apiName === fn?.apiName ? "active" : ""}`}
          aria-current={item.apiName === fn?.apiName || undefined} onClick={() => select(item.apiName)}>
          {item.displayName}<small>{item.apiName}</small>
        </button>)}
      </div>)}
      {!groups.length && <p className="onto-nav-empty">没有匹配的函数。</p>}
    </aside>

    <div className="onto-main">
      {fn && <FunctionRunner key={fn.apiName} fn={fn} valueTypes={schema.valueTypes} variant="page">
        <div className="fn-title">
          <h2>{fn.displayName}</h2>
          <code>{fn.apiName}({fn.parameters.map(p => `${p.apiName}${p.required ? "" : "?"}`).join(", ")}) → {fn.outputType}</code>
        </div>
        <p className="fn-description">{fn.description}</p>
        <dl className="onto-facts">
          <div><dt>参数</dt><dd>{fn.parameters.length ? fn.parameters.map(p => paramText(p, schema)).join("、") : "无"}</dd></div>
          <div><dt>用在哪里</dt><dd>{functionPages(fn.apiName).join("、")}</dd></div>
          <div><dt>谁能运行</dt><dd>{permissionText(fn.requiredPermissions)}</dd></div>
        </dl>
      </FunctionRunner>}
    </div>
  </div>;
}
