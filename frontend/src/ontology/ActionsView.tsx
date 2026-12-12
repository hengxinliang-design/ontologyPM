import { Fragment, useEffect, useMemo, useState } from "react";
import { fetchActionLog, fetchObject } from "./api";
import { groupActions, mergeAuditRows, permissionText } from "./browserModel";
import type { AuditRow } from "./browserModel";
import { errorMessage } from "./shared";
import type { ActionLogEntry, ActionLogPage, OntologyActionType, OntologySchema } from "./types";

const STATUS_LABEL: Record<string, string> = { succeeded: "成功", rejected: "被拒绝", failed: "失败" };
const LOG_PAGE_SIZE = 100;
const ROWS_PER_VIEW = 20;

function shortTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

// Object labels for log rows: a project by its code, anything else as 「项目代码 · 名称」 (not ms_9529…). Kept for the session.
const labelCache = new Map<string, Promise<string>>();
function objectLabel(objectType: string, primaryKey: string): Promise<string> {
  const key = `${objectType}:${primaryKey}`;
  if (objectType === "Project") return Promise.resolve(primaryKey);
  if (!labelCache.has(key)) {
    labelCache.set(key, fetchObject(objectType, primaryKey)
      .then(object => {
        const project = object.properties.projectNumber;
        return `${typeof project === "string" && project ? `${project} · ` : ""}${object.title || primaryKey}`;
      })
      .catch(() => primaryKey));
  }
  return labelCache.get(key)!;
}

function useObjectLabels(entries: ActionLogEntry[]): Record<string, string> {
  const [labels, setLabels] = useState<Record<string, string>>({});
  // A string key keeps the effect from rerunning when the same rows arrive as a new array.
  const keys = [...new Set(entries.map(e => `${e.objectType}\u0000${e.primaryKey}`))].join("\n");
  useEffect(() => {
    let live = true;
    for (const key of keys ? keys.split("\n") : []) {
      const [type, pk] = key.split("\u0000");
      void objectLabel(type, pk).then(label => { if (live) setLabels(all => all[`${type}:${pk}`] === label ? all : { ...all, [`${type}:${pk}`]: label }); });
    }
    return () => { live = false; };
  }, [keys]);
  return labels;
}

/** 会修改: "PaymentNode.status" edits as 「回款节点的状态、到账日期；项目的已回款」. */
function editsText(action: OntologyActionType, schema: OntologySchema): string {
  const byType = new Map<string, string[]>();
  for (const edit of action.edits) {
    const [typeName, prop] = edit.split(".");
    const type = schema.objectTypes.find(t => t.apiName === typeName);
    const label = prop ? type?.properties.find(p => p.apiName === prop)?.displayName ?? prop : "对象";
    byType.set(type?.displayName ?? typeName, [...(byType.get(type?.displayName ?? typeName) ?? []), label]);
  }
  return [...byType.entries()].map(([type, props]) => `${type}的${props.join("、")}`).join("；") || "—";
}

