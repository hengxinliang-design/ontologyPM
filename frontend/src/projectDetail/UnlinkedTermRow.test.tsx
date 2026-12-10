import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it } from "vitest";
import type { ProjectDetail } from "../types";
import { linkCandidates, nextMilestoneDates, planTotals, unlinkedSequenceStart } from "./detailModel";
import type { Milestone, PaymentTerm } from "./detailModel";

// The date picker pulls in the API client, which reads the session from localStorage when loaded.
let UnlinkedTermRow: typeof import("./UnlinkedTermRow").UnlinkedTermRow;
beforeAll(async () => {
  (globalThis as unknown as { window: unknown }).window ??= { localStorage: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined } };
  ({ UnlinkedTermRow } = await import("./UnlinkedTermRow"));
});

// 待关联的回款约定（user 2026-12-10）. ZMJ179 on 2026-12-10: 启动 done, 上线 open, 验收 20% has no milestone.
const deadline = { urgency: "upcoming", days_remaining: 51, label: "还有 51 天" } as Milestone["deadline"];
const milestone = (id: string, seq: number, name: string, start: string, end: string, over: Partial<Milestone> = {}): Milestone => ({
  milestone_id: id, sequence_no: seq, name, planned_date: end, planned_start: start, planned_end: end, completed_date: null, status: "planned",
  owner: null, deliverable: null, is_payment_node: 1, payment_node_id: `p-${id}`, payment_term_id: `t-${id}`, payment_date: null, payment_amount: null,
  payment_status: null, confirmed_by: null, confirmed_at: null, deadline, ...over
});
const acceptance: PaymentTerm = { payment_term_id: "t3", name: "验收", payment_ratio: "20", planned_amount: "132521.20", linked_milestone_id: null, payment_node_id: null };
function zmj179(extra: Milestone[] = []): ProjectDetail {
  return {
    milestones: [
      milestone("m1", 1, "启动", "2026-10-15", "2026-11-15", { status: "completed", completed_date: "2026-11-20" }),
      milestone("m2", 2, "上线", "2026-12-31", "2027-01-30"),
      ...extra
    ],
    payment_nodes: [], todo_events: [],
    payment_terms: [
      { payment_term_id: "t-m1", name: "启动", payment_ratio: "50", planned_amount: "331303.00", linked_milestone_id: "m1", payment_node_id: "p-m1" },
      { payment_term_id: "t-m2", name: "上线", payment_ratio: "30", planned_amount: "198781.80", linked_milestone_id: "m2", payment_node_id: "p-m2" },
      acceptance
    ]
  } as unknown as ProjectDetail;
}
const money = (value: string | null) => `¥${value}`;
const noop = async () => true;

describe("unlinked payment terms in the plan", () => {
  it("offers only open milestones without a payment term to link to", () => {
    expect(linkCandidates(zmj179())).toEqual([]);
    const free = milestone("m3", 3, "试运行", "2027-02-01", "2027-02-28", { payment_term_id: null, payment_node_id: null, is_payment_node: 0 });
    const legacy = milestone("m4", 4, "旧回款", "2027-03-01", "2027-03-31", { payment_term_id: null });
    const done = milestone("m5", 5, "已完成", "2026-09-01", "2026-09-30", { payment_term_id: null, payment_node_id: null, status: "completed" });
    expect(linkCandidates(zmj179([free, legacy, done])).map(item => item.name)).toEqual(["试运行"]);
  });

  it("suggests dates after the last milestone and numbers the term after it", () => {
    expect(nextMilestoneDates(zmj179(), "2026-12-10")).toEqual({ start: "2027-01-31", end: "2027-03-02" });
    expect(nextMilestoneDates(zmj179(), "2027-02-15")).toEqual({ start: "2027-02-15", end: "2027-03-17" });
    expect(nextMilestoneDates({ milestones: [] } as unknown as ProjectDetail)).toEqual({ start: "", end: "" });
    expect(unlinkedSequenceStart(zmj179())).toBe(3);
  });

  it("counts the untracked amount in the totals", () => {
    expect(planTotals(zmj179()).untracked).toBeCloseTo(132521.20, 2);
  });

  it("shows the term as a node with add-and-link as the main action when nothing can be linked", () => {
    const html = renderToStaticMarkup(<UnlinkedTermRow term={acceptance} sequence={3} candidates={[]} suggested={{ start: "2027-01-31", end: "2027-03-02" }}
      money={money} saving={false} onCreate={noop} onLink={noop} onEdit={() => undefined} onRemove={() => undefined} />);
    expect(html).toContain("还没有里程碑，回款不会被跟踪");
    expect(html).toContain("待关联");
    expect(html).toContain("回款 20%");
    expect(html).toMatch(/class="button primary"[^>]*>添加「验收」里程碑并关联/);
    expect(html).toContain("没有未关联回款的里程碑");
    expect(html).toContain("编辑约定");
    expect(html).toContain("删除约定");
  });

  it("lists linkable milestones when there are some", () => {
    const free = milestone("m3", 3, "试运行", "2027-02-01", "2027-02-28", { payment_term_id: null, payment_node_id: null });
    const html = renderToStaticMarkup(<UnlinkedTermRow term={acceptance} sequence={3} candidates={[free]} suggested={{ start: "", end: "" }}
      money={money} saving={false} onCreate={noop} onLink={noop} onEdit={() => undefined} onRemove={() => undefined} />);
    expect(html).toContain("试运行 · 2027-02-01 至 2027-02-28");
    expect(html).toMatch(/class="button secondary"[^>]*>添加「验收」里程碑并关联/);
  });
});
