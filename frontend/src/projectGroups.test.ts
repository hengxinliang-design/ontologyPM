import { describe, expect, it } from "vitest";
import { groupTag, LIST_TABS } from "./projectGroups";

describe("project list groups (D90)", () => {
  it("has the four tabs in the order the user asked for", () => {
    expect(LIST_TABS).toEqual(["全部", "合同项目", "商机", "佣金其他"]);
  });
  it("tags every row that is not a contract project", () => {
    expect(groupTag({ master_category: "项目", opportunity_outcome: "won" })).toBeNull();
    expect(groupTag({ master_category: "商机", opportunity_outcome: "won" })?.text).toBe("已赢单 · 待合同");
    expect(groupTag({ master_category: "商机", opportunity_outcome: "open" })?.text).toBe("商机跟进中");
    expect(groupTag({ master_category: "商机", opportunity_outcome: "lost" })?.text).toBe("已丢单");
    expect(groupTag({ master_category: "商机", opportunity_outcome: "abandoned" })?.text).toBe("已放弃");
    expect(groupTag({ master_category: "软件佣金", opportunity_outcome: "won" })?.text).toBe("软件佣金");
  });
});
