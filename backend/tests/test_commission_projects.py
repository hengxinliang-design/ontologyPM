"""软件佣金项目 (requirements baseline D70, ontology 9.1.0, user 2026-11-23).

ERP software resold for a commission needs no delivery: no effort, milestones or project management. A project is
软件佣金 when every contract subject names a commission (「佣金」) or when marked by hand; it is not maintained, is
hidden from the default 项目管理 list, and its money still counts in the department's 合同额 and 经营收入.
"""
import base64
import json
from decimal import Decimal

from fastapi.testclient import TestClient

from app.main import create_app

from test_api import settings


def upload(client, rows):
    content = base64.b64encode(json.dumps(rows, ensure_ascii=False).encode("utf-8")).decode()
    response = client.post("/api/v1/crm-imports", json={"data_type": "contract_order", "filename": "合同.json", "content_base64": content})
    assert response.status_code == 200, response.text


def project(client, code):
    response = client.get(f"/api/v1/ontology/objects/Project/{code}")
    assert response.status_code == 200, response.text
    return response.json()["data"]["properties"]


def portfolio(client, **params):
    response = client.post("/api/v1/ontology/functions/portfolioHealth/execute", json={"parameters": {"pageSize": 200, **params}})
    assert response.status_code == 200, response.text
    return response.json()["data"]["result"]


def mark(client, code, value):
    response = client.post("/api/v1/ontology/actions/setCommissionMark/apply", json={"parameters": {"project": code, "mark": value}})
    assert response.status_code == 200, response.text


def test_commission_projects_are_recognised_and_not_maintained(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        year = client.app.state.project_repository.today().year
        upload(client, [
            {"ID": "7001", "主题": "COM101-某公司ERP软件销售佣金", "所有者": "Sales A", "签约时间": f"{year}-02-01", "总金额": "100000", "回款金额": "80000"},
            {"ID": "7002", "主题": "MIX101-某公司软件维护（佣金部分）", "所有者": "Sales A", "签约时间": f"{year}-03-01", "总金额": "20000"},
            {"ID": "7003", "主题": "MIX101-某公司软件维护", "所有者": "Sales A", "签约时间": f"{year}-03-01", "总金额": "50000"},
        ])
        commission = project(client, "COM101")
        assert commission["masterCategory"] == "软件佣金" and commission["commissionSource"] == "合同主题均含「佣金」"
        assert commission["maintenanceChecklist"] == [] and commission["maintenanceComplete"] is True, "nothing to maintain"
        assert not {"合同类型尚未设置", "尚未设置里程碑"} & set(commission["riskReasons"] or [])
        assert commission["riskLevel"] == "healthy"
        assert project(client, "MIX101")["masterCategory"] == "项目", "a code with a normal contract stays a project"

        contracts = {c["properties"]["subject"]: c["properties"]["commissionContract"]
                     for c in client.get("/api/v1/ontology/objects/Contract", params={"pageSize": 200}).json()["data"]}
        assert contracts["COM101-某公司ERP软件销售佣金"] is True and contracts["MIX101-某公司软件维护"] is False

        default = portfolio(client)
        codes = {r["project_number"] for r in default["data"]}
        assert "COM101" not in codes and "MIX101" in codes and default["summary"]["hidden_commission_projects"] >= 1
        assert {r["project_number"] for r in portfolio(client, masterCategory="软件佣金")["data"]} >= {"COM101"}


def test_a_hand_mark_overrides_the_subject_rule_both_ways(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        upload(client, [{"ID": "7101", "主题": "COM201-软件佣金", "所有者": "Sales A", "签约时间": "2026-02-01"},
                        {"ID": "7102", "主题": "NOR201-ERP 实施", "所有者": "Sales A", "签约时间": "2026-02-01"}])
        lifecycle_before = project(client, "NOR201")["lifecycleSource"]
        mark(client, "NOR201", "commission")
        marked = project(client, "NOR201")
        assert (marked["masterCategory"], marked["commissionSource"], marked["commissionMark"]) == ("软件佣金", "人工标记", "commission")
        assert marked["lifecycleSource"] == lifecycle_before, "marking does not create project settings"
        mark(client, "COM201", "normal")
        assert project(client, "COM201")["masterCategory"] == "项目"
        assert project(client, "COM201")["maintenanceChecklist"], "a normal project is maintained again"
        mark(client, "COM201", "auto")
        assert project(client, "COM201")["masterCategory"] == "软件佣金", "auto returns to the subject rule"


def test_commission_money_counts_in_the_department_and_says_how_much(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        today = client.app.state.project_repository.today()
        upload(client, [{"ID": "7201", "主题": "COM301-软件佣金", "所有者": "Sales A", "签约时间": f"{today.year}-01-10",
                         "总金额": "300000", "回款金额": "106000"}])
        review = client.get("/api/v1/department/review", params={"year": today.year, "month": today.isoformat()[:7]}).json()["data"]
        assert Decimal(review["kpis"]["new_contracts"]["commission_amount"]) == Decimal("300000")
        assert Decimal(review["kpis"]["collections"]["commission_amount"]) == Decimal("106000"), "opening estimate of a commission contract"
        assert Decimal(review["kpis"]["new_contracts"]["actual"]) >= Decimal("300000"), "commission stays in 合同额"
        assert Decimal(review["kpis"]["revenue_excl_tax"]["commission_amount"]) == Decimal("100000"), "106,000 ÷ 1.06"

