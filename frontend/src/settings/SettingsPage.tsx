import { useCallback, useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";
import { createUser, fetchUsers, ontologyAction, updateUser, updateWorktimeBaseline } from "../api";
import { fetchObjects } from "../ontology/api";
import { ROLE_OPTIONS, defaultMenus, menuAllowed, roleOption } from "../roles";
import type { ManagedUser, MenuPermission, UserRole, WorktimeBaseline } from "../types";
import {
  budgetBands, changedKeys, MENU_OPTIONS, opportunityBudgetBands, menuDifference, orderProblems, ownerCounts, ownerStatus, PAUSED_FIELDS, plain,
  POLICY_GROUPS, roleMatrix, sortOwners, utilizationBands
} from "./settingsModel";
import type { Band, FinanceOwnerRow, PolicyGroup, PolicyKey, PolicyValues, Tick } from "./settingsModel";
import "./settings.css";

type Tab = "policy" | "owners" | "accounts";

/** 系统设置 (admins only): 运营口径, 财务责任人对照 and 账户与权限 as three tabs. */
export function SettingsPage({ baseline, onBaselineSaved }: { baseline: WorktimeBaseline | null; onBaselineSaved: (baseline: WorktimeBaseline) => void }) {
  const [tab, setTab] = useState<Tab>("policy");
  const [owners, setOwners] = useState<FinanceOwnerRow[] | null>(null);
  const loadOwners = useCallback(() => fetchObjects("FinanceOwner", { page: 1, pageSize: 200 })
    .then(page => setOwners(page.data.map(item => item.properties as unknown as FinanceOwnerRow)))
    .catch(() => setOwners([])), []);
  useEffect(() => { void loadOwners(); }, [loadOwners]);
  const pending = owners ? owners.filter(row => ownerStatus(row) !== "confirmed").length : 0;

  return <div className="st-page">
    <p className="st-lead">仅管理员可见。口径修改后立即作用于相关页面，每次保存记入审计日志。</p>
    <div className="st-tabs" role="tablist" aria-label="系统设置">
      <button type="button" role="tab" aria-selected={tab === "policy"} className={tab === "policy" ? "active" : ""} onClick={() => setTab("policy")}>运营口径</button>
      <button type="button" role="tab" aria-selected={tab === "owners"} className={tab === "owners" ? "active" : ""} onClick={() => setTab("owners")}>
        财务责任人对照{owners && owners.length > 0 && <b className={pending ? "" : "done"}>{pending ? `${pending} 待确认` : "已全部确认"}</b>}</button>
      <button type="button" role="tab" aria-selected={tab === "accounts"} className={tab === "accounts" ? "active" : ""} onClick={() => setTab("accounts")}>账户与权限</button>
    </div>
    {tab === "policy" && <PolicyTab baseline={baseline} onSaved={onBaselineSaved} />}
    {tab === "owners" && <FinanceOwnerTab rows={owners} reload={loadOwners} />}
    {tab === "accounts" && <AccountsTab />}
  </div>;
}

// ------------------------------------------------------------------ 运营口径

function PolicyTab({ baseline, onSaved }: { baseline: WorktimeBaseline | null; onSaved: (baseline: WorktimeBaseline) => void }) {
  const [draft, setDraft] = useState<PolicyValues>({});
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);
  const saved = useMemo<PolicyValues>(() => {
    if (!baseline) return {};
    const values: PolicyValues = {};
    for (const key of Object.keys(baseline) as Array<keyof WorktimeBaseline>) {
      if (key !== "config_id" && key !== "notes" && key !== "updated_at") values[key as PolicyKey] = plain(baseline[key] as string | undefined);
    }
    return values;
  }, [baseline]);
  const values = { ...saved, ...draft };
  const changed = changedKeys(saved, draft);
  const problems = orderProblems(values);
  const labelOf = (key: PolicyKey) => POLICY_GROUPS.flatMap(g => g.fields).find(f => f.key === key)?.label ?? key;

  if (!baseline) return <section className="panel st-panel"><p className="st-muted">正在加载运营口径…</p></section>;

  async function save() {
    setSaving(true); setMessage(null);
    try {
      const payload = Object.fromEntries(changed.map(key => [key, values[key]])) as Partial<WorktimeBaseline>;
      const updated = await updateWorktimeBaseline(payload);
      onSaved(updated); setDraft({});
      setMessage({ tone: "ok", text: `已保存 ${changed.length} 处修改，已用于后续统计。` });
    } catch (err) {
      setMessage({ tone: "bad", text: err instanceof Error ? err.message : "保存失败" });
    } finally { setSaving(false); }
  }

  const field = (group: PolicyGroup) => <div className="st-fields">{group.fields.map(f => {
    const isChanged = changed.includes(f.key);
    const bad = problems.fields.has(f.key);
    return <div key={f.key} className="st-field">
      <label htmlFor={`st-${f.key}`}>{f.label}</label>
      <div className={`st-input ${bad ? "bad" : isChanged ? "changed" : ""}`}>
        <input id={`st-${f.key}`} type="number" step={f.step ?? "1"} value={values[f.key] ?? ""} disabled={saving}
          aria-invalid={bad || undefined} onChange={event => setDraft(current => ({ ...current, [f.key]: event.target.value }))} />
        {f.unit && <span>{f.unit}</span>}
      </div>
      <small className={isChanged ? "was" : ""}>{isChanged ? `原为 ${saved[f.key]}${f.unit === "%" ? "%" : f.unit ? ` ${f.unit}` : ""} · ` : ""}{f.help}</small>
    </div>;
  })}</div>;

  const head = (group: PolicyGroup) => <div className="st-group-head">
    <div><h2 id={`st-g-${group.id}`}>{group.title}</h2><p>{group.intro}</p></div>
    <div className="st-used">{group.usedIn.map(page => <span key={page}>{page}</span>)}</div>
  </div>;

  return <div className="st-policy">
    <div className="st-policy-meta">
      <p>全部计算引用的口径参数，按用到它的页面分组。阈值存为数据：改这里就是改口径，不用发版本。</p>
      <small>上次保存 {new Date(baseline.updated_at).toLocaleString("zh-CN", { hour12: false })}{baseline.notes ? ` · 备注「${baseline.notes}」` : ""}</small>
    </div>
    {message && <div className={`st-message ${message.tone}`} role="status">{message.text}</div>}

    {POLICY_GROUPS.filter(g => !g.folded).map(group => <section key={group.id} className="panel st-panel" aria-labelledby={`st-g-${group.id}`}>
      {head(group)}
      {field(group)}
      {group.id === "utilization" && <ThresholdBar title="按当月利用率给出的调剂建议" rule="须 调剂优先 < 适度支持 < 高负荷起点 < 超负荷起点"
        bad={problems.fields.has("attention_utilization_percent")} {...utilizationBands(values)} />}
      {group.id === "budget" && <ThresholdBar title="合同项目：按预算使用率判定" rule="须 关注线 < 高风险线 < 100%"
        bad={problems.fields.has("budget_attention_percent")} {...budgetBands(values)} />}
      {group.id === "budget" && <ThresholdBar title="商机：按实耗占商机预算判定" rule="须 商机关注线 < 商机高风险线 < 100%；达到 100% 即已超预算"
        bad={problems.fields.has("opportunity_budget_attention_percent")} {...opportunityBudgetBands(values)} />}
    </section>)}

    <BaselineScopePanel />

    {POLICY_GROUPS.filter(g => g.folded).map(group => <details key={group.id} className="panel st-fold">
      <summary><span><b>{group.title}</b><span>{group.intro} · {group.fields.map(f => `${f.label} ${values[f.key]}${f.unit === "%" ? "%" : ""}`).join(" · ")}</span></span><em>展开修改</em></summary>
      <div className="st-fold-body">{field(group)}</div>
    </details>)}

    <details className="panel st-fold">
      <summary><span><b>暂不生效的口径</b><span>随人天经营口径暂停（v1.4），数值保留 · 年度参考工时也在这里</span></span><em>展开查看</em></summary>
      <div className="st-fold-body">
        <dl className="st-paused">{PAUSED_FIELDS.map(f => <div key={f.key}><dt>{f.label}</dt><dd>{values[f.key] ?? "—"}{f.unit}</dd></div>)}</dl>
        <p className="st-muted">当期产能按中国工作日历动态计算，年度参考数只供管理对照。</p>
      </div>
    </details>

    <div className="st-savebar" role="region" aria-label="保存修改">
      <b className={problems.message ? "bad" : changed.length ? "dirty" : ""}>
        {problems.message ? "有参数不对，不能保存" : changed.length ? `${changed.length} 处修改未保存` : "没有未保存的修改"}</b>
      <span>{problems.message ?? (changed.length ? changed.map(key => `${labelOf(key)} ${saved[key]} → ${values[key]}`).join("；") : "改动的输入框会标蓝，并在下方写出原值。")}</span>
      <button type="button" className="button secondary" disabled={!changed.length || saving} onClick={() => { setDraft({}); setMessage(null); }}>撤销修改</button>
      <button type="button" className="button primary" disabled={!changed.length || saving || Boolean(problems.message)} onClick={() => void save()}>
        {saving ? "保存中…" : `保存 ${changed.length} 处修改`}</button>
    </div>
  </div>;
}

