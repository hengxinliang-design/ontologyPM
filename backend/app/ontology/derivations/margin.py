"""Project gross margin from finance's cost sheet (requirements baseline D95–D101, build package 10.6.0).

Two margins side by side, revenue excluding VAT (÷ (1 + tax rate)) and revenue and cost at the same cutoff date (D96):

* 当前毛利率 = (已回款 ÷ (1+t) − 已发生成本) ÷ (已回款 ÷ (1+t)), 已回款 from the cost sheet of that cutoff;
* 预计完工毛利率 = (合同额 ÷ (1+t) − 已发生成本 − 预计剩余成本) ÷ (合同额 ÷ (1+t)), 合同额 from the CRM, with the ceiling
  「即使不再发生成本」 = (合同额 ÷ (1+t) − 已发生成本) ÷ (合同额 ÷ (1+t)).

预计剩余成本 = 预计剩余人天 × 人工成本单价 × (1 + 非人工成本比例) in three cases (D97); a project whose hours do not cover its
costs uses the department's labour rate (D101). Every number is a formula on the inputs it names; nothing is learned.
"""
from __future__ import annotations

from datetime import date, timedelta
from decimal import Decimal
from typing import Any, Callable, Iterable

ZERO = Decimal("0")
HUNDRED = Decimal("100")
CENT = Decimal("0.01")
DAYS_PER_MONTH = Decimal("30.4375")
PACE_WINDOW_DAYS = 91  # the last three months before the cutoff
TREND_MONTHS = 24
COST_JUMP_FACTOR = Decimal("2")
COST_JUMP_MIN_SNAPSHOTS = 3
COST_FIELDS = ("labor_cost", "travel_cost", "outsourcing_cost", "entertainment_cost", "rent_cost", "business_cost", "other_cost")


def dec(value: Any) -> Decimal:
    try:
        return Decimal(str(value)) if value not in (None, "") else ZERO
    except Exception:  # noqa: BLE001
        return ZERO


def money(value: Decimal | None) -> str | None:
    return None if value is None else format(value.quantize(CENT), "f")


def pct(value: Decimal | None) -> float | None:
    return None if value is None else float(value.quantize(Decimal("0.1")))


def margin(revenue_incl_tax: Decimal | None, cost: Decimal, tax_percent: Decimal) -> Decimal | None:
    """(revenue ÷ (1+t) − cost) ÷ (revenue ÷ (1+t)) × 100; None without revenue."""
    if revenue_incl_tax is None or revenue_incl_tax <= 0:
        return None
    revenue = revenue_incl_tax / (1 + tax_percent / HUNDRED)
    return (revenue - cost) / revenue * HUNDRED


def person_days(entries: Iterable[dict[str, Any]], after: str | None, until: str | None, hours_per_day: Decimal,
                hours: Callable[[dict[str, Any]], Decimal]) -> Decimal:
    """Person-days of the entries with after < work_date ≤ until (either bound open when None)."""
    total = ZERO
    for row in entries:
        day = str(row.get("work_date") or "")[:10]
        if (after is None or day > after) and (until is None or day <= until):
            total += hours(row)
    return total / hours_per_day if hours_per_day else ZERO


def hours_incomplete(labor_cost: Decimal, days_to_cutoff: Decimal, signed_at: str | None, coverage_start: str | None) -> bool:
    """D101: the hours do not cover the costs — labour cost without hours, or a contract signed before the system's hours begin."""
    if labor_cost <= 0:
        return False
    if days_to_cutoff <= 0:
        return True
    return bool(signed_at and coverage_start and signed_at[:10] < coverage_start)


def department_rates(rows: Iterable[tuple[Decimal, Decimal, Decimal, bool]]) -> dict[str, Decimal] | None:
    """D101: Σ labour cost ÷ Σ person-days to the cutoff, and Σ non-labour ÷ Σ labour, over projects whose hours are
    complete. ``rows`` are (labour cost, total cost, person-days to cutoff, incomplete)."""
    labor = total = days = ZERO
    for labor_cost, cost, days_to_cutoff, incomplete in rows:
        if incomplete or labor_cost <= 0 or days_to_cutoff <= 0:
            continue
        labor, total, days = labor + labor_cost, total + cost, days + days_to_cutoff
    if days <= 0 or labor <= 0:
        return None
    return {"rate": labor / days, "ratio": (total - labor) / labor}


def months_between(start: str, end: str) -> Decimal:
    return Decimal((date.fromisoformat(end[:10]) - date.fromisoformat(start[:10])).days) / DAYS_PER_MONTH


