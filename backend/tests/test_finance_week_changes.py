"""财务应收周报 · 本期与上期对比 (requirements baseline D82–D85, ontology 10.1.0, user 2026-12-07).

Two weekly reports of finance's 《应收账款明细表》 are compared invoice by invoice (项目代码 + 开票日期 + 开票合计,
the report has no invoice number). Last week's 待收 + 新开票 − 已有发票回款 − 不再列出（仍有待收） = this week's 待收.
An invoice that leaves the report while still owing is a project to-do until someone checks with finance.
"""
from __future__ import annotations

from dataclasses import replace

from fastapi.testclient import TestClient

from app.finance_receivables import compare_reports, parse_finance_receivables
from app.main import create_app

from test_annual_plan_metrics import apply
from test_api import settings
from test_finance_receivables import project, row, upload, workbook

# 11-27: TPL149 overdue 1–30; a shared WDR101/ZMJ113 invoice still owing; a ZMJ113 invoice already settled (待收 0).
WEEK_1 = [row(1, "TPL149", "74950", "0", o30="74950"),
          row(2, "WDR101/ZMJ113", "50000", "0", normal="50000", invoice_date="2026-11-01", note="客户走付款流程"),
          row(3, "ZMJ113", "20000", "20000", invoice_date="2026-09-01")]
# 12-04: TPL149 half paid and now not due; a new TPL149 invoice, half received the same week; the other two gone.
WEEK_2 = [row(1, "TPL149", "74950", "50000", normal="24950", week="50000"),
          row(2, "TPL149", "30000", "10000", normal="20000", invoice_date="2026-12-01", week="10000")]


def overview(client, code, headers=None):
    return client.post("/api/v1/ontology/functions/projectOverview/execute", headers=headers or {},
                       json={"parameters": {"project": code}}).json()["data"]["result"]


def dropped_objects(client, headers=None):
    return [o for o in client.get("/api/v1/ontology/objects/FinanceDroppedInvoice", headers=headers or {}).json()["data"]]


def test_each_invoice_is_classified_against_last_week():
    before = parse_finance_receivables(workbook(WEEK_1))["lines"]
    after = parse_finance_receivables(workbook(WEEK_2, report="2026.12.04"))["lines"]
    changes = {(e["project_code"], e["invoice_date"]): e for e in compare_reports(after, before)}
    assert changes[("TPL149", "2026-10-08")]["change"] == "paid"
    assert (changes[("TPL149", "2026-10-08")]["previous_aging_bucket"], changes[("TPL149", "2026-10-08")]["aging_bucket"]) == ("1_30", "normal")
    assert changes[("TPL149", "2026-12-01")]["change"] == "new"
    assert changes[("WDR101/ZMJ113", "2026-11-01")]["change"] == "dropped_owing"
    assert changes[("ZMJ113", "2026-09-01")]["change"] == "dropped_settled", "already 待收 0 last week: a normal clean-up"
    # Two invoices with the same code, date and amount pair up in report order, not as one.
    twins = [row(1, "TPL149", "1000", "0", normal="1000"), row(2, "TPL149", "1000", "0", normal="1000")]
    one_left = compare_reports(parse_finance_receivables(workbook(twins[:1], report="2026.12.04"))["lines"],
                               parse_finance_receivables(workbook(twins))["lines"])
    assert sorted(e["change"] for e in one_left) == ["dropped_owing", "unchanged"]
    # An invoice provided for as bad debt pairs across sheets instead of leaving the report.
    provided = workbook([row(9, "WDR101", "1", "0")], [row(1, "TPL149", "74950", "0")], report="2026.12.04")
    moved = compare_reports(parse_finance_receivables(provided)["lines"], parse_finance_receivables(workbook(WEEK_1[:1]))["lines"])
    assert {e["project_code"]: e["change"] for e in moved}["TPL149"] == "moved_to_bad_debt"


