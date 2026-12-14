import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { InvoiceNode, type InvoiceNodeOption } from "./InvoiceNode";
import type { FinanceInvoice } from "../types";

const node = (id: string, name: string, amount: string, status = "planned"): InvoiceNodeOption =>
  ({ payment_node_id: id, name, planned_amount: amount, status, planned_date: "2027-01-30" });
const nodes = [node("p1", "签订", "60000", "paid"), node("p2", "CRP测试", "80000"), node("p3", "上线验收", "60000")];
const invoice = (over: Partial<FinanceInvoice>): FinanceInvoice => ({
  invoice_key: "YKD108|2026-12-02|60000.00", line_id: "l1", invoice_date: "2026-12-02", listed: true, report_date: "2026-12-11",
  aging_label: "已结清", invoiced_amount: "60000.00", received_amount: "60000.00", outstanding_amount: "0.00", notes: null,
  basis: "ambiguous", payment_node_id: null, candidates: ["p1", "p3"], assignment_note: null, assigned_by: null, assigned_at: null, ...over });
const html = (over: Partial<FinanceInvoice>) =>
  renderToStaticMarkup(<InvoiceNode invoice={invoice(over)} nodes={nodes} saving={false} onAssign={async () => true} />);

describe("InvoiceNode (D105)", () => {
  it("asks which node when several have the amount and preselects none of them", () => {
    const page = html({});
    expect(page).toContain("有 2 个回款节点金额相符");
    expect(page).toContain('<option value="" disabled="" selected="">选择回款节点</option>');
    expect(page.indexOf("签订 ·")).toBeLessThan(page.indexOf('label="其他节点"'));
    expect(page.indexOf("CRP测试 ·")).toBeGreaterThan(page.indexOf('label="其他节点"'));
    expect(page).toContain("已到账 · 计划 2027-01-30");
    expect(page).toContain("不对应回款节点");
  });
  it("is one line with the reason once the node is known", () => {
    const page = html({ basis: "receipt", payment_node_id: "p1", candidates: [] });
    expect(page).toContain("<b>签订</b>（已按这张发票确认到账）");
    expect(page).toContain("改对应");
    expect(page).not.toContain("<form");
    expect(html({ basis: "manual", payment_node_id: "p3", candidates: [], assigned_by: "admin", assigned_at: "2026-12-14T08:00:00+00:00" }))
      .toContain("<b>上线验收</b>（手工对应 · admin 2026-12-14）");
    expect(html({ basis: "none", candidates: [] })).toContain("没有同额回款节点");
  });
});
