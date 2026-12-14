"""Which payment node a finance invoice belongs to (requirements baseline D105, ontology 10.10.0, build package
2026-12-14-invoice-node-matching.yaml).

The user's case, YKD108: 签订 and 上线验收 are both 60,000. Finance's one invoice of 60,000 was received and confirmed on
签订; the node being received then "freed" the invoice and the next weekly page offered the same money on 上线验收. The
weekly report names no payment and has no running total, so where the amount fits more than one node a person chooses.
"""
from fastapi.testclient import TestClient

from app.main import create_app
from app.ontology.derivations.invoice_match import match_invoices

from test_annual_plan_metrics import apply
from test_api import settings
from test_finance_receivables import row, upload as upload_finance, workbook
from test_partial_receipts import LATER, confirm, nodes, overview, project

KEY = "TPL149|2026-10-08|74950.00"


def invoice(key, amount, *history):
    return {"invoice_key": key, "invoiced_amount": amount, "history": list(history)}


def pay_node(name, amount, status="planned", actual_date=None, received="0", receipts=()):
    return {"payment_node_id": name, "name": name, "planned_amount": amount, "status": status, "actual_date": actual_date,
            "actual_amount": received, "receipts": list(receipts)}


def receipt(report=None, key=None, source="financeReport", at="2026-12-13T21:00:00"):
    return {"source": source, "finance_report_date": report, "finance_invoice_key": key, "confirmed_at": at}


def found(invoices, payments, *chosen):
    rows = [{"invoice_key": key, "payment_node_id": node_id} for key, node_id in chosen]
    return {key: (m["basis"], m["node_id"], m["candidates"]) for key, m in match_invoices(invoices, payments, rows).items()}


def test_a_confirmed_invoice_stays_with_its_node():
    """YKD108: the receipt on 签订 came from this invoice; 上线验收 of the same amount is left alone."""
    paid_twice = invoice("A", "60000.00", ("2026-12-04", "60000.00", "0.00"), ("2026-12-11", "60000.00", "0.00"))
    later = pay_node("上线验收", "60000")
    for evidence in (receipt("2026-12-04", "A"), receipt("2026-12-04")):  # with the invoice, or from before 10.10.0
        signed = pay_node("签订", "60000", "paid", "2026-12-04", "60000", [evidence])
        assert found([paid_twice], [signed, later]) == {"A": ("receipt", "签订", [])}
        # the next invoice of the same amount can only be the other node's
        second = invoice("B", "60000.00", ("2027-02-05", "0.00", "60000.00"))
        assert found([paid_twice, second], [signed, later])["B"] == ("amount", "上线验收", [])


def test_the_amount_decides_only_when_one_node_and_one_invoice_fit():
    unpaid = invoice("A", "107938.50", ("2026-12-11", "0.00", "107938.50"))
    signed, live = pay_node("签订", "107938.50"), pay_node("上线", "107938.5")
    assert found([unpaid], [signed, pay_node("验收", "5000")]) == {"A": ("amount", "签订", [])}
    assert found([unpaid], [signed, live]) == {"A": ("ambiguous", None, ["签订", "上线"])}, "APH162: not guessed"
    two = [unpaid, invoice("B", "107938.50", ("2026-12-11", "0.00", "107938.50"))]
    assert {m[0] for m in found(two, [signed]).values()} == {"ambiguous"}, "two invoices for one node"
    assert found(two, [signed, live], ("A", "上线")) == {"A": ("manual", "上线", []), "B": ("amount", "签订", [])}
    assert found([unpaid], [pay_node("验收", "5000")]) == {"A": ("none", None, [])}
    # An amount that only equals what is still owed is no match: the money already received is another payment's.
    part = invoice("C", "100000.00", ("2026-12-11", "40000.00", "60000.00"))
    assert found([part], [pay_node("上线", "60000")]) == {"C": ("none", None, [])}


