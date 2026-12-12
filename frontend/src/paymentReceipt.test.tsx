import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it } from "vitest";

type Receipt = typeof import("./paymentReceipt");
let PaymentFollowUpNote: typeof import("./department/DepartmentOperations")["PaymentFollowUpNote"];
let CrmReceiptNote: Receipt["CrmReceiptNote"], ReceiptForm: Receipt["ReceiptForm"], receiptShortfall: Receipt["receiptShortfall"];
let NodeHistory: Receipt["NodeHistory"], nodeTimeline: Receipt["nodeTimeline"], CorrectionForm: Receipt["CorrectionForm"];
beforeAll(async () => {
  (globalThis as unknown as { window: unknown }).window ??= { localStorage: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined } };
  ({ PaymentFollowUpNote } = await import("./department/DepartmentOperations"));
  ({ CrmReceiptNote, ReceiptForm, receiptShortfall, NodeHistory, nodeTimeline, CorrectionForm } = await import("./paymentReceipt"));
});

const money = (value: string | null) => (value == null ? "—" : `¥${Number(value).toLocaleString("en-US", { minimumFractionDigits: 2 })}`);
const noop = () => undefined;

// D71 (user 2026-11-23): the customer may pay part of a node; the shortfall is followed up with an expected date.
describe("部分到账", () => {
  it("works out what would still be missing", () => {
    expect(receiptShortfall("74950.00", "50000")).toBe(24950);
    expect(receiptShortfall("74950.00", "74950.00")).toBe(0);
    expect(receiptShortfall("74950.00", "80000")).toBe(-5050);
    expect(receiptShortfall(null, "1")).toBeNull();
  });

  it("starts as a full receipt of what is outstanding, with no shortfall date asked", () => {
    const html = renderToStaticMarkup(<ReceiptForm outstanding="74950.00" today="2026-11-23" saving={false} money={money} onSubmit={noop} onCancel={noop} />);
    expect(html).toContain('value="74950.00"');
    expect(html).toContain("全部到账（¥74,950.00），确认后锁定");
    expect(html).not.toContain("缺口预计到账日期");
  });
});

// D72 (user 2026-11-23): CRM is the record, updated later by hand; a difference is a reminder, both ways.
describe("CRM 回款比对", () => {
  it("says which side is behind, with the figures", () => {
    const behind = renderToStaticMarkup(<CrmReceiptNote check="crm_behind" difference="74950.00" crmReceived="0.00" money={money} />);
    expect(behind).toContain("系统多于 CRM");
    expect(behind).toContain("系统确认到账 ¥74,950.00，CRM 已回款 ¥0.00，相差 ¥74,950.00");
    const system = renderToStaticMarkup(<CrmReceiptNote check="system_behind" difference="-25050.00" crmReceived="100000.00" money={money} />);
    expect(system).toContain("系统未确认到账");
    expect(system).toContain("相差 ¥25,050.00");
  });

  it("is silent when they agree or there are no payment nodes, and drops the figures without finance access", () => {
    expect(renderToStaticMarkup(<CrmReceiptNote check="matched" difference="0.00" crmReceived="1" money={money} />)).toBe("");
    expect(renderToStaticMarkup(<CrmReceiptNote check={null} money={money} />)).toBe("");
    const masked = renderToStaticMarkup(<CrmReceiptNote check="crm_behind" difference={null} crmReceived={null} money={money} />);
    expect(masked).toContain("系统多于 CRM");
    expect(masked).not.toContain("¥");
  });
});

describe("部门回款跟进", () => {
  it("totals the shortfalls and counts the CRM differences", () => {
    const html = renderToStaticMarkup(<PaymentFollowUpNote followUp={{ shortfall_amount: "249500.00", shortfall_projects: 3, overdue_shortfall_projects: 1, crm_difference_projects: 5 }} />);
    expect(html).toContain("部分到账缺口 ¥25 万（3 个项目，1 个已过预计到账日期）");
    expect(html).toContain("5 个项目的系统确认与 CRM 回款不一致（提醒）");
    expect(renderToStaticMarkup(<PaymentFollowUpNote followUp={{ shortfall_amount: "0", shortfall_projects: 0, overdue_shortfall_projects: 0, crm_difference_projects: 0 }} />)).toBe("");
  });
});

