"""商机转合同 (requirements baseline D109, ontology 10.11.0).

An opportunity became a contract when CRM shows the opportunity as won (status 成功, i.e. 赢率 100%) and the contract
list carries a contract with the same project number (user 2026-12-15). The ontology keeps this as a relationship
(Opportunity.convertedContracts); this ledger only remembers the day the system first saw it, so that a conversion seen
in a CRM upload or synchronization can be followed up until the contract baseline is confirmed. At startup the CRM data
already held is checked: what is found there was converted before (on the first run of 10.11.0, every conversion so
far) and is kept as ``launch`` — the relationship only, no reminder.
"""
from __future__ import annotations

from datetime import date, datetime, timezone
from typing import Any, Iterable

WON_STATUSES = frozenset({"成功"})


def is_won(record: dict[str, Any]) -> bool:
    """A won opportunity: status 成功, or 赢率 100% when the status is missing."""
    if record.get("status"):
        return str(record["status"]).strip() in WON_STATUSES
    try:
        return float(record.get("probability") or 0) >= 100
    except (TypeError, ValueError):
        return False


def converted_numbers(records: Iterable[dict[str, Any]]) -> set[str]:
    """Project numbers with a won opportunity and a contract (D109)."""
    won: set[str] = set()
    contracted: set[str] = set()
    for record in records:
        number = record.get("project_number")
        if not number:
            continue
        if record.get("data_type") == "contract_order":
            contracted.add(number)
        elif record.get("data_type") == "sales_opportunity" and is_won(record):
            won.add(number)
    return won & contracted


def record_conversions(database: Any, records: Iterable[dict[str, Any]], seen_on: date,
                       import_log_id: int | None = None, source: str = "import") -> dict[str, Any]:
    """Adds the conversions not seen before: ``import`` from a CRM upload or synchronization, ``launch`` at startup."""
    numbers = converted_numbers(records)
    now = datetime.now(timezone.utc).isoformat(timespec="seconds")
    with database.connect() as connection:
        known = {row["project_number"] for row in connection.execute("SELECT project_number FROM opportunity_conversions")}
        new = sorted(numbers - known)
        connection.executemany(
            "INSERT INTO opportunity_conversions(project_number, seen_on, source, import_log_id, created_at) VALUES (?, ?, ?, ?, ?)",
            [(number, seen_on.isoformat(), source, import_log_id, now) for number in new])
        connection.commit()
    return {"source": source, "project_numbers": new}


def record_from_active(database: Any, records_repository: Any, today: date) -> dict[str, Any] | None:
    """At startup: the conversions in the current CRM snapshot that the ledger does not have yet."""
    snapshot = records_repository.export_records()
    rows = (snapshot or {}).get("records") or []
    if not rows:
        return None
    return record_conversions(database, rows, today, source="launch")
