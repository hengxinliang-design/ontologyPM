import { describe, expect, it } from "vitest";
import type { CrmRecord } from "../types";
import { contractTotals, countBy, filterRecords, isStale, pipeline, receivedShare, stageLabel, yuan, type CrmFilters } from "./crmModel";

const money = (amount: string) => ({ amount, currency: "CNY" as const, display: amount });
const record = (values: Partial<CrmRecord>): CrmRecord => ({ record_id: Math.random().toString(36), data_type: "contract_order", project_number: null, subject: "",
  customer: null, category: null, signed_at: null, total_amount: null, received_amount: null, invoiced_amount: null, owner: "Li Qiang", probability: null,
  sales_stage: null, status: null, source_updated_at: null, merged_from_opportunity: false, updated_at: "", ...values }) as CrmRecord;

const today = "2026-11-28";
const none: CrmFilters = { status: "", owner: "", year: "", stage: "", query: "", flag: "" };
const records = [
  record({ project_number: "HJA213", subject: "HJA213-鸿基伟业", status: "执行中", signed_at: "2026-11-16", total_amount: money("222156.92"), received_amount: money("66297.47"), invoiced_amount: money("222156.92") }),
  record({ project_number: "ZMJ113", status: "执行中", signed_at: "2026-11-10", total_amount: money("24910"), received_amount: money("0"), invoiced_amount: money("0") }),
  record({ project_number: "OLD101", status: "结束", signed_at: "2019-05-01", total_amount: money("100000.00") }),
  record({ data_type: "sales_opportunity", project_number: "CFT116", status: "跟踪", signed_at: "2026-09-30", sales_stage: "项目立项50%", probability: 90, total_amount: money("500000.00"), source_updated_at: "2026-09-22" }),
  record({ data_type: "sales_opportunity", project_number: "APH452", status: "跟踪", signed_at: "2026-12-30", sales_stage: "商务谈判70%", probability: 70, total_amount: money("400000.00"), source_updated_at: "2025-12-09", owner: "Tao Jun" }),
  record({ data_type: "sales_opportunity", project_number: "BTZ101", status: "跟踪", signed_at: "2028-08-30", sales_stage: "项目信息0%", probability: 0, source_updated_at: "2026-03-12" }),
  record({ data_type: "sales_opportunity", project_number: "WON101", status: "成功", signed_at: "2026-01-10", sales_stage: "合同签约100%" }),
];

describe("CRM 数据查询", () => {
  it("formats CRM's raw amounts the same way", () => {
    expect(yuan(money("24910"))).toBe("¥24,910.00");
    expect(yuan(money("800000.00"))).toBe("¥800,000.00");
    expect(yuan(null)).toBe("—");
    expect(stageLabel("项目立项50%")).toBe("项目立项 50%");
  });

  it("counts the statuses CRM really uses for each kind of record", () => {
    expect(countBy(records, "contract_order")).toEqual({ total: 3, statuses: [{ status: "执行中", count: 2 }, { status: "结束", count: 1 }] });
    expect(countBy(records, "sales_opportunity").statuses).toEqual([{ status: "跟踪", count: 3 }, { status: "成功", count: 1 }]);
  });

  it("lists contracts newest first and open opportunities by expected date, with the flags", () => {
    expect(filterRecords(records, "contract_order", { ...none, status: "执行中" }, today).map(row => row.project_number)).toEqual(["HJA213", "ZMJ113"]);
    expect(filterRecords(records, "contract_order", { ...none, year: "2019" }, today).map(row => row.project_number)).toEqual(["OLD101"]);
    expect(filterRecords(records, "sales_opportunity", { ...none, status: "跟踪" }, today).map(row => row.project_number)).toEqual(["CFT116", "APH452", "BTZ101"]);
    expect(filterRecords(records, "sales_opportunity", { ...none, status: "跟踪", flag: "past_due" }, today).map(row => row.project_number)).toEqual(["CFT116"]);
    expect(filterRecords(records, "sales_opportunity", { ...none, query: "aph" }, today).map(row => row.project_number)).toEqual(["APH452"]);
    expect(isStale(records[4], today)).toBe(true);
    expect(isStale(records[3], today)).toBe(false);
  });

  it("adds up contract amounts and the open pipeline", () => {
    const totals = contractTotals(records.slice(0, 2));
    expect(totals).toEqual({ count: 2, total: 247066.92, invoiced: 222156.92, received: 66297.47 });
    expect(receivedShare(records[0])).toBeCloseTo(29.8, 1);
    const open = pipeline(records, today);
    expect(open.stages).toEqual([{ stage: "项目信息0%", count: 1 }, { stage: "项目立项50%", count: 1 }, { stage: "商务谈判70%", count: 1 }]);
    expect(open.amount).toBe(900000);
    expect(open.weighted).toBe(730000);
    expect([open.pastDue, open.stale]).toEqual([1, 2]);
  });
});
