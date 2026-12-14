"""财务应收（周报） — the finance department's weekly receivables workbook (requirements baseline D75–D81).

Finance sends 《应收账款明细表》 every week. Each row is one invoice still not fully paid: 开票合计 (invoiced),
已收款项 (received), 待收款项 = 开票合计 − 已收款项 (应收账款, D81), the overdue band it sits in, the 责任人 and a note on
why it is unpaid. Fully paid invoices are not listed, so 已收款项 is not a project's total receipts; per project the
待收款项 should equal CRM 开票 − CRM 回款 (D76). Sheets:

* 应收账款明细表 — open invoices (kind ``receivable``);
* 已计提坏账准备的应收账款明细表 — invoices provided for as bad debt (``bad_debt``);
* 已回款未开票 — receipts not invoiced yet (``received_not_invoiced``).

The file has no invoice number, so an invoice is known by project code + 开票日期 + 开票合计. Each upload is kept as a
snapshot of its report date (re-uploading the same date replaces it). A code written ``A/B`` belongs to both projects;
its amount counts once in department totals (D79).
"""
from __future__ import annotations

import hashlib
import io
import json
import re
import uuid
import xml.etree.ElementTree as ET
import zipfile
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from typing import Any

from .xlsx_timesheet import NS, _shared_strings, _sheet_rows

SHEET_KINDS = {
    "应收账款明细表": "receivable",
    "已计提坏账准备的应收账款明细表": "bad_debt",
    "已回款未开票": "received_not_invoiced",
}
BUCKETS = ("1_30", "31_60", "61_90", "91_plus")
BUCKET_LABELS = {"none": "已结清", "normal": "未到期", "doubtful": "疑难（已计提坏账）", "1_30": "逾期 1–30 天", "31_60": "逾期 31–60 天",
                 "61_90": "逾期 61–90 天", "91_plus": "逾期 91 天以上"}
CODE = re.compile(r"[A-Z]{2,4}\d[0-9A-Z]{1,3}")
CENT = Decimal("0.01")


class FinanceImportError(ValueError):
    """A workbook that is not the finance receivables report, or that cannot be read; nothing is imported."""


def _money(value: Any) -> Decimal:
    if value in (None, ""):
        return Decimal("0")
    try:
        return Decimal(str(value).replace(",", "").strip()).quantize(CENT, rounding=ROUND_HALF_UP)
    except (InvalidOperation, ValueError):
        return Decimal("0")


def _text(value: Any) -> str:
    return re.sub(r"\s+", "", str(value)) if value not in (None, "") else ""


def _date(value: Any) -> str | None:
    """开票日期 is text (2026-10-08, 2026.10.08) or an Excel serial number."""
    text = str(value or "").strip()
    if not text:
        return None
    if re.fullmatch(r"\d+(\.\d+)?", text) and float(text) > 20000:
        return (date(1899, 12, 30) + timedelta(days=int(float(text)))).isoformat()
    match = re.match(r"(\d{4})[-./年](\d{1,2})[-./月](\d{1,2})", text)
    return f"{match[1]}-{int(match[2]):02d}-{int(match[3]):02d}" if match else None


def split_codes(raw: Any) -> list[str]:
    """「FTK403/GMI403」 → [FTK403, GMI403]; a plain code → [code]; anything else → []."""
    return list(dict.fromkeys(CODE.findall(str(raw or "").upper())))


def _sheets(workbook_bytes: bytes) -> list[tuple[str, list[list[Any]]]]:
    try:
        archive = zipfile.ZipFile(io.BytesIO(workbook_bytes))
    except zipfile.BadZipFile as exc:
        raise FinanceImportError("不是 xlsx 文件，请上传财务的《应收账款明细表》") from exc
    with archive:
        shared = _shared_strings(archive)
        workbook = ET.fromstring(archive.read("xl/workbook.xml"))
        rels = ET.fromstring(archive.read("xl/_rels/workbook.xml.rels"))
        targets = {rel.attrib["Id"]: rel.attrib["Target"] for rel in rels}
        result = []
        for sheet in workbook.findall(".//a:sheets/a:sheet", NS):
            rel_id = sheet.attrib.get("{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id")
            target = targets.get(rel_id or "", "")
            path = target.lstrip("/") if target.startswith("/") else f"xl/{target}"
            if path in archive.namelist():
                result.append((sheet.attrib.get("name", ""), _sheet_rows(archive.read(path), shared)))
        return result


