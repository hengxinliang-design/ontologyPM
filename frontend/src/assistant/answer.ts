// PM Assistant (v1.55 redesign): how the page lays out an answer. The model writes Markdown with 「## 结论」「## 依据」
// sections; the conclusion goes in a box, the model's own 依据 text is folded, and nothing else is dropped. An answer
// the server cut short is shown as unfinished, with narrower questions to ask instead. No model call happens here.
import type { AssistantMessage } from "./types";

export interface AnswerParts { conclusion: string | null; body: string; basis: string | null }

/** Splits on level-2 headings. Without a 「结论」 heading the whole answer is the body. */
export function splitAnswer(content: string): AnswerParts {
  const sections: Array<{ title: string | null; lines: string[] }> = [{ title: null, lines: [] }];
  for (const line of content.split("\n")) {
    const heading = line.match(/^##\s+(.+?)\s*$/);
    if (heading) sections.push({ title: heading[1].replace(/\*/g, "").trim(), lines: [] });
    else sections[sections.length - 1].lines.push(line);
  }
  const conclusion = sections.find(section => section.title === "结论");
  if (!conclusion) return { conclusion: null, body: content.trim(), basis: null };
  const basis = sections.find(section => section.title === "依据");
  const rest = sections.filter(section => section !== conclusion && section !== basis);
  const body = rest.map(section => [section.title ? `## ${section.title}` : "", ...section.lines].join("\n"))
    .join("\n").replace(/^\s*---\s*$/gm, "").replace(/\n{3,}/g, "\n\n").trim();
  return { conclusion: conclusion.lines.join("\n").replace(/^\s*---\s*$/gm, "").trim(), body, basis: basis ? basis.lines.join("\n").trim() : null };
}

/** The server's note when it stopped before finishing the lookups (pm_assistant step limit). */
export function isIncomplete(message: AssistantMessage): boolean {
  return message.role === "assistant" && (message.content.trim().startsWith("（查询步骤较多") || message.content.includes("请缩小问题范围后再问"));
}

const CODE = /(?<![A-Za-z0-9])[A-Z]{2,4}\d[0-9A-Z]{1,3}(?![A-Za-z0-9])/g;
/** Project codes the answer names (up to six), in the order they first appear. */
export function projectCodes(content: string, limit = 6): string[] {
  return [...new Set(content.match(CODE) ?? [])].slice(0, limit);
}

/** "函数 项目台账（projectList）" → "项目台账"; other kinds keep their word ("对象 项目" → "项目（对象）"). */
export function sourceLabel(source: string): string {
  const [kind, ...rest] = source.split(" ");
  const name = (rest.join(" ") || kind).replace(/（[^）]*）|\([^)]*\)/g, "").trim();
  return kind === "函数" || !rest.length ? name : `${name}（${kind}）`;
}
export const functionCount = (sources: string[] = []) => sources.filter(source => source.startsWith("函数")).length;

/** Narrower ways to ask when an answer was cut short: by risk level, by a project named earlier, or by person. */
export function narrowerQuestions(messages: AssistantMessage[], index: number): string[] {
  const earlier = messages.slice(0, index).map(message => message.content).join("\n");
  const code = projectCodes(earlier, 1)[0];
  return [
    "只看风险等级为严重的项目",
    code ? `${code} 有哪些风险？` : "本月到期的里程碑有哪些？",
    "我负责的项目有哪些需要处理？",
  ];
}

/** The question an answer replied to (for 「按原问题再试一次」). */
export function questionBefore(messages: AssistantMessage[], index: number): string | null {
  for (let i = index - 1; i >= 0; i -= 1) if (messages[i].role === "user") return messages[i].content;
  return null;
}

/** History groups: 今天, 本周 (last 7 days), 更早. */
export function historyGroup(iso: string, now = new Date()): "今天" | "本周" | "更早" {
  const time = new Date(iso);
  const day = (value: Date) => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
  const days = Math.round((day(now) - day(time)) / 86_400_000);
  return days <= 0 ? "今天" : days < 7 ? "本周" : "更早";
}

/** Starter questions by topic, in today's terms (D81: 应收账款, not 待回款). Clicking one fills the box, it does not send. */
export type StarterTopic = "project" | "receipt" | "resource" | "department";
export const STARTER_GROUPS: Array<{ id: StarterTopic; title: string; questions: string[] }> = [
  { id: "project", title: "项目", questions: ["哪些项目需要优先关注？", "本月有哪些里程碑要到期？", "工时超预算的项目有哪些？"] },
  { id: "receipt", title: "回款与应收", questions: ["哪些项目的应收账款已经逾期？", "未开票金额最多的项目有哪些？", "哪些项目的系统确认到账和 CRM 不一致？"] },
  { id: "resource", title: "人员与资源", questions: ["本月还有谁可以调剂？", "哪些人持续过载？", "哪些人同时做的项目太多？"] },
  { id: "department", title: "部门经营", questions: ["经营收入为什么落后时间进度？", "本月部门应优先做什么？", "哪些商机已过预计签单日期？"] },
];

// v1.57: the floating window opens on the topic of the page it is opened from.
const PAGE_TOPIC: Record<string, StarterTopic> = { projects: "project", crm: "receipt", resource: "resource", employeeWorktime: "resource", department: "department" };

/** The starter topic for a page; pages without one (首页, 系统设置 …) start on 项目, not marked as 本页. */
export function topicForPage(view?: string | null): { topic: StarterTopic; onPage: boolean } {
  const topic = view ? PAGE_TOPIC[view] : undefined;
  return topic ? { topic, onPage: true } : { topic: "project", onPage: false };
}

/** After an answer to a starter question, the other questions of its topic (none for a question typed freely). */
export function sameTopicQuestions(question: string | null): string[] {
  const group = question ? STARTER_GROUPS.find(g => g.questions.includes(question.trim())) : undefined;
  return group ? group.questions.filter(q => q !== question!.trim()) : [];
}

// Functions whose numbers a page shows, so an answer can link to where they are on screen.
const FUNCTION_VIEW: Record<string, { view: string; label: string }> = {
  workbench: { view: "home", label: "首页" },
  portfolioHealth: { view: "projects", label: "项目管理" },
  resourceOperations: { view: "resource", label: "资源运营监控" },
  resourceHealth: { view: "resource", label: "资源运营监控" },
  employeeLoadForecast: { view: "resource", label: "资源运营监控" },
  employeeWorktimeAssessment: { view: "employeeWorktime", label: "员工工时数据" },
  departmentOperatingReview: { view: "department", label: "部门经营" },
};

/** The page that shows what an answer used: the first function source that a page shows. "函数 资源健康（resourceHealth）" → 资源运营监控. */
export function sourcePage(sources: string[] = []): { view: string; label: string } | null {
  for (const source of sources) {
    if (!source.startsWith("函数")) continue;
    const api = source.match(/[（(]([A-Za-z][A-Za-z0-9]*)[）)]/)?.[1];
    if (api && FUNCTION_VIEW[api]) return FUNCTION_VIEW[api];
  }
  return null;
}