def remaining_cases(*, budget_days: Decimal | None, used_to_cutoff: Decimal, used_total: Decimal, pace: Decimal,
                    months_to_end: Decimal | None, logged_after: Decimal, manager_base: Decimal | None) -> dict[str, Decimal | None]:
    """D97: remaining person-days from the day after the cutoff, never below what was logged since. 乐观 = budget left;
    基准 = recent pace to the planned end (or the manager's estimate); 保守 = 基准 × the overrun so far; 乐观 ≤ 基准 ≤ 保守."""
    base = manager_base
    if base is None and months_to_end is not None:
        base = pace * max(months_to_end, ZERO)
    if base is not None:
        base = max(base, logged_after)
    optimistic = max(budget_days - used_to_cutoff, ZERO) if budget_days else None
    if optimistic is not None:
        optimistic = max(optimistic, logged_after)
        if base is not None:
            optimistic = min(optimistic, base)
    factor = max(Decimal("1"), used_total / budget_days) if budget_days else Decimal("1")
    cautious = base * factor if base is not None else None
    return {"optimistic": optimistic, "base": base, "cautious": cautious, "factor": factor}


def manager_remaining(estimate: dict[str, Any] | None, entries: list[dict[str, Any]], cutoff: str, hours_per_day: Decimal,
                      hours: Callable[[dict[str, Any]], Decimal]) -> Decimal | None:
    """D97, R4: the manager's 「from that day on」 estimate, turned into person-days from the day after the cutoff."""
    if not estimate or estimate.get("remaining_person_days") in (None, ""):
        return None
    value = dec(estimate["remaining_person_days"])
    on = str(estimate["estimated_on"])[:10]
    if on >= cutoff:
        return value + person_days(entries, cutoff, on, hours_per_day, hours)
    return max(value - person_days(entries, on, cutoff, hours_per_day, hours), ZERO)


def _month(day: str) -> str:
    return day[:7]


def _add_months(month: str, count: int) -> str:
    year, mon = int(month[:4]), int(month[5:7]) - 1 + count
    return f"{year + mon // 12}-{mon % 12 + 1:02d}"


def _month_span(first: str, last: str) -> list[str]:
    months, current = [], first
    while current <= last and len(months) < TREND_MONTHS:
        months.append(current)
        current = _add_months(current, 1)
    return months


def trend(snapshots: list[dict[str, Any]], *, tax_percent: Decimal, as_of: date, crm_received: Decimal,
          contract_cap: Decimal | None, payments: list[dict[str, Any]], planned_end: str | None,
          base_remaining_cost: Decimal | None) -> list[dict[str, Any]]:
    """D96, R6: each snapshot's actual margin, then month by month from the cutoff: receipts from the CRM since the
    cutoff and the unpaid payment nodes, cost spread over the months to the planned end."""
    points = [{"month": _month(s["cutoff_date"]), "kind": "actual", "received_amount": money(dec(s["received_amount"])),
               "cost_amount": money(dec(s["cost_total"])),
               "margin_percent": pct(margin(dec(s["received_amount"]), dec(s["cost_total"]), tax_percent))}
              for s in snapshots]
    last = snapshots[-1]
    cutoff_month = _month(last["cutoff_date"])
    first = _add_months(cutoff_month, 1)
    now_month = max(_month(as_of.isoformat()), first)
    receipts: dict[str, Decimal] = {}
    extra = crm_received - dec(last["received_amount"])
    if extra > 0:
        receipts[now_month] = receipts.get(now_month, ZERO) + extra
    for node in payments:
        if node.get("status") == "paid":
            continue
        outstanding = dec(node.get("planned_amount")) - dec(node.get("actual_amount"))
        if outstanding <= 0:
            continue
        due = (node.get("remaining_due_date") if node.get("status") == "partially_paid" else None) or node.get("planned_date")
        if not due:
            continue
        month = _month(str(due))
        if month <= _month(as_of.isoformat()):
            month = _add_months(_month(as_of.isoformat()), 1)  # overdue: expected next month
        month = max(month, first)
        receipts[month] = receipts.get(month, ZERO) + outstanding
    planned_month = _month(planned_end) if planned_end else None
    if base_remaining_cost and planned_month and planned_month >= first:
        cost_span = (first, planned_month)  # spread evenly to the planned end
    elif base_remaining_cost:
        cost_span = (now_month, now_month)  # the planned end has passed: what was logged since the cutoff
    else:
        cost_span = None
    ends = [*receipts, *([cost_span[1]] if cost_span else [])]
    if not ends:
        return points
    months = _month_span(first, max(ends))
    cost_months = [m for m in _month_span(*cost_span) if m in months] if cost_span else []
    per_month = base_remaining_cost / len(cost_months) if base_remaining_cost and cost_months else ZERO
    received, cost = dec(last["received_amount"]), dec(last["cost_total"])
    for month in months:
        received += receipts.get(month, ZERO)
        if contract_cap is not None:
            received = min(received, contract_cap)
        if month in cost_months:
            cost += per_month
        points.append({"month": month, "kind": "forecast", "received_amount": money(received), "cost_amount": money(cost),
                       "margin_percent": pct(margin(received, cost, tax_percent))})
    return points


