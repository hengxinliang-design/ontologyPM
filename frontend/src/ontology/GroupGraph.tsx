import { useMemo, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from "react";
import type { OntologyLinkType, OntologyObjectType, OntologySchema } from "./types";

// Ontology map (D67, user 2026-11-16; reworked in v1.55 after the user asked to keep the full-width graph and improve it):
// every object type group has a fixed area, so the map looks the same every time; a type shows its object count;
// clicking a type focuses it (its neighbours stay lit, the links are labelled with name and cardinality); a group chip
// highlights the group in place; 「找路径」 lights the shortest route between two types and opens it as an object set query.
// Presentation only: groups, links and types all come from the ontology schema.

/** The stage in canvas units; boxes and labels are HTML placed in percent of it, links an SVG stretched over it. */
export const CANVAS = { w: 1200, h: 660 };
export const GROUP_COLORS = ["#2f6fde", "#16967a", "#8a5cd6", "#c98314", "#cf4a7c", "#5b7290"];
/** Darker shades of the group colours for text on the group's tinted area (4.5:1 on it). */
const GROUP_INKS = ["#2459b8", "#0d6e59", "#6a42b3", "#865307", "#a53260", "#46596f"];
const CARDINALITY: Record<string, string> = { one_to_one: "一对一", one_to_many: "一对多", many_to_one: "多对一", many_to_many: "多对多" };
const OTHER_GROUP = "__other";

export interface Zone { apiName: string; label: string; color: string; ink: string; rgb: string; x: number; y: number; w: number; h: number; members: string[] }
export interface Placement { zones: Zone[]; at: Map<string, { x: number; y: number }>; groupOf: Map<string, string>; fixed: boolean }
export interface GraphEdge { key: string; a: string; b: string; links: OntologyLinkType[] }
export interface PathStep { type: string; link: OntologyLinkType | null; forward: boolean }

// Positions for the registered ontology (10.0.0), checked so that no link runs under a box it does not join.
// Used only while every group and type is still here; otherwise placeTypes lays the groups out on a grid.
const FIXED_ZONES: Record<string, [number, number, number, number]> = {
  projectContract: [400, 118, 420, 334], deliveryPayment: [16, 476, 1168, 168], workResource: [844, 118, 340, 334],
  operatingBasis: [16, 16, 360, 200], aiWriteback: [16, 240, 360, 212]
};
const FIXED_AT: Record<string, [number, number]> = {
  Project: [610, 335], Customer: [610, 175], Contract: [470, 235], Opportunity: [750, 235], CostObject: [760, 370],
  Employee: [960, 235], TimeEntry: [1080, 335], LoadForecastModel: [1000, 420],
  AnnualOperatingPlan: [260, 100], OperatingCost: [95, 100], OperatingPolicy: [110, 180],
  AiRiskFlag: [110, 300], AiStrategyNote: [110, 420], AiProposal: [240, 355],
  Intervention: [130, 580], CrmReceiptChange: [360, 600], PaymentTerm: [520, 600], Milestone: [770, 600], PaymentNode: [640, 530],
  FinanceReceivable: [930, 600], FinanceOwner: [1090, 600]
};

function rgb(hex: string): string {
  const n = parseInt(hex.slice(1), 16);
  return `${(n >> 16) & 255},${(n >> 8) & 255},${n & 255}`;
}

/** Each type in its first group's area: the hand-checked layout while the ontology matches it, else a grid of areas. */
export function placeTypes(schema: OntologySchema): Placement {
  const groupOf = new Map<string, string>();
  schema.objectTypeGroups.forEach(g => g.members.forEach(m => { if (!groupOf.has(m)) groupOf.set(m, g.apiName); }));
  const known = new Set(schema.objectTypes.map(t => t.apiName));
  const ungrouped = schema.objectTypes.filter(t => !groupOf.has(t.apiName)).map(t => t.apiName);
  ungrouped.forEach(t => groupOf.set(t, OTHER_GROUP));
  const groups = [
    ...schema.objectTypeGroups.map((g, i) => ({ apiName: g.apiName, label: g.displayName, color: GROUP_COLORS[i % GROUP_COLORS.length], ink: GROUP_INKS[i % GROUP_INKS.length] })),
    ...(ungrouped.length ? [{ apiName: OTHER_GROUP, label: "未分组", color: GROUP_COLORS[5], ink: GROUP_INKS[5] }] : [])
  ];
  const membersOf = (group: string) => schema.objectTypes.filter(t => groupOf.get(t.apiName) === group).map(t => t.apiName);

  const fixed = !ungrouped.length && schema.objectTypeGroups.every(g => FIXED_ZONES[g.apiName])
    && schema.objectTypes.every(t => {
      const p = FIXED_AT[t.apiName], z = FIXED_ZONES[groupOf.get(t.apiName)!];
      return p && z && p[0] > z[0] && p[0] < z[0] + z[2] && p[1] > z[1] && p[1] < z[1] + z[3];
    });
  const at = new Map<string, { x: number; y: number }>();
  let zones: Zone[];
  if (fixed) {
    zones = groups.map(g => {
      const [x, y, w, h] = FIXED_ZONES[g.apiName];
      return { ...g, rgb: rgb(g.color), x, y, w, h, members: membersOf(g.apiName) };
    });
    schema.objectTypes.forEach(t => at.set(t.apiName, { x: FIXED_AT[t.apiName][0], y: FIXED_AT[t.apiName][1] }));
  } else {
    const cols = Math.max(1, Math.ceil(Math.sqrt(groups.length)));
    const rows = Math.max(1, Math.ceil(groups.length / cols));
    const gap = 16, zw = (CANVAS.w - gap * (cols + 1)) / cols, zh = (CANVAS.h - gap * (rows + 1)) / rows;
    zones = groups.map((g, i) => {
      const x = gap + (i % cols) * (zw + gap), y = gap + Math.floor(i / cols) * (zh + gap);
      const members = membersOf(g.apiName);
      const perRow = Math.max(1, Math.floor((zw - 20) / 180)), lines = Math.max(1, Math.ceil(members.length / perRow));
      members.forEach((m, j) => {
        const inRow = Math.min(perRow, members.length - Math.floor(j / perRow) * perRow);
        at.set(m, { x: x + (zw / (inRow + 1)) * ((j % perRow) + 1), y: y + 40 + ((zh - 50) / (lines + 1)) * (Math.floor(j / perRow) + 1) });
      });
      return { ...g, rgb: rgb(g.color), x, y, w: zw, h: zh, members };
    });
  }
  schema.objectTypes.forEach(t => { if (!known.has(t.apiName)) at.delete(t.apiName); });
  return { zones, at, groupOf, fixed };
}

/** One edge per linked pair of types, carrying every link type between them. */
export function graphEdges(links: OntologyLinkType[], shown: ReadonlySet<string>): GraphEdge[] {
  const edges = new Map<string, GraphEdge>();
  for (const link of links) {
    const a = link.sourceObjectType, b = link.targetObjectType;
    if (a === b || !shown.has(a) || !shown.has(b)) continue;
    const key = [a, b].sort().join("|");
    const edge = edges.get(key) ?? { key, a, b, links: [] };
    edge.links.push(link);
    edges.set(key, edge);
  }
  return [...edges.values()];
}

/** The shortest route between two types over links in either direction (first found among equals, in link order). */
export function findPath(schema: OntologySchema, from: string, to: string): PathStep[] | null {
  if (from === to) return [{ type: from, link: null, forward: true }];
  const previous = new Map<string, PathStep & { from: string }>();
  const seen = new Set([from]);
  const queue = [from];
  while (queue.length) {
    const current = queue.shift()!;
    for (const link of schema.linkTypes) {
      const forward = link.sourceObjectType === current;
      if (!forward && link.targetObjectType !== current) continue;
      const next = forward ? link.targetObjectType : link.sourceObjectType;
      if (seen.has(next)) continue;
      seen.add(next);
      previous.set(next, { type: next, link, forward, from: current });
      if (next === to) {
        const steps: PathStep[] = [];
        for (let k: string | undefined = to; k && k !== from; k = previous.get(k)?.from) {
          const step = previous.get(k)!;
          steps.unshift({ type: step.type, link: step.link, forward: step.forward });
        }
        return [{ type: from, link: null, forward: true }, ...steps];
      }
      queue.push(next);
    }
  }
  return null;
}

/** Cardinality as read from one end: 「项目 → 客户」 is 多对一, 「客户 → 项目」 一对多. */
export function cardinalityFrom(link: OntologyLinkType, forward: boolean): string {
  const flipped: Record<string, string> = { one_to_many: "many_to_one", many_to_one: "one_to_many" };
  return CARDINALITY[forward ? link.cardinality : flipped[link.cardinality] ?? link.cardinality] ?? link.cardinality;
}

function curve(a: { x: number; y: number }, b: { x: number; y: number }) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const c = { x: (a.x + b.x) / 2 - dy * 0.07, y: (a.y + b.y) / 2 + dx * 0.07 };
  const point = (u: number) => ({ x: (1 - u) ** 2 * a.x + 2 * (1 - u) * u * c.x + u * u * b.x, y: (1 - u) ** 2 * a.y + 2 * (1 - u) * u * c.y + u * u * b.y });
  return { d: `M${a.x} ${a.y} Q${Math.round(c.x)} ${Math.round(c.y)} ${b.x} ${b.y}`, point, length: Math.hypot(dx, dy) };
}

