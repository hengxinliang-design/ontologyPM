"""Partial receipts and the CRM comparison (requirements baseline D71, D72, ontology 9.2.0, user 2026-11-23).

A milestone can be done while the customer pays only part of the money. The manager confirms what actually arrived;
the rest stays open on the node with the date it is expected, is followed up as a to-do, becomes 关注 once that date
has passed, and is totalled for the department. CRM is the record of what was received (updated by hand, later):
operating revenue follows CRM only, and a difference between the system's confirmations and CRM is a reminder.
"""
from decimal import Decimal

from fastapi.testclient import TestClient

from app.main import create_app

from test_annual_plan_metrics import apply, review
from test_commission_projects import upload
from test_api import settings

LATER = "2099-12-31"


def nodes(client):
    return {n["name"]: n for n in client.get("/api/v1/projects/TPL149").json()["data"]["payment_nodes"]}


def node(client, name):
    response = client.get(f"/api/v1/ontology/objects/PaymentNode/{nodes(client)[name]['payment_node_id']}")
    assert response.status_code == 200, response.text
    return response.json()["data"]["properties"]


def project(client):
    return client.get("/api/v1/ontology/objects/Project/TPL149").json()["data"]["properties"]


def overview(client):
    response = client.post("/api/v1/ontology/functions/projectOverview/execute", json={"parameters": {"project": "TPL149"}})
    assert response.status_code == 200, response.text
    return response.json()["data"]["result"]


def confirm(client, name, **parameters):
    return apply(client, "confirmPaymentReceived", {"paymentNode": nodes(client)[name]["payment_node_id"], **parameters})