/** D108: CRM 分类 that bring no work — projects whose categories are all in this list need no baseline. */
function BaselineScopePanel() {
  const [saved, setSaved] = useState<string[] | null>(null);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);
  const load = useCallback(() => fetchObjects("OperatingPolicy", { page: 1, pageSize: 1 }).then(page => {
    const values = (page.data[0]?.properties.noWorkloadCategories as string[] | undefined) ?? [];
    setSaved(values); setDraft(values.join("、"));
  }).catch(() => setSaved([])), []);
  useEffect(() => { void load(); }, [load]);
  const items = draft.split(/[、，,\n]+/).map(v => v.trim()).filter(Boolean);
  const changed = saved !== null && items.join("、") !== saved.join("、");
  async function save() {
    setBusy(true); setMessage(null);
    try {
      await ontologyAction("updateOperatingPolicy", { noWorkloadCategories: items });
      await load();
      setMessage({ tone: "ok", text: "已保存。项目管理与首页「项目建档」按新的分类重新判断哪些项目需要基线。" });
    } catch (err) {
      setMessage({ tone: "bad", text: err instanceof Error ? err.message : "保存失败" });
    } finally { setBusy(false); }
  }
  return <section className="panel st-panel" aria-labelledby="st-g-scope">
    <div className="st-group-head">
      <div><h2 id="st-g-scope">基线范围</h2><p>合同项目和商机都要录入基线（合同类型、预算人天、计划起止、项目经理），软件佣金和下面这些不产生工作量的 CRM 分类除外。分类里混有实施、服务等的项目仍要录入。</p></div>
      <div className="st-used"><span>项目管理</span><span>首页</span></div>
    </div>
    {saved === null ? <p className="st-muted">正在加载…</p> : <div className="st-field">
      <label htmlFor="st-no-workload">不产生工作量的 CRM 分类</label>
      <div className={`st-input ${changed ? "changed" : ""}`}>
        <input id="st-no-workload" value={draft} disabled={busy} onChange={event => setDraft(event.target.value)} />
      </div>
      <small className={changed ? "was" : ""}>{changed ? `原为 ${saved.join("、") || "（空）"} · ` : ""}多项用「、」分隔；项目的 CRM 分类全部在其中才不需要基线</small>
    </div>}
    {message && <div className={`st-message ${message.tone}`} role="status">{message.text}</div>}
    {changed && <div className="st-actions">
      <button type="button" className="button secondary" disabled={busy} onClick={() => { setDraft((saved ?? []).join("、")); setMessage(null); }}>撤销修改</button>
      <button type="button" className="button primary" disabled={busy} onClick={() => void save()}>{busy ? "保存中…" : "保存"}</button>
    </div>}
  </section>;
}