def _layout(rows: list[list[Any]]) -> tuple[int, dict[str, int]] | None:
    """The header row (the one naming 项目代码) and the columns, by header text. The aging block starts at 「正常」,
    which may sit one or two rows below a merged 「应收账款明细」 header; then four bands × (前期金额, 本期增加, 本期减少)."""
    for index, row in enumerate(rows[:10]):
        headers = [_text(cell) for cell in row]
        if "项目代码" not in headers:
            continue
        columns: dict[str, int] = {}
        for col, header in enumerate(headers):
            for name in ("客户名称", "项目代码", "开票日期", "本月开票金额", "前期开票金额", "开票合计", "已收款项", "待收款项",
                         "本周回款", "本月回款", "疑难款项", "责任人", "备注", "回款日期", "回款金额", "开票时间"):
                if header == name and name not in columns:
                    columns[name] = col
            if header.startswith("累计未开票预收"):
                columns["累计未开票预收"] = col
        for look in rows[index:index + 3]:
            normal = next((col for col, cell in enumerate(look) if _text(cell) == "正常"), None)
            if normal is not None:
                columns["正常"] = normal
                break
        last_header = max([index, *(i for i in range(index, min(index + 3, len(rows)))
                                    if any(_text(c) in {"前期金额", "正常"} for c in rows[i]))])
        return last_header, columns
    return None


def _line(row: list[Any], columns: dict[str, int], kind: str, report_date: str, seq: int) -> dict[str, Any] | None:
    cell = lambda name: row[columns[name]] if name in columns and columns[name] < len(row) else None
    raw_code = str(cell("项目代码") or "").strip()
    codes = split_codes(raw_code)
    if not codes:
        return None
    invoiced = _money(cell("开票合计"))
    received = _money(cell("已收款项"))
    outstanding = _money(cell("待收款项")) if cell("待收款项") not in (None, "") else invoiced - received
    bands: dict[str, Decimal] = {}
    increase = decrease = Decimal("0")
    if "正常" in columns:
        start = columns["正常"]
        for i, band in enumerate(BUCKETS):
            base = start + 1 + i * 3
            values = [_money(row[c]) if c < len(row) else Decimal("0") for c in (base, base + 1, base + 2)]
            bands[band] = values[0] + values[1] - values[2]
            increase += values[1]
            decrease += values[2]
        normal = _money(row[start]) if start < len(row) else Decimal("0")
    else:
        normal = Decimal("0")
    overdue = sum(bands.values(), Decimal("0"))
    bucket = next((band for band in reversed(BUCKETS) if bands.get(band, Decimal("0")) > 0), None)
    if not bucket and kind == "bad_debt" and outstanding > 0:
        bucket = "doubtful"  # the bad-debt sheet carries no overdue bands
    bucket = bucket or ("normal" if normal > 0 or outstanding > 0 else "none")
    invoice_date = _date(cell("开票日期") or cell("开票时间"))
    key = f"{raw_code}|{invoice_date}|{invoiced}"
    return {
        "line_id": f"fr_{hashlib.sha1(f'{report_date}|{kind}|{seq}|{key}'.encode()).hexdigest()[:16]}",
        "sheet": kind, "seq": seq, "customer": str(cell("客户名称") or "").strip() or None,
        "project_code": raw_code, "project_numbers": codes, "invoice_date": invoice_date,
        "invoiced_amount": invoiced, "month_invoiced_amount": _money(cell("本月开票金额")),
        "received_amount": received if kind != "received_not_invoiced" else _money(cell("回款金额")),
        "outstanding_amount": outstanding if kind != "received_not_invoiced" else Decimal("0"),
        "week_received_amount": _money(cell("本周回款")), "month_received_amount": _money(cell("本月回款")),
        "normal_amount": normal, "overdue_amount": overdue, "aging_bucket": bucket,
        **{f"overdue_{band}": bands.get(band, Decimal("0")) for band in BUCKETS},
        "period_increase": increase, "period_decrease": decrease,
        "doubtful_amount": _money(cell("疑难款项")),
        "owner_name": str(cell("责任人") or "").strip() or None,
        "notes": str(cell("备注") or "").strip() or None,
        "received_on": _date(cell("回款日期")),
        "line_key": key,
    }


