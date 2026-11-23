import type { ReactNode } from "react";

/** D70: a 软件佣金 project needs no maintenance, so its maintenance sections fold into one closed line. */
export function MaintenanceArea({ commission, children }: { commission: boolean; children: ReactNode }) {
  if (!commission) return <>{children}</>;
  return <details className="detail-section collapsible commission-maintenance">
    <summary><div><h3>维护区</h3><small>软件佣金项目不需要维护投入、里程碑和管理干预；展开可查看或补录</small></div><span className="collapsible-toggle" /></summary>
    {children}
  </details>;
}
