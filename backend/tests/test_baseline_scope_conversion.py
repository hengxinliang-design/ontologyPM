"""预算类型, 基线范围 and 商机转合同 (requirements baseline D107–D109; ontology 10.11.0; user 2026-12-15).
Build package 2026-12-15-baseline-scope-conversion.yaml.
"""
from datetime import date

from fastapi.testclient import TestClient

from app.crm_conversions import converted_numbers, record_conversions
from app.main import create_app

from test_api import settings
from test_baseline_history import changes, configure
from test_commission_projects import upload
from test_project_list import project
from test_project_list_groups import opportunities


def contract(client, code, category="实施服务", amount="100000", **extra):
    upload(client, [{"ID": f"C-{code}", "主题": f"{code}-合同", "所有者": "Sales A", "签约时间": "2026-12-01",
                     "总金额": amount, "分类": category, **extra}])


def workbench(client):
    response = client.post("/api/v1/ontology/functions/workbench/execute", json={"parameters": {}})
    assert response.status_code == 200, response.text
    return response.json()["data"]["result"]


def policy(client, **values):
    response = client.post("/api/v1/ontology/actions/updateOperatingPolicy/apply",
                           json={"parameters": {"policy": "default", **values}})
    return response


def record_id(client, object_type, code):
    response = client.get(f"/api/v1/ontology/objects/{object_type}", params={"pageSize": 200})
    assert response.status_code == 200, response.text
    return next(item["properties"]["recordId"] for item in response.json()["data"] if item["properties"]["projectNumber"] == code)


def linked(client, object_type, code, link):
    pk = record_id(client, object_type, code)
    response = client.get(f"/api/v1/ontology/objects/{object_type}/{pk}/links/{link}")
    assert response.status_code == 200, response.text
    return [item["properties"] for item in response.json()["data"]]


# ------------------------------------------------------------------ D107 预算类型

