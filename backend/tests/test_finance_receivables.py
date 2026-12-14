"""财务应收（周报） (requirements baseline D75–D81, ontology 10.0.0, user 2026-11-28).

Finance sends 《应收账款明细表》 every week: one row per invoice still not fully paid. 开票 means the work is done and
invoiced — not revenue, not a receipt; 已收款项 is the confirmed receipt; 待收款项 = 开票合计 − 已收款项 (应收账款).
The report is kept per date, shown on projects, the home page and the department, compared with CRM (CRM 开票 − CRM
回款) as a reminder; 91 days overdue or bad debt is 关注, a shorter overdue a to-do.
"""
import base64
import io
import zipfile
from dataclasses import replace
from decimal import Decimal
from xml.sax.saxutils import escape

from fastapi.testclient import TestClient

from app.finance_receivables import FinanceImportError, parse_finance_receivables, split_codes
from app.main import create_app

from test_annual_plan_metrics import apply
from test_api import settings

HEAD = ["序号", "客户名称", "项目代码", "开票日期", "本月开票金额", "开票合计", "已收款项", "待收款项", "累计未开票预收账款",
        "本周回款", "本月回款", "正常\n",
        "逾期1-30天\n前期金额", "逾期1-30天\n本期增加", "逾期1-30天\n本期减少",
        "逾期31-60天\n前期金额", "逾期31-60天\n本期增加", "逾期31-60天\n本期减少",
        "逾期61-90天\n前期金额", "逾期61-90天\n本期增加", "逾期61-90天\n本期减少",
        "逾期91天以上\n前期金额", "逾期91天以上\n本期增加", "逾期91天以上\n本期减少", "疑难款项", "责任人", "备注"]


def row(seq, code, invoiced, received, *, normal=None, o30=None, o91=None, owner="李强", note=None, invoice_date="2026-10-08",
        week=None):
    cells = [str(seq), "测试客户", code, invoice_date, None, invoiced, received,
             str(Decimal(invoiced) - Decimal(received)), None, week, None, normal]
    bands = [o30, None, None, None, None, None, None, None, None, o91, None, None]
    return cells + bands + [None, owner, note]


def workbook(receivable_rows, bad_debt_rows=(), report="2026.11.27"):
    """A minimal xlsx with the report's sheets, written with inline strings."""
    def sheet(rows):
        xml_rows = []
        for r, values in enumerate(rows, start=1):
            cells = "".join(
                f'<c r="{chr(65 + c) if c < 26 else "A" + chr(65 + c - 26)}{r}" t="inlineStr"><is><t>{escape(str(v))}</t></is></c>'
                for c, v in enumerate(values) if v not in (None, ""))
            xml_rows.append(f'<row r="{r}">{cells}</row>')
        return ('<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
                f'<sheetData>{"".join(xml_rows)}</sheetData></worksheet>')
    sheets = [("应收账款明细表", [[None, f"更新日期：{report}"], HEAD, *receivable_rows])]
    if bad_debt_rows:
        sheets.append(("已计提坏账准备的应收账款明细表", [[None], [f"截止日：{report}"], HEAD, *bad_debt_rows]))
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as z:
        z.writestr("xl/workbook.xml", '<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
                   'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>'
                   + "".join(f'<sheet name="{n}" sheetId="{i + 1}" r:id="rId{i + 1}"/>' for i, (n, _) in enumerate(sheets))
                   + "</sheets></workbook>")
        z.writestr("xl/_rels/workbook.xml.rels", '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                   + "".join(f'<Relationship Id="rId{i + 1}" Type="worksheet" Target="worksheets/sheet{i + 1}.xml"/>' for i in range(len(sheets)))
                   + "</Relationships>")
        for i, (_, rows) in enumerate(sheets):
            z.writestr(f"xl/worksheets/sheet{i + 1}.xml", sheet(rows))
    return buffer.getvalue()


def upload(client, data, headers=None):
    return client.post("/api/v1/finance-receivables", headers=headers or {},
                       json={"filename": "应收账款明细表.xlsx", "content_base64": base64.b64encode(data).decode()})


def project(client, code):
    return client.get(f"/api/v1/ontology/objects/Project/{code}").json()["data"]["properties"]


