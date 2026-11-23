"""Manual-maintenance rules, implemented once (requirements baseline §5, tsg-ontology principle 15).

Ontology action criteria and the base program's write guards both call these checks, so a rule cannot say one
thing in the action and another in the repository (lesson L32). Each check returns the reason in Chinese when the
rule is broken and ``None`` when it holds. This module sits in the base layer: the repository must not import the
ontology, and the ontology may import the base program.
"""
from __future__ import annotations

from decimal import Decimal, InvalidOperation
from typing import Any

CAPPED_TYPES = {"construction", "maintenance"}

# Objects locked in a status: maintenance actions are refused with the reason.
LOCKS: dict[str, tuple[str, str]] = {
    "milestone": ("completed", "里程碑已确认完成，已锁定"),
    "paymentNode": ("paid", "回款已确认到账，已锁定"),
    "intervention": ("closed", "管理干预已关闭"),
}


def locked(kind: str, status: Any) -> str | None:
    locked_status, reason = LOCKS[kind]
    if kind == "paymentNode" and status == "partially_paid":
        # D71: money has arrived against this node, so its plan is fixed; the shortfall date has its own action.
        return "回款已部分到账，不能修改或删除；缺口的预计到账日期请用「调整缺口预计到账日期」"
    return reason if status == locked_status else None


def date_order(start: Any, end: Any, label: str) -> str | None:
    if start and end and str(end) < str(start):
        return f"{label}不能早于开始日期"
    return None


def capped_budget(contract_type: Any, planned_person_days: Any) -> str | None:
    if contract_type in CAPPED_TYPES and not planned_person_days:
        return "系统实施、TSnT365 项目必须填写预算人天"
    return None


def non_negative(amount: Any) -> str | None:
    if amount in (None, ""):
        return None
    try:
        return "金额不能为负数" if Decimal(str(amount)) < 0 else None
    except InvalidOperation:
        return "金额必须是数字"


def positive_budget(planned_person_days: Any) -> str | None:
    """D40: a budget, when given, is a positive number of person-days."""
    if planned_person_days in (None, ""):
        return None
    try:
        return None if Decimal(str(planned_person_days)) > 0 else "预算人天必须大于 0"
    except InvalidOperation:
        return "预算人天必须是数字"


def hours_per_person_day(hours: Any) -> str | None:
    """D40: hours in one person-day, above 0 and at most 24 (0 would turn every person-day into 0)."""
    if hours in (None, ""):
        return None
    try:
        value = Decimal(str(hours))
    except InvalidOperation:
        return "每人天小时数必须是数字"
    return None if Decimal("0") < value <= Decimal("24") else "每人天小时数必须大于 0 且不超过 24"


def not_after_today(day: Any, today: str, label: str) -> str | None:
    """D40: a date that records something that happened (a payment received) cannot be in the future."""
    return f"{label}不能晚于今天（{today}）" if day and str(day) > today else None


def outstanding_amount(planned: Any, received: Any, status: Any) -> Decimal:
    """D71: what is still to arrive on a payment node — the planned amount less receipts already confirmed."""
    already = _money(received) if status == "partially_paid" else Decimal("0")
    return max(_money(planned) - already, Decimal("0"))


def payment_receipt(planned: Any, received: Any, status: Any, amount: Any, remaining_due_date: Any, today: str) -> str | None:
    """D71 (user 2026-11-23): a customer may pay part of a node. A receipt is more than 0 and at most what is
    outstanding (no amount = all of it); a receipt short of the outstanding amount needs the date the shortfall is
    expected, not before today."""
    outstanding = outstanding_amount(planned, received, status)
    if amount in (None, ""):
        return None
    value = _money(amount)
    if value <= 0:
        return "到账金额必须大于 0"
    if value > outstanding:
        return f"到账金额超过未到账金额 {outstanding:.2f} 元"
    if value < outstanding:
        if not remaining_due_date:
            return f"部分到账（缺口 {outstanding - value:.2f} 元）须填写缺口的预计到账日期"
        if str(remaining_due_date) < today:
            return f"缺口的预计到账日期不能早于今天（{today}）"
    return None


def shortfall_due_date(status: Any, remaining_due_date: Any, today: str) -> str | None:
    """D71: only a partly received node has a shortfall date to move, and it is not set in the past."""
    if status != "partially_paid":
        return "只有部分到账的回款节点有缺口，无需调整"
    if not remaining_due_date:
        return "请填写缺口的预计到账日期"
    if str(remaining_due_date) < today:
        return f"缺口的预计到账日期不能早于今天（{today}）"
    return None


def _money(value: Any) -> Decimal:
    if isinstance(value, dict):
        value = value.get("amount")
    try:
        return Decimal(str(value)) if value not in (None, "") else Decimal("0")
    except (InvalidOperation, ValueError):
        return Decimal("0")


def payment_ratio(ratio: Any) -> str | None:
    if ratio in (None, ""):
        return None
    try:
        value = Decimal(str(ratio))
    except InvalidOperation:
        return "回款比例必须是数字"
    return None if Decimal("0") <= value <= Decimal("100") else "回款比例必须在 0 到 100 之间"


def term_available(linked_milestone_id: Any, milestone_id: Any = None) -> str | None:
    """A payment term belongs to at most one milestone; relinking it to its own milestone is fine."""
    if linked_milestone_id and linked_milestone_id != milestone_id:
        return "该回款约定已关联其他里程碑，请先在原里程碑上解除关联"
    return None


def linked_payment_unpaid(payment_status: Any) -> str | None:
    return "关联回款已确认到账，不能删除" if payment_status == "paid" else None


def term_locked(payment_status: Any) -> str | None:
    """A payment term whose payment node is received is locked, like the node itself."""
    return "回款约定已确认到账，已锁定" if payment_status == "paid" else None


def term_unlinked(linked_milestone_id: Any) -> str | None:
    return "回款约定已关联里程碑，请先在里程碑上解除关联" if linked_milestone_id else None


def node_not_milestone_managed(linked_milestone_id: Any) -> str | None:
    return "该回款节点由里程碑管理，请通过编辑里程碑维护" if linked_milestone_id else None


def cost_month(month: Any, current_month: str) -> str | None:
    """Operating costs (D24) are entered per past or current month: YYYY-MM, not after the current month."""
    text = str(month or "")
    if len(text) != 7 or text[4] != "-" or not (text[:4] + text[5:]).isdigit() or not 1 <= int(text[5:]) <= 12:
        return "月份必须是 YYYY-MM 格式"
    if text > current_month:
        return f"不能录入 {current_month} 之后的月份"
    return None


def closing_conclusion(status: Any, conclusion: Any) -> str | None:
    """D63: an intervention is closed with what was done, so its history says how it ended."""
    if status == "closed" and not str(conclusion or "").strip():
        return "关闭干预需要填写处理结论"
    return None


def ensure(reason: str | None) -> None:
    """Base-program guard: raise the rule's reason (the REST layer turns ValueError into a 422)."""
    if reason:
        raise ValueError(reason)
