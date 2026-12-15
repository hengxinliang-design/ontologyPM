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
# Counted once on the page rather than listed per project; a contract baseline to confirm after an opportunity became a
# contract is a setup reminder (D109), listed under 项目建档 until it is done.
AGGREGATED = {"MANUAL_MAINTENANCE_REQUIRED", "TIME_CONFIRMATION_GAP", "CONTRACT_BASELINE_PENDING"}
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


def issue_text(alert: dict[str, Any]) -> str:
    """An alert as one phrase a project manager would say: 「月结 · 已延期 44 天」 of a payment is 「月结回款已延期 44 天」."""
    title = alert["title"]
    noun = {"PAYMENT_DUE": "回款", "MILESTONE_DUE": "里程碑"}.get(alert.get("code"))
    name, separator, state = title.rpartition(" · ")
    if not noun or not separator:
        return title
    return f"{name}{state}" if name.endswith((noun, "款") if noun == "回款" else noun) else f"{name}{noun}{state}"


def _other_text(alert: dict[str, Any]) -> str:
    if alert.get("code") == "BUDGET_OVERRUN" and alert.get("over_person_days"):
        return f"工时超预算 {alert['over_person_days']} 人天"
    return issue_text(alert)


FIGURE_LABEL = {"PAYMENT_DUE": "未确认到账", "PAYMENT_SHORTFALL": "到账缺口", "FINANCE_RECEIPT_UNCONFIRMED": "财务已收未确认"}


def figure_of(alert: dict[str, Any]) -> dict[str, Any] | None:
    """The one number behind an alert: an amount (empty without finance access) or person-days over budget."""
    if alert.get("over_person_days"):
        return {"amount": None, "person_days": alert["over_person_days"], "label": "超出预算"}
    label = alert.get("amount_label") or FIGURE_LABEL.get(alert.get("code"))
    if alert.get("amount") is None or not label:
        return None
    return {"amount": alert["amount"], "person_days": None, "label": label}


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
        # The home page shows the parts side by side: what is wrong, what else, and the number behind it.
        notes = [] if lead.get("code") in ("PAYMENT_DUE", "MILESTONE_DUE") else [lead["detail"]] if lead.get("detail") else []
        if others:
            notes.append(f"{'另有 ' if notes else ''}{'、'.join(_other_text(a) for a in others[:2])}" + (f" 等 {len(others)} 项" if len(others) > 2 else ""))
        items.append({
            "severity": "critical" if lead.get("severity") == "critical" else "warning",
            "kind": "project",
            "project_number": project["project_number"],
            "title": f"{project.get('subject') or project['project_number']}：{lead['title']}",
            "detail": detail,
            "subject": project.get("subject") or project["project_number"],
            "issue": issue_text(lead),
            "note": "；".join(notes),
            "figure": figure_of(lead),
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
        "title": f"{len(gaps)} 个项目有审批中的工时",
        "detail": f"最多 {_decimal(largest.get('confirmation_gap_person_days')):.2f} 人天（{largest['project_number']}）；"
                  "OA 流转完成后才计入已审批工时",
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
        side = "系统多于 CRM" if project["crm_receipt_check"] == "crm_behind" else "系统未确认到账"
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
    """How far project setup has come (§5 maintenance requirements). 软件佣金 (D70) and projects whose CRM categories
    bring no work (D108) need no baseline and are not counted; contracts whose baseline is still to be confirmed after
    the opportunity became a contract are named (D109)."""
    maintained = [p for p in projects if _needs_baseline(p)]
    rows = []
    for api_name, label in requirements:
        applicable = [p for p in maintained if any(e["requirement"] == api_name for e in p.get("maintenance_checklist") or [])]
        missing = [p for p in applicable
                   if any(e["requirement"] == api_name and not e["met"] for e in p.get("maintenance_checklist") or [])]
        if applicable:
            rows.append({"requirement": api_name, "label": label, "applicable": len(applicable),
                         "maintained": len(applicable) - len(missing), "missing": len(missing)})
    conversions = sorted(
        ({"project_number": p["project_number"], "subject": p.get("subject") or p["project_number"],
          "project_manager": p.get("project_manager"), "seen_on": p.get("contract_conversion_seen_on")}
         for p in maintained if p.get("contract_baseline_pending")),
        key=lambda c: (c["seen_on"] or "", c["project_number"]), reverse=True)
    return {
        "total": len(maintained),
        "complete": sum(1 for p in maintained if p.get("maintenance_complete")),
        "commission_projects": sum(1 for p in projects if p.get("master_category") == COMMISSION_CATEGORY),
        "no_workload_projects": sum(1 for p in projects if p.get("baseline_scope") == "noWorkload"),
        "requirements": rows,
        "contract_baselines_pending": conversions,
    }


def _needs_baseline(project: dict[str, Any]) -> bool:
    scope = project.get("baseline_scope")
    return scope == "required" if scope else project.get("master_category") != COMMISSION_CATEGORY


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
