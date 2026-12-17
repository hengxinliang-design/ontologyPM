"""Budget stage, alert level and baseline facts of a project (requirements baseline D91–D94, ontology 10.5.0).

A project code is first an opportunity (商机) and becomes a contract project when a contract arrives. Each stage
measures effort against its own baseline: the opportunity against the budget entered for it, with lines 60 / 80 / 100%
(D92, D112); the contract against the contract budget, counting only hours from the first contract's signing date (D94),
with the existing lines 80 / 90 / over 100%. A budget below the 零星池上限 (default 20 person-days, D110) is the
运维及零星支持池: no 关注 or 高风险, only over budget. Pure functions: the project derivation and the alert-event recorder
share them.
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


def small_order(planned_days: Any, policy: dict[str, Any]) -> bool:
    """D110: a budget below the 零星池上限 is the 运维及零星支持池; no budget (or a limit of 0) is not."""
    limit = Decimal(str(policy.get("small_order_person_days") or "0"))
    try:
        days = Decimal(str(planned_days)) if planned_days not in (None, "") else None
    except ArithmeticError:
        return False
    return days is not None and days > 0 and days < limit


def stage_thresholds(stage: str | None, policy: dict[str, Any], planned_days: Any = None) -> dict[str, Any]:
    """The lines of a stage. An opportunity is over budget at 100% (D92); a contract only above 100% (unchanged).
    ``small_order`` (D110) leaves only the over-budget level."""
    if stage == "opportunity":
        lines = {
            "attention": Decimal(policy.get("opportunity_budget_attention_percent") or "60"),
            "high": Decimal(policy.get("opportunity_budget_high_risk_percent") or "80"),
            "over_inclusive": True,
            "label": "商机",
        }
    else:
        lines = {
            "attention": Decimal(policy.get("budget_attention_percent") or "80"),
            "high": Decimal(policy.get("budget_high_risk_percent") or "90"),
            "over_inclusive": False,
            "label": "",
        }
    return {**lines, "small_order": small_order(planned_days, policy)}


def alert_level(utilization: Decimal | None, lines: dict[str, Any]) -> str | None:
    """none / attention / high / over; None when the budget is not measured."""
    if utilization is None:
        return None
    if utilization >= 100 if lines["over_inclusive"] else utilization > 100:
        return "over"
    if lines.get("small_order"):
        return "none"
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


BASELINE_ENTRY_KINDS = frozenset({"established", "changed", "restated", "migrated"})


def baseline_scope(master_category: str | None, category: str | None, no_workload: set[str]) -> str:
    """D108: every project and opportunity needs a baseline except 软件佣金 and those whose CRM categories all bring no
    work (软件销售、硬件销售、软件维护费……, an operating-policy list). A mix such as 「ISL软件维护费、实施服务」 still needs it."""
    if master_category == "软件佣金":
        return "commission"
    parts = {part.strip() for part in str(category or "").replace("，", "、").replace(",", "、").split("、") if part.strip()}
    return "noWorkload" if parts and parts <= no_workload else "required"


def contract_baseline_pending(stage: str | None, changes: list[dict[str, Any]], conversion: dict[str, Any] | None) -> bool:
    """D94, D109: a contract still on the opportunity's baseline; or an opportunity the system saw become a contract in a
    CRM upload or synchronization (not one already converted at launch) whose contract has no baseline entry yet — the
    next 「设置项目」 save confirms it. ``changes`` newest first."""
    if stage != "contract":
        return False
    if baseline_stage(changes) == "opportunity":
        return True
    if not conversion or conversion.get("source") != "import":
        return False
    return not any(c.get("stage") == "contract" and c.get("kind") in BASELINE_ENTRY_KINDS for c in changes)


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