function ThresholdBar({ title, rule, bad, bands, ticks }: { title: string; rule: string; bad: boolean; bands: Band[]; ticks: Tick[] }) {
  return <div className="st-bar">
    <div className="st-bar-head"><span>{title}</span><span className={bad ? "bad" : ""}>{bad ? `顺序不对：${rule}` : rule}</span></div>
    <div className="st-bar-track" role="img" aria-label={`${title}：${bands.map(b => b.label).join("、")}，分界 ${ticks.map(t => t.text).join("、")}`}>
      {bands.map(band => <div key={band.label} className={band.tone} style={{ width: `${band.width}%` }}>{band.width > 6 ? band.label : ""}</div>)}
    </div>
    <div className="st-bar-ticks">{ticks.map(tick => <span key={tick.text + tick.at} style={{ left: `${tick.at}%` }}>{tick.text}</span>)}</div>
  </div>;
}

// ------------------------------------------------------------------ 财务责任人对照 (D80)

type OwnerFilter = "todo" | "done" | "all";

function FinanceOwnerTab({ rows, reload }: { rows: FinanceOwnerRow[] | null; reload: () => Promise<void> }) {
  const [filter, setFilter] = useState<OwnerFilter>("todo");
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);
  if (!rows) return <section className="panel st-panel"><p className="st-muted">正在加载财务责任人…</p></section>;
  if (!rows.length) return <section className="panel st-panel"><p className="st-muted">还没有财务应收数据。在「项目/商机数据维护」导入财务应收周报后，这里列出要对照的责任人。</p></section>;

  const counts = ownerCounts(rows);
  const sorted = sortOwners(rows).filter(row => filter === "all" || (filter === "todo" ? ownerStatus(row) !== "confirmed" : ownerStatus(row) === "confirmed"));

  async function confirm(pairs: Array<[string, string]>) {
    setBusy(true); setMessage(null);
    let done = 0;
    try {
      for (const [owner, crmOwner] of pairs) { await ontologyAction("setFinanceOwnerMapping", { owner, crmOwner }); done += 1; }
      setTyped(current => { const next = { ...current }; pairs.forEach(([owner]) => delete next[owner]); return next; });
      setMessage({ tone: "ok", text: pairs.length > 1 ? `已确认 ${done} 位` : pairs[0][1] ? `已确认：${pairs[0][0]} → ${pairs[0][1]}` : `已清除：${pairs[0][0]}` });
    } catch (err) {
      setMessage({ tone: "bad", text: `${done ? `已确认 ${done} 位，` : ""}${err instanceof Error ? err.message : "保存失败"}` });
    } finally { setBusy(false); await reload(); }
  }
  const suggestions = rows.filter(row => ownerStatus(row) === "suggested").map(row => [row.ownerName, row.suggestedCrmOwner!] as [string, string]);

  return <section className="panel st-panel" aria-labelledby="st-owner-title">
    <div className="st-group-head">
      <div><h2 id="st-owner-title">财务应收的责任人是谁的 CRM 账号</h2>
        <p>财务应收表写中文名，CRM 所有者是拼音。确认后，逾期应收才能按销售汇总。建议取同一批项目上最常见的 CRM 所有者，确认前不生效。</p></div>
      <button type="button" className="button primary" disabled={busy || !suggestions.length} onClick={() => void confirm(suggestions)}>
        {busy ? "确认中…" : `按建议确认 ${suggestions.length} 位`}</button>
    </div>
    <div className="st-owner-summary">
      <span><b>{counts.confirmed}</b> / {counts.total} 位已确认</span>
      <span className="sug"><b>{counts.suggested}</b> 位有建议待确认</span>
      <span className="miss"><b>{counts.missing}</b> 位没有建议，需要手填</span>
      <span className="st-muted">涉及 {counts.invoices.toLocaleString("zh-CN")} 张发票</span>
    </div>
    {message && <div className={`st-message ${message.tone}`} role="status">{message.text}</div>}
    <div className="st-owner-tools">
      <div className="st-seg" role="group" aria-label="筛选">
        {([["todo", `待确认 ${counts.total - counts.confirmed}`], ["done", `已确认 ${counts.confirmed}`], ["all", `全部 ${counts.total}`]] as Array<[OwnerFilter, string]>).map(([value, label]) =>
          <button key={value} type="button" className={filter === value ? "active" : ""} aria-pressed={filter === value} onClick={() => setFilter(value)}>{label}</button>)}
      </div>
      <span className="st-muted">没有建议的排在前面，其余按发票数从多到少</span>
    </div>
    <div className="table-wrap"><table className="st-table">
      <thead><tr><th>财务责任人</th><th className="num">发票</th><th>状态</th><th>CRM 所有者</th><th><span className="visually-hidden">操作</span></th></tr></thead>
      <tbody>{sorted.map(row => {
        const status = ownerStatus(row);
        const value = typed[row.ownerName] ?? row.crmOwner ?? "";
        // A confirmed mapping whose box was emptied is cleared (the action deletes it); otherwise save what is typed or the suggestion.
        const clearing = status === "confirmed" && typed[row.ownerName] !== undefined && !value.trim();
        const next = clearing ? "" : value.trim() || (status === "suggested" ? row.suggestedCrmOwner ?? "" : "");
        const canSave = clearing || (Boolean(next) && next !== row.crmOwner);
        return <tr key={row.ownerName}>
          <td><b>{row.ownerName}</b>{row.ownerName.includes("/") && <small>财务表上写了两个人</small>}</td>
          <td className="num">{row.lineCount}</td>
          <td><span className={`st-pill ${status}`}>{status === "confirmed" ? "已确认" : status === "suggested" ? "有建议" : "没有建议"}</span></td>
          <td><input className="st-crm" aria-label={`${row.ownerName} 的 CRM 所有者`} value={value} disabled={busy}
            placeholder={row.suggestedCrmOwner ? `建议：${row.suggestedCrmOwner}` : "填写 CRM 拼音名，如 Cheng Longyu"}
            onChange={event => setTyped(current => ({ ...current, [row.ownerName]: event.target.value }))} /></td>
          <td className="num">{canSave && <button type="button" className="button secondary" disabled={busy} onClick={() => void confirm([[row.ownerName, next]])}>
            {clearing ? "清除" : status === "confirmed" ? "更新" : value.trim() ? "确认" : "用建议"}</button>}</td>
        </tr>;
      })}</tbody>
    </table></div>
    {!sorted.length && <p className="st-muted">{filter === "todo" ? "全部已确认。" : "还没有已确认的责任人。"}</p>}
  </section>;
}

