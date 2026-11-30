import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { FormEvent, KeyboardEvent } from "react";
import { Markdown } from "../AssistantMarkdown";
import { ProposalDraftCard } from "../aiWriteback/AiWriteback";
import { askAssistant, getConversation } from "./api";
import type { AssistantMessage } from "./types";
import { STARTER_GROUPS, functionCount, isIncomplete, narrowerQuestions, projectCodes, questionBefore, sameTopicQuestions, sourceLabel, sourcePage, splitAnswer, topicForPage } from "./answer";
import type { StarterTopic } from "./answer";

/** Kept for the floating panel and older callers: the first question of each starter group. */
export const STARTER_QUESTIONS = STARTER_GROUPS.map(group => group.questions[0]);
const FALLBACK_ERROR = "PM Assistant 暂时无法回答，请稍后重试。";

/**
 * One conversation: loads it from the server, sends questions into it, and reports a newly started conversation.
 * The floating panel and the PM Assistant page each hold one, on the same conversation id kept by the app.
 */
type ThreadSetters = {
  setMessages: (messages: AssistantMessage[]) => void;
  setLoading: (loading: boolean) => void;
  setError: (error: string | null) => void;
};

/**
 * Shows a conversation: loads it unless it is already on screen (one this thread just started). Returns the effect
 * cleanup. A load abandoned before it finished clears the on-screen mark, so the next run loads again — React's
 * development StrictMode runs effects twice, and the second run used to see the mark, skip loading and leave
 * 「正在打开对话…」 forever (user 2026-11-18: 历史与全屏 opened a blank conversation).
 */
export function openConversation(conversationId: string | null, shown: { current: string | null | undefined }, set: ThreadSetters,
  load: (id: string) => Promise<{ messages: AssistantMessage[] }> = getConversation): (() => void) | undefined {
  if (shown.current === conversationId) return undefined;
  shown.current = conversationId;
  set.setError(null);
  if (!conversationId) {
    set.setMessages([]);
    return undefined;
  }
  let live = true;
  let done = false;
  set.setMessages([]);
  set.setLoading(true);
  load(conversationId)
    .then(detail => { if (live) set.setMessages(detail.messages); })
    .catch(err => { if (live) set.setError(err instanceof Error ? err.message : "无法打开这段对话。"); })
    .finally(() => { done = true; if (live) set.setLoading(false); });
  return () => {
    live = false;
    if (!done && shown.current === conversationId) shown.current = undefined;
  };
}

export function useAssistantThread(conversationId: string | null, onSaved: (conversationId: string) => void) {
  const [messages, setMessages] = useState<AssistantMessage[]>([]);
  const [loading, setLoading] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The conversation now on screen; a conversation this thread just started is already shown and is not reloaded.
  const shown = useRef<string | null | undefined>(undefined);

  useEffect(() => openConversation(conversationId, shown, { setMessages, setLoading, setError }), [conversationId]);

  const send = useCallback(async (question: string): Promise<boolean> => {
    const content = question.trim();
    if (!content || sending) return false;
    const startedIn = shown.current ?? null;
    setMessages(previous => [...previous, { role: "user", content }]);
    setSending(true);
    setError(null);
    try {
      const answer = await askAssistant(content, startedIn);
      if (shown.current === startedIn) {
        // Still on the same conversation: show the answer; a new conversation now has its id.
        setMessages(previous => [...previous, { message_id: answer.message_id, role: "assistant", content: answer.answer,
          sources: answer.sources, suggestions: answer.suggestions, model: answer.model }]);
        shown.current = answer.conversation_id;
      }
      onSaved(answer.conversation_id);
      return true;
    } catch (err) {
      if (shown.current === startedIn) {
        setMessages(previous => previous.slice(0, -1));
        setError(err instanceof Error ? err.message : FALLBACK_ERROR);
      }
      return false;
    } finally {
      setSending(false);
    }
  }, [onSaved, sending]);

  return { messages, loading, sending, error, send };
}

