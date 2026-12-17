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


def not_before_today(day: Any, today: str, label: str) -> str | None:
    """A date something is due by cannot already have passed: an intervention's due date, whether it is opened
    directly or through an AI proposal or a strategy breakdown (ontology review 2026-12-12, R2)."""
    return f"{label}不能早于今天（{today}）" if day and str(day) < today else None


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


def receipt_correction(planned: Any, received: Any, status: Any, corrected: Any, reason: Any, remaining_due_date: Any,
                       today: str) -> str | None:
    """D104 (user 2026-12-12, 新宏昌): a node confirmed for more than arrived is corrected down to what actually arrived.
    Only received nodes, only downwards (more money is a new receipt), a reason always, and a shortfall's date."""
    if status not in ("paid", "partially_paid"):
        return "只有已到账或部分到账的回款节点可以更正"
    if corrected in (None, ""):
        return "请填写更正后的累计到账金额"
    value, current = _money(corrected), _money(received)
    if value < 0:
        return "更正后的到账金额不能为负数"
    if value >= current:
        return f"更正后的到账金额须小于当前已到账 {current:.2f} 元；又到了钱请用「确认回款到账」"
    if not str(reason or "").strip():
        return "更正到账必须写原因"
    if value > 0:
        if not remaining_due_date:
            return f"更正后缺口 {_money(planned) - value:.2f} 元，须填写缺口的预计到账日期"
        if str(remaining_due_date) < today:
            return f"缺口的预计到账日期不能早于今天（{today}）"
    return None


def crm_receipt_allocation(nodes: list[dict[str, Any]], crm_received: Any) -> dict[str, dict[str, str]]:
    """D104: when the system has confirmed more than CRM received, CRM's total is laid over the nodes in plan order
    (each up to its planned amount); a node holding more than its share is where the system may have over-confirmed.
    An estimate to check, never a correction."""
    left = max(_money(crm_received), Decimal("0"))
    result: dict[str, dict[str, str]] = {}
    for node in sorted(nodes, key=lambda n: (n.get("planned_date") or "", n.get("payment_node_id") or "")):
        share = min(_money(node.get("planned_amount")), left)
        left -= share
        confirmed = _money(node.get("actual_amount")) if node.get("status") in ("paid", "partially_paid") else Decimal("0")
        if confirmed > share:
            result[node["payment_node_id"]] = {"crm_expected_amount": f"{share:.2f}", "confirmed_amount": f"{confirmed:.2f}",
                                               "excess_amount": f"{confirmed - share:.2f}"}
    return result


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


# D91: the project's baseline — the fields a manager enters when the project is set up. Column → label.
BASELINE_FIELDS: dict[str, str] = {
    "contract_type": "项目类型",
    "lifecycle_status": "项目状态",
    "planned_person_days": "初始预算人天",
    "hours_per_person_day": "每人天小时数",
    "planned_start": "计划开始",
    "planned_end": "计划结束",
    "project_manager": "项目经理",
    # D111: the project's 基线毛利率; empty means the operating policy's 默认基线毛利率.
    "target_gross_margin_percent": "基线毛利率",
}
BASELINE_NUMBER_FIELDS = frozenset({"planned_person_days", "hours_per_person_day", "target_gross_margin_percent"})
MARGIN_FIELD = "target_gross_margin_percent"
DEFAULT_HOURS_PER_PERSON_DAY = "8.00"
MIN_REASON_LENGTH = 2


def baseline_value(field: str, value: Any) -> str | None:
    """A baseline value in one comparable form: numbers by value (88 = 88.00), 项目类型 「未分类」 and blanks as empty."""
    if value is None:
        return None
    text = str(value).strip()
    if text == "" or (field == "contract_type" and text == "unknown"):
        return None
    if field in BASELINE_NUMBER_FIELDS:
        try:
            return f"{Decimal(text).quantize(Decimal('0.01')):.2f}"
        except InvalidOperation:
            return text
    return text[:10] if field in ("planned_start", "planned_end") else text


def baseline_diff(current: dict[str, Any] | None, payload: dict[str, Any],
                  default_margin: Any = None) -> list[dict[str, Any]]:
    """The baseline fields a save changes, from the stored settings row (``current``, snake_case; None for a project
    never saved) and the columns being written (``payload``; a column left out keeps its value). Each item is
    {field, label, old, new}; ``old`` None means the field is being established. 每人天小时数 never saved counts as 8.
    基线毛利率 never set counts as ``default_margin`` (D111): leaving the default and returning to it are changes."""
    current = current or {}
    changes = []
    for field, label in BASELINE_FIELDS.items():
        if field not in payload:
            continue
        stored = current.get(field)
        if field == "hours_per_person_day" and stored in (None, ""):
            stored = DEFAULT_HOURS_PER_PERSON_DAY
        written = payload[field]
        if field == MARGIN_FIELD and default_margin not in (None, ""):
            stored = default_margin if stored in (None, "") else stored
            written = default_margin if written in (None, "") else written
        old, new = baseline_value(field, stored), baseline_value(field, written)
        if field == "hours_per_person_day" and new is None:
            continue  # cleared hours fall back to the default of 8, which is not a change of the plan
        if old != new:
            changes.append({"field": field, "label": label, "old": old, "new": new})
    return changes


def baseline_reason(changes: list[dict[str, Any]], reason: Any) -> str | None:
    """D91: changing a baseline value that was already set needs a reason of at least two characters; establishing an
    empty field does not."""
    edited = [c for c in changes if c["old"] is not None]
    if not edited or len(str(reason or "").strip()) >= MIN_REASON_LENGTH:
        return None
    summary = "、".join(f"{c['label']} {c['old']} → {c['new'] if c['new'] is not None else '空'}" for c in edited)
    return f"修改基线（{summary}）须填写变更原因（至少 {MIN_REASON_LENGTH} 个字）"


def baseline_margin(value: Any) -> str | None:
    """D111: 基线毛利率 is a percentage from 0 to below 100; empty returns to the default."""
    if value in (None, ""):
        return None
    try:
        number = Decimal(str(value))
    except (InvalidOperation, ValueError):
        return "基线毛利率须为数字"
    if not number.is_finite() or number < 0 or number >= 100:
        return "基线毛利率须在 0 到 100 之间（不含 100）"
    return None


def overrun_acceptable(stage: Any, overrun_pending: Any, reason: Any) -> str | None:
    """D93: only an opportunity over its budget and not yet handled can have the overrun accepted, with a reason."""
    if stage != "opportunity":
        return "只有商机阶段的超预算需要登记接受超支；合同项目的超支请发起管理干预"
    if not overrun_pending:
        return "这个商机没有待处理的超预算"
    if len(str(reason or "").strip()) < MIN_REASON_LENGTH:
        return f"请写明接受超支的原因（至少 {MIN_REASON_LENGTH} 个字）"
    return None


def remaining_effort_valid(value: Any, reason: Any) -> str | None:
    """D97: a manager's estimate of the person-days still needed — empty withdraws it — always with a reason."""
    if value not in (None, ""):
        try:
            days = Decimal(str(value))
        except (InvalidOperation, ValueError):
            return "预计剩余人天须为数字"
        if not days.is_finite() or days < 0 or days > Decimal("100000"):
            return "预计剩余人天须在 0 到 100000 之间"
    if len(str(reason or "").strip()) < MIN_REASON_LENGTH:
        return f"请写明这样估计的原因（至少 {MIN_REASON_LENGTH} 个字）"
    return None


def ensure(reason: str | None) -> None:
    """Base-program guard: raise the rule's reason (the REST layer turns ValueError into a 422)."""
    if reason:
        raise ValueError(reason)
