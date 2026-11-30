import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it } from "vitest";
import type { AssistantMessage } from "./types";

type Module = typeof import("./AssistantThread");
let ui: Module;
beforeAll(async () => {
  (globalThis as unknown as { window: unknown }).window ??= { localStorage: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined } };
  ui = await import("./AssistantThread");
});

const thread = (messages: AssistantMessage[], extra: Partial<{ loading: boolean; sending: boolean; error: string | null }> = {}) => ({
  messages, loading: false, sending: false, error: null, send: async () => true, ...extra
});
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

describe("an answer in the thread", () => {
  const answer: AssistantMessage = {
    role: "assistant", content: "**结论** WDR101 预算偏紧。",
    sources: ["函数 项目预算消耗（projectBudgetStatus）", "对象 项目"],
    suggestions: [
      { actionType: "submitAiProposal", displayName: "提交 AI 提案", valid: true, reasons: [],
        parameters: { kind: "riskFlag", project: "WDR101", title: "预算可能不够", basis: [{ type: "fact", objectType: "Project", primaryKey: "WDR101", property: "plannedPersonDays", op: ">=", value: 100 }] } },
      { actionType: "editMilestone", displayName: "编辑里程碑", valid: true, reasons: [], parameters: { milestone: "ms_1", plannedEnd: "2026-12-31" } }
    ]
  };

  it("shows the AI suggestion as a card, other actions as suggestions, and folds the sources", () => {
    const html = renderToStaticMarkup(<ui.AssistantThread thread={thread([{ role: "user", content: "WDR101 有什么风险？" }, answer])} />);
    expect(text(html)).toContain("风险标记候选");
    expect(html).toMatch(/>提交审批</);
    expect(text(html)).toContain("建议动作（未执行）");
    expect(text(html)).toContain("编辑里程碑");
    // v1.55: sources are short labels under the answer instead of a folded list.
    expect(text(html)).toContain("依据 项目预算消耗 项目（对象）");
  });

  it("shows the welcome with starter questions when empty, and the pending line while sending", () => {
    const welcome = text(renderToStaticMarkup(<ui.AssistantThread thread={thread([])} />));
    expect(welcome).toContain("想了解什么？");
    expect(welcome).toContain("哪些项目的应收账款已经逾期？");
    expect(welcome).not.toContain("待回款");
    const sending = renderToStaticMarkup(<ui.AssistantThread thread={thread([{ role: "user", content: "问" }], { sending: true })} />);
    expect(text(sending)).toContain("正在查询系统本体并整理回答");
    expect(sending).toMatch(/<button[^>]*disabled=""[^>]*>回答中<\/button>/);
  });
});

describe("how an answer is laid out (v1.55)", () => {
  it("boxes the conclusion, links the projects it names, and shows a cut-short answer as unfinished", () => {
    const messages: AssistantMessage[] = [
      { role: "user", content: "XHC 的项目怎么样？" },
      { role: "assistant", content: "## 结论\n\nXHC101 整体健康。\n\n## 依据\n\n- projectList", sources: ["函数 项目台账（projectList）"] },
      { role: "user", content: "当前存在风险的项目哪些？" },
      { role: "assistant", content: "（查询步骤较多，以上是已取得资料的结论；请缩小问题范围后再问。）", sources: ["函数 项目台账（projectList）"] },
    ];
    const html = text(renderToStaticMarkup(<ui.AssistantThread thread={thread(messages)} onOpenProject={() => undefined} />));
    expect(html).toContain("结论 XHC101 整体健康");
    expect(html).toContain("模型写的依据说明");
    expect(html).toContain("打开 XHC101");
    expect(html).toContain("查了 1 个本体函数后停止");
    expect(html).toContain("这次没有查完");
    expect(html).toContain("只取得了项目台账");
    expect(html).toContain("XHC101 有哪些风险？");
    expect(html).toContain("按原问题再试一次");
  });
});

describe("opening a saved conversation", () => {
  const recorder = () => {
    const state = { messages: [] as AssistantMessage[], loading: false, error: null as string | null };
    return { state, set: { setMessages: (m: AssistantMessage[]) => { state.messages = m; }, setLoading: (l: boolean) => { state.loading = l; }, setError: (e: string | null) => { state.error = e; } } };
  };
  const saved: AssistantMessage[] = [{ role: "user", content: "合同最多的客户是哪个？" }, { role: "assistant", content: "HJA" }];

  it("still loads when the effect runs twice (StrictMode), instead of staying on 正在打开对话", async () => {
    // User 2026-11-18: 历史与全屏 showed a blank conversation — the first run was cleaned up, the second skipped loading.
    const { state, set } = recorder();
    const shown = { current: undefined as string | null | undefined };
    let calls = 0;
    const load = async () => { calls += 1; return { messages: saved }; };
    const cleanup = ui.openConversation("conv_1", shown, set, load);
    cleanup?.();                                   // StrictMode: mount, clean up …
    ui.openConversation("conv_1", shown, set, load); // … and mount again
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(calls).toBe(2);
    expect(state.loading).toBe(false);
    expect(state.messages).toEqual(saved);
  });

  it("does not reload a conversation that is already on screen", () => {
    const { set } = recorder();
    let calls = 0;
    const shown = { current: "conv_1" as string | null | undefined };
    expect(ui.openConversation("conv_1", shown, set, async () => { calls += 1; return { messages: [] }; })).toBeUndefined();
    expect(calls).toBe(0);
  });
});


describe("the floating window (v1.57)", () => {
  it("opens on the page's topic, marked 本页 and listed first", () => {
    const html = text(renderToStaticMarkup(<ui.AssistantThread thread={thread([])} compact pageView="resource" />));
    expect(html.indexOf("本页 · 人员与资源")).toBeGreaterThan(-1);
    expect(html.indexOf("本页 · 人员与资源")).toBeLessThan(html.indexOf("回款与应收"));
    expect(html).toContain("哪些人持续过载？");
    expect(html).not.toContain("哪些项目需要优先关注？");  // one topic at a time
  });

  it("starts on 项目 without a 本页 mark on a page with no topic", () => {
    const html = text(renderToStaticMarkup(<ui.AssistantThread thread={thread([])} compact pageView="settings" />));
    expect(html).not.toContain("本页");
    expect(html).toContain("哪些项目需要优先关注？");
  });

  it("after a starter question, offers the rest of its topic and a link to the page that shows the function used", () => {
    const answer: AssistantMessage = { role: "assistant", content: "## 结论\n查宏斌、王梦珂持续过载。", sources: ["函数 资源健康（resourceHealth）"] };
    const html = text(renderToStaticMarkup(<ui.AssistantThread thread={thread([{ role: "user", content: "哪些人持续过载？" }, answer])}
      compact onOpenView={() => undefined} />));
    expect(html).toContain("同一主题的其他问题");
    expect(html).toContain("本月还有谁可以调剂？");
    expect(html).toContain("在资源运营监控中查看");
    const free = text(renderToStaticMarkup(<ui.AssistantThread thread={thread([{ role: "user", content: "SEY101 怎么样？" }, answer])} compact />));
    expect(free).not.toContain("同一主题的其他问题");
    expect(free).not.toContain("中查看");  // no link without a way to open pages
  });
});