def cost_entry_status(listed: list[dict[str, Any]], entered: list[dict[str, Any]], latest_sheet: str | None) -> str | None:
    """D102: whether finance has entered this project's costs. None until a cost sheet has been uploaded at all;
    notListed — no sheet lists it; notEntered — listed, every cost cell blank; stale — the costs in use are from an
    earlier sheet than the latest; entered — the latest sheet has them."""
    if latest_sheet is None:
        return None
    if not listed:
        return "notListed"
    if not entered:
        return "notEntered"
    return "stale" if str(entered[-1]["cutoff_date"])[:10] < latest_sheet else "entered"


def stale_note(status: dict[str, Any]) -> str:
    how = "没有列出" if (status["listed_cutoff_date"] or "") < status["latest_sheet_cutoff_date"] else "列出了但没有录入成本"
    return (f"最新一期成本表（截至 {status['latest_sheet_cutoff_date']}）{how}本项目，"
            f"按截至 {status['entered_cutoff_date']} 的成本计算")


def project_margin(*, snapshots: list[dict[str, Any]], entries: list[dict[str, Any]], hours: Callable[[dict[str, Any]], Decimal],
                   hours_per_day: Decimal, tax_percent: Decimal, contract_amount: Decimal | None, open_ended: bool,
                   crm_received: Decimal, budget_days: Decimal | None, budget_usable: bool, stage_start: str | None,
                   used_total: Decimal, planned_end: str | None, payments: list[dict[str, Any]],
                   estimates: list[dict[str, Any]], signed_at: str | None, coverage_start: str | None,
                   department: dict[str, Decimal] | None, as_of: date) -> dict[str, Any] | None:
    """The margin facts of one project, or None when finance's cost sheet has never listed it."""
    if not snapshots:
        return None
    latest = snapshots[-1]
    cutoff = str(latest["cutoff_date"])[:10]
    cost = dec(latest["cost_total"])
    labor = dec(latest.get("labor_cost"))
    received = dec(latest.get("received_amount"))
    days_to_cutoff = person_days(entries, None, cutoff, hours_per_day, hours)
    incomplete = hours_incomplete(labor, days_to_cutoff, signed_at, coverage_start)
    notes: list[str] = []
    own = labor > 0 and days_to_cutoff > 0 and not incomplete
    if own:
        rate, ratio, basis = labor / days_to_cutoff, (cost - labor) / labor, "project"
    elif department and labor > 0:
        rate, ratio, basis = department["rate"], (cost - labor) / labor, "department"
    elif department:
        rate, ratio, basis = department["rate"], department["ratio"], "department"
    else:
        rate = ratio = basis = None
    if incomplete:
        notes.append("工时不全，按部门平均" if basis == "department" else "工时不全，且没有可用的部门平均，不出预测")
    logged_after = person_days(entries, cutoff, None, hours_per_day, hours)
    window_start = (date.fromisoformat(cutoff) - timedelta(days=PACE_WINDOW_DAYS)).isoformat()
    pace = person_days(entries, window_start, cutoff, hours_per_day, hours) * DAYS_PER_MONTH / PACE_WINDOW_DAYS
    months_to_end = None
    if planned_end:
        months_to_end = months_between(cutoff, planned_end)
        if months_to_end <= 0:
            months_to_end = ZERO
            notes.append("计划结束日期已过，基准只计截止日期后已填报的人天")
    estimate = estimates[-1] if estimates else None
    manager_base = manager_remaining(estimate, entries, cutoff, hours_per_day, hours)
    stage_used_to_cutoff = person_days(entries, (stage_start and (date.fromisoformat(stage_start[:10]) - timedelta(days=1)).isoformat()),
                                       cutoff, hours_per_day, hours)
    cases = remaining_cases(budget_days=budget_days if budget_usable else None, used_to_cutoff=stage_used_to_cutoff,
                            used_total=used_total, pace=pace, months_to_end=months_to_end, logged_after=logged_after,
                            manager_base=manager_base)
    if cases["base"] is None:
        notes.append("没有计划结束日期，也没有项目经理的估算，基准与保守档不出")
    contract = None if open_ended else contract_amount if contract_amount and contract_amount > 0 else None
    if open_ended:
        notes.append("开口合同按工作量结算，没有完工口径")
    current = margin(received, cost, tax_percent)
    if current is None:
        notes.append("尚无回款，当前毛利率不出")
    forecast: dict[str, Any] = {}
    for case in ("optimistic", "base", "cautious"):
        days = cases[case]
        remaining_cost = days * rate * (1 + ratio) if days is not None and rate is not None else None
        forecast[case] = {
            "remaining_person_days": money(days), "remaining_cost_amount": money(remaining_cost),
            "total_cost_amount": money(cost + remaining_cost) if remaining_cost is not None else None,
            "margin_percent": pct(margin(contract, cost + remaining_cost, tax_percent)) if remaining_cost is not None and contract else None,
        }
    forecast["base"]["source"] = "manager" if manager_base is not None else "system"
    base_margin = forecast["base"]["margin_percent"]
    previous = [dec(s["cost_total"]) for s in snapshots]
    periods = [{"cutoff_date": s["cutoff_date"], "period_cost_amount": money(previous[i] - previous[i - 1]) if i else None}
               for i, s in enumerate(snapshots)]
    checks = []
    if incomplete:
        checks.append("hours_incomplete")
    if base_margin is not None and base_margin < 0:
        checks.append("loss_forecast")
    if len(snapshots) >= COST_JUMP_MIN_SNAPSHOTS:
        deltas = [previous[i] - previous[i - 1] for i in range(1, len(previous))]
        earlier = deltas[:-1]
        average = sum(earlier, ZERO) / len(earlier)
        if average > 0 and deltas[-1] > average * COST_JUMP_FACTOR:
            checks.append("cost_jump")
    finance_contract = dec(latest.get("contract_amount"))
    difference = None
    if contract_amount and finance_contract > 0 and abs(finance_contract - contract_amount) > CENT:
        difference = {"finance_contract_amount": money(finance_contract), "crm_contract_amount": money(contract_amount)}
        checks.append("contract_difference")
    base_remaining_cost = dec(forecast["base"]["remaining_cost_amount"]) if forecast["base"]["remaining_cost_amount"] else None
    return {
        "cutoff_date": cutoff,
        "snapshot_count": len(snapshots),
        "incurred_cost_amount": money(cost),
        "received_at_cutoff_amount": money(received),
        "contract_amount": money(contract),
        "tax_rate_percent": float(tax_percent),
        "current_margin_percent": pct(current),
        "margin_ceiling_percent": pct(margin(contract, cost, tax_percent)) if contract else None,
        "forecast_margin_percent": base_margin,
        "forecast": forecast,
        "rate_basis": basis,
        "hours_incomplete": incomplete,
        "person_days_to_cutoff": money(days_to_cutoff),
        "logged_after_cutoff_person_days": money(logged_after),
        "monthly_pace_person_days": money(pace),
        "months_to_end": money(months_to_end),
        "overrun_factor": money(cases["factor"]),
        "estimate": estimate,
        "notes": notes,
        "checks": checks,
        "contract_difference": difference,
        "trend": trend(snapshots, tax_percent=tax_percent, as_of=as_of, crm_received=crm_received,
                       contract_cap=contract, payments=payments, planned_end=planned_end,
                       base_remaining_cost=base_remaining_cost),
        # COST_DETAIL (D98): the six categories, the labour rate and the cost of each period.
        "cost_breakdown": {
            **{f"{field}_amount": money(dec(latest.get(field))) for field in COST_FIELDS},
            "labor_rate_amount": money(rate) if rate is not None else None,
            "non_labor_ratio_percent": pct(ratio * HUNDRED) if ratio is not None else None,
            "periods": periods,
        },
    }


