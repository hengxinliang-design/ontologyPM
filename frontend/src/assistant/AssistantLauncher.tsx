import { useCallback, useState } from "react";
import { AssistantThread, useAssistantThread } from "./AssistantThread";
import "./assistant.css";

/**
 * The floating PM Assistant for quick questions on any page. It works in the same conversation as the PM Assistant
 * page (the app keeps the id), saves into the same history, and can open that page to read at full width.
 * v1.57: sized to its content until there is a conversation; opens on the page's question topic; icon actions;
 * the launcher shrinks to a round 收起 button while open; on phones it is a bottom sheet.
 */
export function AssistantLauncher({ conversationId, onSelect, onChanged, onOpenPage, onOpenProject, onOpenView, pageView }: {
  conversationId: string | null;
  onSelect: (conversationId: string | null) => void;
  onChanged: () => void;
  onOpenPage: () => void;
  onOpenProject?: (code: string) => void;
  /** Opens the page that shows what an answer used. */
  onOpenView?: (view: string) => void;
  /** The page the window is opened on. */
  pageView?: string;
}) {
  const [open, setOpen] = useState(false);
  const saved = useCallback((id: string) => { onSelect(id); onChanged(); }, [onSelect, onChanged]);
  const thread = useAssistantThread(open ? conversationId : null, saved);
  const questions = thread.messages.filter(message => message.role === "user");
  const busy = thread.messages.length > 0 || thread.loading || thread.sending;
  const subtitle = questions.length ? `${questions[0].content}${questions.length > 1 ? ` · ${questions.length} 问` : ""}` : "按你的权限查询 · 不改数据";

  return <div className={`assistant-launcher ${open ? "open" : ""}`}>
    {open && <div className="assistant-backdrop" aria-hidden="true" onClick={() => setOpen(false)} />}
    {open && <section className={`assistant-panel ${busy ? "has-thread" : ""}`} role="dialog" aria-label="PM Assistant">
      <header className="assistant-panel-head">
        <span className="assistant-panel-mark" aria-hidden="true">AI</span>
        <div className="assistant-panel-title"><h2>PM Assistant</h2><p title={subtitle}>{subtitle}</p></div>
        {(conversationId || thread.messages.length > 0) && <button type="button" className="assistant-icon" aria-label="新对话" title="新对话"
          disabled={thread.sending} onClick={() => onSelect(null)}>
          <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M8 3.5v9M3.5 8h9" /></svg></button>}
        <button type="button" className="assistant-icon" aria-label="在整页打开，可看历史对话" title="在整页打开（含历史对话）" onClick={() => { setOpen(false); onOpenPage(); }}>
          <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M9.5 2.5h4v4M13.5 2.5 8.5 7.5M6.5 3.5h-3a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1v-3" /></svg></button>
        <button type="button" className="assistant-icon" aria-label="收起 PM Assistant" title="收起" onClick={() => setOpen(false)}>
          <svg className="assistant-icon-min" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M3.5 8h9" /></svg>
          <svg className="assistant-icon-close" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" /></svg></button>
      </header>
      <AssistantThread thread={thread} compact pageView={pageView} onOpenProject={onOpenProject}
        onOpenView={onOpenView ? view => { setOpen(false); onOpenView(view); } : undefined} />
    </section>}
    {open ? <button type="button" className="assistant-launcher-button round" aria-expanded aria-label="收起 PM Assistant" onClick={() => setOpen(false)}>
      <svg viewBox="0 0 16 16" width="18" height="18" aria-hidden="true"><path d="M4 6l4 4 4-4" /></svg></button>
      : <button type="button" className="assistant-launcher-button" aria-expanded={false} onClick={() => setOpen(true)}><span>AI</span><strong>PM Assistant</strong></button>}
  </div>;
}
