"""Every receipt and every shortfall date kept, and finance's receipts offered for confirmation (requirements baseline
D103, ontology 10.8.0, build package 2026-12-12-partial-receipt-trail.yaml).

The user's case, SEY101 上线: 30% of the contract (376,225.80) was invoiced in full, the customer paid half, and the
system still said 未到账. A partial receipt, the shortfall that is followed up, and the later rest must all stay on
record; when finance's weekly report shows money the PM has not confirmed, the node says so and offers the receipt.
"""
from fastapi.testclient import TestClient

from app.main import create_app

from test_annual_plan_metrics import apply
from test_api import settings
from test_finance_receivables import row, upload as upload_finance, workbook
from test_partial_receipts import LATER, confirm, node, nodes, overview, project

SOON = "2099-06-30"


def ontology_objects(client, object_type, node_id):
    rows = client.get(f"/api/v1/ontology/objects/{object_type}?pageSize=200").json()["data"]
    return [o["properties"] for o in rows if o["properties"]["paymentNodeId"] == node_id]


def node_row(client, name):
    return nodes(client)[name]


def test_each_receipt_is_kept_and_the_node_holds_their_sum(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        node_id = node_row(client, "首期款")["payment_node_id"]
        assert confirm(client, "首期款", actualAmount="30000", actualDate="2026-10-01", remainingDueDate=LATER).status_code == 200
        assert confirm(client, "首期款", actualDate="2026-11-15").status_code == 200, "the rest, by default"

        receipts = sorted(ontology_objects(client, "PaymentReceipt", node_id), key=lambda r: r["receivedOn"])
        assert [(r["amount"], r["receivedOn"], r["shortfallAfter"], r["source"]) for r in receipts] == [
            ("30000.00", "2026-10-01", "44950.00", "manual"), ("44950.00", "2026-11-15", "0.00", "manual")]
        assert receipts[0]["receivedYear"] == 2026 and receipts[0]["confirmedBy"]
        props = node(client, "首期款")
        assert (props["status"], props["actualAmount"], props["receiptCount"], props["firstReceivedDate"], props["actualDate"]) == (
            "paid", "74950.00", 2, "2026-10-01", "2026-11-15")
        assert not (props["notes"] or "").strip(), "the records hold the history; notes are left to people"
        linked = client.get(f"/api/v1/ontology/objects/PaymentNode/{node_id}/links/receipts").json()["data"]
        assert len(linked) == 2
        assert [r["amount"] for r in node_row(client, "首期款")["receipts"]] == ["30000.00", "44950.00"], "the page sees them too"


def test_each_shortfall_date_is_kept_with_the_reason(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        node_id = node_row(client, "首期款")["payment_node_id"]
        assert confirm(client, "首期款", actualAmount="30000", actualDate="2026-10-01", remainingDueDate=SOON).status_code == 200
        move = {"paymentNode": node_id, "remainingDueDate": LATER, "reason": "客户改期"}
        from test_annual_plan_metrics import apply
        result = apply(client, "setShortfallDueDate", move)
        assert result.status_code == 200 and any(e["objectType"] == "ShortfallDueChange" for e in result.json()["data"]["edits"])
        assert apply(client, "setShortfallDueDate", move).status_code == 200, "the same date again changes nothing"

        changes = sorted(ontology_objects(client, "ShortfallDueChange", node_id), key=lambda c: c["changedAt"])
        assert [(c["fromDate"], c["toDate"], c["shortfallAmount"]) for c in changes] == [(None, SOON, "44950.00"), (SOON, LATER, "44950.00")]
        assert changes[0]["reason"] == "部分到账 30000.00 元（2026-10-01）" and changes[1]["reason"] == "客户改期"
        assert node(client, "首期款")["remainingDueDate"] == LATER


def test_finance_receipts_on_a_matched_invoice_are_offered_not_written(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        # D105: the sample's two payments are both 74,950.00; with another amount on 验收尾款 the invoice can only be 首期款's.
        assert apply(client, "editPaymentNode", {"paymentNode": node_row(client, "验收尾款")["payment_node_id"],
                                                 "plannedAmount": "74951"}).status_code == 200
        before = project(client)
        # TPL149 首期款 is 74,950.00: finance invoiced it in full; the second report shows half of it received.
        assert upload_finance(client, workbook([row(1, "TPL149", "74950", "0", o30="74950")])).status_code == 200
        assert upload_finance(client, workbook([row(1, "TPL149", "74950", "37475", o30="37475")], report="2026.12.04")).status_code == 200

        invoice = node_row(client, "首期款")["finance_invoice"]
        assert (invoice["invoiced_amount"], invoice["received_amount"], invoice["outstanding_amount"]) == ("74950.00", "37475.00", "37475.00")
        assert invoice["finance_receipts"] == [{"report_date": "2026-12-04", "amount": "37475.00", "received_amount": "37475.00"}]
        assert (invoice["confirmed_amount"], invoice["unconfirmed_amount"], invoice["first_seen_report_date"]) == ("0.00", "37475.00", "2026-12-04")
        after = project(client)
        assert after["financeUnconfirmedReceiptAmount"] == "37475.00"
        assert node(client, "首期款")["status"] != "paid" and not node_row(client, "首期款")["receipts"], "finance writes nothing"
        alert = next(a for a in overview(client)["anomaly_alerts"] if a["code"] == "FINANCE_RECEIPT_UNCONFIRMED")
        assert alert["severity"] == "warning" and alert["payment_node_id"] == node_row(client, "首期款")["payment_node_id"]
        assert "37,475.00" in alert["detail"] and "2026-12-04" in alert["detail"]
        assert "财务周报显示已到账" not in " ".join(after["riskReasons"] or []), "a to-do, not a risk reason"

        assert confirm(client, "首期款", actualAmount="37475", actualDate="2026-12-04", remainingDueDate=LATER,
                       receiptSource="financeReport", financeReportDate="2026-12-04").status_code == 200
        [receipt] = node_row(client, "首期款")["receipts"]
        assert (receipt["source"], receipt["finance_report_date"], receipt["amount"]) == ("financeReport", "2026-12-04", "37475.00")
        assert project(client)["financeUnconfirmedReceiptAmount"] is None
        assert not [a for a in overview(client)["anomaly_alerts"] if a["code"] == "FINANCE_RECEIPT_UNCONFIRMED"]
        assert node_row(client, "首期款")["finance_invoice"]["confirmed_amount"] == "37475.00"
        del before


def test_receipts_from_before_are_migrated_once(tmp_path):
    config = settings(tmp_path)
    with TestClient(create_app(config)) as client:
        node_id = node_row(client, "首期款")["payment_node_id"]
        with client.app.state.project_repository.database.connect() as connection:  # as stored before 10.8.0
            connection.execute("UPDATE payment_nodes SET status='partially_paid', actual_amount='300.00', actual_date='2026-09-01', "
                               "remaining_due_date=? WHERE payment_node_id=?", (LATER, node_id))
            connection.commit()
    for _ in range(2):  # every start runs the migration; it adds the record once
        with TestClient(create_app(config)) as client:
            receipts = ontology_objects(client, "PaymentReceipt", node_id)
    [receipt] = receipts
    assert (receipt["amount"], receipt["receivedOn"], receipt["source"], receipt["shortfallAfter"], receipt["confirmedBy"]) == (
        "300.00", "2026-09-01", "migrated", "74650.00", "系统迁移")
    assert "分次明细不详" in receipt["notes"]
