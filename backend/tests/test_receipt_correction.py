"""Correcting an over-confirmed receipt, and finding it from CRM (requirements baseline D104, ontology 10.9.0, build
package 2026-12-12-receipt-correction.yaml).

The user's case, 新宏昌 (XHC101): 蓝图确认 (20%, 467,979.40) was confirmed in full on 2026-11-20, before partial receipts
existed, but the customer paid 350,000; CRM shows 1,051,969.10 received = 启动款 701,969.10 + 350,000. Finance's report
no longer lists the paid invoice, so only CRM shows it — and nothing could correct a received node.
"""
from fastapi.testclient import TestClient

from app.main import create_app

from test_annual_plan_metrics import apply
from test_api import settings
from test_commission_projects import upload
from test_partial_receipts import LATER, confirm, node, nodes, overview, project


def in_plan_order(client):
    return sorted(nodes(client).values(), key=lambda n: (n["planned_date"], n["payment_node_id"]))


def correct(client, name, **parameters):
    return apply(client, "correctPaymentReceipt", {"paymentNode": nodes(client)[name]["payment_node_id"], **parameters})


def crm_received(client, amount):
    upload(client, [{"ID": "8101", "主题": "TPL149-补充合同", "所有者": "Sales A", "签约时间": "2026-02-01",
                     "总金额": "200000", "回款金额": amount}])


def test_an_over_confirmed_node_is_corrected_and_the_first_receipt_stays(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        assert confirm(client, "首期款", actualDate="2026-11-20").status_code == 200  # 74,950.00 in full
        result = correct(client, "首期款", receivedAmount="50000", reason="客户只付 5 万，原按全额确认", remainingDueDate=LATER)
        assert result.status_code == 200, result.text
        assert {e["objectType"] for e in result.json()["data"]["edits"]} >= {"PaymentNode", "PaymentReceipt", "ShortfallDueChange"}

        props = node(client, "首期款")
        assert (props["status"], props["actualAmount"], props["shortfallAmount"], props["remainingDueDate"], props["receiptCount"]) == (
            "partially_paid", "50000.00", "24950.00", LATER, 1)
        assert props["firstReceivedDate"] == "2026-11-20" and props["actualDate"] == "2026-11-20"
        receipts = nodes(client)["首期款"]["receipts"]
        assert [(r["amount"], r["source"], r["shortfall_after"]) for r in receipts] == [
            ("74950.00", "manual", "0.00"), ("-24950.00", "correction", "24950.00")]
        assert receipts[1]["notes"] == "客户只付 5 万，原按全额确认"
        [change] = nodes(client)["首期款"]["shortfall_changes"]
        assert (change["from_date"], change["to_date"], change["shortfall_amount"]) == (None, LATER, "24950.00")
        assert change["reason"] == "更正到账：客户只付 5 万，原按全额确认"
        assert project(client)["paymentShortfallAmount"] == "24950.00"

        assert correct(client, "首期款", receivedAmount="0", reason="款项退回").status_code == 200
        props = node(client, "首期款")
        assert (props["status"], props["actualAmount"], props["remainingDueDate"], props["actualDate"]) == ("planned", "0.00", None, None)
        assert len(nodes(client)["首期款"]["receipts"]) == 3, "every step is kept"


def test_a_correction_needs_a_reason_and_only_goes_down(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        assert "只有已到账或部分到账" in correct(client, "首期款", receivedAmount="1", reason="x", remainingDueDate=LATER).text
        assert confirm(client, "首期款").status_code == 200
        blank = correct(client, "首期款", receivedAmount="50000", reason=" ", remainingDueDate=LATER).text
        assert "原因为必填项" in blank or "必须写原因" in blank
        assert "须小于当前已到账 74950.00" in correct(client, "首期款", receivedAmount="74950", reason="x").text
        assert "不能为负数" in correct(client, "首期款", receivedAmount="-1", reason="x").text
        assert "须填写缺口的预计到账日期" in correct(client, "首期款", receivedAmount="50000", reason="x").text
        assert "不能早于今天" in correct(client, "首期款", receivedAmount="50000", reason="x", remainingDueDate="2000-01-01").text
        assert node(client, "首期款")["status"] == "paid", "nothing was changed by a refused correction"


def test_crm_received_is_laid_over_the_nodes_to_find_the_over_confirmed_one(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        first, second = in_plan_order(client)[:2]
        for row in (first, second):
            assert confirm(client, row["name"], actualDate="2026-11-20").status_code == 200
        paid = float(first["planned_amount"]) + 30000  # CRM: the first in full, 30,000 of the second
        crm_received(client, f"{paid:.2f}")
        before = project(client)
        assert before["crmReceiptCheck"] == "crm_behind" and before["crmOverConfirmedNodes"] == 1

        share = nodes(client)[second["name"]]["crm_allocation"]
        excess = float(second["planned_amount"]) - 30000
        assert share == {"crm_expected_amount": "30000.00", "confirmed_amount": f"{float(second['planned_amount']):.2f}",
                         "excess_amount": f"{excess:.2f}"}
        assert nodes(client)[first["name"]]["crm_allocation"] is None, "the first is covered by CRM"
        [alert] = [a for a in overview(client)["anomaly_alerts"] if a["code"] == "CRM_RECEIPT_OVER_CONFIRMED"]
        assert alert["payment_node_id"] == second["payment_node_id"] and alert["severity"] == "warning"
        assert "应到账 30,000.00 元" in alert["detail"] and "也可能是 CRM 未更新" in alert["detail"]
        assert "系统多于 CRM" not in " ".join(before["riskReasons"] or []), "a to-do, not a risk"

        assert correct(client, second["name"], receivedAmount="30000", reason="按 CRM 核对，客户只付 3 万",
                       remainingDueDate=LATER).status_code == 200
        after = project(client)
        assert (after["crmReceiptCheck"], after["crmOverConfirmedNodes"]) == ("matched", 0)
        assert not [a for a in overview(client)["anomaly_alerts"] if a["code"] == "CRM_RECEIPT_OVER_CONFIRMED"]
        schema = client.get("/api/v1/ontology/schema").json()["data"]
        check = next(v for v in schema["valueTypes"] if v["apiName"] == "CrmReceiptCheck")
        assert {v["value"]: v["label"] for v in check["values"]}["crm_behind"] == "系统多于 CRM"