/** 动作与审计: the action catalogue by business area, one action's definition, then every write in the audit log. */
export function ActionsView({ schema, selected, select, openObject, revision }: {
  schema: OntologySchema; selected: string | null; select: (apiName: string) => void;
  openObject: (type: string, pk: string) => void; revision: number;
}) {
  const groups = groupActions(schema.actionTypes, schema.objectTypeGroups);
  const action = schema.actionTypes.find(a => a.apiName === selected) ?? groups[0]?.items[0];
  const [recent, setRecent] = useState<ActionLogEntry[]>([]);
  useEffect(() => {
    fetchActionLog({ page: 1, pageSize: LOG_PAGE_SIZE }).then(log => setRecent(log.data)).catch(() => setRecent([]));
  }, [revision]);
  const runs = recent.filter(entry => entry.actionType === action?.apiName);
  const runLabels = useObjectLabels(runs.slice(0, 5));
  const typeName = (api: string) => schema.objectTypes.find(t => t.apiName === api)?.displayName ?? api;

  return <>
    <p className="onto-lead">动作是修改人工维护数据的唯一入口：权限 → 参数校验 → 提交条件 → 写回 → 审计。日常维护在业务页面进行，这里看定义和执行记录。</p>
    <div className="onto-split">
      <aside className="panel onto-nav" aria-label="动作">
        {groups.map(group => <div key={group.label} className="onto-nav-group">
          <div className="onto-nav-label">{group.label} · {group.items.length}</div>
          {group.items.map(item => <button key={item.apiName} type="button" className={`onto-nav-item ${item.apiName === action?.apiName ? "active" : ""}`}
            aria-current={item.apiName === action?.apiName || undefined} onClick={() => select(item.apiName)}>
            {item.displayName}<small>{item.submissionCriteria.length} 条件</small>
          </button>)}
        </div>)}
      </aside>

      {action && <section className="panel onto-main action-detail" aria-labelledby="action-title">
        <div className="onto-detail-head">
          <div className="onto-title-line"><h2 id="action-title">{action.displayName}</h2><code>{action.apiName}</code><span>作用于 {typeName(action.objectType)}</span></div>
          <p>{action.description}</p>
        </div>
        <div className="action-def">
          <div>
            <div className="onto-label">提交条件 · {action.submissionCriteria.length}</div>
            {action.submissionCriteria.length ? <ol className="action-criteria">{action.submissionCriteria.map(c => <li key={c}>{c}</li>)}</ol>
              : <p className="muted">没有额外条件，通过参数校验即可提交。</p>}
          </div>
          <dl className="onto-facts stacked">
            <div><dt>谁能执行</dt><dd>有「{permissionText(action.requiredPermissions).replace(/菜单$/, "")}」菜单权限的人 · <span className={action.permitted ? "ok-text" : "locked-text"}>{action.permitted ? "你可以执行" : "你无权执行"}</span></dd></div>
            <div><dt>会修改</dt><dd>{editsText(action, schema)}</dd></div>
            <div><dt>写回</dt><dd>{action.writebackDatasets.map(d => <code key={d}>{d}</code>)}</dd></div>
          </dl>
        </div>
        <div className="action-runs">
          <div className="onto-label">最近执行{runs.length ? ` · ${runs.length} 次` : ""}</div>
          {runs.length ? <ul>{runs.slice(0, 5).map(entry => <li key={entry.logId}>
            <span className={`log-status ${entry.status}`}>{STATUS_LABEL[entry.status]}</span>
            <button type="button" className="link-button" onClick={() => openObject(entry.objectType, entry.primaryKey)}>{runLabels[`${entry.objectType}:${entry.primaryKey}`] ?? entry.primaryKey}</button>
            <span className="muted">· {entry.actor} · {shortTime(entry.executedAt)}</span>
          </li>)}</ul> : <p className="muted">最近 {LOG_PAGE_SIZE} 条审计记录里没有执行过。</p>}
        </div>
      </section>}
    </div>
    <AuditLog schema={schema} openObject={openObject} revision={revision} />
  </>;
}

