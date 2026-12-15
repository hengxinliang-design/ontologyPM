"""Project costs and dynamic gross margin (requirements baseline D95–D101; ontology 10.6.0; user 2026-12-10).
Build package 2026-12-10-project-margin.yaml. The cost sheet is the one in the user's screenshot (截止 2026-09-30)."""
import base64
import io
import zipfile
from datetime import date
from decimal import Decimal
from xml.sax.saxutils import escape

import pytest
from fastapi.testclient import TestClient

from app.main import create_app
from app.ontology.derivations import margin as m
from app.project_analysis import fact_sheet
from app.project_costs import CostImportError, parse_project_costs

from test_api import settings
from test_baseline_history import configure, work
from test_commission_projects import upload as upload_contracts
from test_project_list import project
from test_roles_and_scope import BUSINESS, login, secure_client


def login_as(client, username, role, person_name):
    """An account of ``role`` created by the administrator (the client's default headers are the administrator's)."""
    created = client.post("/api/v1/users", json={"username": username, "password": f"{username}-pass-1", "role": role,
                                                  "person_name": person_name})
    assert created.status_code == 201, created.text
    return {**login(client, username, f"{username}-pass-1"), **BUSINESS}


def admin_client(tmp_path):
    client = secure_client(tmp_path)
    client.__enter__()
    client.headers.update(login(client, "admin", "Tsnt@2026"))
    return client

TOP = ["项目代码", "合同金额", "已开票", "已回款", "回款率", "已发生成本"]
SUB = [None, None, None, None, None, "工资及社保公积金", "差旅费", "外包成本", "业务招待费", "房租费", "商务费用", "小计"]
SCREENSHOT = [
    ["SEY101", "1,254,086.00", "1,003,268.80", "627,043.00", "50%", "1,140,239.62", "120,546.84", "238,100.00", "471.00", "93,268.08", None, "1,592,625.54"],
    ["SEY103", "700,000.00", "560,000.00", "350,000.00", "50%", "247,451.97", None, None, None, None, None, "247,451.97"],
    ["SEY104", "172,250.00", "137,800.00", "51,675.00", "30%", None, None, None, None, None, None, "-"],
    [],
    ["合计", "2,126,336.00", "1,701,068.80", "1,028,718.00", "48%", "1,387,691.59", "120,546.84", "238,100.00", "471.00", "93,268.08", "-", "1,840,077.51"],
]


def cost_workbook(rows=SCREENSHOT, cutoff="截止日期：2026年9月30日", top=TOP, sub=SUB):
    """The cost sheet as finance sends it: a cutoff line, then a two-row header (已发生成本 spans its categories)."""
    return cost_book(("Sheet1", rows, cutoff, top, sub))


def cost_book(*sheets):
    """A workbook of several sheets, each (name, rows, cutoff, top, sub) — finance's sheet per project (2026-11-30)."""
    def col(c):
        return chr(65 + c) if c < 26 else "A" + chr(65 + c - 26)
    def sheet_xml(rows, cutoff, top, sub):
        xml_rows = []
        for r, values in enumerate([[cutoff], top, sub, *rows], start=1):
            cells = "".join(f'<c r="{col(c)}{r}" t="inlineStr"><is><t>{escape(str(v))}</t></is></c>'
                            for c, v in enumerate(values) if v not in (None, ""))
            xml_rows.append(f'<row r="{r}">{cells}</row>')
        return ('<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
                f'<sheetData>{"".join(xml_rows)}</sheetData></worksheet>')
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as z:
        z.writestr("xl/workbook.xml", '<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
                   'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>'
                   + "".join(f'<sheet name="{escape(s[0])}" sheetId="{i}" r:id="rId{i}"/>' for i, s in enumerate(sheets, start=1))
                   + '</sheets></workbook>')
        z.writestr("xl/_rels/workbook.xml.rels", '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                   + "".join(f'<Relationship Id="rId{i}" Type="worksheet" Target="worksheets/sheet{i}.xml"/>' for i in range(1, len(sheets) + 1))
                   + '</Relationships>')
        for i, (_, rows, cutoff, top, sub) in enumerate(sheets, start=1):
            z.writestr(f"xl/worksheets/sheet{i}.xml", sheet_xml(rows, cutoff, top, sub))
    return buffer.getvalue()


