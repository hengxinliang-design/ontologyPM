"""The home page's work queue (requirements baseline D73, ontology 9.3.0, user 2026-11-27).

The home page lists what needs attention today from facts the ontology already derives: one item per project with
an alert, led by the most pressing one; counted items for hours the customer has not confirmed, receipts that differ
from CRM and a year without operating costs; then how far project setup has come and how fresh the data is.
"""
import re
from dataclasses import replace

from fastapi.testclient import TestClient

from app.main import create_app
from app.ontology.derivations.workbench import project_items, setup_progress, workbench

from test_annual_plan_metrics import apply, cost
from test_api import settings
from test_partial_receipts import confirm


def run(client, headers=None, **parameters):
    response = client.post("/api/v1/ontology/functions/workbench/execute", json={"parameters": parameters}, headers=headers or {})
    assert response.status_code == 200, response.text
    return response.json()["data"]["result"]


def project(code, *alerts, **facts):
    return {"project_number": code, "subject": f"{code}-测试项目", "anomaly_alerts": list(alerts), **facts}


def alert(code, severity="warning", title="提醒", detail=""):
    return {"code": code, "severity": severity, "title": title, "detail": detail}


def test_one_item_per_project_led_by_its_most_pressing_alert():
    items = project_items([
        project("A01", alert("AI_PROPOSAL_PENDING", title="AI 提案待批准"), alert("PAYMENT_DUE", "critical", "上线 · 已延期 57 天", "回款尚未确认到账"),
                alert("MILESTONE_DUE", "critical", "CRP · 已延期 3 天")),
        project("B02", alert("PAYMENT_DUE", "warning", "首付款 · 还有 8 天")),
        project("C03", alert("MANUAL_MAINTENANCE_REQUIRED", title="同步后人工维护尚未完成"), alert("TIME_CONFIRMATION_GAP")),
    ])
    assert [i["project_number"] for i in items] == ["A01", "B02"], "maintenance and unconfirmed hours are counted, not listed"
    first = items[0]
    assert first["severity"] == "critical" and first["title"] == "A01-测试项目：上线 · 已延期 57 天"
    assert first["detail"] == "回款尚未确认到账；另有 CRP · 已延期 3 天、AI 提案待批准"
    assert first["action"] == {"view": "project", "project_number": "A01"}
    assert (first["subject"], first["issue"], first["note"]) == ("A01-测试项目", "上线回款已延期 57 天", "CRP里程碑已延期 3 天、AI 提案待批准")
    assert items[1]["issue"] == "首付款还有 8 天", "a name that already says 款 is not given a second one"


def test_an_item_carries_the_number_behind_its_leading_alert():
    """Home page design 2026-12-14: the issue, what else is wrong and the number stand side by side."""
    due = {**alert("PAYMENT_DUE", "critical", "月结 · 已延期 44 天", "回款尚未确认到账，计划金额 125408.60 元"), "amount": "125408.60"}
    over = {**alert("BUDGET_OVERRUN", "critical", "工时已超出初始预算", "合同签订后实耗 254.25 人天，预算 227.00 人天"), "over_person_days": "27.25"}
    overdue = {**alert("FINANCE_RECEIVABLE_OVERDUE", title="财务应收 · 疑难（已计提坏账）", detail="已开票未回款 20,000.00 元"),
               "amount": "20000.00", "amount_label": "已计提坏账"}
    both, budget, finance, plain = project_items([project("A01", due, over), project("B02", over), project("C03", overdue),
                                                  project("D04", alert("INTERVENTION_OVERDUE", title="管理干预逾期 · 催款"))])
    assert both["figure"] == {"amount": "125408.60", "person_days": None, "label": "未确认到账"}
    assert both["note"] == "工时超预算 27.25 人天"
    assert budget["figure"] == {"amount": None, "person_days": "27.25", "label": "超出预算"}
    assert budget["note"] == "合同签订后实耗 254.25 人天，预算 227.00 人天"
    assert finance["figure"]["label"] == "已计提坏账" and finance["issue"] == "财务应收 · 疑难（已计提坏账）"
    assert plain["figure"] is None


def test_counted_reminders_follow_the_projects_of_their_severity():
    facts = [project("A01", alert("PAYMENT_DUE", "critical", "上线 · 已延期 5 天")),
             project("B02", alert("TIME_CONFIRMATION_GAP"), confirmation_gap_person_days="15.00"),
             project("C03", alert("TIME_CONFIRMATION_GAP"), confirmation_gap_person_days="2.00",
                     crm_receipt_check="crm_behind", crm_receipt_difference="117979.40"),
             project("D04", crm_receipt_check="matched", crm_receipt_difference="0.00")]
    result = workbench(facts, [], show_amounts=True, cost_year=2026, cost_months=0, limit=8)
    assert [(i["severity"], i["kind"]) for i in result["items"]] == [
        ("critical", "project"), ("warning", "confirmation_gap"), ("info", "crm_difference"), ("info", "operating_cost")]
    gap, crm, costs = result["items"][1:]
    assert gap["title"] == "2 个项目有审批中的工时" and "最多 15.00 人天（B02）" in gap["detail"]
    assert crm["detail"] == "C03 系统多于 CRM，相差 ¥117,979.40" and crm["action"]["filter"] == {"paymentFollowUp": "crm_difference"}
    assert costs["title"] == "2026 年经营成本还没有录入"
    assert result["severity_counts"] == {"critical": 1, "warning": 1, "info": 2} and result["total_items"] == 4

    hidden = workbench(facts, [], show_amounts=False, cost_year=None, cost_months=0, limit=8)
    assert hidden["items"][-1]["detail"] == "C03 系统多于 CRM", "no finance access: no amounts"
    assert hidden["total_items"] == 3, "no 部门经营 access: no cost item"
    cut = workbench(facts, [], show_amounts=True, cost_year=2026, cost_months=0, limit=2)
    assert len(cut["items"]) == 2 and cut["total_items"] == 4, "limit cuts the list, total keeps the count"
    assert workbench(facts, [], show_amounts=True, cost_year=2026, cost_months=3, limit=8)["severity_counts"]["info"] == 1