def test_a_node_paid_before_the_invoice_was_still_owing_is_ruled_out():
    """SEY101: 启动 was received on 11-23 and the invoice still owed on 11-27, so it is 上线's."""
    half = invoice("A", "376225.80", ("2026-11-27", "0.00", "376225.80"), ("2026-12-04", "188112.90", "188112.90"))
    start = pay_node("启动", "376225.80", "paid", "2026-11-23", "376225.80", [receipt(source="migrated")])
    assert found([half], [start, pay_node("上线", "376225.80")]) == {"A": ("amount", "上线", [])}
    # Received and confirmed by hand around the same time: it may be either, so a person chooses.
    settled = invoice("A", "376225.80", ("2026-12-04", "376225.80", "0.00"))
    by_hand = pay_node("启动", "376225.80", "paid", "2026-12-04", "376225.80", [receipt(source="manual")])
    assert found([settled], [by_hand, pay_node("上线", "376225.80")])["A"] == ("ambiguous", None, ["启动", "上线"])
    # Nothing left to decide once every node of that amount is received (no to-do).
    others = [by_hand, pay_node("蓝图", "376225.80", "paid", "2026-12-04", "376225.80")]
    assert found([settled], others)["A"][0] == "settled"


def test_a_choice_wins_and_a_wrong_receipt_releases_the_invoice():
    money = invoice("A", "60000.00", ("2026-12-04", "60000.00", "0.00"))
    wrong = pay_node("上线验收", "60000", "paid", "2026-12-04", "60000", [receipt("2026-12-04", "A")])
    signed = pay_node("签订", "60000")
    assert found([money], [signed, wrong])["A"] == ("receipt", "上线验收", [])
    assert found([money], [signed, wrong], ("A", "签订"))["A"] == ("manual", "签订", [])
    assert found([money], [signed, wrong], ("A", None))["A"] == ("excluded", None, [])
    corrected = {**wrong, "status": "planned", "actual_amount": "0", "actual_date": None}  # D104, back to 未到账
    assert found([money], [signed, corrected])["A"][0] == "ambiguous"
    assert found([money], [signed], ("A", "deleted-node"))["A"] == ("amount", "签订", []), "a deleted node releases it"


def last_amount(client, amount="74950"):
    """The sample's 首期款 and 验收尾款 are both 74,950.00, like YKD108; give 验收尾款 another amount and back."""
    rows = nodes(client)
    result = apply(client, "editPaymentNode", {"paymentNode": rows["验收尾款"]["payment_node_id"], "plannedAmount": amount})
    assert result.status_code == 200, result.text
    return nodes(client)


def codes(client):
    return [a["code"] for a in overview(client)["anomaly_alerts"] if a["code"].startswith("FINANCE")]


def invoice_object(client):
    [item] = [o["properties"] for o in client.get("/api/v1/ontology/objects/FinanceReceivable?pageSize=200").json()["data"]
              if o["properties"]["projectNumber"] == "TPL149"]
    return item


