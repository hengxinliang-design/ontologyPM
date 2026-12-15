"""项目已发生成本 — finance's per-project cost sheet (requirements baseline D95, D99, D100).

Finance extracts, once a month, every listed project's costs accumulated to a cutoff date (截止日期, a month end):
项目代码, 合同金额, 已开票, 已回款 and, under 已发生成本, 工资及社保公积金, 差旅费, 外包成本, 业务招待费, 房租费, 商务费用
and 小计. The amounts are finance's booked amounts (excluding deductible input VAT); nothing is converted (D100).

Finance may split one workbook into a sheet per project (or per group of projects, 2026-11-30): every sheet with the
cost header is read, and all of them must give the same cutoff date. A cell under 项目代码 that holds anything besides
codes (a note such as 「备注：SEY101、103、104…」) is not a project line.

Each cutoff date is one snapshot. An upload replaces, within its cutoff, only the projects it lists; the cutoff's other
projects stay (D106, revising D99's whole-sheet replacement: finance sends one file per project). Every upload is kept in
project_cost_imports as a record of what that file held. The difference
between two consecutive snapshots of a project is what it cost in that period.

The sheet is filled in by hand, so a listed project may have no costs entered yet: every cost cell blank and 小计 a
formula 0. That row is kept as 「未录入」 (cost_entered = 0), not as a zero cost; a 0 or 「-」 typed in any cost cell is an
entered zero (D102).
"""
from __future__ import annotations

import uuid
from datetime import datetime, timezone
from decimal import Decimal
from typing import Any

import re

from .finance_receivables import CODE, _date, _money, _sheets, _text, split_codes

CATEGORIES = {  # header → column (D95; the screenshot of 2026-09-30)
    "工资及社保公积金": "labor_cost",
    "差旅费": "travel_cost",
    "外包成本": "outsourcing_cost",
    "业务招待费": "entertainment_cost",
    "房租费": "rent_cost",
    "商务费用": "business_cost",
}
# Other wordings finance has used for a category (2026-11-30: 「工资及社保」 for 工资及社保公积金).
CATEGORY_PREFIXES = {"工资": "labor_cost"}
CATEGORY_LABELS = {**{column: header for header, column in CATEGORIES.items()}, "other_cost": "其他成本"}
COST_COLUMNS = (*CATEGORIES.values(), "other_cost")
HEAD_COLUMNS = {"合同金额": "contract_amount", "已开票": "invoiced_amount", "已回款": "received_amount"}
STORED = ("cost_id", "import_id", "cutoff_date", "project_number", "seq", "contract_amount", "invoiced_amount",
          "received_amount", *COST_COLUMNS, "cost_total", "category_total", "cost_entered")


class CostImportError(ValueError):
    """A workbook that is not the project cost sheet; nothing is imported."""


def _cutoff(rows: list[list[Any]]) -> str | None:
    """「截止日期：2026年9月30日」 in one cell, or 「截止日期」 followed by a date cell."""
    for row in rows[:5]:
        for index, value in enumerate(row):
            text = _text(value)
            if not text.startswith("截止日期") and not text.startswith("截止日"):
                continue
            found = _date(text.split("：")[-1].split(":")[-1].replace("截止日期", "").replace("截止日", ""))
            if found:
                return found
            later = next((cell for cell in row[index + 1:] if cell not in (None, "")), None)
            if later is not None and _date(later):
                return _date(later)
    return None


