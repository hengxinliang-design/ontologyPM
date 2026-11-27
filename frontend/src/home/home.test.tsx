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
    const html = renderToStaticMarkup(<home.Home canDepartment={false} canResource={false} onOpenProject={() => undefined}
      onOpenProjects={() => undefined} onOpenView={() => undefined} onAsk={() => undefined} />);
    expect(html).toContain("问 PM Assistant");
    expect(html).toContain("正在读取");
  });
});
