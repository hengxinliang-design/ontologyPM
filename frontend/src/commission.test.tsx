import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it } from "vitest";
import { MaintenanceArea } from "./commission";

let CommissionShare: typeof import("./department/DepartmentOperations")["CommissionShare"];
beforeAll(async () => {
  (globalThis as unknown as { window: unknown }).window ??= { localStorage: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined } };
  ({ CommissionShare } = await import("./department/DepartmentOperations"));
});

// D70 (user 2026-11-23): 软件佣金 projects are not maintained, and their money still counts in the department.
describe("软件佣金项目", () => {
  it("folds the maintenance sections of a commission project into one closed line", () => {
    const html = renderToStaticMarkup(<MaintenanceArea commission><section>项目基础配置</section></MaintenanceArea>);
    expect(html).toMatch(/^<details class="[^"]*commission-maintenance"/);
    expect(html).not.toContain("open");
    expect(html).toContain("软件佣金项目不需要维护");
  });

  it("leaves a normal project's maintenance sections as they are", () => {
    expect(renderToStaticMarkup(<MaintenanceArea commission={false}><section>项目基础配置</section></MaintenanceArea>))
      .toBe("<section>项目基础配置</section>");
  });

  it("says how much of a department figure is commission, and nothing when there is none", () => {
    expect(renderToStaticMarkup(<CommissionShare amount="1230000.00" />)).toContain("其中软件佣金 ¥123 万");
    expect(renderToStaticMarkup(<CommissionShare amount="0.00" />)).toBe("");
    expect(renderToStaticMarkup(<CommissionShare amount={null} />)).toBe("");
  });
});