/** Approximate box size on the stage: CJK glyphs about a font size wide, Latin about half, plus padding, dot and count. */
export function boxSize(label: string, hub = false): { w: number; h: number } {
  const units = [...label].reduce((sum, ch) => sum + (/[⺀-鿿＀-￯]/.test(ch) ? 1 : 0.58), 0);
  return { w: units * 13 + 66 + (hub ? 14 : 0), h: hub ? 46 : 38 };
}

/** Where along a link (0–1) each end's box stops covering it, so a label can sit on the part that shows. */
function clearOfBoxes(a: { x: number; y: number }, b: { x: number; y: number }, sa: { w: number; h: number }, sb: { w: number; h: number }) {
  const dx = Math.abs(b.x - a.x) || 1e-6, dy = Math.abs(b.y - a.y) || 1e-6;
  const out = (size: { w: number; h: number }) => Math.min((size.w / 2 + 6) / dx, (size.h / 2 + 6) / dy);
  const start = out(sa), end = 1 - out(sb);
  return start < end ? { start, end } : { start: 0.5, end: 0.5 };
}

const pct = (value: number, total: number) => `${(value / total) * 100}%`;
const formatCount = (value: number | undefined) => value === undefined ? "" : value.toLocaleString("en-US");

export function GroupGraph({ schema, counts = {}, onSelect, onExplore, onShowDetail, onOpenPath }: {
  schema: OntologySchema; counts?: Record<string, number>;
  onSelect: (type: string) => void; onExplore: (type: string) => void; onShowDetail?: () => void;
  onOpenPath?: (start: string, links: string[]) => void;
}) {
  const [view, setView] = useState<"graph" | "list">("graph");
  const [group, setGroup] = useState<string | null>(null);
  const [focus, setFocus] = useState<string | null>(null);
  const [pathOn, setPathOn] = useState(false);
  const [from, setFrom] = useState(() => schema.objectTypes.some(t => t.apiName === "Customer") ? "Customer" : schema.objectTypes[0]?.apiName ?? "");
  const [to, setTo] = useState(() => schema.objectTypes.some(t => t.apiName === "PaymentNode") ? "PaymentNode" : schema.objectTypes[1]?.apiName ?? "");
  const [query, setQuery] = useState("");
  const [view2d, setView2d] = useState({ x: 0, y: 0, k: 1 });
  const drag = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null);

  const placement = useMemo(() => placeTypes(schema), [schema]);
  const types = useMemo(() => new Map(schema.objectTypes.map(t => [t.apiName, t])), [schema]);
  const edges = useMemo(() => graphEdges(schema.linkTypes, new Set(types.keys())), [schema, types]);
  const zoneOf = (apiName: string) => placement.zones.find(z => z.apiName === placement.groupOf.get(apiName));
  const neighbours = (apiName: string) => new Set(edges.flatMap(e => e.a === apiName ? [e.b] : e.b === apiName ? [e.a] : []));
  const linked = useMemo(() => new Set(edges.flatMap(e => [e.a, e.b])), [edges]);

  const path = useMemo(() => pathOn ? findPath(schema, from, to) : null, [pathOn, schema, from, to]);
  const pathTypes = new Set(path?.map(s => s.type) ?? []);
  const shownFocus = pathOn ? null : focus;
  const shownGroup = pathOn || focus ? null : group;
  const near = shownFocus ? neighbours(shownFocus) : new Set<string>();
  const mode = pathOn ? "path" : shownFocus ? "focus" : shownGroup ? "group" : "overview";
  const needle = query.trim().toLowerCase();

  const pick = (apiName: string) => {
    if (pathOn) { if (apiName !== from) setTo(apiName); return; }
    const next = focus === apiName ? null : apiName;
    setFocus(next); setGroup(null);
    if (next) onSelect(next);
  };
  const clear = () => { setFocus(null); setGroup(null); };
  const zoom = (factor: number) => setView2d(v => {
    const k = Math.min(2.5, Math.max(0.6, v.k * factor));
    return { k, x: v.x * (k / v.k), y: v.y * (k / v.k) };
  });
  const startPan = (event: ReactPointerEvent<HTMLDivElement>) => {
    if ((event.target as HTMLElement).closest("button")) return;
    drag.current = { x: event.clientX, y: event.clientY, ox: view2d.x, oy: view2d.y };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const pan = (event: ReactPointerEvent<HTMLDivElement>) => {
    const start = drag.current;
    if (start) setView2d(v => ({ ...v, x: start.ox + event.clientX - start.x, y: start.oy + event.clientY - start.y }));
  };
  const onKey = (event: ReactKeyboardEvent) => { if (event.key === "Escape") { clear(); setPathOn(false); } };

  const typeName = (apiName: string) => types.get(apiName)?.displayName ?? apiName;
  const groupCount = (apiName: string) => placement.zones.find(z => z.apiName === apiName)?.members.length ?? 0;

  let caption = `${schema.objectTypes.length} 个对象类型、${schema.linkTypes.length} 种关系，按 ${schema.objectTypeGroups.length} 个组分区${placement.fixed ? "，位置固定" : ""}。点对象类型看它连着谁；「找路径」看两个类型之间怎么走。`;
  if (mode === "group" && shownGroup) {
    const zone = placement.zones.find(z => z.apiName === shownGroup)!;
    const inside = schema.linkTypes.filter(l => placement.groupOf.get(l.sourceObjectType) === shownGroup && placement.groupOf.get(l.targetObjectType) === shownGroup).length;
    const cross = schema.linkTypes.filter(l => (placement.groupOf.get(l.sourceObjectType) === shownGroup) !== (placement.groupOf.get(l.targetObjectType) === shownGroup)).length;
    caption = `${zone.label}：${zone.members.length} 个对象类型，组内 ${inside} 种关系，与其他组 ${cross} 种（灰线）。`;
  }
  if (mode === "focus" && shownFocus) caption = `${typeName(shownFocus)} 连着 ${near.size} 个对象类型，其余已淡化。线上标着关系名和基数（从${typeName(shownFocus)}看）。`;

  const sizeOf = (apiName: string) => boxSize(typeName(apiName), apiName === "Project");
  const labels: Array<{ key: string; x: number; y: number; text: string }> = [];
  const lines = edges.map(edge => {
    const a = placement.at.get(edge.a)!, b = placement.at.get(edge.b)!;
    const { d, point, length } = curve(a, b);
    const ga = placement.groupOf.get(edge.a), gb = placement.groupOf.get(edge.b);
    const zone = ga === gb ? zoneOf(edge.a) : undefined;
    let cls = zone ? "same" : "cross";
    let stroke = zone ? `rgba(${zone.rgb}, .55)` : undefined;
    if (mode === "group") {
      const ina = ga === shownGroup, inb = gb === shownGroup;
      if (ina && inb) { cls = "in-group"; stroke = zoneOf(edge.a)!.color; } else if (ina || inb) { cls = "to-group"; stroke = undefined; } else cls = "faded";
    }
    if (mode === "focus" && shownFocus) {
      if (edge.a === shownFocus || edge.b === shownFocus) {
        cls = "lit"; stroke = undefined;
        const fromFocus = edge.a === shownFocus;
        const other = fromFocus ? edge.b : edge.a;
        const clear = clearOfBoxes(a, b, sizeOf(edge.a), sizeOf(edge.b));
        const share = length < 230 ? 0.5 : fromFocus ? 0.6 : 0.4;
        let p = point(clear.start + (clear.end - clear.start) * share);
        // Too little line shows between the two boxes for a label: set it just below the line instead.
        if ((clear.end - clear.start) * length < 70) p = { x: p.x - ((b.y - a.y) / length) * 20 * Math.sign(b.x - a.x || 1), y: p.y + Math.abs((b.x - a.x) / length) * 20 };
        let text = `${edge.links.length} 种关系`;
        if (edge.links.length === 1) {
          const link = edge.links[0];
          const forward = link.sourceObjectType === shownFocus;
          const name = forward ? link.displayName : link.reverseDisplayName;
          text = `${name !== typeName(other) ? `${name} · ` : ""}${cardinalityFrom(link, forward)}`;
        }
        labels.push({ key: edge.key, x: p.x, y: p.y, text });
      } else cls = "faded";
    }
    if (mode === "path") {
      const step = path?.find(s => s.link && edge.links.includes(s.link));
      if (step?.link) {
        cls = "route"; stroke = undefined;
        const clear = clearOfBoxes(a, b, sizeOf(edge.a), sizeOf(edge.b));
        const p = point((clear.start + clear.end) / 2);
        labels.push({ key: edge.key, x: p.x, y: p.y, text: `${step.forward ? step.link.displayName : step.link.reverseDisplayName} · ${cardinalityFrom(step.link, step.forward)}` });
      } else cls = "faded";
    }
    return { key: edge.key, d, cls, stroke };
  });

  const nodes = schema.objectTypes.map(type => {
    const p = placement.at.get(type.apiName)!;
    const count = counts[type.apiName];
    const cls = ["gg-node"];
    if (type.apiName === "Project") cls.push("gg-hub");
    if (count === 0) cls.push("gg-empty");
    if (!linked.has(type.apiName)) cls.push("gg-lone");
    if (mode === "focus") cls.push(type.apiName === shownFocus ? "gg-on" : near.has(type.apiName) ? "gg-near" : "gg-dim");
    if (mode === "group" && placement.groupOf.get(type.apiName) !== shownGroup) cls.push("gg-dim");
    if (mode === "path") cls.push(type.apiName === from || type.apiName === to ? "gg-on" : pathTypes.has(type.apiName) ? "gg-near" : "gg-dim");
    if (needle && `${type.displayName} ${type.apiName}`.toLowerCase().includes(needle)) cls.push("gg-match");
    const step = path ? path.findIndex(s => s.type === type.apiName) + 1 : 0;
    return { type, p, count, cls: cls.join(" "), step, color: zoneOf(type.apiName)?.color ?? GROUP_COLORS[5] };
  });

  const focusType = shownFocus ? types.get(shownFocus) : undefined;
  const options = placement.zones.flatMap(z => z.members.map(m => ({ value: m, label: typeName(m), group: z.label })));
  const sameRoute = path && path.length === 3 && from === "Customer" && to === "PaymentNode";

  return <div className="group-graph" onKeyDown={onKey}>
    <div className="gg-bar">
      <div className="gg-chips" role="group" aria-label="按组突出">
        <button type="button" className={mode === "overview" ? "active" : ""} aria-pressed={mode === "overview"} onClick={() => { clear(); setPathOn(false); }}>
          全部<b>{schema.objectTypes.length}</b></button>
        {placement.zones.map(z => <button key={z.apiName} type="button" className={shownGroup === z.apiName ? "active" : ""} aria-pressed={shownGroup === z.apiName}
          title={schema.objectTypeGroups.find(g => g.apiName === z.apiName)?.description}
          onClick={() => { setGroup(shownGroup === z.apiName ? null : z.apiName); setFocus(null); setPathOn(false); }}>
          <i style={{ background: z.color }} />{z.label}<b>{groupCount(z.apiName)}</b></button>)}
      </div>
      <div className="gg-tools">
        <input type="search" value={query} onChange={e => setQuery(e.target.value)} placeholder="定位对象类型" aria-label="定位对象类型" />
        <button type="button" className={`gg-tool ${pathOn ? "active" : ""}`} aria-pressed={pathOn} onClick={() => { setPathOn(value => !value); setFocus(null); setGroup(null); }}>
          <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><circle cx="3.5" cy="12.5" r="2" /><circle cx="12.5" cy="3.5" r="2" /><path d="M5.5 12.5h3a2 2 0 0 0 2-2v-5" /></svg>找路径</button>
        <div className="gg-seg" role="group" aria-label="显示方式">
          <button type="button" className={view === "graph" ? "active" : ""} aria-pressed={view === "graph"} onClick={() => setView("graph")}>图</button>
          <button type="button" className={view === "list" ? "active" : ""} aria-pressed={view === "list"} onClick={() => setView("list")}>列表</button>
        </div>
        {view === "graph" && <div className="gg-seg" role="group" aria-label="缩放">
          <button type="button" onClick={() => zoom(1 / 1.2)} aria-label="缩小">−</button>
          <button type="button" onClick={() => zoom(1.2)} aria-label="放大">+</button>
          <button type="button" onClick={() => setView2d({ x: 0, y: 0, k: 1 })}>适应</button>
        </div>}
      </div>
    </div>

    {pathOn ? <div className="gg-path-bar">
      <label htmlFor="gg-from">从</label>
      <select id="gg-from" value={from} onChange={e => setFrom(e.target.value)}>{options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}</select>
      <label htmlFor="gg-to">到</label>
      <select id="gg-to" value={to} onChange={e => setTo(e.target.value)}>{options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}</select>
      <b>{path ? `${path.map(s => typeName(s.type)).join(" → ")} · ${path.length - 1} 步` : `${typeName(from)} 和 ${typeName(to)} 之间没有关系可走`}</b>
      <span>点图中的对象类型可直接换终点</span>
    </div> : <div className="gg-caption">
      <span>{caption}</span>
      {(mode === "focus" || mode === "group") && <button type="button" className="button secondary" onClick={clear}>回到总览</button>}
    </div>}

    {view === "list" ? <GroupList schema={schema} placement={placement} counts={counts} onSelect={onSelect} onExplore={onExplore} /> : <>
      <div className="gg-scroll">
        <div className="gg-canvas" role="group" aria-label="对象类型关系图" onPointerDown={startPan} onPointerMove={pan}
          onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}>
          <div className="gg-stage" style={{ transform: `translate(${view2d.x}px, ${view2d.y}px) scale(${view2d.k})` }}>
            {placement.zones.map(z => {
              const on = mode === "group" && shownGroup === z.apiName;
              return <div key={z.apiName} className={`gg-zone ${mode === "group" && !on ? "faded" : ""}`}
                style={{ left: pct(z.x, CANVAS.w), top: pct(z.y, CANVAS.h), width: pct(z.w, CANVAS.w), height: pct(z.h, CANVAS.h),
                  background: `rgba(${z.rgb}, ${on ? 0.11 : 0.055})`, borderColor: `rgba(${z.rgb}, ${on ? 0.5 : 0.16})` }}>
                <span style={{ color: z.ink }}>{z.label}<b>{z.members.length} 个</b></span>
              </div>;
            })}
            <svg className="gg-links" viewBox={`0 0 ${CANVAS.w} ${CANVAS.h}`} preserveAspectRatio="none" aria-hidden="true">
              {lines.map(line => <path key={line.key} d={line.d} className={line.cls} style={line.stroke ? { stroke: line.stroke } : undefined} />)}
            </svg>
            {labels.map(label => <span key={label.key} className="gg-label" style={{ left: pct(label.x, CANVAS.w), top: pct(label.y, CANVAS.h) }}>{label.text}</span>)}
            {nodes.map(node => <button key={node.type.apiName} type="button" className={node.cls} style={{ left: pct(node.p.x, CANVAS.w), top: pct(node.p.y, CANVAS.h) }}
              aria-pressed={node.type.apiName === shownFocus}
              aria-label={`${node.type.displayName}${node.count !== undefined ? `，${formatCount(node.count)} 个对象` : ""}${linked.has(node.type.apiName) ? "" : "，没有关系"}`}
              onClick={() => pick(node.type.apiName)}>
              {node.step > 0 && <span className="gg-step" aria-hidden="true">{node.step}</span>}
              <i style={{ background: node.color }} />{node.type.displayName}{node.count !== undefined && <small>{formatCount(node.count)}</small>}
            </button>)}
          </div>
          {focusType && <FocusCard type={focusType} schema={schema} zone={zoneOf(focusType.apiName)} count={counts[focusType.apiName]}
            neighbours={near.size} close={clear} explore={() => onExplore(focusType.apiName)} detail={onShowDetail} />}
        </div>
      </div>
      <div className="gg-legend">
        <span><i className="dot" />颜色 = 对象类型组</span>
        <span><b>832</b>当前对象数</span>
        <span><i className="box no-data" />暂无数据</span>
        <span><i className="box lone" />没有关系：全局对象，由函数直接读取</span>
        <span><i className="line" />组内关系同色，跨组为灰</span>
      </div>
    </>}

    {pathOn && <section className="gg-route" aria-labelledby="gg-route-title">
      <div className="gg-route-head">
        <div>
          <h3 id="gg-route-title">{path ? `从${typeName(from)}到${typeName(to)}：${path.length - 1} 步` : "没有路径"}</h3>
          <p>{!path ? "其中一个对象类型没有关系，不与其他对象类型关联。" : sameRoute ? "和对象集查询的预设「客户的回款节点」是同一条路。打开后可以再加筛选。" : "最短的一条路。打开后可以再加筛选。"}</p>
        </div>
        {path && path.length > 1 && onOpenPath && <button type="button" className="button primary"
          onClick={() => onOpenPath(from, path.flatMap(s => s.link ? [s.forward ? s.link.apiName : s.link.reverseApiName] : []))}>在对象集查询中打开</button>}
      </div>
      {path && <ol>{path.map((step, i) => <li key={step.type}>
        <span className="gg-step static">{i + 1}</span>
        <b><i style={{ background: zoneOf(step.type)?.color }} />{typeName(step.type)}</b>
        <span>{step.link ? `沿「${step.forward ? step.link.displayName : step.link.reverseDisplayName}」，${cardinalityFrom(step.link, step.forward)}` : `起点：全部${typeName(step.type)}`}</span>
        {counts[step.type] !== undefined && <small>{formatCount(counts[step.type])} 个</small>}
      </li>)}</ol>}
    </section>}
  </div>;
}

