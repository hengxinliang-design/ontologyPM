"""Project derivations: every project fact that is computed rather than maintained.

Base programs (``ProjectRepository``) keep master data and maintained fields and hand over raw per-project
bundles (``project_sources``).  Everything here is derived from those bundles and the operating policy, and is
registered with the ontology (``rules.py``: derivation ``projectFacts`` and the project functions).  The code
moved here unchanged from the repository in ontology 3.1.0, so results are identical to the former REST output.
"""
from __future__ import annotations

import re
from datetime import date, datetime
from decimal import ROUND_CEILING, Decimal
from typing import Any

from ...investment import contract_conversion_date
from ...maintenance_rules import crm_receipt_allocation, outstanding_amount
from .budget_stage import (
    LEVEL_LABELS,
    accepted_overrun,
    alert_level,
    baseline_stage,
    budget_basis_hours,
    budget_stage,
    contract_baseline_pending as baseline_pending,
    level_line,
    stage_thresholds,
)
from .finance import project_finance
from ...project_repository import (
    CAPPED_TYPES,
    LIFECYCLE_STATUS_ORDER,
    _contracts_are_source_closed,
    _counts_as_effort,
    _signed_year,
    _cursor_page,
    _cursor_scope,
    _format_decimal,
    _format_percent,
    _month_range,
    _overtime_entry_hours,
    _plan_months,
    _previous_month,
    _shift_month,
    _total_entry_hours,
    _validate_month,
)


# D70 (user 2026-11-23): ERP software resold for a commission needs no delivery — no effort, milestones or project
# management — but its money counts in the department's revenue.
COMMISSION_KEYWORD = "佣金"
COMMISSION_CATEGORY = "软件佣金"

# D90 (user 2026-12-09): the project list's tabs. 合同项目 has a contract; 商机 is still being pursued or won without a
# contract yet; 佣金其他 holds what needs no delivery management — 软件佣金 and opportunities that were lost.
LIST_GROUPS = ("合同项目", "商机", "佣金其他")
ALL_GROUPS = "全部"
CLOSED_OUTCOMES = ("lost", "abandoned")  # 商机结论 已丢单 / 已放弃


def list_group(master_category: str | None, opportunity_outcome: str | None) -> str:
    """清单分组 from 主数据类别 and 商机结论 (the same won / lost / open rule as 投入成本分析)."""
    if master_category == COMMISSION_CATEGORY:
        return "佣金其他"
    if master_category == "商机":
        return "佣金其他" if opportunity_outcome in CLOSED_OUTCOMES else "商机"
    return "合同项目"


def is_commission_contract(record: dict[str, Any]) -> bool:
    """A contract whose CRM subject names a commission, e.g. 「HJA213-……LN软件许可增加-100佣金」."""
    return COMMISSION_KEYWORD in str(record.get("subject") or "")


def project_kind(crm_records: list[dict[str, Any]], commission_mark: str | None = None) -> dict[str, Any]:
    """主数据类别 of a project: 软件佣金 when every contract is a commission contract (a code that also has a normal
    contract stays a project) or when marked by hand; otherwise 项目 when it has a contract, else 商机 — a won
    opportunity without a contract is still 商机 until the contract is in the CRM (D90, user 2026-12-09).
    A hand mark (commission / normal) overrides the subject rule both ways."""
    contracts = [r for r in crm_records if r["data_type"] == "contract_order"]
    opportunities = [r for r in crm_records if r["data_type"] == "sales_opportunity"]
    if commission_mark in ("commission", "normal"):
        commission, source = commission_mark == "commission", "manual"
    else:
        commission = bool(contracts) and all(is_commission_contract(c) for c in contracts)
        source = "subject" if commission else None
    if commission:
        category = COMMISSION_CATEGORY
    elif contracts:
        category = "项目"
    else:
        category = "商机" if opportunities else "项目"
    return {"master_category": category, "commission": commission, "commission_source": source}


def project_base(bundle: dict[str, Any]) -> dict[str, Any]:
    """Master data of one project as imported and maintained: CRM identity and sums, PM-maintained settings.

    The same values appear in the facts of ``derive_project``; ``test_ontology_first`` keeps the two in step.
    """
    crm_records = bundle["crm_records"]
    settings = bundle["settings"]
    contracts = [r for r in crm_records if r["data_type"] == "contract_order"]
    opportunities = [r for r in crm_records if r["data_type"] == "sales_opportunity"]
    primary = (contracts or opportunities or [{}])[0]
    source_categories = [
        str(record["category"]).strip()
        for record in (contracts or opportunities)
        if record.get("category") and str(record["category"]).strip()
    ]
    planned = settings.get("planned_person_days")
    return {
        "project_number": bundle["project_number"],
        "subject": primary.get("subject") or bundle["project_number"],
        "customer": primary.get("customer") or ("未匹配 CRM 主数据" if not primary else None),
        "owner": primary.get("owner"),
        "category": "、".join(dict.fromkeys(source_categories)) or None,
        "contract_value": _format_decimal(_sum_money(contracts, "total_amount")),
        "invoiced_amount": _format_decimal(_sum_money(contracts, "invoiced_amount")),
        "crm_received_amount": _format_decimal(_sum_money(contracts, "received_amount")),
        "contract_type": settings.get("contract_type", "unknown"),
        "lifecycle_status": settings.get("lifecycle_status") or _source_lifecycle_status(contracts) or "planned",
        "planned_person_days": _format_decimal(Decimal(planned)) if planned else None,
        "settings": settings,
    }