def test_setup_progress_leaves_out_commission_projects():
    checklist = lambda *met: [{"requirement": r, "label": r, "met": m} for r, m in zip(("setContractType", "planMilestones"), met)]
    progress = setup_progress([
        project("A01", maintenance_checklist=checklist(True, True), maintenance_complete=True, master_category="项目"),
        project("B02", maintenance_checklist=checklist(False, True), maintenance_complete=False, master_category="项目"),
        project("C03", maintenance_checklist=[], maintenance_complete=True, master_category="软件佣金"),
    ], [("setContractType", "选择项目类型"), ("planMilestones", "制定里程碑计划"), ("assignProjectManager", "指定项目经理")])
    assert (progress["total"], progress["complete"], progress["commission_projects"]) == (2, 1, 1)
    assert progress["requirements"] == [
        {"requirement": "setContractType", "label": "选择项目类型", "applicable": 2, "maintained": 1, "missing": 1},
        {"requirement": "planMilestones", "label": "制定里程碑计划", "applicable": 2, "maintained": 2, "missing": 0}], "no row where nothing applies"


def test_the_workbench_function_on_the_example_data(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        result = run(client)
        tpl = next(i for i in result["items"] if i.get("project_number") == "TPL149")
        assert tpl["severity"] == "critical" and "已延期" in tpl["title"] and tpl["action"] == {"view": "project", "project_number": "TPL149"}
        assert any(i["kind"] == "operating_cost" for i in result["items"]), "admin sees the department's missing costs"
        assert cost(client, f"{client.app.state.project_repository.today().year}-01", laborCost="1").status_code == 200
        assert not any(i["kind"] == "operating_cost" for i in run(client)["items"])

        confirm(client, "首期款")
        crm = next(i for i in run(client, limit=50)["items"] if i["kind"] == "crm_difference")
        assert "TPL149 系统多于 CRM，相差 ¥74,950.00" in crm["detail"]
        assert result["setup"]["total"] > 0 and {r["requirement"] for r in result["setup"]["requirements"]} >= {"setContractType"}
        assert set(result["freshness"]) == {"contracts_uploaded_at", "opportunities_uploaded_at", "worktime_until"}
        assert result["payments"]["receivable_amount"] is not None and result["payments"]["unbilled_amount"] is not None


def test_a_viewer_without_finance_access_sees_no_amounts(tmp_path):
    with TestClient(create_app(replace(settings(tmp_path), auth_enabled=True))) as client:
        admin = {"Authorization": "Bearer " + client.post(
            "/api/v1/auth/login", json={"username": "admin", "password": "Tsnt@2026"}).json()["data"]["token"]}
        assert confirm_as(client, admin)
        client.post("/api/v1/users", headers=admin, json={"username": "viewer", "password": "viewer-pass-1", "permissions": ["health"]})
        viewer = {"Authorization": "Bearer " + client.post(
            "/api/v1/auth/login", json={"username": "viewer", "password": "viewer-pass-1"}).json()["data"]["token"]}
        result = run(client, viewer, limit=50)
        assert result["payments"]["receivable_amount"] is None and result["payments"]["shortfall_amount"] is None
        crm = next(i for i in result["items"] if i["kind"] == "crm_difference")
        assert "¥" not in crm["detail"] and "TPL149 系统多于 CRM" in crm["detail"]
        assert not any(i["kind"] == "operating_cost" for i in result["items"]), "经营成本 belongs to 部门经营"
        # The project items quote the alerts, which state amounts: those go too (found 2026-12-14).
        amount = re.compile(r"\d[\d,]*\.\d\d 元")
        shown = [i for i in run(client, admin, limit=50)["items"] if i["kind"] == "project"]
        assert any(amount.search(i["detail"]) for i in shown) and any((i["figure"] or {}).get("amount") for i in shown)
        hidden = [i for i in result["items"] if i["kind"] == "project"]
        assert hidden and not any(amount.search(f"{i['title']}{i['detail']}{i['note']}") for i in hidden)
        assert not any((i["figure"] or {}).get("amount") for i in hidden)


def test_masking_an_alert_removes_its_text_and_its_amount():
    from app.ontology.rules import mask_alert_amounts

    masked = mask_alert_amounts([{"code": "PAYMENT_DUE", "detail": "计划金额 1.00 元", "amount": "1.00"},
                                 {"code": "FINANCE_INVOICE_AMBIGUOUS", "detail": "开票 60,000.00 元"}, {"code": "MILESTONE_DUE", "detail": "x"}])
    assert masked[0] == {"code": "PAYMENT_DUE", "detail": "回款尚未确认到账（金额已脱敏）", "amount": None}
    assert "60,000" not in masked[1]["detail"] and masked[2] == {"code": "MILESTONE_DUE", "detail": "x"}


def confirm_as(client, headers):
    node = client.get("/api/v1/projects/TPL149", headers=headers).json()["data"]["payment_nodes"][0]["payment_node_id"]
    return client.post("/api/v1/ontology/actions/confirmPaymentReceived/apply", headers=headers,
                       json={"parameters": {"paymentNode": node}}).status_code == 200