def test_budget_type_follows_the_contract_type_and_the_system_judgement(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        contract(client, "BTY101")
        assert project(client, "BTY101")["revenueSettlementBasis"] == "contract"  # 固定总价
        response = configure(client, "BTY101", contractType="open_ended", plannedPersonDays="40", projectManager="张三")
        assert response.status_code == 200, response.text
        facts = project(client, "BTY101")
        assert (facts["revenueSettlementBasis"], facts["plannedPersonDays"]) == ("workload", "40.00")  # D108: 开口 keeps its budget
        changed = configure(client, "BTY101", contractType="construction", plannedPersonDays="40")
        assert changed.status_code == 422 and "原因" in changed.text  # a change of 预算类型 is a baseline change
        assert configure(client, "BTY101", contractType="construction", plannedPersonDays="40",
                         changeReason="改为固定总价").status_code == 200
        assert project(client, "BTY101")["revenueSettlementBasis"] == "contract"
        assert [(c["field"], c["reason"]) for c in changes(client, "BTY101") if c["kind"] == "changed"] == [
            ("contractType", "改为固定总价")]


def test_budget_type_labels_are_the_users_words(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        schema = client.get("/api/v1/ontology/schema").json()["data"]
        basis = next(v for v in schema["valueTypes"] if v["apiName"] == "SettlementBasis")
        assert {v["value"]: v["label"] for v in basis["values"]} == {"contract": "固定总价", "workload": "按人天计费"}
        prop = next(p for p in next(t for t in schema["objectTypes"] if t["apiName"] == "Project")["properties"]
                    if p["apiName"] == "revenueSettlementBasis")
        assert prop["displayName"] == "预算类型"


# ------------------------------------------------------------------ D108 基线范围

def test_every_project_needs_a_baseline_except_commission_and_no_work_categories(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        contract(client, "BSC101", category="实施服务")
        contract(client, "BSC102", category="INFOR软件销售")
        contract(client, "BSC103", category="ISL软件维护费、实施服务、梯升系统支持服务")  # mixed: still needs a baseline
        contract(client, "BSC104", category="硬件系统销售、其他软件销售")
        opportunities(client, [(9401, "BSC105-新商机", 40, "跟踪")])
        scopes = {code: project(client, code)["baselineScope"] for code in ("BSC101", "BSC102", "BSC103", "BSC104", "BSC105")}
        assert scopes == {"BSC101": "required", "BSC102": "noWorkload", "BSC103": "required", "BSC104": "noWorkload",
                          "BSC105": "required"}
        assert project(client, "BSC102")["maintenanceComplete"] is True  # nothing to maintain
        assert project(client, "BSC101")["maintenanceComplete"] is False
        setup = workbench(client)["setup"]
        assert setup["no_workload_projects"] == 2


def test_the_no_work_category_list_is_an_operating_policy(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        contract(client, "BSC201", category="INFOR软件销售")
        assert project(client, "BSC201")["baselineScope"] == "noWorkload"
        response = policy(client, noWorkloadCategories=["硬件系统销售"])
        assert response.status_code == 200, response.text
        assert project(client, "BSC201")["baselineScope"] == "required"
        stored = client.get("/api/v1/ontology/objects/OperatingPolicy/default").json()["data"]["properties"]
        assert stored["noWorkloadCategories"] == ["硬件系统销售"]


def test_an_open_ended_contract_needs_its_initial_budget_too(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        contract(client, "BSC301")
        assert configure(client, "BSC301", contractType="open_ended", projectManager="张三",
                         plannedStart="2026-12-01", plannedEnd="2027-03-31").status_code == 200
        checklist = {c["requirement"]: c["met"] for c in project(client, "BSC301")["maintenanceChecklist"]}
        assert checklist["setPlannedPersonDays"] is False


# ------------------------------------------------------------------ D109 商机转合同

def test_won_opportunity_and_contract_are_one_conversion():
    rows = [
        {"data_type": "sales_opportunity", "project_number": "CVT1", "status": "成功", "probability": 100},
        {"data_type": "contract_order", "project_number": "CVT1"},
        {"data_type": "sales_opportunity", "project_number": "CVT2", "status": "跟踪", "probability": 60},
        {"data_type": "contract_order", "project_number": "CVT2"},
        {"data_type": "sales_opportunity", "project_number": "CVT3", "status": "成功", "probability": 100},
        {"data_type": "sales_opportunity", "project_number": "CVT4", "status": None, "probability": "100"},
        {"data_type": "contract_order", "project_number": "CVT4"},
    ]
    assert converted_numbers(rows) == {"CVT1", "CVT4"}  # CVT2 not won, CVT3 no contract yet


def test_a_conversion_seen_in_an_upload_is_reminded_until_the_contract_baseline_is_saved(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        opportunities(client, [(9501, "CVT101-赢单商机", 100, "成功")])
        assert project(client, "CVT101")["contractBaselinePending"] is False  # still an opportunity
        contract(client, "CVT101")
        facts = project(client, "CVT101")
        assert facts["contractBaselinePending"] is True and facts["contractConversionSeenOn"]
        pending = workbench(client)
        assert [p["project_number"] for p in pending["setup"]["contract_baselines_pending"]] == ["CVT101"]
        assert not any(i.get("code") == "CONTRACT_BASELINE_PENDING" for i in pending["items"])  # not in 需要处理
        opportunity = linked(client, "Contract", "CVT101", "sourceOpportunities")
        assert [o["projectNumber"] for o in opportunity] == ["CVT101"]

        saved = configure(client, "CVT101", contractType="construction", plannedPersonDays="60", projectManager="张三")
        assert saved.status_code == 200, saved.text  # no reason asked: the system asked for it
        assert project(client, "CVT101")["contractBaselinePending"] is False
        assert workbench(client)["setup"]["contract_baselines_pending"] == []
        assert {c["reason"] for c in changes(client, "CVT101") if c["kind"] == "restated"} == {"商机转合同"}


def test_conversions_already_there_at_launch_only_get_the_relationship(tmp_path):
    app_settings = settings(tmp_path)
    with TestClient(create_app(app_settings)) as client:
        opportunities(client, [(9601, "CVT201-赢单商机", 100, "成功")])
        contract(client, "CVT201")
        with client.app.state.database.connect() as connection:
            connection.execute("DELETE FROM opportunity_conversions")
            connection.commit()
    with TestClient(create_app(app_settings)) as client:  # startup = the first run of 10.11.0
        facts = project(client, "CVT201")
        assert facts["contractBaselinePending"] is False
        with client.app.state.database.connect() as connection:
            row = connection.execute("SELECT source FROM opportunity_conversions WHERE project_number = 'CVT201'").fetchone()
        assert row["source"] == "launch"
        assert [c["projectNumber"] for c in linked(client, "Opportunity", "CVT201", "convertedContracts")] == ["CVT201"]


def test_a_no_work_project_is_not_reminded_and_a_lost_opportunity_has_no_link(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        opportunities(client, [(9701, "CVT301-赢单商机", 100, "成功"), (9702, "CVT302-丢单商机", 0, "失败")])
        contract(client, "CVT301", category="INFOR软件销售")
        contract(client, "CVT302")
        assert project(client, "CVT301")["contractBaselinePending"] is False  # D108: no baseline needed
        assert linked(client, "Opportunity", "CVT302", "convertedContracts") == []


def test_a_contract_with_a_baseline_before_the_opportunity_was_won_is_not_reminded(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        contract(client, "CVT401")
        assert configure(client, "CVT401", contractType="construction", plannedPersonDays="30",
                         projectManager="张三").status_code == 200
        opportunities(client, [(9801, "CVT401-赢单商机", 100, "成功")])
        assert project(client, "CVT401")["contractBaselinePending"] is False


def test_the_ledger_only_adds_rows(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        database = client.app.state.database
        rows = [{"data_type": "sales_opportunity", "project_number": "CVT5", "status": "成功"},
                {"data_type": "contract_order", "project_number": "CVT5"}]
        assert record_conversions(database, rows, date(2026, 12, 1))["project_numbers"] == ["CVT5"]
        assert record_conversions(database, rows, date(2026, 12, 9))["project_numbers"] == []
        with database.connect() as connection:
            seen = connection.execute("SELECT seen_on FROM opportunity_conversions WHERE project_number = 'CVT5'").fetchone()
        assert seen["seen_on"] == "2026-12-01"