def parse_finance_receivables(workbook_bytes: bytes) -> dict[str, Any]:
    """The report date and the invoice lines of every known sheet. Refuses a workbook without the 应收账款明细表 layout."""
    sheets = _sheets(workbook_bytes)
    report_date = None
    lines: list[dict[str, Any]] = []
    found = False
    for name, rows in sheets:
        kind = SHEET_KINDS.get(name.strip())
        for row in rows[:4]:
            for value in row:
                match = re.search(r"(?:更新日期|截止日)[:：]\s*(\d{4}[.\-/]\d{1,2}[.\-/]\d{1,2})", str(value or ""))
                if match and not report_date:
                    report_date = _date(match[1])
        layout = _layout(rows)
        if kind is None and layout and {"开票合计", "待收款项"} <= set(layout[1]):
            kind = "receivable"  # a renamed first sheet with the receivable columns
        if kind is None or layout is None:
            continue
        header, columns = layout
        if kind != "received_not_invoiced" and not {"开票合计", "已收款项", "待收款项"} <= set(columns):
            continue
        found = found or kind == "receivable"
        for seq, row in enumerate(rows[header + 1:], start=1):
            line = _line(list(row), columns, kind, report_date or "", seq)
            if line:
                lines.append(line)
    if not found:
        raise FinanceImportError("这个文件不是财务的《应收账款明细表》：没有找到含「项目代码、开票合计、已收款项、待收款项」列的"
                                 "「应收账款明细表」工作表；本次没有导入任何数据。")
    if not report_date:
        raise FinanceImportError("没有找到报表日期（表头的「更新日期：2026.11.27」或「截止日：…」）；本次没有导入任何数据。")
    for line in lines:  # ids depend on the report date, known only after the first sheet's header
        line["line_id"] = f"fr_{hashlib.sha1(f'{report_date}|{line['sheet']}|{line['seq']}|{line['line_key']}'.encode()).hexdigest()[:16]}"
    return {"report_date": report_date, "lines": lines}


def _store(value: Any) -> Any:
    if isinstance(value, Decimal):
        return format(value, ".2f")
    if isinstance(value, list):
        return json.dumps(value, ensure_ascii=False)
    return value


LINE_COLUMNS = ("line_id", "sheet", "seq", "customer", "project_code", "project_numbers", "invoice_date", "invoiced_amount",
                "month_invoiced_amount", "received_amount", "outstanding_amount", "week_received_amount",
                "month_received_amount", "normal_amount", "overdue_amount", "aging_bucket", "overdue_1_30", "overdue_31_60",
                "overdue_61_90", "overdue_91_plus", "period_increase", "period_decrease", "doubtful_amount", "owner_name",
                "notes", "received_on", "line_key")


def store_snapshot(database: Any, parsed: dict[str, Any], filename: str | None, actor: str | None) -> dict[str, Any]:
    """Saves one report as the snapshot of its date (replacing an earlier upload of the same date)."""
    report_date = parsed["report_date"]
    now = datetime.now(timezone.utc).isoformat(timespec="seconds")
    import_id = f"fri_{uuid.uuid4().hex[:12]}"
    receivable = [l for l in parsed["lines"] if l["sheet"] == "receivable"]
    bad_debt = [l for l in parsed["lines"] if l["sheet"] == "bad_debt"]
    total = sum((l["outstanding_amount"] for l in receivable), Decimal("0"))
    with database.connect() as connection:
        replaced = connection.execute("SELECT COUNT(*) FROM finance_receivable_imports WHERE report_date = ?", (report_date,)).fetchone()[0]
        connection.execute("DELETE FROM finance_receivables WHERE report_date = ?", (report_date,))
        connection.execute("DELETE FROM finance_receivable_imports WHERE report_date = ?", (report_date,))
        connection.execute(
            """INSERT INTO finance_receivable_imports(import_id, report_date, filename, imported_at, imported_by, line_count,
               outstanding_total) VALUES (?, ?, ?, ?, ?, ?, ?)""",
            (import_id, report_date, filename, now, actor, len(parsed["lines"]), format(total, ".2f")))
        for line in parsed["lines"]:
            connection.execute(
                f"INSERT INTO finance_receivables(import_id, report_date, {', '.join(LINE_COLUMNS)}) "
                f"VALUES (?, ?, {', '.join('?' for _ in LINE_COLUMNS)})",
                (import_id, report_date, *(_store(line[c]) for c in LINE_COLUMNS)))
        connection.commit()
    return {"import_id": import_id, "report_date": report_date, "replaced": bool(replaced), "lines": len(parsed["lines"]),
            "receivable_lines": len(receivable), "bad_debt_lines": len(bad_debt), "outstanding_total": format(total, ".2f"),
            "bad_debt_total": format(sum((l["outstanding_amount"] for l in bad_debt), Decimal("0")), ".2f")}


