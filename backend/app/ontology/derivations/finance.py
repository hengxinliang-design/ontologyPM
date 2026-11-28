"""Finance receivables on a project (requirements baseline D75–D81, ontology 10.0.0).

Each project gets what finance's latest weekly report says about it: 应收账款 still unpaid on its invoices (待收款项,
D81), how much is overdue and how long, any bad-debt provision, and whether that agrees with CRM (CRM 开票 − CRM 回款,
D76). The report is a second source: operating revenue still follows CRM (D72); a difference is a reminder.
"""
from __future__ import annotations

from decimal import Decimal
from typing import Any

from ...finance_receivables import BUCKET_LABELS, BUCKETS

ZERO = Decimal("0")
# Worst first: which band names a project's receivables.
BUCKET_ORDER = ("doubtful", "91_plus", "61_90", "31_60", "1_30", "normal", "none")
OPEN_SHEETS = ("receivable", "bad_debt")


def _d(value: Any) -> Decimal:
    try:
        return Decimal(str(value)) if value not in (None, "") else ZERO
    except Exception:  # noqa: BLE001 - stored text that is not a number counts as nothing
        return ZERO


def _fmt(value: Decimal | None) -> str | None:
    return None if value is None else format(value, ".2f")


def project_finance(lines: list[dict[str, Any]], crm_receivable: Decimal, payments: list[dict[str, Any]],
                    report_date: str | None) -> dict[str, Any]:
    """Facts, risk reasons (D78), one to-do alert and payment-node matches (D77) for one project's report lines."""
    open_lines = [line for line in lines if line["sheet"] in OPEN_SHEETS]
    in_report = bool(lines)
    outstanding = sum((_d(line["outstanding_amount"]) for line in open_lines), ZERO)
    overdue = sum((_d(line["overdue_amount"]) for line in open_lines if line["sheet"] == "receivable"), ZERO)
    overdue_91 = sum((_d(line["overdue_91_plus"]) for line in open_lines), ZERO)
    bad_debt = sum((_d(line["outstanding_amount"]) for line in open_lines if line["sheet"] == "bad_debt"), ZERO)
    buckets = {line["aging_bucket"] for line in open_lines if _d(line["outstanding_amount"]) > 0}
    worst = next((b for b in BUCKET_ORDER if b in buckets), "none" if in_report else None)
    shared = any(len(line["project_numbers"]) > 1 for line in open_lines)
    # D76: the report's 待收款项 against CRM 开票 − CRM 回款, for projects in the report. A shared invoice (「A/B」)
    # carries its whole amount on both projects, so those projects are not compared.
    difference = (outstanding - crm_receivable) if in_report and not shared else None
    check = None if difference is None else "matched" if difference == 0 else "finance_higher" if difference > 0 else "crm_higher"

    reasons: list[str] = []
    if overdue_91 > 0:
        reasons.append("财务应收逾期 91 天以上")  # D78: 关注; no amount in the reason (it is not marked FINANCE)
    if bad_debt > 0:
        reasons.append("列入财务已计提坏账")
    alert = None
    if overdue > 0 or bad_debt > 0:
        note = next((line["notes"] for line in open_lines if line.get("notes")), None)
        alert = {
            "code": "FINANCE_RECEIVABLE_OVERDUE", "severity": "warning",
            "title": f"财务应收 · {BUCKET_LABELS.get(worst or 'none', '逾期')}",
            "detail": f"已开票未回款 {outstanding:,.2f} 元，其中逾期 {overdue:,.2f} 元"
                      + (f"、已计提坏账 {bad_debt:,.2f} 元" if bad_debt else "")
                      + (f"（截至 {report_date}）" if report_date else "") + (f"；财务备注：{note}" if note else ""),
        }

    # D77: an unpaid node whose amount equals an open invoice of the project shows that invoice; nothing is changed.
    matches: dict[str, dict[str, Any]] = {}
    used: set[str] = set()
    for node in payments:
        if node.get("status") == "paid":
            continue
        planned = _d(node.get("planned_amount"))
        line = next((l for l in open_lines if l["line_id"] not in used and planned > 0
                     and planned in (_d(l["invoiced_amount"]), _d(l["outstanding_amount"]))), None)
        if line:
            used.add(line["line_id"])
            matches[node["payment_node_id"]] = {
                "invoice_date": line.get("invoice_date"), "aging_bucket": line["aging_bucket"],
                "aging_label": BUCKET_LABELS.get(line["aging_bucket"], ""), "outstanding_amount": line["outstanding_amount"],
                "report_date": report_date,
            }
    return {
        "facts": {
            "finance_in_report": in_report,
            "finance_report_date": report_date if in_report else None,
            "finance_receivable_amount": _fmt(outstanding) if in_report else None,
            "finance_overdue_amount": _fmt(overdue) if in_report else None,
            "finance_overdue_91_amount": _fmt(overdue_91) if in_report else None,
            "finance_bad_debt_amount": _fmt(bad_debt) if in_report else None,
            "finance_aging_bucket": worst,
            "finance_receivable_check": check,
            "finance_receivable_difference": _fmt(difference),
        },
        "risk_reasons": reasons,
        "alert": alert,
        "node_matches": matches,
    }