function AuditLog({ schema, openObject, revision }: { schema: OntologySchema; openObject: (type: string, pk: string) => void; revision: number }) {
  const [objectType, setObjectType] = useState("");
  const [status, setStatus] = useState("");
  const [actor, setActor] = useState("");
  const [page, setPage] = useState(1);
  const [view, setView] = useState(1);
  const [log, setLog] = useState<ActionLogPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<Set<string>>(new Set());

  useEffect(() => {
    setError(null);
    fetchActionLog({ objectType: objectType || undefined, page, pageSize: LOG_PAGE_SIZE })
      .then(next => { setLog(next); setView(1); })
      .catch(err => setError(errorMessage(err, "审计日志加载失败")));
  }, [objectType, page, revision]);

  const actors = useMemo(() => [...new Set(log?.data.map(e => e.actor) ?? [])].sort(), [log]);
  const rows = useMemo(() => mergeAuditRows((log?.data ?? []).filter(e => (!status || e.status === status) && (!actor || e.actor === actor))), [log, status, actor]);
  const views = Math.max(1, Math.ceil(rows.length / ROWS_PER_VIEW));
  const shown = rows.slice((view - 1) * ROWS_PER_VIEW, view * ROWS_PER_VIEW);
  const labels = useObjectLabels(shown.flatMap(row => row.entries));
  const typeName = (api: string) => schema.objectTypes.find(t => t.apiName === api)?.displayName ?? api;
  const label = (entry: ActionLogEntry) => labels[`${entry.objectType}:${entry.primaryKey}`] ?? entry.primaryKey;
  const filtered = Boolean(status || actor);

  function groupObject(row: AuditRow): string {
    const projects = new Set(row.entries.map(e => label(e).split(" · ")[0]));
    const types = new Set(row.entries.map(e => e.objectType));
    const what = types.size === 1 ? typeName(row.first.objectType) : "对象";
    const distinct = new Set(row.entries.map(e => `${e.objectType}:${e.primaryKey}`)).size;
    if (distinct === 1) return label(row.first);
    return projects.size === 1 && row.first.objectType !== "Project" ? `${[...projects][0]} 的 ${distinct} 个${what}` : `${distinct} 个${what}`;
  }

  return <section className="panel audit-log" aria-labelledby="log-title">
    <div className="panel-head">
      <div><h2 id="log-title">审计日志{log ? ` · ${log.meta.totalEntries} 条` : ""}</h2><p>每一次写入（以及被拒绝的尝试）都记在这里；连续一分钟内的同一动作合并为一行。</p></div>
      <div className="audit-filters">
        <select aria-label="对象类型" value={objectType} onChange={e => { setObjectType(e.target.value); setPage(1); }}>
          <option value="">全部对象类型</option>{schema.objectTypes.map(t => <option key={t.apiName} value={t.apiName}>{t.displayName}</option>)}
        </select>
        <select aria-label="结果" value={status} onChange={e => { setStatus(e.target.value); setView(1); }}>
          <option value="">全部结果</option>{Object.entries(STATUS_LABEL).map(([value, text]) => <option key={value} value={value}>{text}</option>)}
        </select>
        <select aria-label="执行人" value={actor} onChange={e => { setActor(e.target.value); setView(1); }}>
          <option value="">全部执行人</option>{actors.map(a => <option key={a} value={a}>{a}</option>)}
        </select>
      </div>
    </div>
    {error && <div className="error-banner inset">{error}</div>}
    <div className="table-wrap"><table>
      <thead><tr><th>时间</th><th>动作</th><th>对象</th><th>执行人</th><th>结果</th></tr></thead>
      <tbody>{shown.length ? shown.map(row => {
        const merged = row.entries.length > 1;
        const expanded = open.has(row.first.logId);
        const toggle = () => setOpen(all => { const next = new Set(all); if (next.has(row.first.logId)) next.delete(row.first.logId); else next.add(row.first.logId); return next; });
        return <Fragment key={row.first.logId}>
          <tr>
            <td className="nowrap">{shortTime(row.first.executedAt)}</td>
            <td><strong>{row.first.actionDisplayName}</strong>{merged && <span className="merge-count">× {row.entries.length}</span>}
              {row.first.channel === "legacy_api" && <small>原有接口</small>}</td>
            <td>{merged
              ? <><span>{groupObject(row)}</span><small><button type="button" className="link-button" aria-expanded={expanded} onClick={toggle}>{expanded ? "收起" : "逐条展开"}</button></small></>
              : <><button type="button" className="link-button" onClick={() => openObject(row.first.objectType, row.first.primaryKey)}>{label(row.first)}</button><small>{typeName(row.first.objectType)}</small></>}
              {row.first.message && !merged && <small className="audit-message">{row.first.message}</small>}</td>
            <td>{row.first.actor}</td>
            <td><span className={`log-status ${row.first.status}`}>{STATUS_LABEL[row.first.status]}</span></td>
          </tr>
          {merged && expanded && row.entries.map(entry => <tr key={entry.logId} className="audit-sub">
            <td className="nowrap">{shortTime(entry.executedAt)}</td><td />
            <td><button type="button" className="link-button" onClick={() => openObject(entry.objectType, entry.primaryKey)}>{label(entry)}</button><small>{typeName(entry.objectType)}</small></td>
            <td /><td />
          </tr>)}
        </Fragment>;
      }) : <tr><td colSpan={5} className="empty-cell">{log ? filtered ? "没有符合筛选的记录" : "暂无动作记录" : "加载中…"}</td></tr>}</tbody>
    </table></div>
    {(views > 1 || (log?.meta.totalPages ?? 1) > 1) && <div className="pagination">
      {views > 1 && <>
        <button disabled={view <= 1} onClick={() => setView(v => v - 1)}>上一页</button>
        <span>第 {view} / {views} 页</span>
        <button disabled={view >= views} onClick={() => setView(v => v + 1)}>下一页</button>
      </>}
      {(log?.meta.totalPages ?? 1) > 1 && <>
        <button disabled={page <= 1} onClick={() => setPage(p => p - 1)}>较新的 {LOG_PAGE_SIZE} 条</button>
        <span>记录 {(page - 1) * LOG_PAGE_SIZE + 1}–{Math.min(page * LOG_PAGE_SIZE, log!.meta.totalEntries)}</span>
        <button disabled={!log || page >= log.meta.totalPages} onClick={() => setPage(p => p + 1)}>更早的 {LOG_PAGE_SIZE} 条</button>
      </>}
    </div>}
  </section>;
}
