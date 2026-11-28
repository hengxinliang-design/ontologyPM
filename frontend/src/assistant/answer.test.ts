import { describe, expect, it } from "vitest";
import { functionCount, historyGroup, isIncomplete, narrowerQuestions, projectCodes, questionBefore, sourceLabel, splitAnswer, STARTER_GROUPS } from "./answer";

// The saved XHC answer (preview data, 2026-11-23), shortened.
const answer = `## 结论

客户 **XHC 名下当前共有 2 个项目**：
1. **XHC101** 整体健康。
2. **XHC202** 财务已闭环。

---

## 数据明细

| 项目 | 合同额 |
|---|---:|
| XHC101 | 2,339,897.00 元 |

## 建议的下一步

1. XHC101：准备 CRP 验收。

## 依据

- \`projectList(query="XHC")\`：返回客户 XHC 的项目台账。`;

describe("PM Assistant answers", () => {
  it("puts the conclusion apart, folds the model's own 依据, and keeps everything else", () => {
    const parts = splitAnswer(answer);
    expect(parts.conclusion).toContain("XHC 名下当前共有 2 个项目");
    expect(parts.conclusion).not.toContain("---");
    expect(parts.body).toContain("## 数据明细");
    expect(parts.body).toContain("## 建议的下一步");
    expect(parts.body).not.toContain("## 结论");
    expect(parts.basis).toContain("projectList");
    expect(splitAnswer("WDR101 预算偏紧。")).toEqual({ conclusion: null, body: "WDR101 预算偏紧。", basis: null });
  });

  it("recognises an answer the server cut short and offers narrower questions", () => {
    const messages = [
      { role: "user" as const, content: "针对XHC这个客户的项目，目前项目运营情况如何？" },
      { role: "assistant" as const, content: answer },
      { role: "user" as const, content: "当前存在风险的项目哪些？请标识出来" },
      { role: "assistant" as const, content: "（查询步骤较多，以上是已取得资料的结论；请缩小问题范围后再问。）" },
    ];
    expect(isIncomplete(messages[3])).toBe(true);
    expect(isIncomplete(messages[1])).toBe(false);
    expect(narrowerQuestions(messages, 3)).toEqual(["只看风险等级为严重的项目", "XHC101 有哪些风险？", "我负责的项目有哪些需要处理？"]);
    expect(questionBefore(messages, 3)).toBe("当前存在风险的项目哪些？请标识出来");
  });

  it("finds the project codes an answer names and words its sources", () => {
    expect(projectCodes(answer)).toEqual(["XHC101", "XHC202"]);
    expect(projectCodes("CRM 和 ERP 没有代码")).toEqual([]);
    expect(sourceLabel("函数 项目台账（projectList）")).toBe("项目台账");
    expect(sourceLabel("对象 项目")).toBe("项目（对象）");
    expect(functionCount(["函数 项目台账（projectList）", "对象 项目"])).toBe(1);
  });

  it("groups history by day and uses today's terms in the starter questions", () => {
    const now = new Date("2026-11-28T10:00:00+08:00");
    expect(historyGroup("2026-11-28T01:00:00Z", now)).toBe("今天");
    expect(historyGroup("2026-11-23T02:54:12Z", now)).toBe("本周");
    expect(historyGroup("2026-10-01T00:00:00Z", now)).toBe("更早");
    expect(STARTER_GROUPS.flatMap(group => group.questions).join("")).not.toContain("待回款");
  });
});
