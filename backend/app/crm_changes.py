"""D86: what the latest CRM upload of each kind changed, record by record.

Every upload keeps a full snapshot, so the latest 合同 upload and the latest 商机 upload are each compared with the
snapshot just before them — the same comparison that gives the 数据来源 page its 「新增 7 · 更新 12」. A record missing
from the earlier snapshot is new; one whose business fields differ is updated. 项目管理 marks and sorts projects by it.
"""
from __future__ import annotations

import sqlite3
from typing import Any

DATA_TYPES = ("contract_order", "sales_opportunity")
# The business fields an upload compares (sync_service._record_business_data), in the order a person reads them.
FIELDS = (
    ("project_number", "项目编号"),
    ("subject", "主题"),
    ("customer", "客户"),
    ("category", "分类"),
    ("signed_at", "签约 / 预计签单日期"),
    ("total_amount", "金额"),
    ("received_amount", "回款金额"),
    ("invoiced_amount", "开票金额"),
    ("owner", "所有者"),
    ("probability", "可能性"),
    ("sales_stage", "阶段"),
    ("status", "状态"),
    ("source_updated_at", "CRM 更新时间"),
)
AMOUNT_FIELDS = frozenset({"total_amount", "received_amount", "invoiced_amount"})


def _field(name: str, label: str, before: Any, after: Any) -> dict[str, Any]:
    # Amounts travel as *_amount keys so the FINANCE marking nulls them like every other amount.
    if name in AMOUNT_FIELDS:
        return {"field": name, "label": label, "before_amount": before, "after_amount": after}
    return {"field": name, "label": label, "before": before, "after": after}


def latest_crm_changes(connection: sqlite3.Connection) -> dict[str, dict[str, Any]]:
    """record_id → the change the latest upload of its kind made: kind new/updated, when, which fields."""
    changes: dict[str, dict[str, Any]] = {}
    for data_type in DATA_TYPES:
        log = connection.execute(
            "SELECT snapshot_id, filename, imported_at FROM crm_import_logs WHERE data_type = ? "
            "ORDER BY imported_at DESC, id DESC LIMIT 1", (data_type,)).fetchone()
        if not log:
            continue
        previous = connection.execute("SELECT MAX(id) FROM snapshots WHERE id < ?", (log["snapshot_id"],)).fetchone()[0]
        if previous is None:
            continue  # the very first upload: every record would be 「新增」, which says nothing
        before = {row["record_id"]: row for row in connection.execute(
            "SELECT * FROM records WHERE snapshot_id = ? AND data_type = ?", (previous, data_type))}
        for row in connection.execute(
                "SELECT * FROM records WHERE snapshot_id = ? AND data_type = ? ORDER BY id", (log["snapshot_id"], data_type)):
            old = before.get(row["record_id"])
            if old is None:
                kind, fields = "new", []
            else:
                fields = [_field(name, label, old[name], row[name]) for name, label in FIELDS if old[name] != row[name]]
                if not fields:
                    continue
                kind = "updated"
            changes[row["record_id"]] = {
                "data_type": data_type, "kind": kind, "imported_at": log["imported_at"],
                "filename": log["filename"], "fields": fields,
            }
    return changes