def latest_lines(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """The lines of the newest report date, with their codes decoded."""
    if not rows:
        return []
    latest = max(row["report_date"] for row in rows)
    result = []
    for row in rows:
        if row["report_date"] == latest:
            item = dict(row)
            item["project_numbers"] = json.loads(item.get("project_numbers") or "[]")
            result.append(item)
    return result


# ------------------------------------------------------------------ D82–D85: one report against the one before
# The report has no invoice number, so the same invoice in two reports is the same 「项目代码|开票日期|开票合计」
# (line_key). Two invoices of one project with the same date and amount pair up in report order. An invoice that
# moves between the receivable and bad-debt sheets keeps its key and pairs across sheets.
OPEN_SHEETS = ("receivable", "bad_debt")


def _dec(value: Any) -> Decimal:
    try:
        return Decimal(str(value)) if value not in (None, "") else Decimal("0")
    except (InvalidOperation, ValueError):
        return Decimal("0")


def report_history(rows: list[dict[str, Any]]) -> list[tuple[str, list[dict[str, Any]]]]:
    """Every stored report, oldest first, with its codes decoded."""
    reports: dict[str, list[dict[str, Any]]] = {}
    for row in rows:
        item = dict(row)
        if isinstance(item.get("project_numbers"), str):
            item["project_numbers"] = json.loads(item["project_numbers"] or "[]")
        reports.setdefault(item["report_date"], []).append(item)
    return [(day, sorted(lines, key=lambda l: (l["sheet"], l["seq"]))) for day, lines in sorted(reports.items())]

def _entry(change: str, before: dict[str, Any] | None, after: dict[str, Any] | None) -> dict[str, Any]:
    line = after or before or {}
    return {
        "change": change, "line_id": (after or {}).get("line_id"), "previous_line_id": (before or {}).get("line_id"),
        "line_key": line.get("line_key"), "sheet": (after or before or {}).get("sheet"),
        "previous_sheet": (before or {}).get("sheet"), "customer": line.get("customer"), "project_code": line.get("project_code"),
        "project_numbers": line.get("project_numbers") or [], "invoice_date": line.get("invoice_date"),
        "invoiced_amount": line.get("invoiced_amount"),
        "previous_outstanding_amount": (before or {}).get("outstanding_amount"),
        "outstanding_amount": (after or {}).get("outstanding_amount"),
        "previous_aging_bucket": (before or {}).get("aging_bucket"), "aging_bucket": (after or {}).get("aging_bucket"),
        "week_received_amount": (after or {}).get("week_received_amount"),
        "owner_name": line.get("owner_name"), "notes": line.get("notes"),
    }

def compare_reports(current: list[dict[str, Any]], previous: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """D82: every invoice of either report, classified — paid (待收 went down), increased, unchanged, new, moved between
    sheets, or no longer listed (still owing / already settled last time)."""
    cur = [l for l in current if l["sheet"] in OPEN_SHEETS]
    prev = [l for l in previous if l["sheet"] in OPEN_SHEETS]
    waiting: dict[str, list[dict[str, Any]]] = {}
    for line in cur:
        waiting.setdefault(line["line_key"], []).append(line)
    entries: list[dict[str, Any]] = []
    unpaired: list[dict[str, Any]] = []
    for before in prev:  # same sheet first
        pool = waiting.get(before["line_key"], [])
        after = next((l for l in pool if l["sheet"] == before["sheet"]), None)
        if after is None:
            unpaired.append(before)
            continue
        pool.remove(after)
        delta = _dec(before["outstanding_amount"]) - _dec(after["outstanding_amount"])
        entries.append(_entry("paid" if delta > 0 else "increased" if delta < 0 else "unchanged", before, after))
    for before in unpaired:  # then across sheets: provided for as bad debt, or back from it
        pool = waiting.get(before["line_key"], [])
        if pool:
            after = pool.pop(0)
            entries.append(_entry("moved_to_bad_debt" if after["sheet"] == "bad_debt" else "moved_from_bad_debt", before, after))
        else:
            entries.append(_entry("dropped_owing" if _dec(before["outstanding_amount"]) > 0 else "dropped_settled", before, None))
    entries.extend(_entry("new", None, after) for pool in waiting.values() for after in pool)
    return entries

def dropped_invoices(history: list[tuple[str, list[dict[str, Any]]]], reviews: dict[str, dict[str, Any]]) -> list[dict[str, Any]]:
    """D84, D85: every invoice that left the report while still owing, across all consecutive reports. Each stays a
    to-do until someone confirms with finance what happened (paid, reversed, moved) or it is listed again."""
    result = []
    for index in range(1, len(history)):
        (before_date, before), (after_date, after) = history[index - 1], history[index]
        seen: dict[tuple[str, str], int] = {}
        occurrence = {}
        for line in before:
            if line["sheet"] in OPEN_SHEETS:
                slot = (line["sheet"], line["line_key"])
                occurrence[line["line_id"]] = seen.get(slot, 0)
                seen[slot] = seen.get(slot, 0) + 1
        for entry in compare_reports(after, before):
            if entry["change"] != "dropped_owing":
                continue
            line = next(l for l in before if l["line_id"] == entry["previous_line_id"])
            key = f"{before_date}|{line['sheet']}|{line['line_key']}|{occurrence[line['line_id']]}"
            review = reviews.get(key)
            reappeared = any(l["line_key"] == line["line_key"] for _, lines in history[index + 1:] for l in lines
                             if l["sheet"] in OPEN_SHEETS)
            result.append({
                "dropped_id": key, "previous_line_id": line["line_id"], "line_key": line["line_key"],
                "project_code": line.get("project_code"), "project_numbers": line.get("project_numbers") or [],
                "customer": line.get("customer"), "sheet": line["sheet"], "invoice_date": line.get("invoice_date"),
                "invoiced_amount": line.get("invoiced_amount"), "outstanding_amount": line.get("outstanding_amount"),
                "aging_bucket": line.get("aging_bucket"), "owner_name": line.get("owner_name"), "notes": line.get("notes"),
                "last_report_date": before_date, "missing_from_report_date": after_date,
                "status": "checked" if review else "reappeared" if reappeared else "open",
                "outcome": (review or {}).get("outcome"), "note": (review or {}).get("note"),
                "reviewed_by": (review or {}).get("reviewed_by"), "reviewed_at": (review or {}).get("reviewed_at"),
            })
    return result


def week_context(rows: list[dict[str, Any]], reviews: list[dict[str, Any]]) -> dict[str, Any]:
    """The latest report against the one before (D82) and every invoice that left the report still owing (D84, D85)."""
    history = report_history(rows)
    current_date, current = history[-1] if history else (None, [])
    previous_date, previous = history[-2] if len(history) > 1 else (None, [])
    return {
        "report_date": current_date, "previous_report_date": previous_date, "report_count": len(history),
        "current": current, "previous": previous,
        "entries": compare_reports(current, previous) if previous_date else [],
        "dropped": dropped_invoices(history, {row["dropped_key"]: row for row in reviews}),
        # D105: every invoice of every report, with what it showed each week.
        "invoices": invoice_history(history),
    }


def invoice_history(history: list[tuple[str, list[dict[str, Any]]]]) -> list[dict[str, Any]]:
    """D103, D105: one entry per invoice over all stored reports. A report only lists invoices that still matter to
    finance and has no running total, so an invoice that was paid and left the report keeps its last known figures
    (listed = False); one that left while still owing is D84's question and is not used here. ``invoice_key`` is the
    line_key, with #2, #3 … for a further invoice of the same project, date and amount in the same report."""
    invoices: dict[str, dict[str, Any]] = {}
    for report_date, lines in history:
        seen: dict[str, int] = {}
        for line in lines:
            if line["sheet"] not in OPEN_SHEETS:
                continue
            seen[line["line_key"]] = seen.get(line["line_key"], 0) + 1
            number = seen[line["line_key"]]
            key = line["line_key"] if number == 1 else f"{line['line_key']}#{number}"
            earlier = invoices.get(key, {}).get("history", [])
            invoices[key] = {**line, "invoice_key": key, "report_date": report_date,
                             "history": [*earlier, (report_date, line["received_amount"], line["outstanding_amount"])]}
    latest = history[-1][0] if history else None
    return [{**item, "listed": item["report_date"] == latest} for item in invoices.values()
            if item["report_date"] == latest or _dec(item["outstanding_amount"]) <= 0]