def test_a_person_assigns_the_invoice_and_the_choice_holds(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        rows = nodes(client)
        first, last = rows["首期款"]["payment_node_id"], rows["验收尾款"]["payment_node_id"]
        assert upload_finance(client, workbook([row(1, "TPL149", "74950", "74950")], report="2026.12.04")).status_code == 200
        assert codes(client) == ["FINANCE_INVOICE_AMBIGUOUS"], "asked, not guessed: no receipt is offered on either node"
        [alert] = [a for a in overview(client)["anomaly_alerts"] if a["code"] == "FINANCE_INVOICE_AMBIGUOUS"]
        assert alert["invoice_key"] == KEY and "首期款（未到账）" in alert["detail"] and "验收尾款（未到账）" in alert["detail"]
        assert project(client)["financeInvoicesToAssign"] == 1 and project(client)["financeUnconfirmedReceiptAmount"] is None
        assert (invoice_object(client)["nodeMatchBasis"], invoice_object(client)["paymentNodeId"]) == ("ambiguous", None)
        assert all(n["finance_invoice"] is None for n in nodes(client).values())

        def assign(**parameters):
            return apply(client, "assignFinanceInvoice", {"project": "TPL149", "financeInvoiceKey": KEY, **parameters})
        assert "没有这张发票" in assign(financeInvoiceKey="TPL149|2020-01-01|1.00", paymentNode=first).text
        assert "请写明原因" in assign(noNode=True).text
        assert "不能同时选" in assign(noNode=True, note="质保金", paymentNode=first).text

        assert assign(paymentNode=last).status_code == 200
        chosen = nodes(client)["验收尾款"]["finance_invoice"]
        assert (chosen["basis"], chosen["unconfirmed_amount"], chosen["first_seen_report_date"]) == ("manual", "74950.00", "2026-12-04")
        assert nodes(client)["首期款"]["finance_invoice"] is None and nodes(client)["验收尾款"]["status"] != "paid"
        assert codes(client) == ["FINANCE_RECEIPT_UNCONFIRMED"] and project(client)["financeInvoicesToAssign"] == 0
        assert (invoice_object(client)["nodeMatchBasis"], invoice_object(client)["paymentNodeId"]) == ("manual", last)

        # Next week's report, with the same invoice: the choice holds.
        assert upload_finance(client, workbook([row(1, "TPL149", "74950", "74950")], report="2026.12.11")).status_code == 200
        assert nodes(client)["验收尾款"]["finance_invoice"]["basis"] == "manual"
        [listed] = overview(client)["finance_invoices"]
        assert (listed["basis"], listed["payment_node_id"], listed["listed"]) == ("manual", last, True) and listed["assigned_by"]

        assert assign(noNode=True, note="补充协议的款").status_code == 200
        assert codes(client) == [] and nodes(client)["验收尾款"]["finance_invoice"] is None
        assert assign().status_code == 200, "empty returns it to the rules"
        assert codes(client) == ["FINANCE_INVOICE_AMBIGUOUS"]


def test_confirming_from_the_report_does_not_prompt_the_next_node(tmp_path):
    """The whole YKD108 sequence through the API, and a paid invoice that leaves the report before it is confirmed."""
    with TestClient(create_app(settings(tmp_path))) as client:
        assert upload_finance(client, workbook([row(1, "TPL149", "74950", "74950")], report="2026.12.04")).status_code == 200
        last_amount(client, "74951")
        # Finance drops settled invoices after a while; the money is still waiting to be confirmed.
        assert upload_finance(client, workbook([row(1, "WDR101", "100", "0")], report="2026.12.11")).status_code == 200
        match = nodes(client)["首期款"]["finance_invoice"]
        assert (match["unconfirmed_amount"], match["report_date"], match["invoice_key"]) == ("74950.00", "2026-12-04", KEY)

        refused = confirm(client, "首期款", receiptSource="financeReport", financeReportDate="2026-12-04", financeInvoiceKey="别的项目|x|1")
        assert "没有这张发票" in refused.text and nodes(client)["首期款"]["status"] != "paid"
        assert confirm(client, "首期款", actualDate="2026-12-04", receiptSource="financeReport", financeReportDate="2026-12-04",
                       financeInvoiceKey=KEY).status_code == 200
        assert nodes(client)["首期款"]["receipts"][0]["finance_invoice_key"] == KEY
        last_amount(client)  # another node of the same amount, still unpaid
        assert codes(client) == [] and nodes(client)["验收尾款"]["finance_invoice"] is None
        assert nodes(client)["首期款"]["finance_invoice"]["basis"] == "receipt"
        assert project(client)["financeUnconfirmedReceiptAmount"] is None


def test_several_invoices_assigned_to_one_node_are_added_up(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        node_id = nodes(client)["首期款"]["payment_node_id"]
        half = [row(1, "TPL149", "40000", "40000"), row(2, "TPL149", "34950", "0", o30="34950")]
        assert upload_finance(client, workbook(half, report="2026.12.04")).status_code == 200
        assert codes(client) == ["FINANCE_RECEIVABLE_OVERDUE"], "no node of these amounts: listed, no to-do"
        for amount in ("40000.00", "34950.00"):
            assert apply(client, "assignFinanceInvoice", {"project": "TPL149", "financeInvoiceKey": f"TPL149|2026-10-08|{amount}",
                                                          "paymentNode": node_id}).status_code == 200
        match = nodes(client)["首期款"]["finance_invoice"]
        assert (match["invoice_count"], match["invoiced_amount"], match["received_amount"], match["outstanding_amount"]) == (
            2, "74950.00", "40000.00", "34950.00")
        assert match["unconfirmed_amount"] == "40000.00"
        assert confirm(client, "首期款", actualAmount="40000", remainingDueDate=LATER, receiptSource="financeReport",
                       financeReportDate="2026-12-04", financeInvoiceKey=match["invoice_key"]).status_code == 200
        assert nodes(client)["首期款"]["finance_invoice"]["unconfirmed_amount"] is None
