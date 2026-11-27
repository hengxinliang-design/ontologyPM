"""The home page's work queue (requirements baseline D73, ontology 9.3.0, user 2026-11-27).

The home page answers one question: what needs attention today. It reads the facts the ontology already derives —
each project's anomaly alerts (D3), the CRM receipt check (D72), the maintenance checklists (§5) — and orders them;
it decides nothing new. One project with several alerts is one item, led by its most pressing alert, so the queue
stays a list of things to open, not of symptoms. Alerts that are the same everywhere (missing maintenance, hours the
customer has not confirmed) are counted once instead of listed per project.
"""
from __future__ import annotations

from decimal import Decimal, InvalidOperation
from typing import Any

SEVERITY_ORDER = {"critical": 0, "warning": 1, "info": 2}
# Which alert leads a project's item: money and dates overdue first, then budget, then the softer reminders.
ALERT_PRIORITY = ("PAYMENT_DUE", "MILESTONE_DUE", "BUDGET_OVERRUN", "PAYMENT_SHORTFALL", "INTERVENTION_OVERDUE",
                  "AI_RISK_FLAG", "BUDGET_NEAR_LIMIT", "AI_PROPOSAL_PENDING")
# Counted once on the page rather than listed per project.
AGGREGATED = {"MANUAL_MAINTENANCE_REQUIRED", "TIME_CONFIRMATION_GAP"}
COMMISSION_CATEGORY = "软件佣金"


def _decimal(value: Any) -> Decimal:
    try:
        return Decimal(str(value)) if value not in (None, "") else Decimal("0")
    except (InvalidOperation, ValueError):
        return Decimal("0")


def _rank(alert: dict[str, Any]) -> tuple[int, int]:
    code = alert.get("code") or ""
    return (SEVERITY_ORDER.get(alert.get("severity"), 2),
            ALERT_PRIORITY.index(code) if code in ALERT_PRIORITY else len(ALERT_PRIORITY))


def project_items(projects: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """One item per project that has an alert someone must act on, led by its most pressing alert."""
    items = []
    for project in projects:
        alerts = sorted((a for a in project.get("anomaly_alerts") or [] if a.get("code") not in AGGREGATED), key=_rank)
        if not alerts:
            continue
        lead, others = alerts[0], alerts[1:]
        detail = lead.get("detail") or ""
        if others:
            more = "、".join(a["title"] for a in others[:2]) + (f" 等 {len(others)} 项" if len(others) > 2 else "")
            detail = f"{detail}；另有 {more}" if detail else f"另有 {more}"
        items.append({
            "severity": "critical" if lead.get("severity") == "critical" else "warning",
            "kind": "project",
            "project_number": project["project_number"],
            "title": f"{project.get('subject') or project['project_number']}：{lead['title']}",
            "detail": detail,
            "alert_count": len(alerts),
            "action": {"view": "project", "project_number": project["project_number"]},
        })
    return sorted(items, key=lambda i: (SEVERITY_ORDER[i["severity"]], -i["alert_count"], i["project_number"]))


def confirmation_gap_item(projects: list[dict[str, Any]]) -> dict[str, Any] | None:
    """Projects with hours the customer has not confirmed (TIME_CONFIRMATION_GAP), counted once."""
    gaps = [p for p in projects if any(a.get("code") == "TIME_CONFIRMATION_GAP" for a in p.get("anomaly_alerts") or [])]
    if not gaps:
        return None
    largest = max(gaps, key=lambda p: _decimal(p.get("confirmation_gap_person_days")))
    return {
        "severity": "warning", "kind": "confirmation_gap", "project_number": None,
        "title": f"{len(gaps)} 个项目有客户未确认的工时",
        "detail": f"最大缺口 {_decimal(largest.get('confirmation_gap_person_days')):.2f} 人天（{largest['project_number']}）；"
                  "客户确认后才计入可结算工作量",
        "alert_count": len(gaps),
        "action": {"view": "projects", "filter": {}},
    }


def crm_difference_item(projects: list[dict[str, Any]], show_amounts: bool) -> dict[str, Any] | None:
    """D72: confirmed receipts that differ from CRM, counted once — a reminder, never a risk."""
    differing = [p for p in projects if p.get("crm_receipt_check") in ("crm_behind", "system_behind")]
    if not differing:
        return None
    parts = []
    for project in differing[:3]:
        side = "CRM 尚未更新" if project["crm_receipt_check"] == "crm_behind" else "系统未确认到账"
        amount = abs(_decimal(project.get("crm_receipt_difference")))
        parts.append(f"{project['project_number']} {side}" + (f"，相差 ¥{amount:,.2f}" if show_amounts else ""))
    more = f" 等 {len(differing)} 个" if len(differing) > 3 else ""
    return {
        "severity": "info", "kind": "crm_difference", "project_number": None,
        "title": f"{len(differing)} 个项目的确认到账与 CRM 不一致",
        "detail": "；".join(parts) + more,
        "alert_count": len(differing),
        "action": {"view": "projects", "filter": {"paymentFollowUp": "crm_difference"}},
    }


def operating_cost_item(year: int, cost_months: int) -> dict[str, Any] | None:
    """D25: without any cost entered this year, gross profit and margin cannot be worked out."""
    if cost_months:
        return None
    return {
        "severity": "info", "kind": "operating_cost", "project_number": None,
        "title": f"{year} 年经营成本还没有录入",
        "detail": "毛利润和毛利率要等成本录入后才能计算",
        "alert_count": 1,
        "action": {"view": "department"},
    }


def setup_progress(projects: list[dict[str, Any]], requirements: list[tuple[str, str]]) -> dict[str, Any]:
    """How far project setup has come (§5 maintenance requirements). 软件佣金 projects are not maintained (D70)."""
    maintained = [p for p in projects if p.get("master_category") != COMMISSION_CATEGORY]
    rows = []
    for api_name, label in requirements:
        applicable = [p for p in maintained if any(e["requirement"] == api_name for e in p.get("maintenance_checklist") or [])]
        missing = [p for p in applicable
                   if any(e["requirement"] == api_name and not e["met"] for e in p.get("maintenance_checklist") or [])]
        if applicable:
            rows.append({"requirement": api_name, "label": label, "applicable": len(applicable),
                         "maintained": len(applicable) - len(missing), "missing": len(missing)})
    return {
        "total": len(maintained),
        "complete": sum(1 for p in maintained if p.get("maintenance_complete")),
        "commission_projects": len(projects) - len(maintained),
        "requirements": rows,
    }


def workbench(projects: list[dict[str, Any]], requirements: list[tuple[str, str]], *,
              show_amounts: bool, cost_year: int | None, cost_months: int, limit: int) -> dict[str, Any]:
    """The queue (projects first by severity, then the counted reminders) and the setup progress."""
    queue = project_items(projects)
    extras = [confirmation_gap_item(projects), crm_difference_item(projects, show_amounts)]
    if cost_year is not None:
        extras.append(operating_cost_item(cost_year, cost_months))
    queue += [item for item in extras if item]
    queue.sort(key=lambda i: SEVERITY_ORDER[i["severity"]])  # stable: projects stay ahead of counted items of a severity
    counts = {severity: sum(1 for i in queue if i["severity"] == severity) for severity in SEVERITY_ORDER}
    return {
        "items": queue[:limit],
        "total_items": len(queue),
        "severity_counts": counts,
        "setup": setup_progress(projects, requirements),
    }
