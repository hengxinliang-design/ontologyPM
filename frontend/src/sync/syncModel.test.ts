import { describe, expect, it } from "vitest";
import { ageText, costPeriodText, daysSince, isStale, latestByType, mergeHistory } from "./syncModel";
import type { CrmImportLog } from "../types";

const log = (log_id: number, data_type: CrmImportLog["data_type"], imported_at: string, inserted = 0, updated = 0, unchanged = 0): CrmImportLog => ({
  log_id, snapshot_id: log_id, data_type, filename: `${data_type}.xlsx`, parsed_rows: inserted + updated + unchanged, inserted_records: inserted, updated_records: updated, unchanged_records: unchanged, imported_at
});

describe("how old a source is", () => {
  const today = new Date(2026, 10, 30, 10, 0);
  it("counts calendar days, for dates and timestamps", () => {
    expect(daysSince("2026-11-27", today)).toBe(3);
    expect(daysSince(new Date(2026, 10, 19, 22, 5).toISOString(), today)).toBe(11);
    expect(daysSince(new Date(2026, 10, 30, 8, 0).toISOString(), today)).toBe(0);
    expect(ageText(0)).toBe("今天");
    expect(ageText(1)).toBe("昨天");
    expect(ageText(11)).toBe("11 天前");
  });

  it("marks a source older than a week", () => {
    expect(isStale(7)).toBe(false);
    expect(isStale(11)).toBe(true);
    expect(isStale(Number.NaN)).toBe(false);
  });
});

describe("uploads", () => {
  const crm = [log(3, "contract_order", "2026-11-20T10:00:00Z", 0, 4, 581), log(2, "sales_opportunity", "2026-11-19T22:05:14Z", 700), log(1, "contract_order", "2026-11-19T22:05:10Z", 585)];
  it("finds each CRM file type's newest upload", () => {
    expect(latestByType(crm).contract?.log_id).toBe(3);
    expect(latestByType(crm).opportunity?.log_id).toBe(2);
    expect(latestByType([]).contract).toBeUndefined();
  });

  it("puts CRM files and finance reports in one list, newest first, and leaves out zero counts", () => {
    const rows = mergeHistory(crm, [{ import_id: "f1", report_date: "2026-11-27", filename: "应收.xlsx", imported_at: "2026-11-28T05:43:32Z", imported_by: "test", line_count: 121, outstanding_total: "8882777.42" }]);
    expect(rows.map(r => r.source)).toEqual(["finance", "contract", "opportunity", "contract"]);
    expect(rows[0].result).toBe("截至 11-27 · 121 张发票 · 待收 ¥8,882,777.42");
    expect(rows[1].result).toBe("585 行 · 更新 4 · 无变化 581");
    expect(rows[2].result).toBe("700 行 · 新增 700");
  });

  it("lists the monthly cost sheets with the others (D95)", () => {
    const rows = mergeHistory(crm, [], [{ import_id: "c1", cutoff_date: "2026-09-30", filename: "成本.xlsx", imported_at: "2099-01-01T00:00:00Z", imported_by: "test", line_count: 3, cost_total: "1840077.51" }]);
    expect(rows[0]).toMatchObject({ source: "cost", file: "成本.xlsx", result: "截至 2026-09-30 · 3 个项目 · 已发生成本 ¥1,840,077.51" });
  });
  it("says what a cost upload did to its period (D106)", () => {
    const base = { cutoff_date: "2026-11-30", replaced: true, lines: 3, cost_total: "1", filename: "SEY.xlsx", codes: 3, matched_codes: 3,
      unmatched_codes: [], skipped_codes: [], warnings: [] };
    expect(costPeriodText({ ...base, replaced_codes: ["SEY101", "SEY103", "SEY104"], added_codes: [], kept_codes: ["YWS104"], period_lines: 4, period_cost_total: "2192134.84" }))
      .toBe("本期现有 4 个项目、已发生成本 ¥2,192,134.84：替换 3 个，其他 1 个保留不变（YWS104）");
    expect(costPeriodText({ ...base, replaced_codes: [], added_codes: ["YWS104"], kept_codes: [], period_lines: 1, period_cost_total: "133606.15" }))
      .toBe("本期现有 1 个项目、已发生成本 ¥133,606.15：新增 1 个");
  });
});
