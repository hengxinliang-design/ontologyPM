import { describe, expect, it } from "vitest";
import type { CrmLatestChange } from "../types";
import { crmChangeLine, fieldText } from "./crmChange";

// Real changes of the 2026-12-07 uploads (APH160 contract, GAC13U contract + 商机), reduced to what the row reads.
const aph160: CrmLatestChange = {
  kind: "updated", changed_at: "2026-12-06T22:32:42-05:00", summary: "合同：回款金额、状态",
  fields: [
    { data_type: "contract_order", field: "received_amount", label: "回款金额", before_amount: "0.00", after_amount: "81072.50" },
    { data_type: "contract_order", field: "status", label: "状态", before: "执行中", after: "结束" },
  ],
};

describe("CRM 有更新 line", () => {
  it("words each field, amounts in 万 and hidden ones by name only", () => {
    expect(fieldText(aph160.fields[0])).toBe("回款金额 0.00 万 → 8.11 万");
    expect(fieldText({ ...aph160.fields[0], before_amount: null, after_amount: null })).toBe("回款金额");
    expect(fieldText({ data_type: "sales_opportunity", field: "probability", label: "可能性", before: 60, after: 100 })).toBe("可能性 60% → 100%");
    expect(fieldText({ data_type: "sales_opportunity", field: "source_updated_at", label: "CRM 更新时间", before: "2026-11-02", after: "2026-11-30" })).toBe("CRM 更新时间");
    expect(fieldText({ data_type: "contract_order", field: "project_number", label: "项目编号", before: null, after: "HDS101" })).toBe("项目编号 空 → HDS101");
  });

  it("puts 新增 and the changed fields of each kind on one line, the rest in the tooltip", () => {
    const line = crmChangeLine(aph160);
    expect(line.tag).toBe("更新");
    expect(line.short).toBe("合同：回款金额 0.00 万 → 8.11 万、状态 执行中 → 结束");
    const gac: CrmLatestChange = {
      kind: "updated", changed_at: "2026-12-06T22:32:47-05:00", summary: "新增合同；商机：签约 / 预计签单日期、可能性、状态、CRM 更新时间",
      fields: [
        { data_type: "sales_opportunity", field: "signed_at", label: "签约 / 预计签单日期", before: "2026-12-08", after: "2026-12-07" },
        { data_type: "sales_opportunity", field: "probability", label: "可能性", before: 60, after: 100 },
        { data_type: "sales_opportunity", field: "status", label: "状态", before: "跟踪", after: "成功" },
      ],
    };
    const both = crmChangeLine(gac);
    expect(both.short).toBe("新增合同；商机：签约 / 预计签单日期 2026-12-08 → 2026-12-07、可能性 60% → 100% 等 3 项");
    expect(both.full).toContain("状态 跟踪 → 成功");
    expect(crmChangeLine({ kind: "new", changed_at: gac.changed_at, summary: "新增合同", fields: [] }))
      .toMatchObject({ tag: "新增", short: "新增合同" });
  });
});