function FocusCard({ type, schema, zone, count, neighbours, close, explore, detail }: {
  type: OntologyObjectType; schema: OntologySchema; zone?: Zone; count?: number; neighbours: number;
  close: () => void; explore: () => void; detail?: () => void;
}) {
  const actions = schema.actionTypes.filter(a => a.objectType === type.apiName).length;
  return <div className="gg-card" role="region" aria-label={`${type.displayName}概要`}>
    <div className="gg-card-head">
      <i style={{ background: zone?.color }} /><strong>{type.displayName}</strong><span>{zone?.label}</span>
      <button type="button" onClick={close} aria-label="取消聚焦">×</button>
    </div>
    <p>{type.description}</p>
    <p className="gg-card-facts">
      {count !== undefined && <><b>{formatCount(count)}</b> 个对象 · </>}{type.properties.length} 个属性 · {actions} 个动作 · {neighbours ? <>连着 <b>{neighbours}</b> 个对象类型</> : "没有关系"}
    </p>
    <div className="gg-card-actions">
      <button type="button" className="button primary" onClick={explore}>浏览对象</button>
      {detail && <button type="button" className="button secondary" onClick={detail}>完整定义</button>}
    </div>
  </div>;
}

function GroupList({ schema, placement, counts, onSelect, onExplore }: {
  schema: OntologySchema; placement: Placement; counts: Record<string, number>; onSelect: (type: string) => void; onExplore: (type: string) => void;
}) {
  const zoneLabel = (apiName: string) => placement.zones.find(z => z.apiName === placement.groupOf.get(apiName))?.label ?? "";
  const ordered = placement.zones.flatMap(z => z.members.map(m => schema.objectTypes.find(t => t.apiName === m)!)).filter(Boolean);
  return <div className="table-wrap"><table className="gg-list">
    <thead><tr><th>对象类型</th><th>所属组</th><th>对象</th><th>属性</th><th>关系</th><th>动作</th><th>说明</th><th /></tr></thead>
    <tbody>{ordered.map(type => <tr key={type.apiName}>
      <td><button type="button" className="link-button" onClick={() => onSelect(type.apiName)}>{type.displayName}</button><small><code>{type.apiName}</code></small></td>
      <td>{zoneLabel(type.apiName)}</td>
      <td>{formatCount(counts[type.apiName])}</td>
      <td>{type.properties.length}</td>
      <td>{schema.linkTypes.filter(l => l.sourceObjectType === type.apiName || l.targetObjectType === type.apiName).length}</td>
      <td>{schema.actionTypes.filter(a => a.objectType === type.apiName).length}</td>
      <td className="gg-desc" title={type.description}>{type.description}</td>
      <td><button type="button" className="button secondary" onClick={() => onExplore(type.apiName)}>浏览对象</button></td>
    </tr>)}</tbody>
  </table></div>;
}
