import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it } from "vitest";
import type { AiOverview, AiProposal } from "./types";

// AI 分析之后的「AI 建议」框（user 2026-12-09）. The module imports the API client, which reads the session from localStorage.
type Module = typeof import("./AiSuggestions");
let ui: Module;
beforeAll(async () => {
  (globalThis as unknown as { window: unknown }).window ??= { localStorage: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined } };
  ui = await import("./AiSuggestions");
});

const act = async () => true;
const proposal = (over: Partial<AiProposal> = {}): AiProposal => ({
  proposalId: "aip_1", kind: "intervention", projectNumber: "SEY101", category: null, title: "本周完成上线里程碑验收确认",
  detail: null, basis: [], parameters: {}, status: "pending", submittedBy: "pmo.a", submittedAt: "2026-12-09T01:00:00Z",
  expiresOn: "2026-12-16", decidedBy: null, decidedAt: null, decisionNote: null, resultId: null, basisHolds: true, basisNote: null, ...over
} as AiProposal);
const overview = (pending: AiProposal[] = [], recent: AiProposal[] = []): AiOverview =>
  ({ pending, riskFlags: [], interventionBasis: {}, recent, canApproveProjectItems: true });
const launch = { key: "MILESTONE_OVERDUE-上线", action: "本周完成上线里程碑验收确认", code: "MILESTONE_OVERDUE", alertTitle: "上线" };
const payment = { key: "PAYMENT_OVERDUE-上线", action: "本月跟进上线回款 376,225.80 元到账", code: "PAYMENT_OVERDUE", alertTitle: "上线" };

describe("AI 建议 under a pending item", () => {
  it("knows which suggestions were already submitted or approved", () => {
    expect(ui.suggestionState(launch, "SEY101", overview([proposal()]))).toBe("pending");
    expect(ui.suggestionState(launch, "SEY101", overview([], [proposal({ status: "approved" })]))).toBe("approved");
    expect(ui.suggestionState(launch, "SEY101", overview([], [proposal({ status: "rejected" })]))).toBeNull();
    expect(ui.suggestionState(launch, "OTHER1", overview([proposal()]))).toBeNull();
    expect(ui.suggestionState(payment, "SEY101", overview([proposal()]))).toBeNull();
  });

  it("only offers submission for suggestions with a rule alert to cite", () => {
    expect(ui.canSubmit(launch)).toBe(true);
    expect(ui.canSubmit({ ...launch, code: "AI_RISK" })).toBe(false);
    expect(ui.canSubmit({ ...launch, code: undefined })).toBe(false);
  });

  it("submits a suggestion as an intervention proposal citing its alert", () => {
    const draft = ui.defaultDraft(launch, "刘浪");
    expect(draft.title).toBe(launch.action);
    expect(draft.owner).toBe("刘浪");
    expect(draft.dueDate).toBe(ui.addDays(14));
    expect(draft.interventionType).toBe("schedule");
    expect(ui.defaultDraft(payment, "").interventionType).toBe("payment");
    expect(ui.interventionTypeFor("BUDGET_OVERRUN")).toBe("resource");
    expect(ui.interventionTypeFor("TIME_CONFIRMATION_GAP")).toBe("management");
    expect(ui.proposalFor("SEY101", launch, { ...draft, owner: "  " })).toMatchObject({
      kind: "intervention", project: "SEY101", title: launch.action, detail: "来自 AI 分析：上线", source: "projectAnalysis",
      owner: undefined, basis: [{ type: "alert", project: "SEY101", code: "MILESTONE_OVERDUE" }]
    });
  });

  it("groups a node's suggestions in one box, with the button on each row and submitted ones marked", () => {
    const html = renderToStaticMarkup(<ui.AiSuggestionBox suggestions={[launch, payment]} project="SEY101" owner="刘浪"
      overview={overview([proposal()])} selected={new Set([payment.key])} toggle={() => undefined} act={act} saving={false} />);
    expect(html).toContain("AI 建议 · 2 条");
    expect(html).toContain("已提交 · 等待批准");
    expect(html.match(/提交为干预建议/g)).toHaveLength(1);
    expect(html.match(/type="checkbox"/g)).toHaveLength(1);
    expect(html).toContain("checked");
  });

  it("shows suggestions read-only when the person cannot submit, and nothing when there are none", () => {
    const html = renderToStaticMarkup(<ui.AiSuggestionBox suggestions={[launch]} project="SEY101" owner="" overview={null}
      selected={new Set()} toggle={() => undefined} act={act} saving={false} />);
    expect(html).toContain(launch.action);
    expect(html).not.toContain("提交为干预建议");
    expect(html).not.toContain("checkbox");
    expect(renderToStaticMarkup(<ui.AiSuggestionBox suggestions={[]} project="SEY101" owner="" overview={null}
      selected={new Set()} toggle={() => undefined} act={act} saving={false} />)).toBe("");
  });
});
