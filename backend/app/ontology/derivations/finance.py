"""Finance receivables on a project (requirements baseline D75–D81, ontology 10.0.0).

Each project gets what finance's latest weekly report says about it: 应收账款 still unpaid on its invoices (待收款项,
D81), how much is overdue and how long, any bad-debt provision, and whether that agrees with CRM (CRM 开票 − CRM 回款,
D76). The report is a second source: operating revenue still follows CRM (D72); a difference is a reminder.
"""
from __future__ import annotations

from decimal import Decimal
from typing import Any

from ...finance_receivables import BUCKET_LABELS, BUCKETS, OPEN_SHEETS, compare_reports

ZERO = Decimal("0")
# Worst first: which band names a project's receivables.
BUCKET_ORDER = ("doubtful", "91_plus", "61_90", "31_60", "1_30", "normal", "none")


def _d(value: Any) -> Decimal:
    try:
        return Decimal(str(value)) if value not in (None, "") else ZERO
    except Exception:  # noqa: BLE001 - stored text that is not a number counts as nothing
        return ZERO


def _fmt(value: Decimal | None) -> str | None:
    return None if value is None else format(value, ".2f")


def project_finance(lines: list[dict[str, Any]], crm_receivable: Decimal, payments: list[dict[str, Any]],
                    report_date: str | None, project_number: str | None = None,
                    week: dict[str, Any] | None = None) -> dict[str, Any]:
    """Facts, risk reasons (D78), to-do alerts, payment-node matches (D77) and the change since last week (D82–D85)
    for one project's report lines."""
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
    unconfirmed_total = ZERO
    alert_receipts: list[dict[str, Any]] = []
    for node in payments:
        if node.get("status") == "paid":
            continue
        planned = _d(node.get("planned_amount"))
        line = next((l for l in open_lines if l["line_id"] not in used and planned > 0
                     and planned in (_d(l["invoiced_amount"]), _d(l["outstanding_amount"]))), None)
        if line:
            used.add(line["line_id"])
            match = {
                "invoice_date": line.get("invoice_date"), "aging_bucket": line["aging_bucket"],
                "aging_label": BUCKET_LABELS.get(line["aging_bucket"], ""), "outstanding_amount": line["outstanding_amount"],
                "report_date": report_date,
                # D103: the invoice's own figures, and what the system has not yet confirmed of finance's receipts.
                "invoiced_amount": line["invoiced_amount"], "received_amount": line["received_amount"],
                **receipt_evidence(node, (week or {}).get("received_history", {}).get(line["line_key"], [])),
            }
            matches[node["payment_node_id"]] = match
            if match["unconfirmed_amount"]:
                unconfirmed_total += _d(match["unconfirmed_amount"])
                alert_receipts.append({
                    "code": "FINANCE_RECEIPT_UNCONFIRMED", "severity": "warning", "payment_node_id": node["payment_node_id"],
                    "title": f"{node['name']} · 财务周报显示已到账，系统未确认",
                    "detail": f"{match['first_seen_report_date']} 的财务周报显示这张发票（{line.get('invoice_date') or '日期未填'} 开票 "
                              f"{_d(line['invoiced_amount']):,.2f} 元）已收 {_d(line['received_amount']):,.2f} 元，系统已确认 "
                              f"{_d(match['confirmed_amount']):,.2f} 元，相差 {_d(match['unconfirmed_amount']):,.2f} 元；"
                              "核对后确认到账，部分到账要填写缺口预计到账日期",
                })
    change = project_week_change(project_number, outstanding if in_report else None, week)
    if change and change["open_dropped"]:
        items = [d for d in change["dropped"] if d["status"] == "open"]
        amount = sum((_d(d["outstanding_amount"]) for d in items), ZERO)
        alert_list = [alert] if alert else []
        alert_list.append({
            "code": "FINANCE_INVOICE_DROPPED", "severity": "warning",
            "title": f"财务周报不再列出 {len(items)} 张发票",
            "detail": f"{'、'.join(sorted({d['missing_from_report_date'] for d in items}))} 的周报中不再列出，上期待收 {amount:,.2f} 元，"
                      "周报中没有回款记录；请向财务确认是已回款、作废红冲还是转到别的表，确认后标记已核对",
        })
    else:
        alert_list = [alert] if alert else []
    alert_list.extend(alert_receipts)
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
            "finance_previous_report_date": (week or {}).get("previous_report_date") if change else None,
            "finance_previous_receivable_amount": change["previous_amount"] if change else None,
            "finance_week_change_amount": change["change_amount"] if change else None,
            "finance_dropped_open": change["open_dropped"] if change else 0,
            "finance_unconfirmed_receipt_amount": _fmt(unconfirmed_total) if unconfirmed_total else None,
        },
        "risk_reasons": reasons,
        "alerts": alert_list,
        "week_change": change,
        "node_matches": matches,
    }