// D103 (user 2026-12-12, SEY101 上线): finance invoiced 376,225.80, the customer paid half; every step stays on record.
describe("回款过程", () => {
  const receipts = [
    { receipt_id: "r1", amount: "188112.90", received_on: "2026-12-04", source: "financeReport" as const, finance_report_date: "2026-12-04",
      shortfall_after: "188112.90", confirmed_by: "刘浪", confirmed_at: "2026-12-12T10:00:00", notes: null },
    { receipt_id: "r2", amount: "188112.90", received_on: "2027-01-20", source: "manual" as const, finance_report_date: null,
      shortfall_after: "0.00", confirmed_by: "刘浪", confirmed_at: "2027-01-21T09:00:00", notes: null },
  ];
  const changes = [
    { change_id: "c1", from_date: null, to_date: "2026-12-31", shortfall_amount: "188112.90", reason: "部分到账 188112.90 元（2026-12-04）",
      changed_by: "刘浪", changed_at: "2026-12-12T10:00:00" },
    { change_id: "c2", from_date: "2026-12-31", to_date: "2027-01-31", shortfall_amount: "188112.90", reason: "客户改期", changed_by: "刘浪",
      changed_at: "2026-12-28T15:00:00" },
  ];

  it("tells receipts and shortfall dates in the order they happened", () => {
    expect(nodeTimeline(receipts, changes, money).map(line => line.text)).toEqual([
      "到账 ¥188,112.90", "缺口 ¥188,112.90 预计 2026-12-31 到账", "缺口预计 2026-12-31 → 2027-01-31", "到账 ¥188,112.90"]);
    const [first, , moved, last] = nodeTimeline(receipts, changes, money);
    expect(first.detail).toBe("剩余缺口 ¥188,112.90 · 按财务周报（2026-12-04 周报） · 刘浪");
    expect(moved.detail).toBe("缺口 ¥188,112.90 · 客户改期 · 刘浪");
    expect(last.detail).toBe("全部到账 · 手工确认 · 刘浪");
  });

  it("folds the record to one line, and shows nothing for a node without any", () => {
    const html = renderToStaticMarkup(<NodeHistory receipts={receipts} changes={changes} money={money} />);
    expect(html).toContain("<details");
    expect(html).toContain("回款过程 · 2 次到账 · 2 次缺口日期");
    expect(renderToStaticMarkup(<NodeHistory receipts={[]} changes={[]} money={money} />)).toBe("");
  });

  it("prefills the amount and date from finance's report and says so", () => {
    const html = renderToStaticMarkup(<ReceiptForm outstanding="376225.80" today="2026-12-12" saving={false} money={money} onSubmit={noop}
      onCancel={noop} finance={{ amount: "188112.90", reportDate: "2026-12-04" }} />);
    expect(html).toContain('value="188112.90"');
    expect(html).toContain("2026/12/04");
    expect(html).toContain("按 2026-12-04 财务周报预填");
    expect(html).toContain("部分到账：缺口 ¥188,112.90 将纳入跟踪");
  });
});

// D104 (user 2026-12-12, 新宏昌 XHC101): 蓝图款 467,979.40 was confirmed in full; CRM shows 350,000 of it.
describe("更正到账", () => {
  it("starts from what CRM would cover and says how it was worked out", () => {
    const html = renderToStaticMarkup(<CorrectionForm planned="467979.40" current="467979.40" suggested="350000.00" today="2026-12-12"
      saving={false} money={money} onSubmit={noop} onCancel={noop} />);
    expect(html).toContain("按 CRM 已回款依次分配推算的应到账 ¥350,000.00");
    expect(html).toContain('value="350000.00"');
    expect(html).toContain("更正后缺口 ¥117,979.40，纳入跟踪；原到账记录保留");
    expect(html).toContain("缺口预计到账日期");
  });

  it("asks for the amount when nothing is suggested", () => {
    const html = renderToStaticMarkup(<CorrectionForm planned="74950.00" current="74950.00" today="2026-12-12" saving={false} money={money}
      onSubmit={noop} onCancel={noop} />);
    expect(html).toContain("当前已到账 ¥74,950.00，填写实际到账的累计金额");
    expect(html).not.toContain("按 CRM");
  });

  it("shows a correction in the record as its own line, not as a payment", () => {
    const receipts = [
      { receipt_id: "r1", amount: "467979.40", received_on: "2026-11-20", source: "manual" as const, finance_report_date: null,
        shortfall_after: "0.00", confirmed_by: "于爱华", confirmed_at: "2026-11-20T03:37:12", notes: null },
      { receipt_id: "r2", amount: "-117979.40", received_on: "2026-12-12", source: "correction" as const, finance_report_date: null,
        shortfall_after: "117979.40", confirmed_by: "于爱华", confirmed_at: "2026-12-12T10:00:00", notes: "按 CRM 核对，客户只付 35 万" },
    ];
    const lines = nodeTimeline(receipts, [], money);
    expect(lines.map(line => line.text)).toEqual(["到账 ¥467,979.40", "更正 ¥-117,979.40"]);
    expect(lines[1].detail).toBe("更正后缺口 ¥117,979.40 · 按 CRM 核对，客户只付 35 万 · 于爱华");
    expect(renderToStaticMarkup(<NodeHistory receipts={receipts} changes={[]} money={money} />)).toContain("回款过程 · 1 次到账 · 1 次更正");
  });
});

