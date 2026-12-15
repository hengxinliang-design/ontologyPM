import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it } from "vitest";
import type { PlanCompletion } from "../department/types";

type HomeModule = typeof import("./Home");
let home: HomeModule;
beforeAll(async () => {
  (globalThis as unknown as { window: unknown }).window ??= { localStorage: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined } };
  home = await import("./Home");
});

const kpi = (overrides: Partial<PlanCompletion>): PlanCompletion =>
  ({ label: "合同额", measure: "cumulative", actual: "1", target: "2", completion_percent: 50, time_progress_percent: 91.67, status: "on_track", ...overrides });

// D73 (user 2026-11-27): the home page says what needs attention today and how the year stands against time.
describe("首页", () => {
  it("names the day and the data's dates the way people read them", () => {
    expect(home.dayLabel("2026-11-27")).toBe("11 月 27 日，星期五");
    expect(home.shortDay("2026-10-31")).toBe("10 月 31 日");
    expect(home.shortDay(null)).toBeNull();
    expect(home.wan("21408025.50")).toBe("2,140.8 万");
  });

  it("says whether a target keeps up with time, and how far behind it is", () => {
    expect(home.kpiStatus(kpi({ completion_percent: 99.53 }))).toEqual({ text: "完成 99.5%，进度正常", tone: "good" });
    expect(home.kpiStatus(kpi({ completion_percent: 58.64, status: "behind", lag_points: 33.03 }))).toEqual({ text: "完成 58.6%，落后 33.0 个百分点", tone: "behind" });
    expect(home.kpiStatus(kpi({ actual: null, status: "no_data", completion_percent: null }))).toEqual({ text: "尚未录入", tone: "muted" });
  });

  it("renders its frame before the data arrives", () => {
    const html = renderToStaticMarkup(<home.Home canDepartment={false} canResource={false} showAll={false} setShowAll={() => undefined} onOpenProject={() => undefined}
      onOpenProjects={() => undefined} onOpenView={() => undefined} onAsk={() => undefined} />);
    expect(html).toContain("问 PM Assistant");
    expect(html).toContain("正在读取");
  });

  // User 2026-12-14: the home page shows 严重 only; everything else is one click away, and nothing is dropped.
  const item = (severity: "critical" | "warning" | "info", code: string) => ({ severity, kind: "project" as const, project_number: code,
    title: `${code} 事项`, detail: "", alert_count: 1, action: { view: "project" as const, project_number: code } });
  const board = (items: ReturnType<typeof item>[], total = items.length) => ({ items, total_items: total,
    severity_counts: { critical: items.filter(i => i.severity === "critical").length, warning: items.filter(i => i.severity === "warning").length,
      info: items.filter(i => i.severity === "info").length } }) as unknown as import("./Home").Workbench;
  const queue = (workbench: import("./Home").Workbench) => renderToStaticMarkup(<home.CriticalQueue workbench={workbench} act={() => undefined} onShowAll={() => undefined} />);

  it("lists only critical items and says how many others there are", () => {
    const html = queue(board([item("critical", "A1"), item("warning", "B1"), item("warning", "B2"), item("info", "C1")]));
    expect(html).toContain("A1 事项");
    expect(html).not.toContain("B1 事项");
    expect(html).toContain("另有 2 件关注、1 件提醒");
    expect(html).toContain("查看详情");
  });

  it("counts critical items beyond the home page's rows, and has no link when nothing is left", () => {
    expect(queue(board(Array.from({ length: 10 }, (_, i) => item("critical", `A${i}`))))).toContain("另有 2 件严重");
    expect(queue(board([item("critical", "A1")]))).not.toContain("查看详情");
    expect(queue(board([item("warning", "B1")]))).toContain("没有严重事项");
  });

  it("shows a project's issue, what else is wrong and the number behind it side by side", () => {
    const sey = { ...item("critical", "SEY101"), subject: "SEY101-图达通智能科技（苏州）有限公司ERP项目", issue: "月结回款已延期 44 天", note: "工时超预算 253.75 人天" };
    const html = queue(board([{ ...sey, figure: { amount: "125408.60", person_days: null, label: "未确认到账" } } as typeof sey]));
    expect(html).toContain("图达通智能科技（苏州）ERP项目</strong>");
    expect(html).toContain('title="图达通智能科技（苏州）有限公司ERP项目"');
    for (const text of ["月结回款已延期 44 天", "工时超预算 253.75 人天", "¥125,408.60", "未确认到账"]) expect(html).toContain(text);
    expect(queue(board([{ ...sey, figure: { amount: null, person_days: "27.25", label: "超出预算" } } as typeof sey]))).toContain("27.25 人天");
    expect(queue(board([{ ...sey, figure: null } as typeof sey])), "no finance access: no number").not.toContain("¥");
  });

  it("flags hours that are more than a month behind", () => {
    expect(home.worktimeLag("2026-10-31", "2026-12-14")).toBe(44);
    expect(home.worktimeLag("2026-11-30", "2026-12-14")).toBeNull();
    expect(home.worktimeLag(null, "2026-12-14")).toBeNull();
  });

  it("lists only what setup still lacks, largest first, with equal start and end dates as one line", () => {
    const row = (requirement: string, missing: number) => ({ requirement, label: requirement, applicable: 800, maintained: 800 - missing, missing });
    const rows = [row("setContractType", 743), row("setPlannedPersonDays", 0), row("setPlannedStart", 396), row("setPlannedEnd", 396), row("planMilestones", 745)];
    expect(home.setupGaps(rows)).toEqual([{ label: "里程碑计划", missing: 745 }, { label: "项目类型", missing: 743 }, { label: "计划起止日期", missing: 396 }]);
    expect(home.setupGaps([row("setPlannedStart", 5), row("setPlannedEnd", 3)]).map(gap => gap.label)).toEqual(["计划开始日期", "计划结束日期"]);
  });

  it("says in one line who needs no baseline (D70, D108)", () => {
    const setup = { total: 600, complete: 10, commission_projects: 86, no_workload_projects: 47, requirements: [] };
    expect(home.noBaselineNote(setup)).toBe("另有 86 个软件佣金项目、47 个不产生工作量的销售类项目不需要录入基线");
    expect(home.noBaselineNote({ ...setup, commission_projects: 0 })).toBe("另有 47 个不产生工作量的销售类项目不需要录入基线");
    expect(home.noBaselineNote({ ...setup, commission_projects: 0, no_workload_projects: 0 })).toBeNull();
  });

  it("shows every item in the full list, and says so when the list is cut", () => {
    const full = (workbench: import("./Home").Workbench) => renderToStaticMarkup(<home.FullQueue workbench={workbench} act={() => undefined} onBack={() => undefined} onOpenProjects={() => undefined} />);
    const html = full(board([item("critical", "A1"), item("warning", "B1"), item("info", "C1")]));
    for (const code of ["A1", "B1", "C1"]) expect(html).toContain(`${code} 事项`);
    expect(html).toContain("返回首页");
    expect(html).not.toContain("在项目管理中查看");
    expect(full(board([item("critical", "A1")], 4))).toContain("还有 3 件");
  });
});
