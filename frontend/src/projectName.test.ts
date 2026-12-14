import { describe, expect, it } from "vitest";
import { displayProjectName, shortProjectName } from "./projectName";

describe("project names", () => {
  it("drops the project code the CRM subject starts with", () => {
    expect(displayProjectName("SEY101", "SEY101-图达通智能科技（苏州）有限公司ERP项目")).toBe("图达通智能科技（苏州）有限公司ERP项目");
    expect(displayProjectName("A01", "A01")).toBe("A01");
  });
  it("shortens by dropping the company-form words only", () => {
    expect(shortProjectName("SEY101", "SEY101-图达通智能科技（苏州）有限公司ERP项目")).toBe("图达通智能科技（苏州）ERP项目");
    expect(shortProjectName("ANK130", "ANK130-安徽安凯汽车股份有限公司ERP升级及SRM（技术服务公司）实施项目")).toBe("安徽安凯汽车ERP升级及SRM（技术服务公司）实施项目");
    expect(shortProjectName("TPL128", "TPL128-天津鹏翎集团股份有限公司天津工厂项目")).toBe("天津鹏翎集团天津工厂项目");
    expect(shortProjectName("X1", "X1-有限公司")).toBe("有限公司");
  });
});