def margin_alerts(facts: dict[str, Any] | None) -> list[dict[str, Any]]:
    """R8: the loss warning and the checks worth a to-do (no amounts in the text beyond the percentages)."""
    if not facts:
        return []
    alerts = []
    if "loss_forecast" in facts["checks"]:
        alerts.append({"code": "MARGIN_LOSS_FORECAST", "severity": "warning", "title": "预计完工亏损",
                       "detail": f"按基准估算，预计完工毛利率 {facts['forecast_margin_percent']}%（成本截至 {facts['cutoff_date']}）"})
    if "cost_jump" in facts["checks"]:
        alerts.append({"code": "PROJECT_COST_JUMP", "severity": "warning", "title": "项目成本突增",
                       "detail": f"截至 {facts['cutoff_date']} 这一期的成本超过之前各期平均的 2 倍，请向财务确认"})
    if facts.get("contract_difference"):
        diff = facts["contract_difference"]
        alerts.append({"code": "COST_CONTRACT_DIFFERENCE", "severity": "warning", "title": "成本表合同金额与 CRM 不一致",
                       "detail": f"成本表 {dec(diff['finance_contract_amount']):,.2f} 元，CRM {dec(diff['crm_contract_amount']):,.2f} 元，"
                                 "完工口径按 CRM，请核对"})
    return alerts
