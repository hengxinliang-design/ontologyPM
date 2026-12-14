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

  it("shows every item in the full list, and says so when the list is cut", () => {
    const full = (workbench: import("./Home").Workbench) => renderToStaticMarkup(<home.FullQueue workbench={workbench} act={() => undefined} onBack={() => undefined} onOpenProjects={() => undefined} />);
    const html = full(board([item("critical", "A1"), item("warning", "B1"), item("info", "C1")]));
    for (const code of ["A1", "B1", "C1"]) expect(html).toContain(`${code} 事项`);
    expect(html).toContain("返回首页");
    expect(html).not.toContain("在项目管理中查看");
    expect(full(board([item("critical", "A1")], 4))).toContain("还有 3 件");
  });
});