def upload_costs(client, data, headers=None):
    return client.post("/api/v1/project-costs", headers=headers or {},
                       json={"filename": "项目成本.xlsx", "content_base64": base64.b64encode(data).decode()})


def contracts(client):
    upload_contracts(client, [
        {"ID": "C-SEY101", "主题": "SEY101-实施合同", "所有者": "Sales A", "签约时间": "2025-11-05", "总金额": "1254086",
         "开票金额": "1003268.80", "回款金额": "815155.90", "状态": "执行中"},
        {"ID": "C-SEY103", "主题": "SEY103-实施合同", "所有者": "Sales A", "签约时间": "2026-07-01", "总金额": "700000",
         "开票金额": "560000", "回款金额": "350000", "状态": "执行中"},
        {"ID": "C-SEY104", "主题": "SEY104-实施合同", "所有者": "Sales A", "签约时间": "2026-08-27", "总金额": "172250",
         "开票金额": "137800", "回款金额": "51675", "状态": "执行中"},
    ])


def overview(client, code, headers=None):
    response = client.get(f"/api/v1/projects/{code}", headers=headers or {})
    assert response.status_code == 200, response.text
    return response.json()["data"]


def estimate(client, code, days, reason, headers=None):
    return client.post("/api/v1/ontology/actions/estimateRemainingEffort/apply", headers=headers or {},
                       json={"parameters": {"project": code, "remainingPersonDays": days, "reason": reason}})


def cost_objects(client, code, headers=None):
    response = client.get(f"/api/v1/ontology/objects/Project/{code}/links/projectCosts", headers=headers or {})
    assert response.status_code == 200, response.text
    return [item["properties"] for item in response.json()["data"]]


def seeded(client):
    """The screenshot's projects, with SEY103's hours: 20 days in each of Jul–Sep, 10 days in Oct (after the cutoff)."""
    contracts(client)
    for month in ("2026-07", "2026-08", "2026-09"):
        work(client, "SEY103", 20, month=month, prefix=f"M{month}")
    work(client, "SEY103", 10, month="2026-10", prefix="M10")
    work(client, "SEY101", 20, month="2026-09", prefix="M101")
    assert configure(client, "SEY103", plannedEnd="2026-12-31", plannedPersonDays="120", contractType="construction").status_code == 200
    assert upload_costs(client, cost_workbook()).status_code == 200


# ------------------------------------------------------------------ R1

def test_the_cost_sheet_is_read_with_its_cutoff_and_categories():
    parsed = parse_project_costs(cost_workbook())
    assert parsed["cutoff_date"] == "2026-09-30"
    lines = {line["project_number"]: line for line in parsed["lines"]}
    assert set(lines) == {"SEY101", "SEY103", "SEY104"}, "the 合计 row and blank rows are not projects"
    assert (lines["SEY101"]["cost_total"], lines["SEY101"]["labor_cost"], lines["SEY101"]["rent_cost"]) == (
        Decimal("1592625.54"), Decimal("1140239.62"), Decimal("93268.08"))
    assert lines["SEY104"]["cost_total"] == Decimal("0") and lines["SEY103"]["received_amount"] == Decimal("350000.00")
    assert parsed["warnings"] == [], "the screenshot's subtotals equal their categories"
    # D102: SEY104's cost cells are all blank and its 小计 a formula 0 — listed, not entered; SEY103's blanks beside an
    # entered labour cost are zeros; a typed 「-」 or 0 is an entered zero.
    assert (lines["SEY101"]["cost_entered"], lines["SEY103"]["cost_entered"], lines["SEY104"]["cost_entered"]) == (True, True, False)
    assert parsed["not_entered_codes"] == ["SEY104"]
    dash = parse_project_costs(cost_workbook(rows=[["SEY104", "1", "1", "1", None, "-", None, None, None, None, None, "-"]]))
    assert dash["lines"][0]["cost_entered"] is True and dash["not_entered_codes"] == []
    # An unknown category column before 小计 goes to 其他成本; a subtotal that differs is listed for finance.
    other = parse_project_costs(cost_workbook(
        rows=[["SEY101", "1", "1", "1", None, "100", None, None, None, None, None, "50", "200"]],
        sub=[*SUB[:-1], "培训费", "小计"]))
    line = other["lines"][0]
    assert (line["other_cost"], line["cost_total"], line["category_total"]) == (Decimal("50.00"), Decimal("200.00"), Decimal("150.00"))
    assert "相差 50.00" in other["warnings"][0]


