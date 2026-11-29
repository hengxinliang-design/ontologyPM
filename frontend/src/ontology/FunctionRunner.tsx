import { useState } from "react";
import type { ReactNode } from "react";
import { executeFunction } from "./api";
import { FunctionResultView, RawJson } from "./functionResults";
import { errorMessage } from "./shared";
import type { OntologyFunction, OntologyParameter, OntologyValueType } from "./types";

// Placeholder text: the description plus the declared range or format (D41), unless the description already states it.
export function parameterHint(param: OntologyParameter): string {
  const parts = [param.description];
  const range = param.minimum != null && param.maximum != null ? `${param.minimum}–${param.maximum}`
    : param.minimum != null ? `≥ ${param.minimum}` : param.maximum != null ? `≤ ${param.maximum}` : "";
  if (range && !param.description.includes(range)) parts.push(`范围 ${range}`);
  if (param.format === "month" && !param.description.includes("YYYY-MM")) parts.push("YYYY-MM");
  if (param.format === "year" && !param.description.includes("YYYY")) parts.push("YYYY");
  return parts.filter(Boolean).join("，");
}

/** One parameter of a function as a field: enums and booleans as choices, the rest as text. */
function ParamField({ param, value, onChange, labelled }: { param: OntologyParameter; value: string; onChange: (value: string) => void; labelled: boolean }) {
  const hint = parameterHint(param);
  const control = param.dataType === "enum" && param.enumValues.length
    ? <select value={value} aria-label={param.displayName} onChange={e => onChange(e.target.value)}>
      <option value="">{param.required ? "请选择" : "不限"}</option>
      {param.enumValues.map(v => <option key={v.value} value={v.value}>{v.label}</option>)}
    </select>
    : param.dataType === "boolean"
      ? <select value={value} aria-label={param.displayName} onChange={e => onChange(e.target.value)}>
        <option value="">不限</option><option value="true">是</option><option value="false">否</option>
      </select>
      : <input value={value} maxLength={param.maxLength ?? undefined} aria-label={param.displayName}
        placeholder={labelled ? hint || undefined : `${param.displayName}${hint ? `（${hint}）` : ""}`}
        title={`${param.displayName}${hint ? `（${hint}）` : ""}`} onChange={e => onChange(e.target.value)} />;
  if (!labelled) return control;
  return <label className="fn-field"><span>{param.displayName}{param.required && <em>*</em>}</span>{control}</label>;
}

/**
 * Runs a function on the focused object, or with every parameter typed in when objectType is omitted.
 * variant "page" (函数 tab) lays the fields out labelled and shows the result in its own panel under `children`.
 */
export function FunctionRunner({ fn, objectType, primaryKey, valueTypes, month, variant = "inline", children }: {
  fn: OntologyFunction; objectType?: string; primaryKey?: string; valueTypes: OntologyValueType[]; month?: string;
  variant?: "inline" | "page"; children?: ReactNode;
}) {
  const objectParam = objectType ? fn.parameters.find(p => p.dataType === "object_ref" && p.objectType === objectType) : undefined;
  const extra = fn.parameters.filter(p => p !== objectParam);
  const thisMonth = month ?? new Date().toISOString().slice(0, 7);
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(extra.filter(p => p.required).map(p => [p.apiName, p.apiName.toLowerCase().includes("month") ? thisMonth : ""])));
  const [result, setResult] = useState<unknown>(undefined);
  const [ranAt, setRanAt] = useState<Date | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [folded, setFolded] = useState(false);
  const missing = extra.filter(p => p.required && !values[p.apiName]?.trim());

  async function run() {
    setBusy(true); setError(null); setFolded(false);
    try {
      const params: Record<string, unknown> = objectParam ? { [objectParam.apiName]: primaryKey } : {};
      for (const [key, value] of Object.entries(values)) if (value) params[key] = value;
      setResult(await executeFunction(fn.apiName, params));
      setRanAt(new Date());
    } catch (err) {
      setError(errorMessage(err, "函数执行失败"));
    } finally {
      setBusy(false);
    }
  }
  const set = (name: string) => (value: string) => setValues(v => ({ ...v, [name]: value }));

  if (variant === "page") return <>
    <section className="panel fn-detail" aria-label={fn.displayName}>
      {children}
      <div className="fn-run">
        {extra.map(p => <ParamField key={p.apiName} param={p} value={values[p.apiName] ?? ""} onChange={set(p.apiName)} labelled />)}
        <button className="button primary" disabled={busy || !fn.permitted || missing.length > 0}
          title={!fn.permitted ? "当前用户无权调用" : missing.length ? `请先填写${missing.map(p => p.displayName).join("、")}` : undefined}
          onClick={() => void run()}>{busy ? "计算中…" : result === undefined ? "运行" : "重新运行"}</button>
        <span className="fn-note">{fn.permitted ? "按你的权限计算，不改数据" : "当前用户无权调用"}</span>
      </div>
      {error && <p className="action-message error">{error}</p>}
    </section>
    {result !== undefined && <section className="panel fn-result" aria-label="结果">
      <div className="fn-result-head"><h2>结果</h2>{ranAt && <span>运行于 {ranAt.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}</span>}</div>
      <FunctionResultView outputType={fn.outputType} result={result} valueTypes={valueTypes} />
      <RawJson value={result} />
    </section>}
  </>;

  return <div className="function-runner">
    <div className="function-head">
      <div><strong>{fn.displayName}</strong><code>{fn.apiName} → {fn.outputType}</code></div>
      <div className="function-controls">
        {extra.map(p => <ParamField key={p.apiName} param={p} value={values[p.apiName] ?? ""} onChange={set(p.apiName)} labelled={false} />)}
        {result !== undefined && <button className="button ghost" aria-expanded={!folded} onClick={() => setFolded(value => !value)}>{folded ? "展开结果" : "收起结果"}</button>}
        <button className="button secondary" disabled={busy || !fn.permitted} title={fn.permitted ? fn.description : "当前用户无权调用"} onClick={() => void run()}>{busy ? "计算中…" : result === undefined ? "运行" : "重新运行"}</button>
      </div>
    </div>
    {error && <p className="action-message error">{error}</p>}
    {result !== undefined && !folded && <div className="function-output">
      <FunctionResultView outputType={fn.outputType} result={result} valueTypes={valueTypes} />
      <RawJson value={result} />
    </div>}
  </div>;
}