function clock(iso?: string): string {
  if (!iso) return "";
  const time = new Date(iso);
  return Number.isNaN(time.getTime()) ? "" : time.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
}

function AnswerBasis({ message }: { message: AssistantMessage }) {
  // 8.6.0: drafted AI suggestions (submitAiProposal) get their own card with 「提交审批」; other actions stay suggestions.
  const drafts = (message.suggestions ?? []).filter(item => item.actionType === "submitAiProposal");
  const suggestions = (message.suggestions ?? []).filter(item => item.actionType !== "submitAiProposal");
  return <>
    {drafts.map((item, index) => <ProposalDraftCard key={`draft-${index}`} item={item}
      cardRef={message.message_id ? `${message.message_id}:${(message.suggestions ?? []).indexOf(item)}` : undefined} />)}
    {suggestions.length > 0 && <div className="assistant-suggested">
      <span>建议动作（未执行）</span>
      {suggestions.map((item, index) => <article key={`${item.actionType}-${index}`} className={item.valid ? "valid" : "invalid"}>
        <header><strong>{item.displayName}</strong><i>{item.valid ? "预检通过" : "预检未通过"}</i></header>
        <p>{Object.entries(item.parameters).map(([key, value]) => `${key}：${typeof value === "string" ? value : JSON.stringify(value)}`).join("；")}</p>
        {item.reason && <p>理由：{item.reason}</p>}
        {item.reasons.length > 0 && <ul>{item.reasons.map(reason => <li key={reason}>{reason}</li>)}</ul>}
      </article>)}
      <small>请在业务页面执行；执行时系统会按当时的数据再次校验。</small>
    </div>}
  </>;
}

/** v1.55: the conclusion in a box, the body, the model's own 依据 folded; then the projects it names, its sources and copy. */
function AnswerView({ message, onOpenProject, onOpenView }: { message: AssistantMessage; onOpenProject?: (code: string) => void; onOpenView?: (view: string) => void }) {
  const parts = splitAnswer(message.content);
  const sources = message.sources ?? [];
  const page = onOpenView ? sourcePage(sources) : null;
  const codes = onOpenProject ? projectCodes(message.content) : [];
  const [copied, setCopied] = useState(false);
  const copy = () => { void navigator.clipboard?.writeText(message.content).then(() => { setCopied(true); window.setTimeout(() => setCopied(false), 1500); }); };
  return <>
    {parts.conclusion && <section className="assistant-conclusion" aria-label="结论"><span>结论</span><Markdown text={parts.conclusion} /></section>}
    {parts.body && <Markdown text={parts.body} />}
    {parts.basis && <details className="assistant-more"><summary>模型写的依据说明</summary><Markdown text={parts.basis} /></details>}
    <AnswerBasis message={message} />
    <footer className="assistant-answer-foot">
      {codes.length > 0 && <div className="assistant-chips"><span>提到的项目</span>{codes.map(code => <button key={code} type="button" className="assistant-chip" onClick={() => onOpenProject?.(code)}>打开 {code}</button>)}</div>}
      {sources.length > 0 && <div className="assistant-chips"><span>依据</span>{sources.map(source => <small key={source} className="assistant-source" title={source}>{sourceLabel(source)}</small>)}</div>}
      <div className="assistant-answer-meta"><span>{message.model ? `模型 ${message.model}` : ""}</span>
        <span className="assistant-answer-links">{page && <button type="button" className="assistant-copy" onClick={() => onOpenView?.(page.view)}>在{page.label}中查看</button>}
          <button type="button" className="assistant-copy" onClick={copy}>{copied ? "已复制" : "复制回答"}</button></span></div>
    </footer>
  </>;
}