def derive_project(
    project_number: str,
    crm_records: list[dict[str, Any]],
    settings: dict[str, Any],
    time_entries: list[dict[str, Any]],
    milestones: list[dict[str, Any]],
    payments: list[dict[str, Any]],
    payment_terms: list[dict[str, Any]],
    interventions: list[dict[str, Any]],
    include_details: bool,
    thresholds: dict[str, Decimal],
    policy: dict[str, Any],
    as_of: date,
    maintenance_reasons: list[str] | None = None,
    commission_mark: str | None = None,
    finance_lines: list[dict[str, Any]] | None = None,
    finance_report_date: str | None = None,
    finance_week: dict[str, Any] | None = None,
    invoice_assignments: list[dict[str, Any]] | None = None,
    crm_changes: list[dict[str, Any]] | None = None,
    baseline_changes: list[dict[str, Any]] | None = None,
    budget_events: list[dict[str, Any]] | None = None,
    conversion: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """``maintenance_reasons`` are the labels of the unmet maintenance requirements declared in the
    metadata (derivation ``maintenanceStatus``); the facts only report them."""
    maintenance_reasons = list(maintenance_reasons or [])
    kind = project_kind(crm_records, commission_mark)
    contracts = [r for r in crm_records if r["data_type"] == "contract_order"]
    opportunities = [r for r in crm_records if r["data_type"] == "sales_opportunity"]
    primary = (contracts or opportunities or [{}])[0]
    hours_per_day = Decimal(settings.get("hours_per_person_day") or "8")
    reported_hours = sum(
        (_total_entry_hours(row) for row in time_entries if _counts_as_effort(row)),
        Decimal("0"),
    )
    customer_confirmed_hours = sum(
        (Decimal(row["approved_hours"]) for row in time_entries if row["approval_status"] == "approved"),
        Decimal("0"),
    )
    reported_days = reported_hours / hours_per_day if hours_per_day else Decimal("0")
    customer_confirmed_days = (
        customer_confirmed_hours / hours_per_day if hours_per_day else Decimal("0")
    )
    confirmation_gap_hours = max(
        reported_hours - customer_confirmed_hours, Decimal("0")
    )
    confirmation_gap_days = (
        confirmation_gap_hours / hours_per_day if hours_per_day else Decimal("0")
    )
    planned_days = (
        Decimal(settings["planned_person_days"])
        if settings.get("planned_person_days")
        else None
    )
    budget_hours = (
        planned_days * hours_per_day if planned_days is not None else None
    )
    # D94: each stage measures its own hours against its own baseline. A contract counts hours from the first contract's
    # signing date (the same line as 获客成本 / 履约成本); hours before it are the opportunity stage's. While the baseline
    # still dates from the opportunity stage, the contract's use of budget is not measured (R6 of the 10.5.0 build).
    stage = budget_stage(kind["master_category"])
    conversion_date = contract_conversion_date(contracts) if stage == "contract" else None
    stage_hours = budget_basis_hours(
        time_entries, stage, conversion_date,
        lambda row: _total_entry_hours(row) if _counts_as_effort(row) else Decimal("0"),
    )
    stage_days = stage_hours / hours_per_day if hours_per_day else Decimal("0")
    opportunity_stage_days = reported_days - stage_days if stage == "contract" and conversion_date else None
    # Rows come in the order they were written (rowid): several share a second, so time alone cannot order them.
    changes = list(reversed(baseline_changes or []))  # newest first
    current_baseline_stage = baseline_stage(changes)
    contract_baseline_pending = baseline_pending(stage, changes, conversion)
    budget_lines = stage_thresholds(stage, policy, planned_days)
    utilization = (
        stage_days / planned_days * 100
        if planned_days and planned_days > 0 and not contract_baseline_pending else None
    )
    contract_value = _sum_money(contracts, "total_amount")
    contract_received_amount = _sum_money(contracts, "received_amount")
    invoiced_amount = _sum_money(contracts, "invoiced_amount")
    today_date = date.today()
    today = today_date.isoformat()
    overdue_milestones = sum(
        row["planned_date"] < today and row["status"] != "completed"
        for row in milestones
    )
    overdue_payments = sum(
        row["planned_date"] < today and row["status"] not in ("paid", "partially_paid") for row in payments
    )
    # D71: a node the customer paid in part keeps its shortfall open until the rest arrives, expected on the date the
    # manager gave when confirming. Past that date it is 关注 (not 严重: the node itself was paid in time, in part).
    shortfall_nodes = [row for row in payments if row["status"] == "partially_paid"]
    shortfall_amount = sum(
        (outstanding_amount(row["planned_amount"], row["actual_amount"], row["status"]) for row in shortfall_nodes),
        Decimal("0"),
    )
    overdue_shortfalls = sum((row.get("remaining_due_date") or row["planned_date"]) < today for row in shortfall_nodes)
    # D32/D33: an open intervention past its due date is a to-do reminder, not a risk reason.
    overdue_interventions = [
        row for row in interventions
        if row["status"] != "closed" and row.get("due_date") and row["due_date"] < today
    ]
    contract_type = settings.get("contract_type", "unknown")
    # 开口合同按已确认工作量结算，CRM 的“总金额”只是框架额，不能作为
    # 回款完成率的分母。历史数据未被人工标为开口合同，但开票或回款已
    # 超过框架额时，同样按工作量结算处理，避免把金额钳制成 100%。
    workload_settlement = (
        contract_type == "open_ended"
        or invoiced_amount > contract_value
        or contract_received_amount > contract_value
    )
    # D81 (user 2026-11-28): 已开票 means the work is done and invoiced — not revenue, not a receipt. 应收账款 = 已开票 −
    # 已回款 (finance's 待收款项); 未开票 = 合同额 − 已开票; 合同未回款 = 合同额 − 已回款 = 应收账款 + 未开票. A 开口合同's
    # 合同额 is only a framework amount, so it has no 未开票 or 合同未回款.
    receivable_amount = max(invoiced_amount - contract_received_amount, Decimal("0"))
    unbilled_amount = None if workload_settlement else max(contract_value - invoiced_amount, Decimal("0"))
    contract_unpaid_amount = None if workload_settlement else max(contract_value - contract_received_amount, Decimal("0"))
    # Project lifecycle is an optional PM-maintained override.  For a
    # newly imported project there is no settings row yet, so using the
    # database default (``planned``) would hide an explicit terminal CRM
    # status such as "结束".  In that case, derive the initial lifecycle
    # from the contract source instead.
    source_lifecycle = _source_lifecycle_status(contracts)
    lifecycle = settings.get("lifecycle_status") or source_lifecycle or "planned"
    lifecycle_source = (
        "manual" if settings.get("lifecycle_status")
        else "contract_status" if source_lifecycle else "default"
    )
    risk_reasons: list[str] = []
    critical = False
    budget_monitored = utilization is not None and not workload_settlement
    # D92/D112: an opportunity's lines are 60 / 80 / 100% (operating parameters); a contract keeps 80 / 90 / over 100%.
    # D110: a budget below the 零星池上限 only reaches 已超预算.
    budget_level = alert_level(utilization, budget_lines) if budget_monitored else None
    # D93: an opportunity over budget waits until the budget is raised or the overrun is accepted for this budget.
    overrun_accepted = (
        accepted_overrun(changes, stage, planned_days) if budget_level == "over" and stage == "opportunity" else None
    )
    overrun_pending = budget_level == "over" and stage == "opportunity" and overrun_accepted is None
    if budget_level == "over":
        if overrun_accepted:
            risk_reasons.append("实际人天已超过预算（已登记接受超支）")
        else:
            critical = True
            risk_reasons.append("实际人天已超过预算")
    elif budget_level in ("attention", "high") and lifecycle not in {"completed", "closed"}:
        risk_reasons.append(f"人天预算使用率已达到 {_format_percent(level_line(budget_level, budget_lines))}")
    if overdue_milestones:
        critical = True
        risk_reasons.append(f"{overdue_milestones} 个里程碑逾期")
    if overdue_payments:
        critical = True
        risk_reasons.append(f"{overdue_payments} 个回款节点逾期")
    if overdue_shortfalls:
        risk_reasons.append(f"{overdue_shortfalls} 个回款缺口逾期未到账")
    # D70: a 软件佣金 project is not maintained, so nothing missing is a risk (overdue or over-budget data still is).
    if contract_type == "unknown" and not kind["commission"]:
        risk_reasons.append("合同类型尚未设置")
    if contract_type in CAPPED_TYPES and planned_days is None and not kind["commission"]:
        risk_reasons.append("预算人天尚未设置")
    if not milestones and lifecycle in {"planned", "active"} and not kind["commission"]:
        risk_reasons.append("尚未设置里程碑")

    payment_by_id = {row["payment_node_id"]: row for row in payments}
    enriched_milestones: list[dict[str, Any]] = []
    todo_events: list[dict[str, Any]] = []
    for row in milestones:
        item = dict(row)
        item["planned_start"] = item.get("planned_start") or item["planned_date"]
        item["planned_end"] = item.get("planned_end") or item["planned_date"]
        linked_payment = payment_by_id.get(item.get("payment_node_id"))
        item["payment_term_id"] = (
            linked_payment.get("payment_term_id") if linked_payment else None
        )
        item["payment_date"] = linked_payment["planned_date"] if linked_payment else None
        item["payment_amount"] = linked_payment["planned_amount"] if linked_payment else None
        item["payment_status"] = linked_payment["status"] if linked_payment else None
        item["deadline"] = _deadline(item["planned_end"], item["status"] == "completed", today_date)
        enriched_milestones.append(item)
        todo_events.append(
            _todo_event(
                "milestone", item["milestone_id"], item["name"],
                item["planned_end"], item["status"] == "completed", today_date,
                deliverable=item.get("deliverable"),
                completed_at=item.get("completed_date"),
                confirmed_by=item.get("confirmed_by"),
            )
        )

    for row in payments:
        partial = row["status"] == "partially_paid"
        event = _todo_event(
            "payment", row["payment_node_id"], row["name"],
            (row.get("remaining_due_date") or row["planned_date"]) if partial else row["planned_date"],
            row["status"] == "paid", today_date,
            amount=_format_decimal(outstanding_amount(row["planned_amount"], row["actual_amount"], row["status"]))
            if partial else row["planned_amount"],
            completed_at=row.get("actual_date"),
        )
        if partial:  # D71: the to-do is the shortfall, due on its expected date
            event.update({"partial": True, "received_amount": row["actual_amount"], "planned_amount": row["planned_amount"]})
        todo_events.append(event)
    todo_events.sort(
        key=lambda event: (event["completed"], event["due_date"], event["event_type"])
    )
    current_milestone = _current_milestone(enriched_milestones, today_date)
    payment_summary = _payment_summary(payments, today_date)
    # Order of the payment terms (the first unpaid one is the "next payment"): unpaid terms with a date (from the
    # payment node, else the linked milestone's planned end) by date; then unpaid terms without a date (not yet
    # linked to a milestone) by most recent update; received terms last. A completed milestone whose payment has not
    # arrived stays first: that money is the one to chase. A later edit to a future term never jumps the queue.
    milestone_by_id = {
        row["milestone_id"]: row for row in enriched_milestones
    }
    dated_open: list[tuple[str, dict[str, Any]]] = []
    undated_open: list[dict[str, Any]] = []
    received: list[dict[str, Any]] = []
    for term in payment_terms:
        linked_milestone = milestone_by_id.get(term.get("linked_milestone_id"))
        linked_payment = payment_by_id.get(term.get("payment_node_id"))
        if linked_payment is not None and linked_payment["status"] == "paid":
            received.append(term)
            continue
        planned_date = (
            linked_payment.get("planned_date") if linked_payment
            else linked_milestone.get("planned_end") if linked_milestone
            else None
        )
        if planned_date:
            dated_open.append((str(planned_date), term))
        else:
            undated_open.append(term)

    def most_recent(terms: list[dict[str, Any]]) -> list[dict[str, Any]]:
        return sorted(
            terms,
            key=lambda term: (
                str(term.get("updated_at") or ""),
                str(term.get("created_at") or ""),
                str(term.get("payment_term_id") or ""),
            ),
            reverse=True,
        )

    ordered_payment_terms = [
        term for _, term in sorted(
            dated_open,
            key=lambda item: (item[0], str(item[1].get("payment_term_id") or "")),
        )
    ] + most_recent(undated_open) + sorted(
        received,
        key=lambda term: (
            str(payment_by_id[term["payment_node_id"]].get("planned_date") or ""),
            str(term.get("payment_term_id") or ""),
        ),
    )
    payment_term_summary = [
        {
            "name": term["name"],
            "payment_ratio": term.get("payment_ratio"),
            "planned_amount": term["planned_amount"],
            "linked_milestone_id": term.get("linked_milestone_id"),
            "payment_node_id": term.get("payment_node_id"),
            "node_status": payment_by_id.get(term.get("payment_node_id"), {}).get("status"),
            "planned_date": (
                payment_by_id.get(term.get("payment_node_id"), {}).get("planned_date")
                or milestone_by_id.get(term.get("linked_milestone_id"), {}).get("planned_end")
            ),
        }
        for term in ordered_payment_terms
    ]
    received_amount = Decimal(payment_summary["actual_amount"])
    # D44: receipts confirmed in the system that the CRM has not recorded yet. The two figures stay independent
    # (a later CRM import does not overwrite a confirmation); the gap is only reported, never netted off.
    crm_sync_pending_amount = max(received_amount - contract_received_amount, Decimal("0"))
    # D72: CRM is the record of what was received (it is updated by hand, later); the system's confirmations are
    # compared with it, both ways, for projects that manage payment nodes here. A difference is a reminder, not a risk.
    crm_receipt_difference = received_amount - contract_received_amount if payments else None
    crm_receipt_check = (
        None if crm_receipt_difference is None
        else "matched" if crm_receipt_difference == 0
        else "crm_behind" if crm_receipt_difference > 0
        else "system_behind"
    )
    # D104: the system holds more than CRM — which nodes hold more than CRM's total would cover, in plan order.
    crm_allocation = crm_receipt_allocation(payments, contract_received_amount) if crm_receipt_check == "crm_behind" else {}
    master_category = kind["master_category"]
    # “类别” is a CRM business field, not the internal project/opportunity
    # classification above.  A project can aggregate several contract rows;
    # retain every distinct imported category in a predictable order so the
    # overview remains traceable to the source CSV's “分类” column.
    source_categories = [
        str(record["category"]).strip()
        for record in (contracts or opportunities)
        if record.get("category") and str(record["category"]).strip()
    ]
    category = "、".join(dict.fromkeys(source_categories)) or None
    monthly_time_entries = _monthly_time_entries(time_entries, hours_per_day, (conversion_date or "")[:10] or None)
    pmo_resource_summary, pmo_resource_rows = _pmo_resource_rows(
        [row for row in time_entries if _counts_as_effort(row)], hours_per_day
    )
    if confirmation_gap_hours > 0:
        risk_reasons.append(
            f"有 {_format_decimal(confirmation_gap_days)} 人天工时还在审批中（OA 未流转完成）"
        )
    anomaly_alerts: list[dict[str, Any]] = []
    for node in payments:
        share = crm_allocation.get(node["payment_node_id"])
        if share:
            anomaly_alerts.append({
                "code": "CRM_RECEIPT_OVER_CONFIRMED", "severity": "warning", "payment_node_id": node["payment_node_id"],
                "title": f"{node['name']} · 系统确认的到账多于 CRM",
                "detail": f"CRM 已回款 {contract_received_amount:,.2f} 元，按计划日期依次分配，{node['name']}应到账 "
                          f"{Decimal(share['crm_expected_amount']):,.2f} 元，系统确认 {Decimal(share['confirmed_amount']):,.2f} 元，"
                          f"多 {Decimal(share['excess_amount']):,.2f} 元。可能是按全额确认了部分到账，也可能是 CRM 未更新；"
                          "核对后更正到账或提醒 CRM 补录",
            })
    basis_label = "合同签订后实耗" if opportunity_stage_days is not None else "已填报"
    if budget_level == "over":
        detail = f"{basis_label} {_format_decimal(stage_days)} 人天，预算 {_format_decimal(planned_days)} 人天"
        if overrun_pending:
            detail += "；待处理：追加预算或登记接受超支"
        elif overrun_accepted:
            detail += f"；已登记接受超支（{overrun_accepted.get('reason') or '未写原因'}）"
        anomaly_alerts.append(
            {
                "code": "BUDGET_OVERRUN",
                "severity": "warning" if overrun_accepted else "critical",
                "title": "工时已超出初始预算",
                "detail": detail,
                "over_person_days": _format_decimal(stage_days - planned_days),
            }
        )
    elif budget_level in ("attention", "high"):
        line = level_line(budget_level, budget_lines)
        line_name = f"{budget_lines['label']}{'关注线' if budget_level == 'attention' else '高风险线'}"
        anomaly_alerts.append(
            {
                "code": "BUDGET_NEAR_LIMIT",
                "severity": "warning",
                "title": "工时预算接近上限",
                "detail": f"当前已使用 {round(float(utilization), 1)}%（达到{line_name} {_format_percent(line)}）",
            }
        )
    if contract_baseline_pending:
        anomaly_alerts.append(
            {
                "code": "CONTRACT_BASELINE_PENDING",
                "severity": "warning",
                "title": "商机已转为合同，合同基线待录入",
                "detail": ("当前预算人天、计划起止是商机阶段录入的；请在项目档案中确认合同的基线，确认前不计算合同阶段的预算使用率"
                           if current_baseline_stage == "opportunity" else
                           f"{str((conversion or {}).get('seen_on') or '')[:10]} 的 CRM 数据显示商机已成功并有合同；请在项目档案中确认合同的"
                           "预算人天、计划起止与项目经理，确认前不计算合同阶段的预算使用率"),
            }
        )
    if confirmation_gap_hours > 0:
        anomaly_alerts.append(
            {
                "code": "TIME_CONFIRMATION_GAP",
                "severity": "warning",
                "title": "存在审批中的工时",
                "detail": (
                    f"已填报 {_format_decimal(reported_days)} 人天，已审批 "
                    f"{_format_decimal(customer_confirmed_days)} 人天，审批中 "
                    f"{_format_decimal(confirmation_gap_days)} 人天"
                ),
            }
        )
    for event in todo_events:
        if event["completed"] or event["urgency"] not in {
            "overdue", "due_today", "due_soon"
        }:
            continue
        if event.get("partial"):
            anomaly_alerts.append(
                {
                    "code": "PAYMENT_SHORTFALL",
                    "severity": "warning",
                    "title": f"{event['name']} · 回款缺口{event['label']}",
                    "detail": (
                        f"部分到账：已到账 {_format_decimal(Decimal(event['received_amount'] or '0'))} 元，"
                        f"缺口 {_format_decimal(Decimal(event['amount'] or '0'))} 元预计 {event['due_date']} 到账"
                    ),
                    "amount": event["amount"],
                }
            )
            continue
        anomaly_alerts.append(
            {
                "code": "MILESTONE_DUE" if event["event_type"] == "milestone" else "PAYMENT_DUE",
                "severity": "critical" if event["urgency"] == "overdue" else "warning",
                "title": f"{event['name']} · {event['label']}",
                "detail": (
                    "里程碑尚未确认完成"
                    if event["event_type"] == "milestone"
                    else f"回款尚未确认到账，计划金额 {_format_decimal(Decimal(event['amount'] or '0'))} 元"
                ),
                **({} if event["event_type"] == "milestone" else {"amount": event["amount"]}),
            }
        )
    for row in overdue_interventions:
        anomaly_alerts.append(
            {
                "code": "INTERVENTION_OVERDUE",
                "severity": "warning",
                "title": f"管理干预逾期 · {row['title']}",
                "detail": f"截止 {row['due_date']}，负责人 {row.get('owner') or '未指定'}，尚未关闭",
            }
        )
    if maintenance_reasons:
        anomaly_alerts.append(
            {
                "code": "MANUAL_MAINTENANCE_REQUIRED",
                "severity": "warning",
                "title": "同步后人工维护尚未完成",
                "detail": "、".join(maintenance_reasons),
            }
        )
    # D75–D78: what finance's latest weekly report says about this project's invoices.
    finance = project_finance(finance_lines or [], receivable_amount, payments, finance_report_date, project_number, finance_week,
                              invoice_assignments, contract_received_amount)
    risk_reasons.extend(finance["risk_reasons"])
    anomaly_alerts.extend(finance["alerts"])
    risk_level = "critical" if critical else "warning" if risk_reasons else "healthy"

    project = {
        "project_number": project_number,
        "subject": primary.get("subject") or project_number,
        "customer": primary.get("customer") or (
            "未匹配 CRM 主数据" if not primary else None
        ),
        # CRM “所有者 / 我方签约人” is the salesperson, not the delivery PM.
        # Keep both responsibilities independently available to every view.
        "sales_owner": primary.get("owner"),
        "owner": primary.get("owner"),
        "project_manager": settings.get("project_manager"),
        "master_category": master_category,
        "commission_source": kind["commission_source"],
        "commission_mark": commission_mark,
        "category": category,
        "contract_type": contract_type,
        "lifecycle_status": lifecycle,
        "lifecycle_source": lifecycle_source,
        "status": lifecycle,
        "planned_start": settings.get("planned_start"),
        "planned_end": settings.get("planned_end"),
        "contract_count": len(contracts),
        "signed_year": min((year for year in map(_signed_year, contracts) if year), default=None),
        "opportunity_count": len(opportunities),
        "contract_value": _format_decimal(contract_value),
        "crm_received_amount": _format_decimal(contract_received_amount),
        "revenue_settlement_basis": "workload" if workload_settlement else "contract",
        "receivable_amount": _format_decimal(receivable_amount),
        "unbilled_amount": _format_decimal(unbilled_amount) if unbilled_amount is not None else None,
        "contract_unpaid_amount": _format_decimal(contract_unpaid_amount) if contract_unpaid_amount is not None else None,
        "received_amount": _format_decimal(received_amount),
        "crm_sync_pending_amount": _format_decimal(crm_sync_pending_amount),
        "crm_receipt_difference": _format_decimal(crm_receipt_difference) if crm_receipt_difference is not None else None,
        "crm_receipt_check": crm_receipt_check,
        "crm_over_confirmed_nodes": len(crm_allocation),
        "payment_shortfall_amount": _format_decimal(shortfall_amount),
        "payment_shortfall_nodes": len(shortfall_nodes),
        "overdue_payment_shortfalls": overdue_shortfalls,
        "invoiced_amount": _format_decimal(invoiced_amount),
        "planned_person_days": _format_decimal(planned_days) if planned_days is not None else None,
        "budget_hours": _format_decimal(budget_hours) if budget_hours is not None else None,
        "reported_hours": _format_decimal(reported_hours),
        "reported_person_days": _format_decimal(reported_days),
        "customer_confirmed_hours": _format_decimal(customer_confirmed_hours),
        "customer_confirmed_person_days": _format_decimal(customer_confirmed_days),
        "confirmation_gap_hours": _format_decimal(confirmation_gap_hours),
        "confirmation_gap_person_days": _format_decimal(confirmation_gap_days),
        "actual_hours": _format_decimal(reported_hours),
        "actual_person_days": _format_decimal(reported_days),
        "budget_utilization": round(float(utilization), 1) if utilization is not None else None,
        # D91–D94: budget stage and baseline.
        "budget_stage": stage,
        "stage_reported_person_days": _format_decimal(stage_days),
        "opportunity_stage_person_days": (
            _format_decimal(opportunity_stage_days) if opportunity_stage_days is not None else None
        ),
        "budget_basis_start": conversion_date[:10] if conversion_date else None,
        "budget_alert_level": budget_level,
        "small_order_pool": bool(budget_lines.get("small_order")),
        # D111: the project's adjustment, else the operating policy's 默认基线毛利率.
        "baseline_margin_percent": _format_decimal(Decimal(str(
            settings.get("target_gross_margin_percent") or policy.get("default_target_margin_percent") or "30"))),
        "baseline_margin_source": "project" if settings.get("target_gross_margin_percent") not in (None, "") else "default",
        "default_baseline_margin_percent": _format_decimal(Decimal(str(policy.get("default_target_margin_percent") or "30"))),
        "budget_alert_label": LEVEL_LABELS.get(budget_level or ""),
        "overrun_pending": overrun_pending,
        "overrun_accepted": overrun_accepted is not None,  # the record itself is in details (keeps list rows small)
        "contract_baseline_pending": contract_baseline_pending,
        "contract_conversion_seen_on": str(conversion["seen_on"])[:10] if conversion else None,
        "baseline_stage": current_baseline_stage,
        "baseline_change_count": sum(c.get("kind") != "migrated" for c in changes),
        "billable_person_days": _format_decimal(customer_confirmed_days) if contract_type == "open_ended" else None,
        "milestone_total": len(milestones),
        "milestone_completed": sum(row["status"] == "completed" for row in milestones),
        "overdue_milestones": overdue_milestones,
        "current_milestone": current_milestone,
        "payment_node_total": len(payments),
        "payment_term_count": len(payment_terms),
        "unlinked_payment_term_count": sum(not term.get("linked_milestone_id") for term in payment_terms),
        "overdue_payment_nodes": overdue_payments,
        "payment_summary": payment_summary,
        "payment_term_summary": payment_term_summary,
        "open_interventions": sum(row["status"] != "closed" for row in interventions),
        "overdue_interventions": len(overdue_interventions),
        "maintenance_complete": not maintenance_reasons,
        "maintenance_reasons": maintenance_reasons,
        "pending_todos": sum(not event["completed"] for event in todo_events),
        "overdue_todos": sum(
            event["urgency"] == "overdue" for event in todo_events
        ),
        "next_todo": next(
            (event for event in todo_events if not event["completed"]), None
        ),
        "anomaly_count": len(anomaly_alerts),
        "anomaly_alerts": anomaly_alerts,
        "risk_level": risk_level,
        "risk_reasons": risk_reasons,
        "crm_latest_change": crm_latest_change(crm_changes or [], len(crm_records)),
        **finance["facts"],
    }
    if include_details:
        project.update(
            {
                "crm_records": crm_records,
                "milestones": enriched_milestones,
                # D77, D105: a node shows the finance invoice that belongs to it (nothing is changed on the node).
                "payment_nodes": [{**row, "finance_invoice": finance["node_matches"].get(row["payment_node_id"]),
                                   "crm_allocation": crm_allocation.get(row["payment_node_id"])} for row in payments],
                "finance_receivables": finance_lines or [],
                "finance_invoices": finance["invoices"],
                "finance_week_change": finance["week_change"],
                "payment_terms": payment_terms,
                "interventions": [
                    {**row, "overdue": any(row is late for late in overdue_interventions)} for row in interventions
                ],
                "settings": settings,
                "todo_events": todo_events,
                "monthly_time_entries": monthly_time_entries,
                "baseline_changes": changes,
                "overrun_acceptance": overrun_accepted,
                "budget_alert_events": list(reversed(budget_events or [])),
                "pmo_resource_summary": pmo_resource_summary,
                "pmo_resource_rows": pmo_resource_rows,
            }
        )
    return project


CRM_TYPE_LABELS = {"contract_order": "合同", "sales_opportunity": "商机"}


def crm_latest_change(changes: list[dict[str, Any]], record_count: int) -> dict[str, Any] | None:
    """D86: what the latest 合同 / 商机 uploads changed in this project; None when they changed nothing here.

    新增 when every CRM record of the project is new in those uploads, otherwise 更新. ``summary`` names what changed
    without amounts (「新增合同；商机：可能性、状态」); ``fields`` carry the values, amounts as *_amount keys.
    """
    if not changes:
        return None
    parts = []
    for data_type, label in CRM_TYPE_LABELS.items():
        mine = [change for change in changes if change["data_type"] == data_type]
        if any(change["kind"] == "new" for change in mine):
            parts.append(f"新增{label}")
        names = list(dict.fromkeys(field["label"] for change in mine for field in change["fields"]))
        if names:
            parts.append(f"{label}：{'、'.join(names)}")
    return {
        "kind": "new" if len(changes) >= record_count and all(change["kind"] == "new" for change in changes) else "updated",
        "changed_at": max(change["imported_at"] for change in changes),
        "summary": "；".join(parts),
        "fields": [{"data_type": change["data_type"], **field} for change in changes for field in change["fields"]],
    }


def _sum_money(records: list[dict[str, Any]], field: str) -> Decimal:
    return sum(
        (Decimal(record[field]["amount"]) for record in records if record.get(field)),
        Decimal("0"),
    )


def _available_lifecycle_statuses(projects: list[dict[str, Any]]) -> list[str]:
    """Return only lifecycle values currently represented by project data."""
    present_statuses = {project.get("lifecycle_status") for project in projects}
    return [status for status in LIFECYCLE_STATUS_ORDER if status in present_statuses]


def _project_category_values(category: Any) -> list[str]:
    """Split a project's CRM categories while preserving the import values."""
    return [
        value.strip()
        for value in str(category or "").split("、")
        if value.strip()
    ]


def _available_project_categories(projects: list[dict[str, Any]]) -> list[str]:
    """Return distinct CRM ``分类`` values for the overview filter."""
    return sorted(
        {
            category
            for project in projects
            for category in _project_category_values(project.get("category"))
        },
        key=str.casefold,
    )


def _source_lifecycle_status(contracts: list[dict[str, Any]]) -> str | None:
    """Map a consistent imported contract state to the project lifecycle.

    The imported ``状态`` remains the source-of-truth audit field on the CRM
    record.  This mapping only supplies the initial project lifecycle when PM
    has not created a manual project-settings record.  Mixed contract states
    deliberately resolve to an active lifecycle whenever one linked contract
    is still active, so a completed historical order cannot close an ongoing
    renewal project.
    """
    statuses = {
        str(contract.get("status") or "").strip()
        for contract in contracts
        if str(contract.get("status") or "").strip()
    }
    if not statuses:
        return None

    closed_statuses = {"关闭", "已关闭", "终止", "已终止"}
    completed_statuses = {"结束", "已结束", "完成", "已完成"}
    active_statuses = {"执行中", "进行中", "实施中", "履约中", "在执行"}
    paused_statuses = {"暂停", "已暂停", "挂起"}
    planned_statuses = {"计划中", "待执行", "未开始", "待启动"}

    if statuses <= closed_statuses:
        return "closed"
    if statuses <= completed_statuses | closed_statuses:
        return "completed"
    if statuses & active_statuses:
        return "active"
    if statuses <= paused_statuses:
        return "on_hold"
    if statuses <= planned_statuses:
        return "planned"
    return None


def _decimal_sum(values: Any) -> str:
    return _format_decimal(sum((Decimal(value) for value in values), Decimal("0")))


def _risk_rank(value: str) -> int:
    return {"critical": 0, "warning": 1, "healthy": 2}.get(value, 3)


def _deadline(due_date: str, completed: bool, today: date) -> dict[str, Any]:
    days = (date.fromisoformat(due_date) - today).days
    if completed:
        urgency = "completed"
        label = "已确认完成"
    elif days < 0:
        urgency = "overdue"
        label = f"已延期 {abs(days)} 天"
    elif days == 0:
        urgency = "due_today"
        label = "今天到期"
    elif days <= 7:
        urgency = "due_soon"
        label = f"还有 {days} 天"
    else:
        urgency = "upcoming"
        label = f"还有 {days} 天"
    return {"days_remaining": days, "urgency": urgency, "label": label}


def _todo_event(
    event_type: str,
    event_id: str,
    name: str,
    due_date: str,
    completed: bool,
    today: date,
    *,
    amount: str | None = None,
    deliverable: str | None = None,
    completed_at: str | None = None,
    confirmed_by: str | None = None,
) -> dict[str, Any]:
    deadline = _deadline(due_date, completed, today)
    completion_state = None
    completion_label = None
    delay_days = 0
    if completed:
        if completed_at:
            delay_days = max((date.fromisoformat(completed_at) - date.fromisoformat(due_date)).days, 0)
            completion_state = "delayed" if delay_days else "on_time"
            completion_label = (
                f"延期已完成 · 晚 {delay_days} 天"
                if delay_days
                else "按期完成"
            )
        else:
            completion_state = "unknown"
            completion_label = "已完成（未记录完成日期）"
        deadline["label"] = completion_label
    return {
        "event_type": event_type,
        "event_id": event_id,
        "name": name,
        "due_date": due_date,
        "amount": amount,
        "deliverable": deliverable,
        "completed": completed,
        "completed_at": completed_at,
        "confirmed_by": confirmed_by,
        "completion_state": completion_state,
        "completion_label": completion_label,
        "delay_days": delay_days,
        **deadline,
    }


def _current_milestone(
    milestones: list[dict[str, Any]], today: date
) -> dict[str, Any] | None:
    if not milestones:
        return None
    open_items = [item for item in milestones if item["status"] != "completed"]
    if open_items:
        item = min(open_items, key=lambda row: row["planned_end"])
        return {
            "milestone_id": item["milestone_id"],
            "name": item["name"],
            "status": item["status"],
            "planned_start": item.get("planned_start"),
            "planned_end": item.get("planned_end"),
            "deadline": _deadline(item["planned_end"], False, today),
        }
    item = max(milestones, key=lambda row: row["planned_end"])
    return {
        "milestone_id": item["milestone_id"],
        "name": item["name"],
        "status": "completed",
        "planned_start": item.get("planned_start"),
        "planned_end": item.get("planned_end"),
        "deadline": _deadline(item["planned_end"], True, today),
    }


def _payment_summary(
    payments: list[dict[str, Any]], today: date
) -> dict[str, Any]:
    paid = [row for row in payments if row["status"] == "paid"]
    open_items = [row for row in payments if row["status"] != "paid"]
    # D71: a partly received node is next by the date its shortfall is expected.
    due = lambda row: (row.get("remaining_due_date") or row["planned_date"]) if row["status"] == "partially_paid" else row["planned_date"]
    next_payment = min(open_items, key=due) if open_items else None
    planned_amount = sum(
        (Decimal(row["planned_amount"]) for row in payments),
        Decimal("0"),
    )
    actual_amount = sum(
        (Decimal(row["actual_amount"] or "0") for row in payments),
        Decimal("0"),
    )
    return {
        "total_nodes": len(payments),
        "paid_nodes": len(paid),
        "planned_amount": _format_decimal(planned_amount),
        "actual_amount": _format_decimal(actual_amount),
        "next_node": (
            {
                "payment_node_id": next_payment["payment_node_id"],
                "name": next_payment["name"],
                "planned_date": next_payment["planned_date"],
                "planned_amount": next_payment["planned_amount"],
                "status": next_payment["status"],
                "shortfall_amount": _format_decimal(outstanding_amount(
                    next_payment["planned_amount"], next_payment["actual_amount"], next_payment["status"]))
                if next_payment["status"] == "partially_paid" else None,
                "deadline": _deadline(due(next_payment), False, today),
            }
            if next_payment else None
        ),
    }


def _monthly_time_entries(
    time_entries: list[dict[str, Any]], hours_per_day: Decimal, budget_from: str | None = None
) -> list[dict[str, Any]]:
    """``budget_from``: the first day whose hours count against the budget (a contract's signing date, D94)."""
    grouped: dict[str, dict[str, Any]] = {}
    for row in time_entries:
        month = row["work_date"][:7]
        item = grouped.setdefault(
            month,
            {
                "month": month,
                "reported_hours": Decimal("0"),
                "overtime_hours": Decimal("0"),
                "approved_hours": Decimal("0"),
                "excluded_hours": Decimal("0"),
                "excluded_entry_count": 0,
                "budget_hours": Decimal("0"),
                "entry_count": 0,
                "entries": [],
            },
        )
        item["entry_count"] += 1
        item["entries"].append(row)
        if not _counts_as_effort(row):
            item["excluded_hours"] += _total_entry_hours(row)
            item["excluded_entry_count"] += 1
            continue
        overtime = _overtime_entry_hours(row)
        hours = Decimal(row["hours"]) + overtime
        approved = (
            Decimal(row["approved_hours"])
            if row["approval_status"] == "approved"
            else Decimal("0")
        )
        item["reported_hours"] += hours
        if not budget_from or str(row["work_date"]) >= budget_from:
            item["budget_hours"] += hours
        item["overtime_hours"] += overtime
        item["approved_hours"] += approved

    months: list[dict[str, Any]] = []
    for item in grouped.values():
        gap = max(item["reported_hours"] - item["approved_hours"], Decimal("0"))
        reported_days = item["reported_hours"] / hours_per_day if hours_per_day else Decimal("0")
        approved_days = item["approved_hours"] / hours_per_day if hours_per_day else Decimal("0")
        gap_days = gap / hours_per_day if hours_per_day else Decimal("0")
        months.append(
            {
                "month": item["month"],
                "entry_count": item["entry_count"],
                "reported_hours": _format_decimal(item["reported_hours"]),
                "overtime_hours": _format_decimal(item["overtime_hours"]),
                "approved_hours": _format_decimal(item["approved_hours"]),
                "confirmation_gap_hours": _format_decimal(gap),
                "reported_person_days": _format_decimal(reported_days),
                "budget_person_days": _format_decimal(
                    item["budget_hours"] / hours_per_day if hours_per_day else Decimal("0")
                ),
                "overtime_person_days": _format_decimal(
                    item["overtime_hours"] / hours_per_day
                    if hours_per_day else Decimal("0")
                ),
                "approved_person_days": _format_decimal(approved_days),
                "confirmation_gap_person_days": _format_decimal(gap_days),
                "excluded_entry_count": item["excluded_entry_count"],
                "excluded_person_days": _format_decimal(
                    item["excluded_hours"] / hours_per_day if hours_per_day else Decimal("0")
                ),
                "entries": sorted(
                    item["entries"],
                    key=lambda row: (row["work_date"], row["external_id"]),
                    reverse=True,
                ),
            }
        )
    return sorted(months, key=lambda item: item["month"], reverse=True)


def _pmo_resource_rows(
    time_entries: list[dict[str, Any]], hours_per_day: Decimal
) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    """Build an auditable people-and-effort view for the project detail page.

    Currency cost is intentionally not inferred: the system has no employee rate
    source.  The usable, source-backed cost unit is person-days, with overtime
    disclosed separately rather than folded into an assumed money amount.
    """
    grouped: dict[tuple[str, str], dict[str, Any]] = {}
    total_normal_hours = Decimal("0")
    total_overtime_hours = Decimal("0")
    total_approved_hours = Decimal("0")

    for row in time_entries:
        employee_name = (row.get("employee_name") or "未命名员工").strip()
        employee_id = (row.get("employee_id") or "").strip()
        item = grouped.setdefault(
            (employee_id, employee_name),
            {
                "employee_name": employee_name,
                "employee_id": employee_id or None,
                "entry_count": 0,
                "normal_hours": Decimal("0"),
                "overtime_hours": Decimal("0"),
                "approved_hours": Decimal("0"),
                "work_dates": set(),
                "months": set(),
                "pending": {},
            },
        )
        normal_hours = Decimal(row["hours"])
        overtime_hours = _overtime_entry_hours(row)
        approved_hours = (
            Decimal(row["approved_hours"])
            if row["approval_status"] == "approved"
            else Decimal("0")
        )
        item["entry_count"] += 1
        item["normal_hours"] += normal_hours
        item["overtime_hours"] += overtime_hours
        item["approved_hours"] += approved_hours
        item["work_dates"].add(row["work_date"])
        item["months"].add(row["work_date"][:7])
        if row["approval_status"] == "submitted":  # D88: what the Excel 流程状态 said for the pending entries
            status = (row.get("source_status") or "").strip() or None
            pending = item["pending"].setdefault(status, {"status": status, "entry_count": 0, "dates": []})
            pending["entry_count"] += 1
            pending["dates"].append(row["work_date"])
        total_normal_hours += normal_hours
        total_overtime_hours += overtime_hours
        total_approved_hours += approved_hours

    total_reported_hours = total_normal_hours + total_overtime_hours
    rows: list[dict[str, Any]] = []
    for item in grouped.values():
        reported_hours = item["normal_hours"] + item["overtime_hours"]
        confirmation_gap_hours = max(reported_hours - item["approved_hours"], Decimal("0"))
        reported_days = reported_hours / hours_per_day if hours_per_day else Decimal("0")
        month_count = len(item["months"])
        rows.append(
            {
                "employee_name": item["employee_name"],
                "employee_id": item["employee_id"],
                "entry_count": item["entry_count"],
                "active_day_count": len(item["work_dates"]),
                "active_month_count": month_count,
                "normal_person_days": _format_decimal(
                    item["normal_hours"] / hours_per_day if hours_per_day else Decimal("0")
                ),
                "overtime_person_days": _format_decimal(
                    item["overtime_hours"] / hours_per_day if hours_per_day else Decimal("0")
                ),
                "reported_person_days": _format_decimal(reported_days),
                "approved_person_days": _format_decimal(
                    item["approved_hours"] / hours_per_day if hours_per_day else Decimal("0")
                ),
                "confirmation_gap_person_days": _format_decimal(
                    confirmation_gap_hours / hours_per_day if hours_per_day else Decimal("0")
                ),
                "project_effort_share_percent": round(
                    float(reported_hours / total_reported_hours * 100), 1
                ) if total_reported_hours else 0.0,
                "overtime_ratio_percent": round(
                    float(item["overtime_hours"] / reported_hours * 100), 1
                ) if reported_hours else 0.0,
                "monthly_average_person_days": _format_decimal(
                    reported_days / Decimal(month_count) if month_count else Decimal("0")
                ),
                # D88: the wording behind 审批中, one entry per status; status null = imported before it was kept.
                "pending_statuses": [
                    {"status": p["status"], "entry_count": p["entry_count"],
                     "first_date": min(p["dates"]), "last_date": max(p["dates"])}
                    for p in sorted(item["pending"].values(), key=lambda p: (p["status"] is None, p["status"] or ""))
                ],
            }
        )
    rows.sort(
        key=lambda row: (-Decimal(row["reported_person_days"]), row["employee_name"])
    )

    confirmed_gap_hours = max(total_reported_hours - total_approved_hours, Decimal("0"))
    summary = {
        "cost_basis": "人天",
        "monetary_cost_available": False,
        "participant_count": len(rows),
        "normal_person_days": _format_decimal(
            total_normal_hours / hours_per_day if hours_per_day else Decimal("0")
        ),
        "overtime_person_days": _format_decimal(
            total_overtime_hours / hours_per_day if hours_per_day else Decimal("0")
        ),
        "reported_person_days": _format_decimal(
            total_reported_hours / hours_per_day if hours_per_day else Decimal("0")
        ),
        "approved_person_days": _format_decimal(
            total_approved_hours / hours_per_day if hours_per_day else Decimal("0")
        ),
        "confirmation_gap_person_days": _format_decimal(
            confirmed_gap_hours / hours_per_day if hours_per_day else Decimal("0")
        ),
    }
    return summary, rows


def _health_period(
    month: str | None, start_month: str | None, end_month: str | None, now: str
) -> tuple[str, str]:
    if month:
        _validate_month(month)
        return month, month
    if start_month or end_month:
        start = start_month or end_month
        end = end_month or start_month
        assert start is not None and end is not None
        _validate_month(start)
        _validate_month(end)
        if start > end:
            raise ValueError("start_month must be earlier than or equal to end_month")
        return start, end
    current = now[:7]
    _validate_month(current)
    return current, current


def _signing_or_expected_date(project: dict[str, Any]) -> tuple[str | None, str | None]:
    """The date the 项目管理 list sorts by: a project's most recent contract 签约时间 (a new supplementary agreement
    brings it to the top); a 商机 without contracts, its latest 预计签单日期. Values that are not dates are ignored."""
    records = project.get("crm_records", [])
    for data_type, kind in (("contract_order", "签约"), ("sales_opportunity", "预计签单")):
        dates = [str(r.get("signed_at"))[:10] for r in records
                 if r.get("data_type") == data_type and re.match(r"\d{4}-\d{2}-\d{2}", str(r.get("signed_at") or ""))]
        if dates:
            return max(dates), kind
    return None, None


def _project_health_row(
    project: dict[str, Any],
    start_month: str,
    end_month: str,
    thresholds: dict[str, Decimal] | None = None,
) -> dict[str, Any]:
    thresholds = thresholds or _budget_thresholds({})
    monthly = {item["month"]: item for item in project.get("monthly_time_entries", [])}
    period_months = _month_range(start_month, end_month)
    period_hours = sum(
        (Decimal(monthly[m]["reported_hours"]) for m in period_months if m in monthly),
        Decimal("0"),
    )
    period_days = sum(
        (Decimal(monthly[m]["reported_person_days"]) for m in period_months if m in monthly),
        Decimal("0"),
    )
    # D94: the budget's cumulative use counts the stage's hours (a contract's from its signing date).
    cumulative_days = sum(
        (
            Decimal(item.get("budget_person_days", item["reported_person_days"]))
            for item in monthly.values()
            if item["month"] <= end_month
        ),
        Decimal("0"),
    )
    previous_month = _previous_month(start_month)
    previous_days = (
        Decimal(monthly[previous_month]["reported_person_days"])
        if previous_month in monthly else Decimal("0")
    )
    # The trend compares against the immediately preceding period of the same
    # length, so a three-month range is not judged against a single month.
    previous_period_months = [
        _shift_month(month, -len(period_months)) for month in period_months
    ]
    previous_period_days = sum(
        (Decimal(monthly[m]["reported_person_days"]) for m in previous_period_months if m in monthly),
        Decimal("0"),
    )
    period_participants = {
        str(entry.get("employee_id") or entry.get("employee_name") or "").strip()
        for m in period_months
        for entry in monthly.get(m, {}).get("entries", [])
    } - {""}
    cumulative_participants = {
        str(entry.get("employee_id") or entry.get("employee_name") or "").strip()
        for item in monthly.values()
        if item["month"] <= end_month
        for entry in item.get("entries", [])
    } - {""}
    planned_days = (
        Decimal(project["planned_person_days"])
        if project.get("planned_person_days") is not None and not project.get("contract_baseline_pending") else None
    )
    remaining_days = (
        planned_days - cumulative_days if planned_days is not None else None
    )
    burn_rate = (
        cumulative_days / planned_days * Decimal("100")
        if planned_days and planned_days > 0 else None
    )
    plan_months = _plan_months(project.get("planned_start"), project.get("planned_end"))
    monthly_budget = (
        planned_days / Decimal(plan_months)
        if planned_days is not None and plan_months else None
    )
    if project.get("revenue_settlement_basis") == "workload":
        warning = "工作量结算"
    else:
        warning = _overrun_warning(burn_rate, planned_days, remaining_days, _stage_list_thresholds(project, thresholds),
                                   over_inclusive=project.get("budget_stage") == "opportunity")
    trend = _monthly_trend(period_days, previous_period_days)
    contracts = [
        record
        for record in project.get("crm_records", [])
        if record.get("data_type") == "contract_order"
    ]
    has_extra_investment = _contracts_are_source_closed(contracts) and period_days > 0
    health = _health_status(warning, project, has_extra_investment)
    risk_reasons = list(project.get("risk_reasons", []))
    if has_extra_investment:
        risk_reasons.insert(
            0,
            f"来源状态已结束，统计期仍填报 {_format_decimal(period_days)} 人天（额外投入）",
        )
    signing_date, signing_date_kind = _signing_or_expected_date(project)
    return {
        "project_number": project["project_number"],
        "project_name": project["subject"],
        "customer": project.get("customer"),
        "signing_date": signing_date,
        "signing_date_kind": signing_date_kind,
        "master_category": project.get("master_category"),
        "list_group": project.get("list_group"),
        "opportunity_outcome": project.get("opportunity_outcome"),
        "category": project.get("category"),
        "contract_type": project.get("contract_type"),
        "risk_level": project.get("risk_level"),
        "contract_value": project.get("contract_value"),
        "crm_received_amount": project.get("crm_received_amount"),
        "crm_sync_pending_amount": project.get("crm_sync_pending_amount"),
        "crm_receipt_check": project.get("crm_receipt_check"),
        "crm_receipt_difference": project.get("crm_receipt_difference"),
        "payment_shortfall_amount": project.get("payment_shortfall_amount"),
        "overdue_payment_shortfalls": project.get("overdue_payment_shortfalls", 0),
        "revenue_settlement_basis": project.get("revenue_settlement_basis"),
        "invoiced_amount": project.get("invoiced_amount"),
        "receivable_amount": project.get("receivable_amount"),
        "unbilled_amount": project.get("unbilled_amount"),
        "contract_unpaid_amount": project.get("contract_unpaid_amount"),
        "finance_receivable_amount": project.get("finance_receivable_amount"),
        "finance_overdue_amount": project.get("finance_overdue_amount"),
        "finance_aging_bucket": project.get("finance_aging_bucket"),
        "finance_receivable_check": project.get("finance_receivable_check"),
        "finance_receivable_difference": project.get("finance_receivable_difference"),
        "payment_term_summary": project.get("payment_term_summary", []),
        "anomaly_count": project.get("anomaly_count", 0),
        "anomaly_alerts": project.get("anomaly_alerts", []),
        "budget_utilization": project.get("budget_utilization"),
        "billable_person_days": project.get("billable_person_days"),
        "actual_person_days": project.get("actual_person_days"),
        "pm_owner": project.get("project_manager"),
        "sales_owner": project.get("sales_owner"),
        "project_status": project["status"],
        "planned_start": project.get("planned_start"),
        "planned_end": project.get("planned_end"),
        "budget_person_days": (
            _format_decimal(planned_days) if planned_days is not None else None
        ),
        "plan_months": plan_months,
        "monthly_budget_person_days": (
            _format_decimal(monthly_budget) if monthly_budget is not None else None
        ),
        "cumulative_actual_person_days": _format_decimal(cumulative_days),
        "period_actual_hours": _format_decimal(period_hours),
        "period_actual_person_days": _format_decimal(period_days),
        "previous_month_person_days": _format_decimal(previous_days),
        "previous_period": {"start_month": previous_period_months[0], "end_month": previous_period_months[-1]},
        "previous_period_person_days": _format_decimal(previous_period_days),
        "participant_count": len(period_participants),
        "cumulative_participant_count": len(cumulative_participants),
        "burn_rate_percent": (
            f"{burn_rate.quantize(Decimal('0.1'))}" if burn_rate is not None else None
        ),
        "overrun_warning": warning,
        "monthly_trend": trend,
        "health_status": health,
        "budget_exhaustion_forecast": _budget_exhaustion_forecast(
            remaining_days, period_days, len(period_months), end_month
        ),
        "remaining_budget_person_days": (
            _format_decimal(remaining_days) if remaining_days is not None else None
        ),
        "current_milestone": project.get("current_milestone"),
        "payment_summary": project.get("payment_summary"),
        "risk_reasons": risk_reasons,
        # D74: a project whose only risk reasons are missing setup is 待建档, not a risk to chase; what is missing.
        "setup_only": project.get("risk_level") == "warning" and bool(risk_reasons)
        and all(reason in SETUP_REASONS for reason in risk_reasons),
        "maintenance_missing": [e["label"] for e in project.get("maintenance_checklist") or [] if not e.get("met")],
        "maintenance_complete": bool(project.get("maintenance_complete")),
        "crm_latest_change": project.get("crm_latest_change"),
    }


# D74: risk reasons that only say a project has not been set up yet (maintenance requirements, §5).
SETUP_REASONS = frozenset({"合同类型尚未设置", "预算人天尚未设置", "尚未设置里程碑"})
QUICK_FILTERS = ("critical", "over_budget", "crm_difference", "setup_pending", "active", "extra_investment", "crm_updated")
PROJECT_SORTS = ("updated", "attention", "signing", "contract_value", "period_effort")


def _quick_match(row: dict[str, Any], quick: str) -> bool:
    """D74: the list's one-click filters, each a fact the ontology already derives."""
    if quick == "critical":
        return row["risk_level"] == "critical"
    if quick == "over_budget":
        return row["health_status"] == "已超预算"
    if quick == "crm_difference":
        return row.get("crm_receipt_check") in ("crm_behind", "system_behind")
    if quick == "setup_pending":
        return not row.get("maintenance_complete")
    if quick == "active":
        return Decimal(row.get("period_actual_person_days") or "0") > 0
    if quick == "extra_investment":
        return row["health_status"] == "额外投入"
    if quick == "crm_updated":  # D86: changed by the latest 合同 / 商机 upload
        return row.get("crm_latest_change") is not None
    raise ValueError(f"未知的快速筛选 {quick}，可选：{'、'.join(QUICK_FILTERS)}")


def _attention_rank(row: dict[str, Any]) -> int:
    """D74 「需处理优先」: 严重, then other 关注 (money, dates, CRM differences), then 待建档, then healthy."""
    if row["risk_level"] == "critical":
        return 0
    if row["risk_level"] == "warning" and not row.get("setup_only"):
        return 1
    if row.get("crm_receipt_check") in ("crm_behind", "system_behind"):
        return 1
    return 2 if row.get("setup_only") else 3


def _budget_thresholds(baseline: dict[str, Any]) -> dict[str, Decimal]:
    """Budget lines shared by project risk and operations monitoring."""
    return {
        "budget_attention_percent": Decimal(baseline.get("budget_attention_percent") or "80"),
        "budget_high_risk_percent": Decimal(baseline.get("budget_high_risk_percent") or "90"),
        "opportunity_budget_attention_percent": Decimal(baseline.get("opportunity_budget_attention_percent") or "60"),
        "opportunity_budget_high_risk_percent": Decimal(baseline.get("opportunity_budget_high_risk_percent") or "80"),
    }


def _stage_list_thresholds(project: dict[str, Any], thresholds: dict[str, Decimal]) -> dict[str, Decimal]:
    """D92: an opportunity's list status uses the opportunity lines. D110: the 零星池 has no 需关注 / 高风险."""
    if project.get("small_order_pool"):
        return {"budget_attention_percent": Decimal("Infinity"), "budget_high_risk_percent": Decimal("Infinity")}
    if project.get("budget_stage") != "opportunity":
        return thresholds
    return {
        "budget_attention_percent": thresholds.get("opportunity_budget_attention_percent", Decimal("60")),
        "budget_high_risk_percent": thresholds.get("opportunity_budget_high_risk_percent", Decimal("80")),
    }


def _overrun_warning(
    burn_rate: Decimal | None,
    planned_days: Decimal | None,
    remaining_days: Decimal | None,
    thresholds: dict[str, Decimal],
    over_inclusive: bool = False,
) -> str:
    if planned_days is None:
        return "待维护预算"
    if remaining_days is not None and (remaining_days <= 0 if over_inclusive else remaining_days < 0):
        return "已超预算"
    if burn_rate is not None and burn_rate >= thresholds["budget_high_risk_percent"]:
        return "高风险"
    if burn_rate is not None and burn_rate >= thresholds["budget_attention_percent"]:
        return "需关注"
    return "正常"


def _monthly_trend(period_days: Decimal, previous_days: Decimal) -> str:
    if period_days == 0 and previous_days == 0:
        return "暂无记录"
    if previous_days == 0:
        return "新增投入"
    change = (period_days - previous_days) / previous_days * Decimal("100")
    if change >= Decimal("10"):
        return "上升"
    if change <= Decimal("-10"):
        return "下降"
    return "持平"


def _health_status(
    warning: str, project: dict[str, Any], has_extra_investment: bool = False
) -> str:
    if has_extra_investment:
        return "额外投入"
    if warning == "已超预算":
        return "已超预算"
    if warning == "待维护预算":
        return "无基线"
    if warning == "工作量结算":
        return "需关注" if project.get("risk_level") in {"critical", "warning"} else "健康"
    if warning in {"高风险", "需关注"} or project.get("risk_level") in {"critical", "warning"}:
        return "需关注"
    return "健康"


def _budget_exhaustion_forecast(
    remaining_days: Decimal | None,
    period_days: Decimal,
    period_month_count: int,
    end_month: str,
) -> dict[str, str]:
    """Forecast when the remaining person-day budget will be used up.

    This is intentionally a budget-consumption forecast, not a delivery-date
    forecast: delivery completion remains governed by the project schedule and
    milestone confirmations.
    """
    if remaining_days is None:
        return {"label": "暂无预算预测", "basis": "请先维护预算人天"}
    if remaining_days < 0:
        return {
            "label": "预算已超支",
            "basis": f"已超出 {_format_decimal(-remaining_days)} 人天",
        }
    if remaining_days == 0:
        return {"label": "预算已耗尽", "basis": "剩余预算为 0 人天"}
    if period_days == 0:
        return {"label": "暂无预算预测", "basis": "统计期无投入，无法估算"}

    monthly_rate = period_days / Decimal(max(period_month_count, 1))
    months_until_exhaustion = remaining_days / monthly_rate
    month_offset = max(
        1,
        int(months_until_exhaustion.to_integral_value(rounding=ROUND_CEILING)),
    )
    forecast_month = _shift_month(end_month, month_offset)
    return {
        "label": f"预计 {forecast_month.replace('-', '年', 1)}月耗尽",
        "basis": (
            f"按统计期月均 {_format_decimal(monthly_rate)} 人天"
            f" · 约 {months_until_exhaustion.quantize(Decimal('0.1'))} 个月"
        ),
    }


def _health_rank(value: str) -> int:
    return {"额外投入": 0, "已超预算": 1, "需关注": 2, "无基线": 3, "健康": 4}.get(value, 5)


def matches_project_query(
    project: dict[str, Any], query: str, crm_terms_by_project: dict[str, list[str]]
) -> bool:
    needle = query.casefold()
    return needle in " ".join(
        [
            project["project_number"],
            project["subject"],
            project.get("customer") or "",
            project.get("project_manager") or "",
            *crm_terms_by_project.get(project["project_number"], []),
        ]
    ).casefold()


# ------------------------------------------------------------------ list views (former REST payloads)
def project_list_view(
    projects: list[dict[str, Any]],
    crm_terms: Any,
    *,
    contract_type: str | None = None,
    lifecycle_status: str | None = None,
    category: str | None = None,
    risk_level: str | None = None,
    query: str | None = None,
    cursor: str | None = None,
    page_size: int = 50,
) -> dict[str, Any]:
    all_projects = list(projects)
    lifecycle_statuses = _available_lifecycle_statuses(all_projects)
    categories = _available_project_categories(all_projects)
    projects = all_projects
    if contract_type:
        projects = [p for p in projects if p["contract_type"] == contract_type]
    if lifecycle_status:
        projects = [p for p in projects if p["lifecycle_status"] == lifecycle_status]
    if category:
        projects = [
            project
            for project in projects
            if category in _project_category_values(project.get("category"))
        ]
    if risk_level:
        projects = [p for p in projects if p["risk_level"] == risk_level]
    if query:
        crm_terms_by_project = crm_terms()
        projects = [
            project
            for project in projects
            if matches_project_query(
                project, query, crm_terms_by_project
            )
        ]
    projects.sort(key=lambda p: (_risk_rank(p["risk_level"]), p["project_number"]))
    page, next_cursor = _cursor_page(
        projects,
        cursor=cursor,
        page_size=page_size,
        kind="projects",
        key=lambda project: (_risk_rank(project["risk_level"]), project["project_number"]),
        scope=_cursor_scope(
            contract_type=contract_type,
            lifecycle_status=lifecycle_status,
            category=category,
            risk_level=risk_level,
            query=query,
        ),
    )
    return {
        "data": page,
        "summary": {
            "total_projects": len(projects),
            "contract_value": _decimal_sum(p["contract_value"] for p in projects),
            "received_amount": _decimal_sum(p["received_amount"] for p in projects),
            "receivable_amount": _decimal_sum(p["receivable_amount"] or "0" for p in projects),
            "unbilled_amount": _decimal_sum(p["unbilled_amount"] or "0" for p in projects),
            "critical_projects": sum(p["risk_level"] == "critical" for p in projects),
            "warning_projects": sum(p["risk_level"] == "warning" for p in projects),
        },
        "meta": {
            "page_size": page_size,
            "next_cursor": next_cursor,
            "lifecycle_statuses": lifecycle_statuses,
            "categories": categories,
        },
    }


def project_health_view(
    projects: list[dict[str, Any]],
    crm_terms: Any,
    policy: dict[str, Any],
    now: str,
    *,
    month: str | None = None,
    start_month: str | None = None,
    end_month: str | None = None,
    project_number: str | None = None,
    lifecycle_status: str | None = None,
    contract_type: str | None = None,
    risk_level: str | None = None,
    master_category: str | None = None,
    list_group_filter: str | None = None,
    category: str | None = None,
    query: str | None = None,
    cursor: str | None = None,
    page_size: int = 50,
    quick_filter: str | None = None,
    sort: str | None = None,
    default_month: str | None = None,
) -> dict[str, Any]:
    if sort and sort not in PROJECT_SORTS:
        raise ValueError(f"未知的排序 {sort}，可选：{'、'.join(PROJECT_SORTS)}")
    if list_group_filter and list_group_filter != ALL_GROUPS and list_group_filter not in LIST_GROUPS:
        raise ValueError(f"未知的清单分组 {list_group_filter}，可选：{ALL_GROUPS}、{'、'.join(LIST_GROUPS)}")
    # D74: with no period chosen, the latest month that has work hours (the current month is often still empty).
    if not (month or start_month or end_month) and default_month:
        month = default_month
    start, end = _health_period(month, start_month, end_month, now)
    rows = []
    included: list[dict[str, Any]] = []
    thresholds = _budget_thresholds(policy)
    lifecycle_statuses = _available_lifecycle_statuses(projects)
    categories = _available_project_categories(projects)
    crm_terms_by_project = crm_terms() if query else {}
    hidden_commission = 0
    category_counts: dict[str, int] = {}
    group_counts: dict[str, int] = {ALL_GROUPS: 0, **{group: 0 for group in LIST_GROUPS}}
    for project in projects:
        if project_number and project["project_number"] != project_number:
            continue
        if not project_number and (not query or matches_project_query(project, query, crm_terms_by_project)):
            category_counts[project["master_category"]] = category_counts.get(project["master_category"], 0) + 1
            group_counts[ALL_GROUPS] += 1
            if project.get("list_group") in group_counts:
                group_counts[project["list_group"]] += 1
        if lifecycle_status and project["lifecycle_status"] != lifecycle_status:
            continue
        if contract_type and project["contract_type"] != contract_type:
            continue
        if risk_level and project["risk_level"] != risk_level:
            continue
        if master_category and project["master_category"] != master_category:
            continue
        if list_group_filter and list_group_filter != ALL_GROUPS and project.get("list_group") != list_group_filter:
            continue
        if not master_category and not list_group_filter and not project_number and project["master_category"] == COMMISSION_CATEGORY:
            hidden_commission += 1  # D70: shown only when 主数据类别 = 软件佣金
            continue
        if category and category not in _project_category_values(project.get("category")):
            continue
        if query and not matches_project_query(
            project, query, crm_terms_by_project
        ):
            continue
        included.append(project)
        rows.append({**_project_health_row(project, start, end, thresholds),
                     "crm_receipt_check": project.get("crm_receipt_check")})
    quick_counts = {quick: sum(1 for row in rows if _quick_match(row, quick)) for quick in QUICK_FILTERS}
    listed_before_quick = len(rows)
    if quick_filter:
        kept = {row["project_number"] for row in rows if _quick_match(row, quick_filter)}
        rows = [row for row in rows if row["project_number"] in kept]
        included = [p for p in included if p["project_number"] in kept]
    # The project workspace lists the most recent projects first (user 2026-11-20): 签约 / 预计签单 dates up to today,
    # newest first; then 预计签单 dates still to come, soonest first (strict newest-first put 商机 expected in 2028 above
    # last week's contracts); projects with neither date last; then project code. Risk and health stay filters.
    today = now[:10]

    def by_date(row: dict[str, Any]) -> tuple[int, int, str]:
        signed = row.get("signing_date")
        if not signed:
            return (2, 0, row["project_number"])
        day = date.fromisoformat(signed).toordinal()
        return (0, -day, row["project_number"]) if signed <= today else (1, day, row["project_number"])

    order = sort or "updated"  # D87: 最近更新优先 by default (user 2026-12-07); before it, D74's 需处理优先
    if order == "updated":
        # D87: projects the latest CRM uploads changed first, the latest upload first; the rest keep 需处理优先.
        def sort_key(row: dict[str, Any]) -> tuple[Any, ...]:
            change = row.get("crm_latest_change")
            changed = -int(datetime.fromisoformat(change["changed_at"]).timestamp()) if change else 0
            return (0 if change else 1, changed, _attention_rank(row), *by_date(row))
    elif order == "attention":
        def sort_key(row: dict[str, Any]) -> tuple[Any, ...]:
            return (_attention_rank(row), *by_date(row))
    elif order == "contract_value":
        def sort_key(row: dict[str, Any]) -> tuple[Any, ...]:
            return (-Decimal(row.get("contract_value") or "0"), *by_date(row))
    elif order == "period_effort":  # the 运营监控 view: most hours in the period first
        def sort_key(row: dict[str, Any]) -> tuple[Any, ...]:
            return (-Decimal(row.get("period_actual_person_days") or "0"), *by_date(row))
    else:
        sort_key = by_date

    rows.sort(key=sort_key)
    page, next_cursor = _cursor_page(
        rows,
        cursor=cursor,
        page_size=page_size,
        kind="project-health",
        key=sort_key,
        scope=_cursor_scope(
            month=month,
            start_month=start_month,
            end_month=end_month,
            project_number=project_number,
            lifecycle_status=lifecycle_status,
            contract_type=contract_type,
            risk_level=risk_level,
            master_category=master_category,
            category=category,
            query=query,
            quick_filter=quick_filter,
            sort=order,
        ),
    )
    return {
        "data": page,
        "summary": {
            "total_projects": len(rows),
            "hidden_commission_projects": hidden_commission,
            "contract_value": _decimal_sum(p["contract_value"] for p in included),
            "received_amount": _decimal_sum(p["received_amount"] for p in included),
            "receivable_amount": _decimal_sum(p["receivable_amount"] or "0" for p in included),
            "unbilled_amount": _decimal_sum(p["unbilled_amount"] or "0" for p in included),
            "risk_critical_projects": sum(p["risk_level"] == "critical" for p in included),
            "risk_warning_projects": sum(p["risk_level"] == "warning" for p in included),
            "critical_projects": sum(row["health_status"] == "已超预算" for row in rows),
            "warning_projects": sum(
                row["health_status"] in {"需关注", "额外投入"} for row in rows
            ),
            "healthy_projects": sum(row["health_status"] == "健康" for row in rows),
            "no_baseline_projects": sum(row["health_status"] == "无基线" for row in rows),
            # D74: the tabs (主数据类别) and the one-click filters, counted before the filter is applied.
            "category_counts": category_counts,
            "group_counts": group_counts,
            "quick_counts": quick_counts,
            "listed_before_quick": listed_before_quick,
            "maintenance_complete_projects": sum(1 for p in included if p.get("maintenance_complete")),
        },
        "meta": {
            "start_month": start,
            "end_month": end,
            "mode": "month" if start == end else "range",
            "page_size": page_size,
            "next_cursor": next_cursor,
            "lifecycle_statuses": lifecycle_statuses,
            "categories": categories,
            "sort": order,
            "quick_filter": quick_filter,
            "default_month": default_month,
        },
    }