def test_every_sheet_of_a_workbook_is_read(tmp_path):
    """2026-11-30: finance sent one sheet per project; only the first sheet was read and YWS104 lost its costs. The same
    workbook headed its wages 「工资及社保」 and carried a note row under 项目代码 naming SEY101."""
    november = "截止日期：2026年11月30日"
    sub = [*SUB[:5], "工资及社保", *SUB[6:]]
    first = [["SEY101", "1254086", "1003268.8", "815155.9", "0.65", "1284521.68", "163515.83", "238100", "1047", "93268.08", None, "1780452.59"],
             ["合计", "1254086", None, None, None, None, None, None, None, None, None, "1780452.59"],
             ["备注：SEY101、103、104成本填报感觉有混淆，算作一个整体看。"]]
    yws = [["YWS104", "515923.2", "515923.2", "515923.2", "1", "87566.55", None, "46039.6", None, None, None, "133606.15"]]
    book = cost_book(("SEY101、103、104", first, november, TOP, sub), ("说明", [["只是说明"]], "", ["说明"], []),
                     ("YWS104", yws, november, TOP, sub))
    parsed = parse_project_costs(book)
    lines = {line["project_number"]: line for line in parsed["lines"]}
    assert set(lines) == {"SEY101", "YWS104"} and parsed["sheets"] == ["SEY101、103、104", "YWS104"]
    assert parsed["warnings"] == [], "the note row is not a second SEY101"
    assert (lines["SEY101"]["labor_cost"], lines["SEY101"]["other_cost"]) == (Decimal("1284521.68"), Decimal("0")), "「工资及社保」 is wages"
    assert (lines["YWS104"]["cost_total"], lines["YWS104"]["labor_cost"]) == (Decimal("133606.15"), Decimal("87566.55"))

    with pytest.raises(CostImportError, match="截止日期不一致"):
        parse_project_costs(cost_book(("A", first, november, TOP, sub), ("B", yws, "截止日期：2026年10月31日", TOP, sub)))
    split = parse_project_costs(cost_book(("ZMJ", [["ZMJ179/ZMJ180", "1", "1", "1", None, "5", None, None, None, None, None, "5"]], november, TOP, SUB)))
    assert split["lines"] == [] and split["skipped_codes"] == ["ZMJ179/ZMJ180"], "two codes in one cell still cannot be split"

    client = admin_client(tmp_path)
    try:
        stored = upload_costs(client, book).json()["data"]
        assert stored["lines"] == 2 and stored["cutoff_date"] == "2026-11-30"
    finally:
        client.__exit__(None, None, None)