export function AssistantThread({ thread, compact = false, initialDraft, onOpenProject, onOpenView, pageView }: {
  thread: ReturnType<typeof useAssistantThread>;
  compact?: boolean;
  /** Opens the page that shows what an answer used (「在资源运营监控中查看」). */
  onOpenView?: (view: string) => void;
  /** The page the floating window was opened on: its topic's questions come first (v1.57). */
  pageView?: string | null;
  /** Opens a project named in an answer (the page and the panel pass the app's project drawer). */
  onOpenProject?: (code: string) => void;
  /** A question typed elsewhere (the home page): put in the box, not sent, so the user decides to ask (D73). */
  initialDraft?: string;
}) {
  const { messages, loading, sending, error, send } = thread;
  const [draft, setDraft] = useState(initialDraft ?? "");
  const pageTopic = topicForPage(pageView);
  const [topic, setTopic] = useState<StarterTopic>(pageTopic.topic);
  const lastAnswer = messages.length && messages[messages.length - 1].role === "assistant" ? messages.length - 1 : -1;
  const related = lastAnswer >= 0 && !sending ? sameTopicQuestions(questionBefore(messages, lastAnswer)) : [];
  const scroller = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  // Where to scroll after the next render: to the latest question, so a new answer is read from its first line.
  const scrollTo = useRef<"question" | "top" | null>("top");
  const previousCount = useRef(0);

  useLayoutEffect(() => {
    const box = scroller.current;
    if (!box) return;
    if (messages.length > previousCount.current && previousCount.current === 0 && !sending) scrollTo.current = "top";
    previousCount.current = messages.length;
    if (scrollTo.current === "top") {
      box.scrollTop = 0;
    } else if (scrollTo.current === "question") {
      const questions = box.querySelectorAll<HTMLElement>(".assistant-message.user");
      const last = questions[questions.length - 1];
      if (last) box.scrollTop = Math.max(0, last.offsetTop - 12);
    }
    if (!sending) scrollTo.current = null;
  }, [messages, sending]);

  useEffect(() => {
    const field = input.current;
    if (!field) return;
    field.style.height = "auto";
    field.style.height = `${Math.min(field.scrollHeight, 160)}px`;
  }, [draft]);

  async function ask(question: string) {
    if (!question.trim() || sending) return;
    scrollTo.current = "question";
    setDraft("");
    const ok = await send(question);
    if (!ok) setDraft(current => current || question);
    input.current?.focus();
  }

  // Starter and narrower questions fill the box; the user decides to send (saves model calls).
  function fill(question: string) {
    setDraft(question);
    input.current?.focus();
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    void ask(draft);
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void ask(draft);
    }
  }

  return <div className={`assistant-thread ${compact ? "compact" : ""}`}>
    <div className="assistant-messages" ref={scroller} aria-live="polite">
      {loading && <p className="assistant-note">正在打开对话…</p>}
      {!loading && !messages.length && compact && <div className="assistant-welcome compact">
        <div><strong>想了解什么？</strong><p>带上项目编号、客户、人名或月份，回答更快、更完整。</p></div>
        <div className="assistant-topics" role="tablist" aria-label="问题主题">{[...STARTER_GROUPS].sort((a, b) => Number(pageTopic.onPage && b.id === pageTopic.topic) - Number(pageTopic.onPage && a.id === pageTopic.topic)).map(group => <button key={group.id} type="button" role="tab"
          aria-selected={topic === group.id} className={topic === group.id ? "active" : ""} onClick={() => setTopic(group.id)}>
          {pageTopic.onPage && group.id === pageTopic.topic ? `本页 · ${group.title}` : group.title}</button>)}</div>
        <div className="assistant-topic-questions" role="tabpanel">{STARTER_GROUPS.find(group => group.id === topic)!.questions.map(question =>
          <button key={question} type="button" className={draft === question ? "active" : ""} disabled={sending} onClick={() => fill(question)}>{question}
            <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M3 8h9M8.5 4.5 12 8l-3.5 3.5" /></svg></button>)}</div>
        <small>点问题只放进输入框，确认后再发送。</small>
      </div>}
      {!loading && !messages.length && !compact && <div className="assistant-welcome">
        <strong>想了解什么？</strong>
        <p>我会按你的权限查询系统里的项目、回款、工时和部门数据，按「结论、数据、依据」回答。需要改数据时只给出经系统预检的建议，不会直接修改。问得越具体回答越快、越完整：带上项目编号、客户、人名或月份。</p>
        <div className="assistant-starter-groups">{STARTER_GROUPS.map(group => <section key={group.title}>
          <h3>{group.title}</h3>
          {group.questions.map(question => <button key={question} type="button" disabled={sending} onClick={() => fill(question)}>{question}</button>)}
        </section>)}</div>
        <small>点问题会放进输入框，确认后再发送。</small>
      </div>}
      {messages.map((message, index) => {
        if (message.role === "user") return <article key={message.message_id ?? `user-${index}`} className="assistant-message user"><p>{message.content}</p></article>;
        const cut = isIncomplete(message);
        const sources = message.sources ?? [];
        const count = functionCount(sources);
        const time = clock(message.created_at);
        const question = questionBefore(messages, index);
        return <article key={message.message_id ?? `assistant-${index}`} className={`assistant-message assistant ${cut ? "incomplete" : ""}`}>
          <span className="assistant-author">PM Assistant{time ? ` · ${time}` : ""}{count ? ` · ${cut ? `查了 ${count} 个本体函数后停止` : `查了 ${count} 个本体函数`}` : ""}</span>
          {cut ? <div className="assistant-cut">
            <b>这次没有查完</b>
            <p>问题需要的查询步数超过了一次回答的上限{sources.length ? `，只取得了${sources.map(sourceLabel).join("、")}` : ""}。可以缩小范围再问：</p>
            <div className="assistant-chips">{narrowerQuestions(messages, index).map(item => <button key={item} type="button" className="assistant-chip" disabled={sending} onClick={() => fill(item)}>{item}</button>)}</div>
            {question && <div className="assistant-cut-actions"><button type="button" className="button secondary" disabled={sending} onClick={() => void ask(question)}>按原问题再试一次</button>
              <small>风险项目的完整清单也可以直接看「项目管理」的「需处理」。</small></div>}
          </div> : <AnswerView message={message} onOpenProject={onOpenProject} onOpenView={onOpenView} />}
        </article>;
      })}
      {related.length > 0 && <div className="assistant-related"><span>同一主题的其他问题</span>
        <div className="assistant-chips">{related.map(question => <button key={question} type="button" className="assistant-chip" onClick={() => fill(question)}>{question}</button>)}</div></div>}
      {sending && <article className="assistant-message assistant pending"><span className="assistant-author">PM Assistant</span><p>正在查询系统本体并整理回答…</p></article>}
    </div>
    {error && <p className="assistant-error" role="alert">{error}</p>}
    <form className="assistant-composer" onSubmit={submit}>
      <label htmlFor={compact ? "assistant-input-panel" : "assistant-input-page"} className="sr-only">你的问题</label>
      <textarea id={compact ? "assistant-input-panel" : "assistant-input-page"} ref={input} rows={1} value={draft} maxLength={2000}
        placeholder={messages.length ? (compact ? "继续追问" : "继续追问，Enter 发送，Shift+Enter 换行") : "例如：哪些项目本月需要跟进？"}
        disabled={loading} onChange={event => setDraft(event.target.value)} onKeyDown={onKeyDown} />
      {compact ? <button className="assistant-send" disabled={sending || loading || !draft.trim()} type="submit" aria-label={sending ? "回答中" : "发送"}>
        {sending ? <span className="assistant-send-wait" aria-hidden="true" /> : <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M8 13V3M3.5 7.5 8 3l4.5 4.5" /></svg>}</button>
        : <button className="button primary" disabled={sending || loading || !draft.trim()} type="submit">{sending ? "回答中" : "发送"}</button>}
    </form>
    {compact && <p className="assistant-composer-hint">Enter 发送 · Shift+Enter 换行 · 回答保存到你的历史对话</p>}
  </div>;
}
