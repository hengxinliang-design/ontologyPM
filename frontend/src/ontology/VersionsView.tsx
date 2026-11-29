import { useEffect, useMemo, useState } from "react";
import { fetchOntologyDiff, fetchOntologyVersions } from "./api";
import { breakingLines, PRODUCT_RELEASES, readableChanges, UNRELEASED_VERSIONS } from "./browserModel";
import { errorMessage } from "./shared";
import type { OntologySchema, OntologyVersion, VersionChange, VersionDiff } from "./types";

const SHOWN_VERSIONS = 8;
const CHANGE_LABEL: Record<string, string> = { added: "新增", removed: "删除", changed: "修改" };
const KIND_LABEL: Record<string, string> = {
  Ontology: "本体", ValueType: "值类型", Marking: "安全标记", ObjectType: "对象类型", ObjectTypeGroup: "对象类型组",
  LinkType: "关系类型", ActionType: "动作类型", Function: "函数"
};

function day(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : `${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function compact(value: unknown): string {
  if (value === null || value === undefined) return "—";
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text.length > 160 ? `${text.slice(0, 157)}…` : text;
}

function diffKey(from: string, to: string) { return `${from}→${to}`; }

/** 版本: the registered versions (newest first), what each changed against the one before, and the metadata files. */
export function VersionsView({ schema }: { schema: OntologySchema }) {
  const [versions, setVersions] = useState<OntologyVersion[] | null>(null);
  const [selected, setSelected] = useState("");
  const [against, setAgainst] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [diffs, setDiffs] = useState<Record<string, VersionDiff | null>>({});
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetchOntologyVersions()
      .then(list => { setVersions(list); setSelected(list[0]?.version ?? ""); setAgainst(list[1]?.version ?? ""); })
      .catch(err => setError(errorMessage(err, "版本历史加载失败")));
  }, []);

  const shown = versions ? (showAll ? versions : versions.slice(0, SHOWN_VERSIONS)) : [];
  // Each listed version is compared with the one registered before it, for the counts in the list.
  const wanted = useMemo(() => {
    if (!versions) return [];
    const pairs = shown.map(v => [versions[versions.indexOf(v) + 1]?.version, v.version] as const).filter(([from]) => from);
    if (selected && against && selected !== against) pairs.push([against, selected]);
    return pairs as Array<readonly [string, string]>;
  }, [versions, shown, selected, against]);

  useEffect(() => {
    const started = new Set<string>();
    for (const [from, to] of wanted) {
      const key = diffKey(from, to);
      if (key in diffs || started.has(key)) continue;
      started.add(key);
      setDiffs(all => ({ ...all, [key]: null }));
      fetchOntologyDiff(from, to)
        .then(diff => setDiffs(all => ({ ...all, [key]: diff })))
        .catch(err => setError(errorMessage(err, "版本差异加载失败")));
    }
  }, [wanted, diffs]);

  if (error && !versions) return <div className="error-banner">{error}</div>;
  if (!versions) return <section className="panel"><p className="empty">正在加载版本历史…</p></section>;
  const index = versions.findIndex(v => v.version === selected);
  const older = versions.slice(index + 1);
  const diff = against ? diffs[diffKey(against, selected)] : undefined;

  const pick = (version: string) => {
    setSelected(version);
    setAgainst(versions[versions.findIndex(v => v.version === version) + 1]?.version ?? "");
  };

  return <div className="onto-split">
    <aside className="panel onto-nav" aria-label="版本历史">
      <div className="onto-nav-label">{versions.length} 个版本 · 登记后不可修改</div>
      {shown.map((v, i) => {
        const before = versions[versions.indexOf(v) + 1];
        const own = before ? diffs[diffKey(before.version, v.version)] : undefined;
        const release = PRODUCT_RELEASES[v.version];
        const counts = own ? [own.summary.added && `新增 ${own.summary.added}`, own.summary.removed && `删除 ${own.summary.removed}`, own.summary.changed && `修改 ${own.summary.changed}`].filter(Boolean) : [];
        return <button key={v.version} type="button" className={`version-item ${v.version === selected ? "active" : ""}`}
          aria-current={v.version === selected || undefined} onClick={() => pick(v.version)}>
          <b>{v.version}</b>
          <span className="version-pills">
            {v.active && <span className="pill good">当前</span>}
            {own && own.summary.breaking > 0 && <span className="pill bad">破坏性</span>}
            {UNRELEASED_VERSIONS.has(v.version) && <span className="pill muted">未发布</span>}
          </span>
          <small>{[day(v.registeredAt), release && `产品 ${release}`, ...counts, !before && i === shown.length - 1 && "最早登记"].filter(Boolean).join(" · ")}</small>
        </button>;
      })}
      {versions.length > SHOWN_VERSIONS && <button type="button" className="onto-nav-more" onClick={() => setShowAll(value => !value)}>
        {showAll ? "只看最近的版本" : `更早的 ${versions.length - SHOWN_VERSIONS} 个版本`}
      </button>}
    </aside>

    <div className="onto-main">
      <section className="panel version-detail" aria-labelledby="version-title">
        <div className="version-head">
          <div>
            <h2 id="version-title">{selected} 改了什么</h2>
            {older.length ? <p>与 <select aria-label="对比的版本" value={against} onChange={e => setAgainst(e.target.value)}>
              {older.map(v => <option key={v.version} value={v.version}>{v.version}</option>)}
            </select> 比较{PRODUCT_RELEASES[selected] ? ` · 随产品 ${PRODUCT_RELEASES[selected]} 发布` : ""}</p>
              : <p>这是最早登记的版本，没有更早的版本可比较。</p>}
          </div>
          {diff && <div className="version-pills">
            {diff.summary.added > 0 && <span className="pill good">新增 {diff.summary.added}</span>}
            {diff.summary.removed > 0 && <span className="pill bad">删除 {diff.summary.removed}</span>}
            {diff.summary.changed > 0 && <span className="pill info">修改 {diff.summary.changed}</span>}
            {diff.summary.breaking > 0 && <span className="pill bad">破坏性 {diff.summary.breaking}</span>}
          </div>}
        </div>
        {error && <div className="error-banner inset">{error}</div>}
        {older.length > 0 && !diff && !error && <p className="empty">正在比较…</p>}
        {diff && <VersionChanges diff={diff} schema={schema} />}
      </section>
      <MetadataFiles schema={schema} />
    </div>
  </div>;
}

function VersionChanges({ diff, schema }: { diff: VersionDiff; schema: OntologySchema }) {
  if (!diff.changes.length) return <p className="empty">两个版本的结构完全相同。</p>;
  const breaking = breakingLines(diff, schema);
  const groups = readableChanges(diff, schema);
  return <>
    {breaking.length > 0 && <div className="breaking-callout" role="note">
      <b>破坏性变更</b>
      <ul>{breaking.map(line => <li key={line.text}>{line.text}{line.code && <> <code>{line.code}</code></>}</li>)}</ul>
      <p>读取被删除或改名定义的报表、接口和 PM Assistant 问法需要改用新定义。</p>
    </div>}
    <div className="change-groups">{groups.map(group => <div key={group.label} className="change-group">
      <b className={group.tone}>{group.label}</b>
      <div>{group.lines.map(line => <span key={line.text + (line.code ?? "")}>
        {line.text}{line.code && group.tone !== "changed" && <> <code>{line.code}</code></>}{line.breaking && group.tone === "changed" && <span className="pill bad">破坏性</span>}
      </span>)}</div>
    </div>)}</div>
    <details className="collapsible change-raw">
      <summary>逐项字段差异（原值 / 新值）<span className="collapsible-toggle" /></summary>
      <ul className="change-list">{diff.changes.map(change => <ChangeItem key={`${change.kind}:${change.apiName}`} change={change} />)}</ul>
    </details>
  </>;
}

function ChangeItem({ change }: { change: VersionChange }) {
  return <li>
    <div className="change-head">
      <span className={`change-tag ${change.change}`}>{CHANGE_LABEL[change.change]}</span>
      <span className="kind-tag">{KIND_LABEL[change.kind] ?? change.kind}</span>
      <strong>{change.apiName}</strong>
      {change.breaking && <span className="breaking-tag">破坏性</span>}
      {change.source && <code>{change.source}</code>}
    </div>
    {change.details.length > 0 && <table className="change-details"><tbody>{change.details.map(detail => <tr key={detail.path}>
      <td><code>{detail.path}</code>{detail.breaking && <span className="breaking-tag small">破坏性</span>}</td>
      <td>{CHANGE_LABEL[detail.change]}</td>
      <td className="ontology-source">{detail.change === "added" ? "—" : <><small className="diff-label">{Array.isArray(detail.before) ? "移除" : "原值"}</small>{compact(detail.before)}</>}</td>
      <td className="ontology-source">{detail.change === "removed" ? "—" : <><small className="diff-label">{Array.isArray(detail.after) ? "新增" : "新值"}</small>{compact(detail.after)}</>}</td>
    </tr>)}</tbody></table>}
  </li>;
}

function MetadataFiles({ schema }: { schema: OntologySchema }) {
  const files = useMemo(() => {
    const grouped = new Map<string, string[]>();
    for (const type of schema.objectTypes) grouped.set(type.metadataSource, [...(grouped.get(type.metadataSource) ?? []), type.displayName]);
    return [...grouped.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [schema]);
  return <details className="panel collapsible metadata-files">
    <summary className="panel-head">
      <div><h2>元数据文件与值类型</h2><p>定义写在 <code>backend/app/ontology/metadata/*.yaml</code>，规则在 <code>rules.py</code>；{schema.valueTypes.length} 个值类型。启动时编译校验，内容变化必须升级版本号，同一版本号内容不同会拒绝启动。</p></div>
      <span className="collapsible-toggle" />
    </summary>
    <div className="ontology-split">
      <div>
        <h3>对象类型定义文件</h3>
        <ul className="ontology-list">{files.map(([file, types]) => <li key={file}><code>{file}</code><span>{types.join("、")}</span></li>)}</ul>
        <p className="muted">内容指纹 <code>{schema.checksum.slice(0, 16)}</code></p>
      </div>
      <div>
        <h3>值类型（枚举）</h3>
        <ul className="ontology-list">{schema.valueTypes.map(v => <li key={v.apiName}>
          <strong>{v.displayName} <code>{v.apiName}</code></strong>
          <span>{v.values.map(x => `${x.label}（${x.value}）`).join(" · ")}</span>
        </li>)}</ul>
      </div>
    </div>
  </details>;
}
