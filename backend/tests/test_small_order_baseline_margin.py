"""运维及零星支持池, 基线毛利率 and the opportunity lines 60 / 80 (requirements baseline D110–D112; ontology 10.12.0;
user 2026-12-17 on the 2026—2027 年度经营计划). Build package 2026-12-17-small-order-baseline-margin.yaml.
"""
from fastapi.testclient import TestClient

from app.main import create_app
from app.ontology.rules import FINANCE_PAYLOAD_KEYS

from test_api import settings
from test_business_rules import health_row
from test_baseline_history import changes, configure, events, opportunity, work
from test_commission_projects import upload
from test_project_list import project
from test_project_list_groups import opportunities
from test_project_margin import overview, seeded


def contract(client, code="BLZ101"):
    upload(client, [{"ID": f"C-{code}", "主题": f"{code}-零星合同", "所有者": "Sales A", "签约时间": "2026-10-01",
                     "总金额": "50000"}])
    return code


def policy(client, **values):
    response = client.patch("/api/v1/worktime-baseline", json=values)
    assert response.status_code == 200, response.text


def half_day(client, code, external_id="HALF"):
    client.post("/api/v1/time-entries/import", json=[{
        "external_id": f"{external_id}-{code}", "project_number": code, "employee_id": "E-BL", "employee_name": "基线测试",
        "work_date": "2026-11-29", "hours": "4", "approved_hours": "4", "approval_status": "approved",
        "work_content": "测试", "source_updated_at": "2026-11-29T18:00:00+08:00"}])


# ------------------------------------------------------------------ R1 运维及零星支持池 (D110)