def test_a_cutoff_is_replaced_by_its_newest_upload_and_months_differ(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        contracts(client)
        first = upload_costs(client, cost_workbook()).json()["data"]
        assert (first["cutoff_date"], first["lines"], first["replaced"], first["unmatched_codes"]) == ("2026-09-30", 3, False, [])
        changed = [list(r) for r in SCREENSHOT[:3]]
        changed[0][-1] = "1,600,000.00"
        again = upload_costs(client, cost_workbook(rows=changed)).json()["data"]
        assert again["replaced"] is True and again["warnings"], "the same cutoff is replaced; the new subtotal differs"
        assert [c["costTotal"] for c in cost_objects(client, "SEY101")] == ["1600000.00"]
        october = [list(r) for r in SCREENSHOT[:3]] + [["ZZZ901", "1", "1", "1", None, "1", None, None, None, None, None, "1"]]
        october[0][-1], october[0][5] = "1,700,000.00", "1,240,239.62"
        later = upload_costs(client, cost_workbook(rows=october, cutoff="截止日期：2026年10月31日")).json()["data"]
        assert later["unmatched_codes"] == ["ZZZ901"]
        rows = cost_objects(client, "SEY101")
        assert [(r["cutoffDate"], r["isLatest"], r["periodCost"]) for r in rows] == [
            ("2026-10-31", True, "100000.00"), ("2026-09-30", False, None)], "October cost = the difference of the two"
        assert len(client.get("/api/v1/project-costs").json()["data"]) == 3, "every upload is kept as a record (D106)"
        assert project(client, "SEY101")["costCutoffDate"] == "2026-10-31"


def test_an_upload_replaces_only_the_projects_it_lists(tmp_path):
    """D106 (user 2026-12-15): finance sends one file per project; uploading SEY.xlsx after 104.xlsx for the same cutoff
    wiped YWS104. An upload now replaces, within its cutoff, only the projects it lists."""
    with TestClient(create_app(settings(tmp_path))) as client:
        contracts(client)
        first = upload_costs(client, cost_workbook(rows=SCREENSHOT[1:2])).json()["data"]
        assert (first["replaced"], first["added_codes"], first["kept_codes"]) == (False, ["SEY103"], [])
        second = upload_costs(client, cost_workbook(rows=[SCREENSHOT[0], SCREENSHOT[2]])).json()["data"]
        assert (second["added_codes"], second["kept_codes"], second["period_lines"], second["period_cost_total"]) == (
            ["SEY101", "SEY104"], ["SEY103"], 3, "1840077.51"), "the earlier file's SEY103 stays"
        assert project(client, "SEY103")["costEntryStatus"] == "entered"
        sey103 = [["SEY103", "700,000.00", "560,000.00", "350,000.00", None, "300,000.00", None, None, None, None, None, "300,000.00"]]
        third = upload_costs(client, cost_workbook(rows=sey103)).json()["data"]
        assert (third["replaced"], third["replaced_codes"], third["kept_codes"]) == (True, ["SEY103"], ["SEY101", "SEY104"])
        assert [c["costTotal"] for c in cost_objects(client, "SEY103")] == ["300000.00"]
        assert [c["costTotal"] for c in cost_objects(client, "SEY101")] == ["1592625.54"]
        imports = client.get("/api/v1/project-costs").json()["data"]
        assert [i["line_count"] for i in imports] == [1, 2, 1], "each file's own record, newest first"
        assert {(i["period_line_count"], i["period_cost_total"]) for i in imports} == {(3, "1892625.54")}


def test_entered_not_entered_stale_and_not_listed_are_told_apart(tmp_path):
    """D102: the sheet is filled in by hand, so a project may be missing, blank or behind the latest sheet."""
    with TestClient(create_app(settings(tmp_path))) as client:
        contracts(client)
        assert project(client, "SEY101")["costEntryStatus"] is None, "no cost sheet uploaded yet"
        assert overview(client, "SEY101")["project_cost_status"] is None
        assert upload_costs(client, cost_workbook(rows=SCREENSHOT[:2])).status_code == 200
        assert project(client, "SEY104")["costEntryStatus"] == "notListed"
        # October: SEY101 left out, SEY103 listed but blank, SEY104 entered (a typed 「-」 is a zero).
        october = [["SEY103", "700,000.00", "560,000.00", "400,000.00", None, None, None, None, None, None, None, "-"],
                   ["SEY104", "172,250.00", "137,800.00", "51,675.00", None, "-", None, None, None, None, None, "-"]]
        result = upload_costs(client, cost_workbook(rows=october, cutoff="截止日期：2026年10月31日")).json()["data"]
        assert result["not_entered_codes"] == ["SEY103"]
        statuses = {code: project(client, code)["costEntryStatus"] for code in ("SEY101", "SEY103", "SEY104")}
        assert statuses == {"SEY101": "stale", "SEY103": "stale", "SEY104": "entered"}
        sey101, sey103 = overview(client, "SEY101")["project_margin"], overview(client, "SEY103")["project_margin"]
        assert sey101["cutoff_date"] == "2026-09-30" and sey101["notes"][0] == (
            "最新一期成本表（截至 2026-10-31）没有列出本项目，按截至 2026-09-30 的成本计算")
        assert sey103["incurred_cost_amount"] == "247451.97", "the blank October row is not a zero cost"
        assert sey103["notes"][0].startswith("最新一期成本表（截至 2026-10-31）列出了但没有录入成本")
        # November: SEY103 entered again; its period cost runs from September, the October row stays 未录入.
        november = [["SEY103", "700,000.00", "560,000.00", "400,000.00", None, "300,000.00", None, None, None, None, None, "300,000.00"]]
        upload_costs(client, cost_workbook(rows=november, cutoff="截止日期：2026年11月30日"))
        rows = cost_objects(client, "SEY103")
        assert [(r["cutoffDate"], r["costEntered"], r["periodCost"]) for r in rows] == [
            ("2026-11-30", True, "52548.03"), ("2026-10-31", False, None), ("2026-09-30", True, None)]
        assert project(client, "SEY103")["costEntryStatus"] == "entered"
        assert project(client, "SEY104")["costEntryStatus"] == "stale"


def test_a_workbook_that_is_not_the_cost_sheet_is_refused(tmp_path):
    for bad, words in ((b"not a zip", "xlsx"), (cost_workbook(cutoff="成本表"), "截止日期"),
                       (cost_workbook(top=["客户", "金额"], sub=[None, None]), "成本表")):
        try:
            parse_project_costs(bad)
            raise AssertionError("should be refused")
        except CostImportError as exc:
            assert words in str(exc)
    with TestClient(create_app(settings(tmp_path))) as client:
        refused = upload_costs(client, cost_workbook(cutoff=""))
        assert refused.status_code == 422 and "截止日期" in refused.text
        assert client.get("/api/v1/project-costs").json()["data"] == []


# ------------------------------------------------------------------ R2, R5

def test_current_margin_and_ceiling_follow_the_cost_sheet(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        seeded(client)
        sey101, sey103, sey104 = (project(client, code) for code in ("SEY101", "SEY103", "SEY104"))
        assert (sey101["currentMarginPercent"], sey101["marginCeilingPercent"]) == (-169.2, -34.6)
        assert (sey103["currentMarginPercent"], sey103["marginCeilingPercent"]) == (25.1, 62.5)
        # D102: SEY104 is listed with every cost cell blank — no margin, rather than a 100% margin on zero cost.
        assert (sey104["incurredCost"], sey104["currentMarginPercent"], sey104["costEntryStatus"]) == (None, None, "notEntered")
        assert (sey101["costEntryStatus"], sey103["costEntryStatus"]) == ("entered", "entered")
        blank = overview(client, "SEY104")
        assert blank["project_margin"] is None
        assert blank["project_cost_status"] == {"status": "notEntered", "latest_sheet_cutoff_date": "2026-09-30",
                                                "listed_cutoff_date": "2026-09-30", "entered_cutoff_date": None}
        assert not [a for a in blank["anomaly_alerts"] if a["code"].startswith(("MARGIN", "PROJECT_COST", "COST_"))]
        detail = overview(client, "SEY103")["project_margin"]
        assert (detail["cutoff_date"], detail["incurred_cost_amount"], detail["tax_rate_percent"]) == ("2026-09-30", "247451.97", 6.0)


def test_incomplete_hours_use_the_department_rate(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        seeded(client)
        sey103 = overview(client, "SEY103")["project_margin"]
        sey101 = overview(client, "SEY101")["project_margin"]
        assert (sey103["rate_basis"], sey103["hours_incomplete"], sey103["person_days_to_cutoff"]) == ("project", False, "60.00")
        rate = (Decimal("247451.97") / 60).quantize(Decimal("0.01"))
        assert sey103["cost_breakdown"]["labor_rate_amount"] == str(rate)
        assert (sey101["rate_basis"], sey101["hours_incomplete"]) == ("department", True), "signed 2025-11-05, hours from 2026"
        assert sey101["cost_breakdown"]["labor_rate_amount"] == str(rate), "the department average is SEY103's own"
        assert "工时不全，按部门平均" in sey101["notes"]
        assert project(client, "SEY101")["marginRateBasis"] == "department"



# ------------------------------------------------------------------ R3, R4

def test_a_manager_estimate_becomes_the_base_case_and_is_kept(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        seeded(client)
        system = overview(client, "SEY103")["project_margin"]
        assert system["forecast"]["base"]["source"] == "system"
        assert system["logged_after_cutoff_person_days"] == "10.00"
        assert estimate(client, "SEY103", "200", "客户追加两个模块").status_code == 200
        manager = overview(client, "SEY103")["project_margin"]
        assert manager["forecast"]["base"]["source"] == "manager"
        # Entered today (after the cutoff): 200 from today + the 10 days logged since the cutoff.
        assert manager["forecast"]["base"]["remaining_person_days"] == "210.00"
        assert manager["estimate"]["reason"] == "客户追加两个模块"
        assert manager["forecast_margin_percent"] < system["forecast_margin_percent"]
        assert estimate(client, "SEY103", None, "范围已确认，恢复系统估算").status_code == 200
        back = overview(client, "SEY103")["project_margin"]
        assert back["forecast"]["base"]["source"] == "system"
        rows = client.get("/api/v1/ontology/objects/Project/SEY103/links/remainingEffortEstimates").json()["data"]
        assert [(r["properties"]["remainingPersonDays"], r["properties"]["isCurrent"]) for r in rows] == [(None, True), ("200.00", False)]


def test_an_estimate_needs_a_reason_and_the_own_project(tmp_path):
    client = admin_client(tmp_path)
    try:
        seeded(client)
        assert "原因" in estimate(client, "SEY103", "10", "").text
        assert estimate(client, "SEY103", "-1", "估错了").status_code == 422
        headers = login_as(client, "pm_wang", "project_manager", "王经理")  # sees only their own projects
        assert estimate(client, "SEY103", "10", "我的估算", headers).status_code in (403, 404, 422)
        assert configure(client, "SEY103", projectManager="王经理", changeReason="指定项目经理").status_code == 200
        assert estimate(client, "SEY103", "10", "我的估算", headers).status_code == 200
    finally:
        client.__exit__(None, None, None)


def test_remaining_days_three_cases():
    cases = m.remaining_cases(budget_days=Decimal(100), used_to_cutoff=Decimal(60), used_total=Decimal(60), pace=Decimal(10),
                              months_to_end=Decimal(3), logged_after=Decimal(0), manager_base=None)
    assert (cases["optimistic"], cases["base"], cases["cautious"]) == (Decimal(30), Decimal(30), Decimal(30)), "乐观 never above 基准"
    over = m.remaining_cases(budget_days=Decimal(50), used_to_cutoff=Decimal(75), used_total=Decimal(75), pace=Decimal(10),
                             months_to_end=Decimal(3), logged_after=Decimal(0), manager_base=None)
    assert (over["optimistic"], over["base"], over["cautious"]) == (Decimal(0), Decimal(30), Decimal(45)), "保守 = 基准 × 1.5"
    floor = m.remaining_cases(budget_days=Decimal(100), used_to_cutoff=Decimal(60), used_total=Decimal(60), pace=Decimal(10),
                              months_to_end=Decimal(3), logged_after=Decimal(45), manager_base=None)
    assert min(floor["optimistic"], floor["base"], floor["cautious"]) == Decimal(45), "never below what was logged since"
    none = m.remaining_cases(budget_days=None, used_to_cutoff=Decimal(0), used_total=Decimal(0), pace=Decimal(10),
                             months_to_end=None, logged_after=Decimal(0), manager_base=None)
    assert (none["optimistic"], none["base"], none["cautious"]) == (None, None, None)


def test_margin_formulas():
    assert m.margin(Decimal("627043"), Decimal("1592625.54"), Decimal(6)).quantize(Decimal("0.1")) == Decimal("-169.2")
    assert m.margin(Decimal("0"), Decimal("1"), Decimal(6)) is None
    assert m.hours_incomplete(Decimal(1), Decimal(0), None, None) is True, "labour cost without hours"
    assert m.hours_incomplete(Decimal(1), Decimal(5), "2025-11-05", "2026-01-01") is True
    assert m.hours_incomplete(Decimal(1), Decimal(5), "2026-07-01", "2026-01-01") is False
    assert m.hours_incomplete(Decimal(0), Decimal(0), None, None) is False
    assert m.department_rates([(Decimal(100), Decimal(150), Decimal(10), False), (Decimal(900), Decimal(900), Decimal(1), True)]) == {
        "rate": Decimal(10), "ratio": Decimal("0.5")}, "incomplete projects stay out of the average"
    assert m.department_rates([(Decimal(100), Decimal(100), Decimal(10), True)]) is None
    hours = lambda row: Decimal(row["hours"])  # noqa: E731
    rows = [{"work_date": "2026-09-10", "hours": "8"}, {"work_date": "2026-10-05", "hours": "16"}]
    assert m.manager_remaining({"remaining_person_days": "5", "estimated_on": "2026-10-20"}, rows, "2026-09-30", Decimal(8), hours) == Decimal(7)
    assert m.manager_remaining({"remaining_person_days": "5", "estimated_on": "2026-09-01"}, rows, "2026-09-30", Decimal(8), hours) == Decimal(4)
    assert m.manager_remaining({"remaining_person_days": None, "estimated_on": "2026-09-01"}, rows, "2026-09-30", Decimal(8), hours) is None


# ------------------------------------------------------------------ R6

def test_trend_formulas():
    snapshot = {"cutoff_date": "2026-09-30", "received_amount": "100", "cost_total": "50"}
    nodes = [{"status": "planned", "planned_amount": "200", "actual_amount": "0", "planned_date": "2026-08-15"},  # overdue
             {"status": "planned", "planned_amount": "500", "actual_amount": "0", "planned_date": "2027-02-01"},
             {"status": "paid", "planned_amount": "999", "actual_amount": "999", "planned_date": "2026-10-01"}]
    points = m.trend([snapshot], tax_percent=Decimal(0), as_of=date(2026, 11, 15), crm_received=Decimal(130),
                     contract_cap=Decimal(800), payments=nodes, planned_end="2026-12-31", base_remaining_cost=Decimal(30))
    assert points[0] == {"month": "2026-09", "kind": "actual", "received_amount": "100.00", "cost_amount": "50.00", "margin_percent": 50.0}
    by_month = {p["month"]: p for p in points[1:]}
    assert list(by_month) == ["2026-10", "2026-11", "2026-12", "2027-01", "2027-02"]
    assert by_month["2026-11"]["received_amount"] == "130.00", "the CRM's receipts since the cutoff, this month"
    assert by_month["2026-12"]["received_amount"] == "330.00", "an overdue node is expected next month"
    assert by_month["2027-02"]["received_amount"] == "800.00", "receipts never exceed the contract"
    assert [by_month[k]["cost_amount"] for k in ("2026-10", "2026-12", "2027-01")] == ["60.00", "80.00", "80.00"], "cost spread to the planned end"
    assert m.trend([snapshot], tax_percent=Decimal(0), as_of=date(2026, 11, 15), crm_received=Decimal(100), contract_cap=None,
                   payments=[], planned_end=None, base_remaining_cost=None) == points[:1], "no basis, no forecast"


def test_the_trend_runs_from_the_cutoff_through_the_payment_nodes(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        seeded(client)
        points = overview(client, "SEY103")["project_margin"]["trend"]
        assert points[0] == {"month": "2026-09", "kind": "actual", "received_amount": "350000.00", "cost_amount": "247451.97",
                             "margin_percent": 25.1}
        forecast = [p for p in points if p["kind"] == "forecast"]
        assert forecast and forecast[-1]["month"] >= "2026-12"
        assert all(Decimal(p["received_amount"]) <= Decimal("700000") for p in forecast)
        assert Decimal(forecast[-1]["cost_amount"]) > Decimal("247451.97")


# ------------------------------------------------------------------ R7, R8

def test_a_project_manager_sees_totals_and_margins_but_no_cost_detail(tmp_path):
    client = admin_client(tmp_path)
    try:
        seeded(client)
        assert configure(client, "SEY103", projectManager="王经理", changeReason="指定项目经理").status_code == 200
        pm = login_as(client, "pm_wang", "project_manager", "王经理")
        detail = overview(client, "SEY103", pm)
        assert "COST_DETAIL" in detail["redacted_markings"]
        margin = detail["project_margin"]
        assert margin["cost_breakdown"] is None
        assert (margin["incurred_cost_amount"], margin["current_margin_percent"]) == ("247451.97", 25.1)
        row = cost_objects(client, "SEY103", pm)[0]
        assert row["costTotal"] == "247451.97" and row["laborCost"] is None, "the categories are COST_DETAIL"
        pmo = login_as(client, "pmo_zhao", "pmo", "赵 PMO")
        full = overview(client, "SEY103", pmo)
        assert "COST_DETAIL" not in full["redacted_markings"] and full["project_margin"]["cost_breakdown"]["labor_cost_amount"] == "247451.97"
        head = login_as(client, "head_li", "department_head", "李部长")  # no project menu, but the cost objects
        assert cost_objects(client, "SEY103", head)[0]["laborCost"] == "247451.97"
    finally:
        client.__exit__(None, None, None)


def test_ai_facts_carry_the_margin_and_the_loss_warning(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        seeded(client)
        assert configure(client, "SEY101", plannedEnd="2026-12-31", plannedPersonDays="500", contractType="construction",
                         changeReason="补齐").status_code == 200
        detail = overview(client, "SEY101")
        assert detail["project_margin"]["forecast_margin_percent"] < 0
        alert = next(a for a in detail["anomaly_alerts"] if a["code"] == "MARGIN_LOSS_FORECAST")
        assert alert["severity"] == "warning" and "预计完工毛利率" in alert["detail"]
        facts = "\n".join(fact_sheet(detail, {}))
        assert "当前毛利率（回款口径）-169.2%" in facts and "预计完工" in facts and "工时不全" in facts
        assert "工资及社保" not in facts and "人工成本单价 " not in facts, "no cost detail in the model's input"
        listed = client.post("/api/v1/ontology/functions/projectList/execute", json={"parameters": {}}).json()["data"]["result"]
        rows = listed.get("items") or listed.get("data") or []
        assert rows and all("project_margin" not in row for row in rows), "list rows stay small"
