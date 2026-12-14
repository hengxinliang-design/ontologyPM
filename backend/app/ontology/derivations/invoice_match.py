"""Which payment node a finance invoice belongs to (requirements baseline D105, ontology 10.10.0).

Finance's weekly report names no contract payment and has no invoice number, so a node can only be told from the
amount — and a contract often has several payments of the same amount. The order of evidence is:

1. what a person chose (手工对应), including 「不对应回款节点」;
2. the receipt already confirmed from that invoice: the invoice stays with that node, so confirming one payment never
   moves its invoice on to the next node of the same amount;
3. the amount, only when exactly one node and one invoice can fit each other.

Anything else is left for a person to choose. Nothing here is written to a node (D77).
"""
from __future__ import annotations

from decimal import Decimal, InvalidOperation
from typing import Any

ZERO = Decimal("0")
RECEIVED = ("paid", "partially_paid")


def _d(value: Any) -> Decimal:
    try:
        return Decimal(str(value)) if value not in (None, "") else ZERO
    except InvalidOperation:
        return ZERO


def project_invoices(week: dict[str, Any] | None, project_number: str | None) -> list[dict[str, Any]]:
    """The project's invoices over every stored report (finance_receivables.invoice_history)."""
    return [i for i in (week or {}).get("invoices", []) if project_number in i["project_numbers"]]


def _holds_money(node: dict[str, Any]) -> bool:
    return node.get("status") in RECEIVED and _d(node.get("actual_amount")) > 0


def _can_fit(invoice: dict[str, Any], node: dict[str, Any]) -> bool:
    """Same amount; and a node received in full cannot own an invoice that finance still showed unpaid afterwards."""
    planned = _d(node.get("planned_amount"))
    if planned <= 0 or planned != _d(invoice["invoiced_amount"]):
        return False
    if node.get("status") == "paid" and node.get("actual_date"):
        return not any(report > node["actual_date"] and _d(owing) > 0 for report, _, owing in invoice["history"])
    return True


def match_invoices(invoices: list[dict[str, Any]], nodes: list[dict[str, Any]],
                   assignments: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    """invoice key → {basis, node_id, candidates, assignment}. basis: manual | receipt | amount (has a node);
    excluded (a person said it belongs to no node); ambiguous (a person has to choose); settled (several could fit but
    all are received, nothing to decide); none (no node of that amount)."""
    by_id = {node["payment_node_id"]: node for node in nodes}
    chosen = {row["invoice_key"]: row for row in assignments}
    result: dict[str, dict[str, Any]] = {}
    taken: set[str] = set()

    def settle(invoice: dict[str, Any], basis: str, node_id: str | None) -> None:
        result[invoice["invoice_key"]] = {"basis": basis, "node_id": node_id, "candidates": [],
                                          "assignment": chosen.get(invoice["invoice_key"]) if basis in ("manual", "excluded") else None}
        if node_id:
            taken.add(node_id)

    for invoice in invoices:
        row = chosen.get(invoice["invoice_key"])
        if row and row["payment_node_id"] is None:
            settle(invoice, "excluded", None)
        elif row and row["payment_node_id"] in by_id:  # a deleted node releases its invoice
            settle(invoice, "manual", row["payment_node_id"])

    receipts = sorted(((receipt, node) for node in nodes if _holds_money(node) for receipt in node.get("receipts") or []
                       if receipt["source"] == "financeReport"), key=lambda pair: pair[0]["confirmed_at"])
    open_invoices = {i["invoice_key"]: i for i in invoices if i["invoice_key"] not in result}
    for receipt, node in receipts:
        key = receipt.get("finance_invoice_key")
        if key and key in open_invoices:
            settle(open_invoices.pop(key), "receipt", node["payment_node_id"])
    for receipt, node in receipts:  # confirmed before 10.10.0: only the report that showed the money was kept
        if receipt.get("finance_invoice_key") or node["payment_node_id"] in taken:
            continue
        invoice = next((i for i in open_invoices.values() if _d(i["invoiced_amount"]) == _d(node.get("planned_amount"))
                        and receipt.get("finance_report_date") in {day for day, _ in received_increases(i["history"])}), None)
        if invoice:
            settle(open_invoices.pop(invoice["invoice_key"]), "receipt", node["payment_node_id"])

    while True:  # settling one pair can leave only one possibility for the next
        fits = {key: [n["payment_node_id"] for n in nodes if n["payment_node_id"] not in taken and _can_fit(invoice, n)]
                for key, invoice in open_invoices.items()}
        single = next((key for key, ids in fits.items() if len(ids) == 1
                       and sum(ids[0] in other for other in fits.values()) == 1), None)
        if single is None:
            break
        settle(open_invoices.pop(single), "amount", fits[single][0])
    for key, ids in fits.items():
        undecided = any(by_id[i].get("status") != "paid" for i in ids)
        result[key] = {"basis": "ambiguous" if undecided else "settled" if ids else "none", "node_id": None,
                       "candidates": ids, "assignment": None}
    return result


def received_increases(history: list[tuple[str, str, str]]) -> list[tuple[str, Decimal]]:
    """Each report in which an invoice's 已收 went up, with the increase."""
    result, before = [], ZERO
    for report, received, _ in history:
        amount = _d(received)
        if amount > before:
            result.append((report, amount - before))
        before = amount
    return result
