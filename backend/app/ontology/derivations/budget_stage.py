"""Budget stage, alert level and baseline facts of a project (requirements baseline D91–D94, ontology 10.5.0).

A project code is first an opportunity (商机) and becomes a contract project when a contract arrives. Each stage
measures effort against its own baseline: the opportunity against the budget entered for it, with lines 70 / 90 / 100%
(D92); the contract against the contract budget, counting only hours from the first contract's signing date (D94), with
the existing lines 80 / 90 / over 100%. Pure functions: the project derivation and the alert-event recorder share them.
"""
from __future__ import annotations

from decimal import Decimal
from typing import Any

from ...maintenance_rules import baseline_value

STAGES = {"opportunity": "商机阶段", "contract": "合同阶段"}
LEVELS = ("none", "attention", "high", "over")
LEVEL_LABELS = {"none": "未达关注线", "attention": "关注", "high": "高风险", "over": "已超预算"}


def budget_stage(master_category: str | None) -> str | None:
    """商机 → opportunity, 项目 (has a contract) → contract; 软件佣金 has no budget stage (D70)."""
    return {"商机": "opportunity", "项目": "contract"}.get(master_category or "")


def stage_thresholds(stage: str | None, policy: dict[str, Any]) -> dict[str, Any]:
    """The lines of a stage. An opportunity is over budget at 100% (D92); a contract only above 100% (unchanged)."""
    if stage == "opportunity":
        return {
            "attention": Decimal(policy.get("opportunity_budget_attention_percent") or "70"),
            "high": Decimal(policy.get("opportunity_budget_high_risk_percent") or "90"),
            "over_inclusive": True,
            "label": "商机",
        }
    return {
        "attention": Decimal(policy.get("budget_attention_percent") or "80"),
        "high": Decimal(policy.get("budget_high_risk_percent") or "90"),
        "over_inclusive": False,
        "label": "",
    }


def alert_level(utilization: Decimal | None, lines: dict[str, Any]) -> str | None:
    """none / attention / high / over; None when the budget is not measured."""
    if utilization is None:
        return None
    if utilization >= 100 if lines["over_inclusive"] else utilization > 100:
        return "over"
    if utilization >= lines["high"]:
        return "high"
    if utilization >= lines["attention"]:
        return "attention"
    return "none"


def level_line(level: str | None, lines: dict[str, Any]) -> Decimal | None:
    """The line a level is reached at (100 for over)."""
    return {"attention": lines["attention"], "high": lines["high"], "over": Decimal("100")}.get(level or "")


def baseline_stage(changes: list[dict[str, Any]]) -> str | None:
    """The stage the current baseline was entered in: that of the latest recorded baseline entry (an accepted overrun
    is not a baseline entry). ``changes`` newest first. None when nothing was recorded."""
    return next((c["stage"] for c in changes if c.get("kind") != "overrun_accepted" and c.get("stage")), None)


def accepted_overrun(changes: list[dict[str, Any]], stage: str | None, budget: Any) -> dict[str, Any] | None:
    """D93: the latest 接受超支 of this stage for the current budget (a later budget needs its own). ``changes`` newest
    first."""
    current = baseline_value("planned_person_days", budget)
    return next((c for c in changes if c.get("kind") == "overrun_accepted" and c.get("stage") == stage
                 and c.get("new_value") == current), None)


def budget_basis_hours(entries: list[dict[str, Any]], stage: str | None, conversion_date: str | None, hours) -> Decimal:
    """Hours that count against the stage's budget: all for an opportunity; from the signing date for a contract (D94).
    ``hours`` gives an entry's counted hours (0 for entries that do not count as effort)."""
    start = (conversion_date or "")[:10] if stage == "contract" else ""
    return sum((hours(row) for row in entries if not start or str(row["work_date"]) >= start), Decimal("0"))