def department_finance(lines: list[dict[str, Any]], known: set[str], owner_map: dict[str, str | None],
                       report_date: str | None) -> dict[str, Any]:
    """D75, D79, D80: the department's receivables from the latest report — each invoice once, whatever its codes."""
    open_lines = [line for line in lines if line["sheet"] in OPEN_SHEETS]
    total = lambda key, rows=open_lines: _fmt(sum((_d(r[key]) for r in rows), ZERO))
    unmatched = sorted({code for line in lines for code in line["project_numbers"] if code not in known})
    by_owner: dict[str, dict[str, Any]] = {}
    for line in open_lines:
        name = line.get("owner_name") or "未填写"
        crm = owner_map.get(name)
        key = crm or f"{name}（未对照）"
        item = by_owner.setdefault(key, {"owner": key, "crm_owner": crm, "finance_names": set(), "outstanding": ZERO, "overdue": ZERO})
        item["finance_names"].add(name)
        item["outstanding"] += _d(line["outstanding_amount"])
        item["overdue"] += _d(line["overdue_amount"]) + (_d(line["outstanding_amount"]) if line["sheet"] == "bad_debt" else ZERO)
    owners = sorted(by_owner.values(), key=lambda item: -item["overdue"])
    return {
        "report_date": report_date,
        # 待收款项 of the main sheet, as finance totals it; bad-debt invoices are reported apart (D75).
        "outstanding_amount": total("outstanding_amount", [l for l in open_lines if l["sheet"] == "receivable"]),
        "normal_amount": total("normal_amount", [l for l in open_lines if l["sheet"] == "receivable"]),
        **{f"overdue_{band}_amount": total(f"overdue_{band}", [l for l in open_lines if l["sheet"] == "receivable"]) for band in BUCKETS},
        "bad_debt_amount": total("outstanding_amount", [l for l in open_lines if l["sheet"] == "bad_debt"]),
        "week_received_amount": total("week_received_amount", [l for l in lines if l["sheet"] == "receivable"]),
        "month_received_amount": total("month_received_amount", [l for l in lines if l["sheet"] == "receivable"]),
        "invoices": len([l for l in open_lines if l["sheet"] == "receivable"]),  # 待收 invoices; bad debt apart
        "unmatched_codes": unmatched,
        "unmatched_amount": _fmt(sum((_d(l["outstanding_amount"]) for l in open_lines
                                      if not any(code in known for code in l["project_numbers"])), ZERO)),
        "by_owner": [{**item, "finance_names": sorted(item["finance_names"]), "outstanding_amount": _fmt(item["outstanding"]),
                      "overdue_amount": _fmt(item["overdue"])} for item in owners],
    } if report_date else None
