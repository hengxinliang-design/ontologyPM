import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it } from "vitest";
// api.ts reads window.localStorage when loaded, so the page is imported after a stub.
let DataMaintenancePage: typeof import("./DataMaintenancePage")["DataMaintenancePage"];
beforeAll(async () => {
  (globalThis as unknown as { window: unknown }).window ??= { localStorage: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined } };
  ({ DataMaintenancePage } = await import("./DataMaintenancePage"));
});
import type { SyncStatus } from "../types";

const sync = {
  status: "succeeded", last_success_at: "2026-11-19T22:05:14-05:00", next_scheduled_at: "", timezone: "America/Detroit",
  source_stats: { contract_order: 585, sales_opportunity: 700 }, output_stats: { contract_order: 585, sales_opportunity: 700 },
  validation: { complete: true, merged_opportunities: 376, cross_type_duplicate_project_ids: 0 }
} as SyncStatus;
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

describe("项目/商机数据维护 (v1.59)", () => {
  it("shows one row per source with what it feeds, the counts and its own upload", () => {
    const html = text(renderToStaticMarkup(<DataMaintenancePage sync={sync} refresh={async () => undefined} reportError={() => undefined} openWorktime={() => undefined} />));
    expect(html).toContain("合同 / 订单");
    expect(html).toContain("585 条合同");
    expect(html).toContain("700 条商机，376 条已转项目");
    expect(html).toContain("财务应收周报");
    expect(html).toContain("上传合同文件");
    expect(html).toContain("去员工工时数据导入");
    expect(html).toContain("项目详情 · 应收账款");
  });

  it("says the worktime row needs the 员工工时数据 menu instead of loading forever", () => {
    const html = text(renderToStaticMarkup(<DataMaintenancePage sync={sync} refresh={async () => undefined} reportError={() => undefined} canSeeWorktime={false} />));
    expect(html).toContain("需要员工工时数据权限才能查看");
    expect(html).not.toContain("正在读取");
    expect(html).not.toContain("去员工工时数据导入");
  });
});
