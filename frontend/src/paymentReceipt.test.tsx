import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it } from "vitest";

type Receipt = typeof import("./paymentReceipt");
let PaymentFollowUpNote: typeof import("./department/DepartmentOperations")["PaymentFollowUpNote"];
let CrmReceiptNote: Receipt["CrmReceiptNote"], ReceiptForm: Receipt["ReceiptForm"], receiptShortfall: Receipt["receiptShortfall"];
beforeAll(async () => {
  (globalThis as unknown as { window: unknown }).window ??= { localStorage: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined } };
  ({ PaymentFollowUpNote } = await import("./department/DepartmentOperations"));
  ({ CrmReceiptNote, ReceiptForm, receiptShortfall } = await import("./paymentReceipt"));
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
    expect(behind).toContain("CRM 尚未更新");
    expect(behind).toContain("系统确认到账 ¥74,950.00，CRM 已回款 ¥0.00，相差 ¥74,950.00");
    const system = renderToStaticMarkup(<CrmReceiptNote check="system_behind" difference="-25050.00" crmReceived="100000.00" money={money} />);
    expect(system).toContain("系统未确认到账");
    expect(system).toContain("相差 ¥25,050.00");
  });

  it("is silent when they agree or there are no payment nodes, and drops the figures without finance access", () => {
    expect(renderToStaticMarkup(<CrmReceiptNote check="matched" difference="0.00" crmReceived="1" money={money} />)).toBe("");
    expect(renderToStaticMarkup(<CrmReceiptNote check={null} money={money} />)).toBe("");
    const masked = renderToStaticMarkup(<CrmReceiptNote check="crm_behind" difference={null} crmReceived={null} money={money} />);
    expect(masked).toContain("CRM 尚未更新");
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