def test_the_report_is_read_by_sheet_with_current_overdue_bands():
    parsed = parse_finance_receivables(workbook(
        [row(1, "TPL149", "74950", "0", o30="74950"), row(2, "FTK403/GMI403", "1000", "0", o91="1000")],
        [row(1, "HMA101", "82000", "0", owner="李强", note="已做坏账处理")]))
    assert parsed["report_date"] == "2026-11-27"
    lines = {line["project_code"]: line for line in parsed["lines"]}
    assert lines["TPL149"]["aging_bucket"] == "1_30" and lines["TPL149"]["outstanding_amount"] == Decimal("74950.00")
    assert lines["FTK403/GMI403"]["project_numbers"] == ["FTK403", "GMI403"] and lines["FTK403/GMI403"]["aging_bucket"] == "91_plus"
    assert lines["HMA101"]["sheet"] == "bad_debt" and lines["HMA101"]["aging_bucket"] == "doubtful"
    assert split_codes("SEY406/HJA213") == ["SEY406", "HJA213"] and split_codes("合计") == []
    for bad in (b"not a zip", workbook([], report="")):
        try:
            parse_finance_receivables(bad)
            raise AssertionError("should be refused")
        except FinanceImportError:
            pass


def test_upload_keeps_a_snapshot_per_report_date_and_lists_unmatched_codes(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        first = upload(client, workbook([row(1, "TPL149", "74950", "0", o30="74950"), row(2, "ZZZ901", "5000", "0", normal="5000")],
                                        [row(1, "HMA101", "82000", "0")]))
        assert first.status_code == 200, first.text
        data = first.json()["data"]
        assert (data["report_date"], data["receivable_lines"], data["outstanding_total"], data["bad_debt_total"]) == (
            "2026-11-27", 2, "79950.00", "82000.00"), "待收 of the main sheet; bad debt apart"
        assert data["unmatched_codes"] == ["HMA101", "ZZZ901"] and data["matched_codes"] == 1
        again = upload(client, workbook([row(1, "TPL149", "74950", "50000", o30="24950")]))
        assert again.json()["data"]["replaced"] is True, "the same report date replaces the snapshot"
        assert len(client.get("/api/v1/finance-receivables").json()["data"]) == 1
        wrong = client.post("/api/v1/finance-receivables", json={"filename": "x.xlsx", "content_base64": base64.b64encode(b"x").decode()})
        assert wrong.status_code == 422 and "应收账款明细表" in wrong.text


def test_project_facts_compare_with_crm_and_raise_overdue(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        crm = project(client, "TPL149")
        assert crm["receivableAmount"] == "74950.00", "CRM 开票 − CRM 回款 (D81)"
        assert project(client, "TPL149")["financeReceivableCheck"] is None, "not in any report yet"
        upload(client, workbook([row(1, "TPL149", "74950", "0", o30="74950", note="项目未验收")]))
        facts = project(client, "TPL149")
        assert (facts["financeReceivableAmount"], facts["financeAgingBucket"], facts["financeReceivableCheck"]) == ("74950.00", "1_30", "matched")
        assert not any("财务" in r for r in facts["riskReasons"]), "1–30 days overdue is a to-do, not a risk (D78)"
        detail = client.post("/api/v1/ontology/functions/projectOverview/execute", json={"parameters": {"project": "TPL149"}}).json()["data"]["result"]
        alert = next(a for a in detail["anomaly_alerts"] if a["code"] == "FINANCE_RECEIVABLE_OVERDUE")
        assert alert["severity"] == "warning" and "项目未验收" in alert["detail"]
        rows = {n["name"]: n for n in detail["payment_nodes"]}
        assert all(n["finance_invoice"] is None for n in rows.values()), "both payments are 74,950.00: not guessed (D105)"
        apply(client, "editPaymentNode", {"paymentNode": rows["验收尾款"]["payment_node_id"], "plannedAmount": "74951"})
        detail = client.post("/api/v1/ontology/functions/projectOverview/execute", json={"parameters": {"project": "TPL149"}}).json()["data"]["result"]
        node = next(n for n in detail["payment_nodes"] if n["name"] == "首期款")
        assert node["finance_invoice"]["aging_bucket"] == "1_30" and node["status"] != "paid", "shown, not changed (D77)"

        upload(client, workbook([row(1, "TPL149", "100000", "0", o91="100000")], [row(1, "ZMJ113", "5000", "0")], report="2026.12.04"))
        later = project(client, "TPL149")
        assert later["financeReceivableCheck"] == "finance_higher" and later["financeReceivableDifference"] == "25050.00"
        assert "财务应收逾期 91 天以上" in later["riskReasons"] and later["riskLevel"] in ("warning", "critical")
        assert "列入财务已计提坏账" in project(client, "ZMJ113")["riskReasons"]


def test_department_summary_owner_mapping_and_finance_marking(tmp_path):
    with TestClient(create_app(replace(settings(tmp_path), auth_enabled=True))) as client:
        admin = {"Authorization": "Bearer " + client.post("/api/v1/auth/login", json={"username": "admin", "password": "Tsnt@2026"}).json()["data"]["token"]}
        assert upload(client, workbook([row(1, "TPL149", "74950", "0", o30="74950", owner="李强", week="1000"),
                                        row(2, "FTK403/GMI403", "1000", "0", o91="1000", owner="程龙玉")]), admin).status_code == 200
        review = client.get("/api/v1/department/review", headers=admin).json()["data"]["finance_receivables"]
        assert (review["outstanding_amount"], review["overdue_1_30_amount"], review["overdue_91_plus_amount"], review["invoices"]) == (
            "75950.00", "74950.00", "1000.00", 2), "the shared invoice counts once"
        assert set(review["unmatched_codes"]) == {"FTK403", "GMI403"} and review["week_received_amount"] == "1000.00"
        owners = {o["properties"]["ownerName"]: o["properties"] for o in client.get("/api/v1/ontology/objects/FinanceOwner", headers=admin).json()["data"]}
        assert owners["李强"]["suggestedCrmOwner"] == project_owner(client, admin, "TPL149") and owners["李强"]["confirmed"] is False
        mapped = client.post("/api/v1/ontology/actions/setFinanceOwnerMapping/apply", headers=admin,
                             json={"parameters": {"owner": "李强", "crmOwner": "Li Qiang"}})
        assert mapped.status_code == 200, mapped.text
        review = client.get("/api/v1/department/review", headers=admin).json()["data"]["finance_receivables"]
        assert "Li Qiang" in {o["owner"] for o in review["by_owner"]} and "程龙玉（未对照）" in {o["owner"] for o in review["by_owner"]}

        client.post("/api/v1/users", headers=admin, json={"username": "viewer", "password": "viewer-pass-1", "permissions": ["health"]})
        viewer = {"Authorization": "Bearer " + client.post("/api/v1/auth/login", json={"username": "viewer", "password": "viewer-pass-1"}).json()["data"]["token"]}
        facts = client.get("/api/v1/ontology/objects/Project/TPL149", headers=viewer).json()["data"]["properties"]
        assert facts["financeReceivableAmount"] is None and facts["financeAgingBucket"] == "1_30", "the band shows, the amount does not"
        assert upload(client, workbook([row(1, "TPL149", "1", "0")]), viewer).status_code == 403, "uploading needs 数据维护"


def project_owner(client, headers, code):
    return client.get(f"/api/v1/ontology/objects/Project/{code}", headers=headers).json()["data"]["properties"]["crmOwner"]


def test_amount_words_mean_one_thing(tmp_path):
    """D81: 应收账款 = 已开票 − 已回款; 未开票 = 合同额 − 已开票; 合同未回款 = both; the ambiguous 待回款 is gone."""
    with TestClient(create_app(settings(tmp_path))) as client:
        facts = project(client, "TPL149")
        assert "outstandingReceivableAmount" not in facts
        receivable, unbilled, unpaid = (Decimal(facts[k]) for k in ("receivableAmount", "unbilledAmount", "contractUnpaidAmount"))
        assert unpaid == receivable + unbilled
        assert Decimal(facts["contractValue"]) - Decimal(facts["invoicedAmount"]) == unbilled