// ------------------------------------------------------------------ 账户与权限 (D9)

const ROLE_TONE: Record<UserRole, string> = { admin: "admin", pmo: "pmo", department_head: "head", project_manager: "pm", analyst: "analyst" };

function AccountsTab() {
  const [users, setUsers] = useState<ManagedUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<ManagedUser | null>(null);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<UserRole>("project_manager");
  const [personName, setPersonName] = useState("");
  const [isActive, setIsActive] = useState(true);
  const [permissions, setPermissions] = useState<MenuPermission[]>(defaultMenus("project_manager"));
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    try { setUsers(await fetchUsers()); }
    catch (err) { setMessage({ tone: "bad", text: err instanceof Error ? err.message : "账户列表加载失败" }); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);

  function beginCreate() {
    setSelected(null); setUsername(""); setPassword(""); setRole("project_manager"); setPersonName(""); setIsActive(true); setPermissions(defaultMenus("project_manager"));
  }
  function beginEdit(user: ManagedUser) {
    setSelected(user); setUsername(user.username); setPassword(""); setRole(user.role ?? (user.is_admin ? "admin" : "pmo"));
    setPersonName(user.person_name ?? ""); setIsActive(user.is_active); setPermissions(user.permissions); setMessage(null);
  }
  // A role brings its default menus; menus can still be adjusted afterwards (D9).
  function chooseRole(next: UserRole) { setRole(next); setPermissions(defaultMenus(next)); }
  function toggle(menu: MenuPermission) { setPermissions(current => current.includes(menu) ? current.filter(m => m !== menu) : [...current, menu]); }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSaving(true); setMessage(null);
    const menus = permissions.filter(m => menuAllowed(role, m));
    try {
      if (selected) {
        await updateUser(selected.username, { password: password || undefined, role, person_name: personName.trim() || null, is_active: isActive, permissions: menus });
        setMessage({ tone: "ok", text: `已保存 ${selected.username}` });
      } else {
        await createUser({ username, password, role, person_name: personName.trim() || null, permissions: menus });
        setMessage({ tone: "ok", text: `已添加 ${username}，可以用它登录` });
      }
      await refresh(); beginCreate();
    } catch (err) { setMessage({ tone: "bad", text: err instanceof Error ? err.message : "保存失败" }); }
    finally { setSaving(false); }
  }

  const needle = query.trim().toLowerCase();
  const shown = users.filter(user => !needle || `${user.username} ${user.person_name ?? ""}`.toLowerCase().includes(needle));
  const option = roleOption(role);
  const menus = MENU_OPTIONS.filter(m => m.value !== "settings" && menuAllowed(role, m.value));
  const hidden = MENU_OPTIONS.filter(m => m.value !== "settings").length - menus.length;
  const difference = menuDifference(role, permissions.filter(m => menuAllowed(role, m)));
  const protectedAdmin = selected?.username === "admin";
  const roleName = (user: ManagedUser) => user.role_label ?? roleOption(user.role)?.label ?? (user.is_admin ? "管理员" : "未设角色");

  return <div className="st-accounts">
    <div className="st-accounts-main">
      <aside className="panel st-account-list" aria-label="账户">
        <div className="st-account-head"><b>账户 <span>{loading ? "…" : users.length}</span></b><button type="button" className="button secondary" onClick={() => { beginCreate(); setMessage(null); }}>添加账户</button></div>
        <input type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="搜索账号或姓名" aria-label="搜索账号或姓名" />
        <div className="st-account-rows">{shown.map(user => {
          const tone = ROLE_TONE[(user.role ?? (user.is_admin ? "admin" : "pmo")) as UserRole] ?? "pmo";
          const on = selected?.username === user.username;
          return <button key={user.username} type="button" className={`st-account ${on ? "active" : ""}`} aria-pressed={on} onClick={() => beginEdit(user)}>
            <span className={`st-avatar ${tone}`} aria-hidden="true">{roleName(user).slice(0, 1)}</span>
            <span className="st-account-text"><b>{user.username}</b>
              <small>{roleName(user)}{user.person_name ? ` · ${user.person_name}` : ""} · {user.is_admin ? "全部菜单" : user.data_scope === "own" ? "仅本人项目" : `${user.permissions.length} 个菜单`}</small></span>
            {!user.is_active && <span className="st-off">已停用</span>}
          </button>;
        })}</div>
        {!loading && !users.length && <p className="st-muted">还没有在这里创建的账户。添加后可以用账号和密码登录。</p>}
        {!loading && users.length > 0 && !shown.length && <p className="st-muted">没有匹配的账户。</p>}
      </aside>

      <form className="panel st-account-form" onSubmit={submit} aria-labelledby="st-form-title">
        <div className="st-form-head"><h2 id="st-form-title">{selected ? `编辑 ${selected.username}` : "添加账户"}</h2><span>{selected ? "留空密码表示不修改" : "保存后即可用此账号登录"}</span></div>
        {message && <div className={`st-message ${message.tone}`} role="status">{message.text}</div>}
        <div className="st-form-grid">
          <label>登录账号<input value={username} onChange={event => setUsername(event.target.value)} disabled={Boolean(selected) || saving} required /><small>{selected ? "账号创建后不能改" : "用于登录，创建后不能改"}</small></label>
          <label>{selected ? "新密码（可选）" : "登录密码"}<input type="password" value={password} onChange={event => setPassword(event.target.value)} disabled={saving}
            minLength={selected ? undefined : 8} required={!selected} placeholder={selected ? "不修改请留空" : ""} /><small>至少 8 位；只保存安全摘要</small></label>
        </div>

        <fieldset className="st-roles" disabled={saving || protectedAdmin}>
          <legend>角色<span>决定看哪些项目和默认菜单</span></legend>
          <div className="st-role-grid">{ROLE_OPTIONS.map(r => <button key={r.value} type="button" className={`st-role ${role === r.value ? "active" : ""}`} aria-pressed={role === r.value} onClick={() => chooseRole(r.value)}>
            <b>{r.label}</b><small>{r.value === "admin" ? "全部项目 · 全部菜单" : r.scope === "own" ? "仅本人的项目" : r.value === "pmo" ? "全部项目，查看并维护" : r.value === "analyst" ? "全部项目只读 · 本体查询" : "全部项目，只读"}</small>
          </button>)}</div>
          <p>{option?.hint}{protectedAdmin ? "。内置管理员的角色不能改。" : ""}</p>
        </fieldset>

        {role === "project_manager" && <label className="st-wide">姓名（必填）<input value={personName} onChange={event => setPersonName(event.target.value)} disabled={saving} required placeholder="与项目的「项目经理」字段一致" />
          <small>与项目的「项目经理」字段完全一致才能看到项目；不一致时登录后看不到任何项目。</small></label>}
        {role !== "project_manager" && <label className="st-wide">姓名（可选）<input value={personName} onChange={event => setPersonName(event.target.value)} disabled={saving} /></label>}

        <fieldset className="st-menus" disabled={saving}>
          <legend>可访问菜单<span>{role === "admin" ? "" : difference.text}</span></legend>
          {role === "admin" ? <p className="st-note">管理员可以访问全部菜单和系统设置，也是唯一能在本体浏览器执行动作的角色。</p> : <>
            <div className="st-menu-grid">{menus.map(menu => {
              const checked = permissions.includes(menu.value), byDefault = option?.menus.includes(menu.value) ?? false;
              return <label key={menu.value} className="st-menu"><input type="checkbox" checked={checked} onChange={() => toggle(menu.value)} />{menu.label}
                <small className={checked !== byDefault ? "diff" : ""}>{checked && !byDefault ? "比默认多" : !checked && byDefault ? "比默认少" : byDefault ? "角色默认" : ""}</small></label>;
            })}</div>
            {hidden > 0 && <p className="st-muted">项目经理只能用项目管理的两个菜单，其余 {hidden} 个不显示。</p>}
          </>}
        </fieldset>

        <div className="st-form-actions">
          {selected && <label className="st-check"><input type="checkbox" checked={isActive} onChange={event => setIsActive(event.target.checked)} disabled={saving || protectedAdmin} />启用此账户</label>}
          <span />
          {selected && <button type="button" className="button secondary" onClick={() => { beginCreate(); setMessage(null); }}>取消</button>}
          <button type="submit" className="button primary" disabled={saving}>{saving ? "保存中…" : selected ? "保存账户" : "添加账户"}</button>
        </div>
      </form>
    </div>

    <details className="panel st-fold" open>
      <summary><span><b>角色默认菜单</b><span>选角色时带出默认菜单，之后可逐个账户增减</span></span><em>收起 / 展开</em></summary>
      <div className="st-fold-body">
        <div className="table-wrap"><table className="st-table st-matrix">
          <thead><tr><th>菜单</th>{ROLE_OPTIONS.map(r => <th key={r.value}>{r.label}</th>)}</tr></thead>
          <tbody>
            {roleMatrix().map(row => <tr key={row.menu.value}><td>{row.menu.label}<small>{row.menu.group}</small></td>
              {row.cells.map((cell, i) => <td key={ROLE_OPTIONS[i].value}>{cell === "default" ? <i className="st-dot" role="img" aria-label="默认" /> : cell === "optional" ? <i className="st-ring" role="img" aria-label="可以加上" /> : <span aria-label="不可用">—</span>}</td>)}</tr>)}
            <tr><td>能看到的项目</td>{ROLE_OPTIONS.map(r => <td key={r.value}>{r.value === "admin" || r.value === "pmo" ? "全部" : r.scope === "own" ? "仅本人" : "全部（只读）"}</td>)}</tr>
          </tbody>
        </table></div>
        <p className="st-legend"><span><i className="st-dot" /> 默认带出</span><span><i className="st-ring" /> 可以加上</span><span>— 该角色不可用</span></p>
      </div>
    </details>
  </div>;
}