def _layout(rows: list[list[Any]]) -> tuple[int, dict[str, int], list[int]] | None:
    """The last header row, the known columns and the unknown cost columns. The header has two rows: 项目代码,
    合同金额 … are merged down, 已发生成本 is merged across its categories, which sit on the row below."""
    for index, row in enumerate(rows[:12]):
        top = [_text(cell) for cell in row]
        if "项目代码" not in top:
            continue
        below = [_text(cell) for cell in rows[index + 1]] if index + 1 < len(rows) else []
        width = max(len(top), len(below))
        names = [(below[c] if c < len(below) and below[c] else "") or (top[c] if c < len(top) else "") for c in range(width)]
        has_sub = any(name in CATEGORIES or name == "小计" or name.startswith(tuple(CATEGORY_PREFIXES)) for name in below)
        columns: dict[str, int] = {}
        for col, name in enumerate(names):
            key = {"项目代码": "project_code", "小计": "cost_total", **HEAD_COLUMNS, **CATEGORIES}.get(name) or next(
                (column for prefix, column in CATEGORY_PREFIXES.items() if name.startswith(prefix)), None)
            if key and key not in columns:
                columns[key] = col
        if "project_code" not in columns or not (set(CATEGORIES.values()) & set(columns) or "cost_total" in columns):
            return None
        block = top.index("已发生成本") if "已发生成本" in top else min(
            (columns[c] for c in CATEGORIES.values() if c in columns), default=columns.get("cost_total", width))
        end = columns.get("cost_total", width)
        known = set(columns.values())
        unknown = [c for c in range(block, end) if c not in known and names[c]]
        return (index + 1 if has_sub else index), columns, unknown
    return None


def _only_codes(raw: str) -> bool:
    """「SEY101」, 「ZMJ179/ZMJ180」 — not a note that happens to name a project."""
    return not re.sub(r"[\s/／、,，;；&＆和及]+", "", CODE.sub("", raw.upper()))


def parse_project_costs(workbook_bytes: bytes) -> dict[str, Any]:
    """The cutoff date and one line per project code, from every sheet with the cost header. Refuses a workbook
    without one, or whose sheets give different cutoff dates."""
    try:
        sheets = _sheets(workbook_bytes)
    except Exception as exc:  # noqa: BLE001 — the receivables reader words its error for its own report
        raise CostImportError("不是 xlsx 文件，请上传财务按项目提取的成本表") from exc
    cutoffs: dict[str, str] = {}
    lines: dict[str, dict[str, Any]] = {}
    skipped: list[str] = []
    warnings: list[str] = []
    seq = 0
    for sheet_name, rows in sheets:
        layout = _layout(rows)
        if layout is None:
            continue
        cutoff = _cutoff(rows)
        if not cutoff:
            raise CostImportError(f"工作表「{sheet_name}」没有找到截止日期（表头的「截止日期：2026年9月30日」）；本次没有导入任何数据。")
        cutoffs[sheet_name] = cutoff
        header, columns, unknown = layout
        for row in rows[header + 1:]:
            cell = lambda key: row[columns[key]] if key in columns and columns[key] < len(row) else None
            raw = str(cell("project_code") or "").strip()
            codes = split_codes(raw)
            if not codes or not _only_codes(raw):
                continue  # 合计, blank rows, notes
            if len(codes) > 1:
                skipped.append(raw)  # costs cannot be split between two projects by the system
                continue
            seq += 1
            values = {key: _money(cell(key)) for key in (*HEAD_COLUMNS.values(), *CATEGORIES.values())}
            typed = [cell(key) for key in CATEGORIES.values() if key in columns] + [row[c] for c in unknown if c < len(row)]
            values["other_cost"] = sum((_money(row[c]) for c in unknown if c < len(row)), Decimal("0"))
            category_total = sum((values[c] for c in COST_COLUMNS), Decimal("0"))
            subtotal = cell("cost_total")
            total = _money(subtotal) if "cost_total" in columns and _text(subtotal) not in ("",) else category_total
            entered = any(_text(value) != "" for value in typed) or total != 0  # D102: blank cells are 「未录入」, not 0
            code = codes[0]
            if code in lines:  # the same project listed twice: added up
                warnings.append(f"{code} 在表中出现多次，已合计")
                previous = lines[code]
                for key in (*HEAD_COLUMNS.values(), *COST_COLUMNS, "cost_total", "category_total"):
                    previous[key] += {**values, "cost_total": total, "category_total": category_total}[key]
                previous["cost_entered"] = previous["cost_entered"] or entered
                continue
            lines[code] = {"project_number": code, "seq": seq, **values, "cost_total": total, "category_total": category_total,
                           "cost_entered": entered}
    if not cutoffs:
        raise CostImportError("这个文件不是财务按项目提取的成本表：没有找到含「项目代码」与「已发生成本」各类（工资及社保公积金、"
                              "差旅费……小计）的表头；本次没有导入任何数据。")
    if len(set(cutoffs.values())) > 1:
        dates = "；".join(f"「{name}」{date}" for name, date in cutoffs.items())
        raise CostImportError(f"各工作表的截止日期不一致（{dates}），一次只能导入一个截止日期；本次没有导入任何数据。")
    for line in lines.values():
        if line["cost_total"] != line["category_total"]:
            warnings.append(f"{line['project_number']} 小计 {line['cost_total']:,.2f} 与各类成本之和 "
                            f"{line['category_total']:,.2f} 相差 {line['cost_total'] - line['category_total']:,.2f}，请财务核对")
    return {"cutoff_date": next(iter(cutoffs.values())), "lines": list(lines.values()), "skipped_codes": skipped,
            "warnings": warnings, "sheets": list(cutoffs),
            "not_entered_codes": [line["project_number"] for line in lines.values() if not line["cost_entered"]]}