def receipt_evidence(node: dict[str, Any], history: list[tuple[str, str]]) -> dict[str, Any]:
    """D103: finance's receipts on a matched invoice, report by report (the increase each week), against what has been
    confirmed on the node. Finance never changes the node (D77); a difference is offered for the PM to confirm, dated
    by the first report that showed more received than the node holds."""
    confirmed = _d(node.get("actual_amount")) if node.get("status") == "partially_paid" else ZERO
    weekly, before = [], ZERO
    for report_date, received in history:
        amount = _d(received)
        if amount > before:
            weekly.append({"report_date": report_date, "amount": _fmt(amount - before), "received_amount": _fmt(amount)})
        before = amount
    unconfirmed = before - confirmed
    first_seen = next((report for report, received in history if _d(received) > confirmed), None) if unconfirmed > 0 else None
    return {
        "finance_receipts": weekly,
        "confirmed_amount": _fmt(confirmed),
        "unconfirmed_amount": _fmt(unconfirmed) if unconfirmed > 0 else None,
        "first_seen_report_date": first_seen,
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


# ------------------------------------------------------------------ D82–D85: this week against last week (10.1.0)
BRIDGE_SHEET = "receivable"  # the department total is the main sheet's 待收款项 (D75)


def _sum(entries: list[dict[str, Any]], key: str) -> Decimal:
    return sum((_d(e[key]) for e in entries), ZERO)


def week_change(current: list[dict[str, Any]], previous: list[dict[str, Any]], current_date: str, previous_date: str,
                dropped: list[dict[str, Any]]) -> dict[str, Any]:
    """D82–D84: the department bridge from last week's 待收 to this week's, the aging bands of both, and the lists."""
    from datetime import date

    entries = compare_reports(current, previous)
    main = lambda e, side="sheet": e[side] == BRIDGE_SHEET
    paid = [e for e in entries if e["change"] == "paid" and main(e)]
    increased = [e for e in entries if e["change"] == "increased" and main(e)]
    new = [e for e in entries if e["change"] == "new" and main(e)]
    gone = [e for e in entries if e["change"] == "dropped_owing" and main(e, "previous_sheet")]
    moved_out = [e for e in entries if e["change"] == "moved_to_bad_debt"]
    moved_in = [e for e in entries if e["change"] == "moved_from_bad_debt"]
    prev_main = [l for l in previous if l["sheet"] == BRIDGE_SHEET]
    cur_main = [l for l in current if l["sheet"] == BRIDGE_SHEET]
    previous_total = _sum(prev_main, "outstanding_amount")
    bridge = {
        "previous_amount": previous_total,
        "new_amount": _sum(new, "outstanding_amount"),
        "paid_amount": sum((_d(e["previous_outstanding_amount"]) - _d(e["outstanding_amount"]) for e in paid), ZERO),
        "increased_amount": sum((_d(e["outstanding_amount"]) - _d(e["previous_outstanding_amount"]) for e in increased), ZERO),
        "dropped_amount": _sum(gone, "previous_outstanding_amount"),
        "moved_to_bad_debt_amount": _sum(moved_out, "previous_outstanding_amount"),
        "moved_from_bad_debt_amount": _sum(moved_in, "outstanding_amount"),
        "current_amount": _sum(cur_main, "outstanding_amount"),
    }
    gone_lines = {e["previous_line_id"] for e in gone}
    bands = [("normal", "normal_amount")] + [(band, f"overdue_{band}") for band in BUCKETS]
    aging = [{
        "bucket": bucket,
        "previous_amount": _fmt(_sum(prev_main, key)), "current_amount": _fmt(_sum(cur_main, key)),
        # how much of last week's band left with invoices that are no longer listed (not a payment)
        "dropped_amount": _fmt(sum((_d(l[key]) for l in prev_main if l["line_id"] in gone_lines), ZERO)),
    } for bucket, key in bands]
    status = {item["previous_line_id"]: item for item in dropped}
    lists = []
    for e in entries:
        if e["change"] == "unchanged" and e["aging_bucket"] == e["previous_aging_bucket"]:
            continue
        item = {**e, "aging_changed": e["change"] != "new" and e["aging_bucket"] is not None
                and e["previous_aging_bucket"] is not None and e["aging_bucket"] != e["previous_aging_bucket"]}
        if e["change"] == "dropped_owing" and e["previous_line_id"] in status:
            review = status[e["previous_line_id"]]
            item.update({"dropped_id": review["dropped_id"], "review_status": review["status"],
                         "review_outcome": review.get("outcome"), "review_note": review.get("note")})
        lists.append(item)
    order = {"dropped_owing": 0, "paid": 1, "moved_to_bad_debt": 2, "increased": 3, "new": 4, "moved_from_bad_debt": 5,
             "unchanged": 6, "dropped_settled": 7}
    size = lambda e: _d(e["invoiced_amount"]) if e["change"] == "dropped_settled" else max(
        _d(e["previous_outstanding_amount"]), _d(e["outstanding_amount"]))
    lists.sort(key=lambda e: (order[e["change"]], -size(e)))
    older_open = [d for d in dropped if d["status"] == "open" and d["missing_from_report_date"] != current_date]
    return {
        "report_date": current_date, "previous_report_date": previous_date,
        "days_between": (date.fromisoformat(current_date) - date.fromisoformat(previous_date)).days,
        **{key: _fmt(value) for key, value in bridge.items()},
        "change_amount": _fmt(bridge["current_amount"] - previous_total),
        "previous_bad_debt_amount": _fmt(_sum([l for l in previous if l["sheet"] == "bad_debt"], "outstanding_amount")),
        # 本周回款 on invoices that first appear this week: invoiced and paid in the same week, so 待收 never had it.
        "new_week_received_amount": _fmt(_sum(new, "week_received_amount")),
        "counts": {kind: sum(e["change"] == kind for e in entries) for kind in order},
        "aging": aging,
        "lines": [{**item, **{k: _fmt(_d(item[k])) if item[k] is not None else None for k in (
            "invoiced_amount", "previous_outstanding_amount", "outstanding_amount", "week_received_amount")}} for item in lists],
        "older_open_dropped": len(older_open),
        "older_open_dropped_amount": _fmt(sum((_d(d["outstanding_amount"]) for d in older_open), ZERO)),
    }


def project_week_change(project_number: str | None, outstanding: Decimal | None, week: dict[str, Any] | None) -> dict[str, Any] | None:
    """D83: this project's 待收 against last week's report, its invoices that changed, and its invoices that left the
    report still owing (D84). None when the project is in neither report and has no such invoice."""
    if not project_number or not week:
        return None
    mine = lambda item: project_number in (item.get("project_numbers") or [])
    dropped = [d for d in week.get("dropped", []) if mine(d)]
    previous_lines = [l for l in week.get("previous", []) if l["sheet"] in OPEN_SHEETS and mine(l)]
    entries = [e for e in week.get("entries", []) if mine(e)]
    if outstanding is None and not previous_lines and not dropped:
        return None
    has_previous = bool(week.get("previous_report_date"))
    previous = sum((_d(l["outstanding_amount"]) for l in previous_lines), ZERO) if previous_lines else None
    return {
        "report_date": week.get("report_date"), "previous_report_date": week.get("previous_report_date"),
        "in_previous": bool(previous_lines),
        "previous_amount": _fmt(previous),
        "change_amount": _fmt((outstanding or ZERO) - (previous or ZERO)) if has_previous else None,
        "lines": [{**e, "aging_changed": e["change"] not in ("new", "dropped_owing", "dropped_settled")
                   and e["aging_bucket"] != e["previous_aging_bucket"]} for e in entries
                  if e["change"] != "unchanged" or e["aging_bucket"] != e["previous_aging_bucket"]],
        "dropped": dropped,
        "open_dropped": sum(d["status"] == "open" for d in dropped),
    }