def test_a_partial_receipt_keeps_the_shortfall_open_until_it_arrives(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        assert "缺口的预计到账日期" in confirm(client, "首期款", actualAmount="50000").text, "a shortfall needs its date"
        assert "超过未到账金额 74950.00" in confirm(client, "首期款", actualAmount="80000", remainingDueDate=LATER).text
        assert "大于 0" in confirm(client, "首期款", actualAmount="0", remainingDueDate=LATER).text
        assert confirm(client, "首期款", actualAmount="50000", remainingDueDate=LATER).status_code == 200

        first = node(client, "首期款")
        assert (first["status"], first["actualAmount"], first["shortfallAmount"], first["remainingDueDate"]) == (
            "partially_paid", "50000.00", "24950.00", LATER)
        assert project(client)["paymentShortfallAmount"] == "24950.00"
        todo = next(e for e in overview(client)["todo_events"] if e["event_id"] == nodes(client)["首期款"]["payment_node_id"])
        assert (todo["partial"], todo["amount"], todo["due_date"], todo["completed"]) == (True, "24950.00", LATER, False)

        locked = apply(client, "editPaymentNode", {"paymentNode": nodes(client)["首期款"]["payment_node_id"], "plannedAmount": "1"})
        assert locked.status_code == 422 and "部分到账" in locked.text, "money has arrived: the plan is fixed"
        moved = apply(client, "setShortfallDueDate", {"paymentNode": nodes(client)["首期款"]["payment_node_id"],
                                                      "remainingDueDate": "2099-06-30", "reason": "客户改期"})
        assert moved.status_code == 200 and node(client, "首期款")["remainingDueDate"] == "2099-06-30"

        assert confirm(client, "首期款").status_code == 200, "no amount: the rest of it"
        done = node(client, "首期款")
        assert (done["status"], done["actualAmount"], done["shortfallAmount"]) == ("paid", "74950.00", None)
        assert project(client)["paymentShortfallAmount"] == "0.00"
        assert "只有部分到账" in apply(client, "setShortfallDueDate", {
            "paymentNode": nodes(client)["首期款"]["payment_node_id"], "remainingDueDate": LATER}).text


def test_an_overdue_shortfall_is_followed_up_as_attention(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        before = project(client)["riskReasons"]
        assert "2 个回款节点逾期" in before, "both seeded nodes are past their planned dates"
        confirm(client, "首期款", actualAmount="50000", remainingDueDate=LATER)
        reasons = project(client)["riskReasons"]
        assert "1 个回款节点逾期" in reasons and not any("缺口" in r for r in reasons), "the shortfall is not due yet"

        with client.app.state.database.connect() as connection:  # the customer did not pay on the expected date
            connection.execute("UPDATE payment_nodes SET remaining_due_date='2026-01-31' WHERE name='首期款'")
            connection.commit()
        facts = project(client)
        assert "1 个回款缺口逾期未到账" in facts["riskReasons"] and facts["overduePaymentShortfalls"] == 1
        alert = next(a for a in overview(client)["anomaly_alerts"] if a["code"] == "PAYMENT_SHORTFALL")
        assert alert["severity"] == "warning" and "缺口 24950.00 元" in alert["detail"]

        listed = client.post("/api/v1/ontology/functions/portfolioHealth/execute",
                             json={"parameters": {"paymentFollowUp": "shortfall", "pageSize": 200}}).json()["data"]["result"]
        assert [r["project_number"] for r in listed["data"]] == ["TPL149"]
        follow_up = review(client)["payment_follow_up"]
        assert (follow_up["shortfall_amount"], follow_up["shortfall_projects"], follow_up["overdue_shortfall_projects"]) == (
            "24950.00", 1, 1)


def test_confirmed_receipts_are_compared_with_crm_as_a_reminder(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        assert Decimal(project(client)["crmReceivedAmount"]) == 0 and project(client)["crmReceiptCheck"] == "matched"

        confirm(client, "首期款")
        facts = project(client)
        assert (facts["crmReceiptCheck"], facts["crmReceiptDifference"]) == ("crm_behind", "74950.00"), "CRM not updated yet"
        assert not any("CRM" in reason for reason in facts["riskReasons"]), "a reminder, not a risk"
        listed = client.post("/api/v1/ontology/functions/portfolioHealth/execute",
                             json={"parameters": {"paymentFollowUp": "crm_difference", "pageSize": 200}}).json()["data"]["result"]
        assert "TPL149" in {r["project_number"] for r in listed["data"]}

        upload(client, [{"ID": "8101", "主题": "TPL149-补充合同", "所有者": "Sales A", "签约时间": "2026-02-01",
                         "总金额": "200000", "回款金额": "74950"}])
        assert project(client)["crmReceiptCheck"] == "matched", "CRM caught up"
        upload(client, [{"ID": "8101", "主题": "TPL149-补充合同", "所有者": "Sales A", "签约时间": "2026-02-01",
                         "总金额": "200000", "回款金额": "100000"}])
        facts = project(client)
        assert (facts["crmReceiptCheck"], facts["crmReceiptDifference"]) == ("system_behind", "-25050.00"), "not confirmed here"

        assert project_without_nodes(client)["crmReceiptCheck"] is None, "only projects that manage payment nodes here"


def project_without_nodes(client):
    codes = [r["project_number"] for r in client.post("/api/v1/ontology/functions/portfolioHealth/execute",
                                                       json={"parameters": {"pageSize": 200}}).json()["data"]["result"]["data"]]
    for code in codes:
        if code != "TPL149" and not client.get(f"/api/v1/projects/{code}").json()["data"]["payment_nodes"]:
            return client.get(f"/api/v1/ontology/objects/Project/{code}").json()["data"]["properties"]
    raise AssertionError("no project without payment nodes in the example data")


def test_revenue_follows_crm_not_the_systems_confirmations(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        before = review(client)["kpis"]["collections"]["actual"]
        confirm(client, "首期款", actualDate="2026-03-10")
        after = review(client)["kpis"]["collections"]
        assert after["actual"] == before, "confirmed in the system, but CRM has not reported it"
        assert "confirmed" not in after["sources"]