def test_a_small_opportunity_has_no_attention_or_high_risk_but_is_still_over_budget(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        code = opportunity(client)
        assert configure(client, code, plannedPersonDays="10").status_code == 200
        work(client, code, 9)  # 90%: above both opportunity lines
        facts = project(client, code)
        assert (facts["smallOrderPool"], facts["budgetAlertLevel"]) == (True, "none")
        assert not [r for r in facts["riskReasons"] if "预算" in r]
        assert not [a for a in overview(client, code)["anomaly_alerts"] if a["code"] == "BUDGET_NEAR_LIMIT"]
        work(client, code, 1, start=10)  # 100%: an opportunity is over budget at 100%
        facts = project(client, code)
        assert (facts["budgetAlertLevel"], facts["overrunPending"], facts["riskLevel"]) == ("over", True, "critical")
        assert [(e["previousLevel"], e["level"]) for e in events(client, code)] == [(None, "over")]


def test_a_small_contract_is_over_budget_only_above_its_budget(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        code = contract(client)
        assert configure(client, code, contractType="construction", plannedPersonDays="15").status_code == 200
        work(client, code, 15, prefix="C")  # exactly 100%
        facts = project(client, code)
        assert (facts["smallOrderPool"], facts["budgetAlertLevel"]) == (True, "none")
        half_day(client, code)
        assert project(client, code)["budgetAlertLevel"] == "over"


def test_a_budget_of_twenty_days_or_none_is_not_the_pool(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        code = opportunity(client)
        assert project(client, code)["smallOrderPool"] is False  # no budget yet
        assert configure(client, code, plannedPersonDays="20").status_code == 200
        work(client, code, 12)  # 60%
        facts = project(client, code)
        assert (facts["smallOrderPool"], facts["budgetAlertLevel"]) == (False, "attention")


def test_the_pool_limit_is_an_operating_policy_parameter(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        current = client.get("/api/v1/ontology/objects/OperatingPolicy").json()["data"][0]["properties"]
        assert current["smallOrderPersonDays"] == "20.00"
        code = opportunity(client)
        assert configure(client, code, plannedPersonDays="10").status_code == 200
        work(client, code, 7)  # 70%
        assert project(client, code)["budgetAlertLevel"] == "none"
        changed = client.post("/api/v1/ontology/actions/updateOperatingPolicy/apply", json={"parameters": {
            "policy": current["configId"], "smallOrderPersonDays": "0"}})
        assert changed.status_code == 200, changed.text
        facts = project(client, code)
        assert (facts["smallOrderPool"], facts["budgetAlertLevel"]) == (False, "attention")
        wrong = client.post("/api/v1/ontology/actions/updateOperatingPolicy/apply", json={"parameters": {
            "policy": current["configId"], "smallOrderPersonDays": "-1"}})
        assert wrong.status_code == 422 and "零星池上限" in wrong.text


def test_operations_monitoring_shows_a_small_project_as_normal_until_over_budget(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        code = contract(client)
        assert configure(client, code, contractType="construction", plannedPersonDays="10",
                         plannedStart="2026-11-01", plannedEnd="2026-12-31").status_code == 200
        work(client, code, 9, prefix="C")
        assert health_row(client, code, month="2026-11")["overrun_warning"] == "正常"
        work(client, code, 2, start=10, prefix="C")
        assert health_row(client, code, month="2026-11")["overrun_warning"] == "已超预算"


# ------------------------------------------------------------------ R2 基线毛利率 (D111)

def test_the_baseline_margin_defaults_to_the_department_value(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        code = contract(client)
        facts = project(client, code)
        assert (facts["baselineMarginPercent"], facts["baselineMarginSource"], facts["projectBaselineMarginPercent"]) == (
            "30.00", "default", None)
        current = client.get("/api/v1/ontology/objects/OperatingPolicy").json()["data"][0]["properties"]
        assert current["defaultBaselineMarginPercent"] == "30.00"
        assert client.post("/api/v1/ontology/actions/updateOperatingPolicy/apply", json={"parameters": {
            "policy": current["configId"], "defaultBaselineMarginPercent": "35"}}).status_code == 200
        assert project(client, code)["baselineMarginPercent"] == "35.00"
        assert not [c for c in changes(client, code) if c["field"] == "projectBaselineMarginPercent"]


def test_adjusting_the_baseline_margin_is_a_baseline_change_with_a_reason(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        code = contract(client)
        refused = configure(client, code, projectBaselineMarginPercent="25")
        assert refused.status_code == 422 and "基线毛利率 30.00 → 25.00" in refused.text
        assert configure(client, code, projectBaselineMarginPercent="25", changeReason="含第三方外包，毛利偏低").status_code == 200
        facts = project(client, code)
        assert (facts["baselineMarginPercent"], facts["baselineMarginSource"]) == ("25.00", "project")
        margin_rows = [(c["kind"], c["oldValue"], c["newValue"], c["reason"]) for c in changes(client, code)
                       if c["fieldLabel"] == "基线毛利率"]
        assert margin_rows == [("changed", "30.00", "25.00", "含第三方外包，毛利偏低")]
        # Entering the default's own value returns to the default; it is a change too.
        assert configure(client, code, projectBaselineMarginPercent="30", changeReason="外包取消").status_code == 200
        facts = project(client, code)
        assert (facts["baselineMarginSource"], facts["projectBaselineMarginPercent"]) == ("default", None)
        assert sorted((c["oldValue"], c["newValue"]) for c in changes(client, code) if c["fieldLabel"] == "基线毛利率") == [
            ("25.00", "30.00"), ("30.00", "25.00")]
        # Saving the other fields without the margin leaves it alone and asks for no reason.
        assert configure(client, code, projectManager="张三").status_code == 200


def test_the_baseline_margin_is_a_percentage_below_one_hundred(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        code = contract(client)
        for value in ("100", "-1", "abc"):
            response = configure(client, code, projectBaselineMarginPercent=value, changeReason="测试范围")
            assert response.status_code == 422 and "基线毛利率" in response.text, value
        legacy = client.patch(f"/api/v1/projects/{code}/settings",
                              json={"target_gross_margin_percent": "28", "change_reason": "兼容接口"})
        assert legacy.status_code == 200, legacy.text
        assert project(client, code)["baselineMarginPercent"] == "28.00"


def test_the_margin_card_compares_the_forecast_with_the_baseline_without_an_alert(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        seeded(client)
        detail = overview(client, "SEY103")
        margin = detail["project_margin"]
        assert (margin["baseline_margin_percent"], margin["baseline_margin_source"]) == (30.0, "default")
        assert margin["forecast_vs_baseline_points"] == round(margin["forecast_margin_percent"] - 30.0, 2)
        assert not [a for a in detail["anomaly_alerts"] if "基线毛利率" in a.get("title", "") + a.get("detail", "")]
        assert {"baseline_margin_percent", "target_gross_margin_percent", "default_baseline_margin_percent"} <= FINANCE_PAYLOAD_KEYS


# ------------------------------------------------------------------ R3 商机预警线 60 / 80 (D112)

def test_opportunity_lines_default_to_60_and_80(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        current = client.get("/api/v1/ontology/objects/OperatingPolicy").json()["data"][0]["properties"]
        assert (current["opportunityBudgetAttentionPercent"], current["opportunityBudgetHighRiskPercent"]) == ("60.00", "80.00")
        code = opportunity(client)
        assert configure(client, code, plannedPersonDays="20").status_code == 200
        work(client, code, 11)  # 55%
        assert project(client, code)["budgetAlertLevel"] == "none"
        work(client, code, 1, start=12)  # 60%
        assert project(client, code)["budgetAlertLevel"] == "attention"
        near = next(a for a in overview(client, code)["anomaly_alerts"] if a["code"] == "BUDGET_NEAR_LIMIT")
        assert "商机关注线 60%" in near["detail"]
        work(client, code, 4, start=13)  # 80%
        assert project(client, code)["budgetAlertLevel"] == "high"


# ------------------------------------------------------------------ exception table (one test per row not covered above)

def test_a_budget_change_across_the_pool_limit_is_judged_again(tmp_path):
    """R1 exception: the pool is a property of the current budget, not a fixed class of project."""
    with TestClient(create_app(settings(tmp_path))) as client:
        code = opportunity(client)
        assert configure(client, code, plannedPersonDays="15").status_code == 200
        work(client, code, 13)  # 87%: in the pool, no alert
        assert (project(client, code)["smallOrderPool"], events(client, code)) == (True, [])
        assert configure(client, code, plannedPersonDays="20", changeReason="追加需求").status_code == 200
        facts = project(client, code)
        assert (facts["smallOrderPool"], facts["budgetAlertLevel"]) == (False, "attention")  # 65%
        assert [(e["previousLevel"], e["level"], e["trigger"]) for e in events(client, code)] == [(None, "attention", "修改基线")]
        assert configure(client, code, plannedPersonDays="15", changeReason="需求取消").status_code == 200
        assert (project(client, code)["budgetAlertLevel"], events(client, code)[0]["level"]) == ("none", "none")


def test_lowering_the_pool_limit_alerts_at_the_next_check(tmp_path):
    """R1 exception: a project leaving the pool alerts and its event is written at the next check, not back-dated."""
    with TestClient(create_app(settings(tmp_path))) as client:
        code = opportunity(client)
        assert configure(client, code, plannedPersonDays="15").status_code == 200
        work(client, code, 13)
        assert events(client, code) == []
        policy(client, small_order_person_days="10")
        assert client.post("/api/v1/ontology/index/refresh").status_code == 200
        assert project(client, code)["budgetAlertLevel"] == "high"  # 87% ≥ 80
        assert [(e["previousLevel"], e["level"]) for e in events(client, code)] == [(None, "high")]


def test_a_workload_settled_small_project_stays_out_of_budget_rules(tmp_path):
    """R1 exception: 按人天计费 has no budget ceiling (D107); the pool mark changes nothing."""
    with TestClient(create_app(settings(tmp_path))) as client:
        code = contract(client)
        assert configure(client, code, contractType="open_ended", plannedPersonDays="10").status_code == 200
        work(client, code, 12, prefix="C")  # 120% of the budget
        facts = project(client, code)
        assert facts["revenueSettlementBasis"] == "workload"
        assert facts["budgetAlertLevel"] is None
        assert not [a for a in overview(client, code)["anomaly_alerts"] if a["code"].startswith("BUDGET")]


def test_restating_a_contract_baseline_carries_only_an_adjusted_margin(tmp_path):
    """R2 exception: on 商机转合同 (D94) an adjusted margin is re-entered with the other fields; the default is not."""
    with TestClient(create_app(settings(tmp_path))) as client:
        adjusted, following = "BLM101", "BLM102"
        opportunities(client, [(9311, f"{adjusted}-调整毛利商机", 50, "跟踪"), (9312, f"{following}-默认毛利商机", 50, "跟踪")])
        for code in (adjusted, following):
            assert configure(client, code, plannedPersonDays="30", projectManager="张三").status_code == 200
        assert configure(client, adjusted, projectBaselineMarginPercent="22", changeReason="商机报价偏低").status_code == 200
        for code in (adjusted, following):
            upload(client, [{"ID": f"C-{code}", "主题": f"{code}-已签合同", "所有者": "Sales A", "签约时间": "2026-12-01",
                             "总金额": "100000"}])
            assert project(client, code)["contractBaselinePending"] is True
            assert configure(client, code, contractType="construction", plannedPersonDays="40",
                             projectManager="张三").status_code == 200
        restated = lambda code: {c["fieldLabel"]: c["newValue"] for c in changes(client, code) if c["kind"] == "restated"}
        assert restated(adjusted)["基线毛利率"] == "22.00"
        assert "基线毛利率" not in restated(following)
        assert project(client, adjusted)["baselineMarginPercent"] == "22.00"


def test_someone_without_finance_sees_no_baseline_margin(tmp_path):
    """R2 exception: the baseline margin is FINANCE like the margin itself (D96–D98). Everyone who may open the project
    detail has FINANCE, so the masking shows on the Project object read by a resource-monitoring account."""
    from dataclasses import replace
    from test_roles_and_scope import login
    with TestClient(create_app(replace(settings(tmp_path), auth_enabled=True))) as client:
        client.headers.update(login(client, "admin", "Tsnt@2026"))
        code = contract(client)
        assert configure(client, code, projectBaselineMarginPercent="25", changeReason="外包偏多").status_code == 200
        full = client.get(f"/api/v1/projects/{code}").json()["data"]
        assert full["baseline_margin_percent"] == "25.00" and full["settings"]["target_gross_margin_percent"] == "25.00"
        created = client.post("/api/v1/users", json={"username": "viewer", "password": "viewer-pass-1", "permissions": ["resource"]})
        assert created.status_code == 201, created.text
        viewer = login(client, "viewer", "viewer-pass-1")
        response = client.get(f"/api/v1/ontology/objects/Project/{code}", headers=viewer)
        assert response.status_code == 200, response.text
        seen = response.json()["data"]["properties"]
        assert (seen["baselineMarginPercent"], seen["projectBaselineMarginPercent"]) == (None, None)
        assert seen["baselineMarginSource"] == "project"  # where it comes from is not an amount


def test_upgrading_keeps_the_stored_lines_and_adds_the_pool_limit(tmp_path):
    """R3 exception: the migration adds the new column with its default and leaves stored opportunity lines alone."""
    import sqlite3
    with TestClient(create_app(settings(tmp_path))) as client:
        policy(client, opportunity_budget_attention_percent="70", opportunity_budget_high_risk_percent="90")
    with sqlite3.connect(tmp_path / "test.sqlite3") as connection:  # a database from before 10.12.0
        connection.execute("ALTER TABLE worktime_baseline_config DROP COLUMN small_order_person_days")
    with TestClient(create_app(settings(tmp_path))) as client:
        current = client.get("/api/v1/ontology/objects/OperatingPolicy").json()["data"][0]["properties"]
        assert (current["opportunityBudgetAttentionPercent"], current["opportunityBudgetHighRiskPercent"],
                current["smallOrderPersonDays"]) == ("70.00", "90.00", "20.00")