def test_department_bridge_reconciles_last_week_to_this_week(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        upload(client, workbook(WEEK_1))
        assert client.get("/api/v1/department/review").json()["data"]["finance_receivables"]["week_change"] is None, "one report: nothing to compare"
        upload(client, workbook(WEEK_2, report="2026.12.04"))
        week = client.get("/api/v1/department/review").json()["data"]["finance_receivables"]["week_change"]
        assert (week["previous_report_date"], week["report_date"], week["days_between"]) == ("2026-11-27", "2026-12-04", 7)
        assert (week["previous_amount"], week["new_amount"], week["paid_amount"], week["dropped_amount"], week["current_amount"]) == (
            "124950.00", "20000.00", "50000.00", "50000.00", "44950.00")
        assert week["change_amount"] == "-80000.00" and week["new_week_received_amount"] == "10000.00"
        normal = next(a for a in week["aging"] if a["bucket"] == "normal")
        assert (normal["previous_amount"], normal["current_amount"], normal["dropped_amount"]) == ("50000.00", "44950.00", "50000.00")
        assert week["counts"]["dropped_owing"] == 1 and week["counts"]["dropped_settled"] == 1
        gone = next(line for line in week["lines"] if line["change"] == "dropped_owing")
        assert gone["review_status"] == "open" and gone["notes"] == "客户走付款流程"


def test_project_shows_its_change_and_a_dropped_invoice_is_a_to_do_until_checked(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        upload(client, workbook(WEEK_1))
        upload(client, workbook(WEEK_2, report="2026.12.04"))
        tpl = project(client, "TPL149")
        assert (tpl["financePreviousReceivableAmount"], tpl["financeReceivableAmount"], tpl["financeWeekChangeAmount"]) == (
            "74950.00", "44950.00", "-30000.00")
        changes = {line["change"] for line in overview(client, "TPL149")["finance_week_change"]["lines"]}
        assert changes == {"paid", "new"}

        for code in ("WDR101", "ZMJ113"):  # a shared invoice is a to-do on both projects
            assert project(client, code)["financeDroppedOpen"] == 1
            alert = next(a for a in overview(client, code)["anomaly_alerts"] if a["code"] == "FINANCE_INVOICE_DROPPED")
            assert "2026-12-04" in alert["detail"] and "50,000.00" in alert["detail"]
        objects = dropped_objects(client)
        assert len(objects) == 2 and {o["properties"]["status"] for o in objects} == {"open"}
        target = next(o["primaryKey"] for o in objects if o["properties"]["projectNumber"] == "WDR101")

        refused = apply(client, "reviewFinanceDroppedInvoice", {"invoice": target, "outcome": "other"})
        assert refused.status_code != 200 and "说明" in refused.text, "「其他」 needs what finance said"
        checked = apply(client, "reviewFinanceDroppedInvoice", {"invoice": target, "outcome": "paid", "note": "财务：12-02 已到账"})
        assert checked.status_code == 200, checked.text
        assert {o["properties"]["status"] for o in dropped_objects(client)} == {"checked"}, "checking once clears both projects"
        assert project(client, "ZMJ113")["financeDroppedOpen"] == 0
        assert not any(a["code"] == "FINANCE_INVOICE_DROPPED" for a in overview(client, "WDR101")["anomaly_alerts"])
        week = client.get("/api/v1/department/review").json()["data"]["finance_receivables"]["week_change"]
        gone = next(line for line in week["lines"] if line["change"] == "dropped_owing")
        assert (gone["review_status"], gone["review_outcome"], gone["review_note"]) == ("checked", "paid", "财务：12-02 已到账")

        cleared = apply(client, "reviewFinanceDroppedInvoice", {"invoice": target})
        assert cleared.status_code == 200 and project(client, "WDR101")["financeDroppedOpen"] == 1, "an empty outcome undoes the check"


def test_an_invoice_listed_again_needs_no_check_and_older_ones_stay(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        upload(client, workbook(WEEK_1))
        upload(client, workbook(WEEK_2, report="2026.12.04"))
        upload(client, workbook(WEEK_2, report="2026.12.11"))  # nothing new: the 12-04 drop is still open, one week older
        week = client.get("/api/v1/department/review").json()["data"]["finance_receivables"]["week_change"]
        assert week["counts"]["dropped_owing"] == 0 and week["older_open_dropped"] == 1 and week["older_open_dropped_amount"] == "50000.00"
        assert project(client, "WDR101")["financeDroppedOpen"] == 1, "an unchecked drop does not disappear after a week"

        upload(client, workbook([*WEEK_2, row(3, "WDR101/ZMJ113", "50000", "0", normal="50000", invoice_date="2026-11-01")], report="2026.12.18"))
        objects = dropped_objects(client)
        assert {o["properties"]["status"] for o in objects} == {"reappeared"} and project(client, "WDR101")["financeDroppedOpen"] == 0
        refused = apply(client, "reviewFinanceDroppedInvoice", {"invoice": objects[0]["primaryKey"], "outcome": "paid"})
        assert refused.status_code != 200 and "重新列出" in refused.text


def test_amounts_of_the_comparison_follow_the_finance_marking(tmp_path):
    with TestClient(create_app(replace(settings(tmp_path), auth_enabled=True))) as client:
        admin = {"Authorization": "Bearer " + client.post("/api/v1/auth/login", json={"username": "admin", "password": "Tsnt@2026"}).json()["data"]["token"]}
        upload(client, workbook(WEEK_1), admin)
        upload(client, workbook(WEEK_2, report="2026.12.04"), admin)
        client.post("/api/v1/users", headers=admin, json={"username": "viewer", "password": "viewer-pass-1", "permissions": ["health"]})
        viewer = {"Authorization": "Bearer " + client.post("/api/v1/auth/login", json={"username": "viewer", "password": "viewer-pass-1"}).json()["data"]["token"]}
        facts = client.get("/api/v1/ontology/objects/Project/WDR101", headers=viewer).json()["data"]["properties"]
        assert facts["financeWeekChangeAmount"] is None and facts["financePreviousReceivableAmount"] is None
        assert facts["financeDroppedOpen"] == 1, "the count shows, the amounts do not"