def period_totals(connection: Any) -> dict[str, dict[str, Any]]:
    """Per cutoff date: how many projects its snapshot holds and their summed cost, over every upload of that date."""
    totals: dict[str, dict[str, Any]] = {}
    for cutoff, total in connection.execute("SELECT cutoff_date, cost_total FROM project_costs"):
        entry = totals.setdefault(str(cutoff), {"lines": 0, "cost_total": Decimal("0")})
        entry["lines"] += 1
        entry["cost_total"] += Decimal(str(total or "0"))
    return {cutoff: {"lines": e["lines"], "cost_total": format(e["cost_total"], ".2f")} for cutoff, e in totals.items()}


def store_cost_snapshot(database: Any, parsed: dict[str, Any], filename: str | None, actor: str | None) -> dict[str, Any]:
    """Saves one sheet into the snapshot of its cutoff date, replacing only the projects it lists (D106)."""
    cutoff = parsed["cutoff_date"]
    now = datetime.now(timezone.utc).isoformat(timespec="seconds")
    import_id = f"pci_{uuid.uuid4().hex[:12]}"
    total = sum((line["cost_total"] for line in parsed["lines"]), Decimal("0"))
    codes = [line["project_number"] for line in parsed["lines"]]
    with database.connect() as connection:
        before = {str(row[0]) for row in connection.execute(
            "SELECT project_number FROM project_costs WHERE cutoff_date = ?", (cutoff,))}
        connection.executemany("DELETE FROM project_costs WHERE cutoff_date = ? AND project_number = ?",
                               [(cutoff, code) for code in codes])
        connection.execute(
            """INSERT INTO project_cost_imports(import_id, cutoff_date, filename, imported_at, imported_by, line_count, cost_total)
               VALUES (?, ?, ?, ?, ?, ?, ?)""",
            (import_id, cutoff, filename, now, actor, len(parsed["lines"]), format(total, ".2f")))
        for line in parsed["lines"]:
            row = {**line, "cost_id": f"pc_{cutoff}_{line['project_number']}", "import_id": import_id, "cutoff_date": cutoff}
            connection.execute(
                f"INSERT INTO project_costs({', '.join(STORED)}) VALUES ({', '.join('?' for _ in STORED)})",
                tuple(format(row[c], ".2f") if isinstance(row[c], Decimal) else int(row[c]) if isinstance(row[c], bool) else row[c]
                      for c in STORED))
        connection.commit()
        period = period_totals(connection).get(cutoff, {"lines": 0, "cost_total": "0.00"})
    replaced_codes = sorted(before & set(codes))
    return {"import_id": import_id, "cutoff_date": cutoff, "replaced": bool(replaced_codes), "replaced_codes": replaced_codes,
            "added_codes": sorted(set(codes) - before), "kept_codes": sorted(before - set(codes)),
            "period_lines": period["lines"], "period_cost_total": period["cost_total"], "lines": len(parsed["lines"]),
            "cost_total": format(total, ".2f"), "skipped_codes": parsed["skipped_codes"], "warnings": parsed["warnings"],
            "not_entered_codes": parsed.get("not_entered_codes", []), "sheets": parsed.get("sheets", [])}
