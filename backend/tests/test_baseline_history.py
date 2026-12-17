"""Project baseline and its history, opportunity budget alerts, overrun handling and the opportunity → contract hand-over
(requirements baseline D91–D94; ontology 10.5.0; user 2026-12-10). Build package 2026-12-10-baseline-history.yaml.
"""
from fastapi.testclient import TestClient

from app.main import create_app

from test_api import settings
from test_commission_projects import upload
from test_project_list import listing, project
from test_project_list_groups import opportunities


def d92_lines(client):
    """These tests predate D110 / D112: no 零星池 and the opportunity lines they were written with (70 / 90)."""
    response = client.patch("/api/v1/worktime-baseline", json={
        "small_order_person_days": "0", "opportunity_budget_attention_percent": "70",
        "opportunity_budget_high_risk_percent": "90"})
    assert response.status_code == 200, response.text


def configure(client, code, **parameters):
    return client.post("/api/v1/ontology/actions/configureProject/apply",
                       json={"parameters": {"project": code, **parameters}})


def accept(client, code, reason):
    return client.post("/api/v1/ontology/actions/acceptBudgetOverrun/apply",
                       json={"parameters": {"project": code, "reason": reason}})


def changes(client, code):
    response = client.get(f"/api/v1/ontology/objects/Project/{code}/links/baselineChanges")
    assert response.status_code == 200, response.text
    return [item["properties"] for item in response.json()["data"]]


def events(client, code):
    response = client.get(f"/api/v1/ontology/objects/Project/{code}/links/budgetAlertEvents")
    assert response.status_code == 200, response.text
    return [item["properties"] for item in response.json()["data"]]


def work(client, code, days, start=1, month="2026-11", prefix="W"):
    """``days`` whole days of 8 hours on consecutive dates of ``month`` from day ``start``."""
    entries = [{
        "external_id": f"{prefix}-{code}-{month}-{start + i}", "project_number": code, "employee_id": "E-BL",
        "employee_name": "基线测试", "work_date": f"{month}-{start + i:02d}", "hours": "8", "approved_hours": "8",
        "approval_status": "approved", "work_content": "测试", "source_updated_at": f"{month}-28T18:00:00+08:00",
    } for i in range(days)]
    response = client.post("/api/v1/time-entries/import", json=entries)
    assert response.status_code == 200, response.text


def opportunity(client, code="BLN101"):
    opportunities(client, [(9301, f"{code}-基线测试商机", 50, "跟踪")])
    return code


def test_first_save_establishes_the_baseline_and_later_edits_are_recorded_field_by_field(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        code = opportunity(client)
        first = configure(client, code, plannedPersonDays="100", projectManager="张三")
        assert first.status_code == 200, first.text
        recorded = changes(client, code)
        assert {(c["field"], c["kind"], c["oldValue"], c["newValue"]) for c in recorded} == {
            ("plannedPersonDays", "established", None, "100.00"), ("projectManager", "established", None, "张三"),
            ("lifecycleStatus", "established", None, "planned")}  # the status shown is kept, not left to the column default
        assert {c["stage"] for c in recorded} == {"opportunity"} and len({c["batchId"] for c in recorded}) == 1
        assert {e["objectType"] for e in first.json()["data"]["edits"]} == {"Project", "BaselineChange"}

        second = configure(client, code, plannedPersonDays="120", changeReason="客户追加范围")
        assert second.status_code == 200, second.text
        latest = [c for c in changes(client, code) if c["kind"] == "changed"]
        assert [(c["fieldLabel"], c["oldValue"], c["newValue"], c["reason"], c["actor"]) for c in latest] == [
            ("初始预算人天", "100.00", "120.00", "客户追加范围", "test")]
        assert project(client, code)["baselineChangeCount"] == 4  # 3 established + 1 changed


def test_unchanged_values_and_notes_do_not_write_baseline_changes(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        code = opportunity(client)
        assert configure(client, code, plannedPersonDays="120", hoursPerPersonDay="8").status_code == 200
        before = len(changes(client, code))
        assert before == 2  # budget and the 项目状态 shown; 每人天小时数 8 is the default, not a new value
        assert configure(client, code, plannedPersonDays="120.00", notes="只改备注").status_code == 200
        assert len(changes(client, code)) == before


def test_completing_setup_records_established_fields(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        code = opportunity(client)
        response = client.post("/api/v1/ontology/actions/completeProjectSetup/apply", json={"parameters": {
            "project": code, "contractType": "construction", "plannedPersonDays": "30", "projectManager": "李四"}})
        assert response.status_code == 200, response.text
        assert {(c["field"], c["kind"]) for c in changes(client, code)} >= {
            ("contractType", "established"), ("plannedPersonDays", "established"), ("projectManager", "established")}


def test_changing_an_existing_baseline_requires_a_reason(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        code = opportunity(client)
        assert configure(client, code, plannedPersonDays="100").status_code == 200
        refused = configure(client, code, plannedPersonDays="120")
        assert refused.status_code == 422 and "修改基线（初始预算人天 100.00 → 120.00）须填写变更原因" in refused.text
        assert configure(client, code, plannedPersonDays="120", changeReason="改").status_code == 422
        # The compatibility endpoint takes the reason too.
        saved = client.patch(f"/api/v1/projects/{code}/settings", json={"planned_person_days": "120", "change_reason": "客户追加范围"})
        assert saved.status_code == 200, saved.text
        assert [c["reason"] for c in changes(client, code) if c["kind"] == "changed"] == ["客户追加范围"]


def test_opportunity_budget_alerts_use_70_90_100_and_contracts_keep_80_90_100(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        d92_lines(client)
        code = opportunity(client)
        assert configure(client, code, plannedPersonDays="10").status_code == 200
        work(client, code, 6)
        facts = project(client, code)
        assert (facts["budgetStage"], facts["budgetAlertLevel"]) == ("opportunity", "none")
        work(client, code, 1, start=7)
        facts = project(client, code)
        assert facts["budgetAlertLevel"] == "attention"
        overview = client.get(f"/api/v1/projects/{code}").json()["data"]
        near = next(a for a in overview["anomaly_alerts"] if a["code"] == "BUDGET_NEAR_LIMIT")
        assert "商机关注线 70%" in near["detail"]
        work(client, code, 2, start=8)
        assert project(client, code)["budgetAlertLevel"] == "high"
        work(client, code, 1, start=10)
        facts = project(client, code)
        assert (facts["budgetAlertLevel"], facts["riskLevel"]) == ("over", "critical")

        # The same numbers on a contract project: 8 days 关注, 10 days still 高风险, only above 10 over budget.
        upload(client, [{"ID": "C-BLC101", "主题": "BLC101-合同项目", "所有者": "Sales A", "签约时间": "2026-10-01", "总金额": "100000"}])
        assert configure(client, "BLC101", contractType="construction", plannedPersonDays="10").status_code == 200
        work(client, "BLC101", 7, prefix="C")
        assert project(client, "BLC101")["budgetAlertLevel"] == "none"
        work(client, "BLC101", 1, start=8, prefix="C")
        assert project(client, "BLC101")["budgetAlertLevel"] == "attention"
        work(client, "BLC101", 2, start=9, prefix="C")
        assert project(client, "BLC101")["budgetAlertLevel"] == "high"
        client.post("/api/v1/time-entries/import", json=[{
            "external_id": "C-HALF", "project_number": "BLC101", "employee_id": "E-BL", "employee_name": "基线测试",
            "work_date": "2026-11-20", "hours": "4", "approved_hours": "4", "approval_status": "approved",
            "work_content": "测试", "source_updated_at": "2026-11-28T18:00:00+08:00"}])
        assert project(client, "BLC101")["budgetAlertLevel"] == "over"


def test_opportunity_budget_lines_are_operating_policy_parameters(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        d92_lines(client)
        code = opportunity(client)
        assert configure(client, code, plannedPersonDays="20").status_code == 200
        work(client, code, 13)  # 65%
        assert project(client, code)["budgetAlertLevel"] == "none"
        policy = client.get("/api/v1/ontology/objects/OperatingPolicy").json()["data"][0]["properties"]
        assert (policy["opportunityBudgetAttentionPercent"], policy["opportunityBudgetHighRiskPercent"]) == ("70.00", "90.00")
        changed = client.post("/api/v1/ontology/actions/updateOperatingPolicy/apply", json={"parameters": {
            "policy": policy["configId"], "opportunityBudgetAttentionPercent": "60"}})
        assert changed.status_code == 200, changed.text
        assert project(client, code)["budgetAlertLevel"] == "attention"
        wrong = client.post("/api/v1/ontology/actions/updateOperatingPolicy/apply", json={"parameters": {
            "policy": policy["configId"], "opportunityBudgetAttentionPercent": "95"}})
        assert wrong.status_code == 422 and "商机预算关注线" in wrong.text


def test_an_opportunity_over_budget_stays_pending_until_budget_is_added_or_the_overrun_is_accepted(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        code = opportunity(client)
        assert configure(client, code, plannedPersonDays="10").status_code == 200
        work(client, code, 10)
        assert project(client, code)["overrunPending"] is True
        overview = client.get(f"/api/v1/projects/{code}").json()["data"]
        overrun = next(a for a in overview["anomaly_alerts"] if a["code"] == "BUDGET_OVERRUN")
        assert overrun["severity"] == "critical" and "待处理：追加预算或登记接受超支" in overrun["detail"]

        accepted = accept(client, code, "客户确认先做方案验证")
        assert accepted.status_code == 200, accepted.text
        facts = project(client, code)
        assert facts["overrunPending"] is False and facts["riskLevel"] != "critical"
        overview = client.get(f"/api/v1/projects/{code}").json()["data"]
        overrun = next(a for a in overview["anomaly_alerts"] if a["code"] == "BUDGET_OVERRUN")
        assert overrun["severity"] == "warning" and "已登记接受超支（客户确认先做方案验证）" in overrun["detail"]
        row = next(c for c in changes(client, code) if c["kind"] == "overrun_accepted")
        assert (row["newValue"], row["usedPersonDays"], row["reason"]) == ("10.00", "10.00", "客户确认先做方案验证")

        # More budget, then over it again: a new overrun to handle.
        assert configure(client, code, plannedPersonDays="12", changeReason="追加两天方案").status_code == 200
        assert project(client, code)["overrunPending"] is False
        work(client, code, 2, start=11)
        assert project(client, code)["overrunPending"] is True


def test_accepting_an_overrun_is_refused_when_not_over_budget_or_without_reason(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        code = opportunity(client)
        assert configure(client, code, plannedPersonDays="10").status_code == 200
        work(client, code, 5)
        refused = accept(client, code, "提前登记")
        assert refused.status_code == 422 and "没有待处理的超预算" in refused.text
        work(client, code, 5, start=6)
        assert accept(client, code, " ").status_code == 422
        upload(client, [{"ID": "C-BLC102", "主题": "BLC102-合同项目", "所有者": "Sales A", "签约时间": "2026-10-01", "总金额": "100000"}])
        assert configure(client, "BLC102", contractType="construction", plannedPersonDays="1").status_code == 200
        work(client, "BLC102", 2, prefix="C")
        contract = accept(client, "BLC102", "合同项目也想登记")
        assert contract.status_code == 422 and "只有商机阶段" in contract.text


def test_contract_budget_counts_only_hours_from_the_signing_date(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        d92_lines(client)
        upload(client, [{"ID": "C-BLS101", "主题": "BLS101-签约分界", "所有者": "Sales A", "签约时间": "2026-03-01", "总金额": "100000"}])
        work(client, "BLS101", 5, month="2026-02")
        work(client, "BLS101", 8, month="2026-03")
        assert configure(client, "BLS101", contractType="construction", plannedPersonDays="10").status_code == 200
        facts = project(client, "BLS101")
        assert (facts["budgetStage"], facts["stageReportedPersonDays"], facts["opportunityStagePersonDays"]) == ("contract", "8.00", "5.00")
        assert (facts["budgetUtilization"], facts["budgetAlertLevel"], facts["reportedPersonDays"]) == (80.0, "attention", "13.00")
        row = next(r for r in listing(client, month="2026-03", listGroup="全部", projectNumber="BLS101")["data"] if r["project_number"] == "BLS101")
        assert (row["cumulative_actual_person_days"], row["remaining_budget_person_days"]) == ("8.00", "2.00")

        upload(client, [{"ID": "C-BLS102", "主题": "BLS102-没有签订日期", "所有者": "Sales A", "总金额": "100000"}])
        work(client, "BLS102", 5, month="2026-02")
        assert configure(client, "BLS102", contractType="construction", plannedPersonDays="10").status_code == 200
        assert project(client, "BLS102")["stageReportedPersonDays"] == "5.00"


def test_a_contract_arriving_asks_for_a_contract_baseline_and_keeps_the_opportunity_history(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        d92_lines(client)
        code = opportunity(client)
        assert configure(client, code, plannedPersonDays="10", projectManager="张三").status_code == 200
        work(client, code, 8)
        upload(client, [{"ID": f"C-{code}", "主题": f"{code}-已签合同", "所有者": "Sales A", "签约时间": "2026-12-01", "总金额": "100000"}])
        facts = project(client, code)
        assert (facts["budgetStage"], facts["baselineStage"], facts["contractBaselinePending"]) == ("contract", "opportunity", True)
        assert facts["budgetUtilization"] is None
        overview = client.get(f"/api/v1/projects/{code}").json()["data"]
        assert any(a["code"] == "CONTRACT_BASELINE_PENDING" for a in overview["anomaly_alerts"])

        restated = configure(client, code, contractType="construction", plannedPersonDays="50", projectManager="张三")
        assert restated.status_code == 200, restated.text  # no reason needed: the system asked for it
        facts = project(client, code)
        assert (facts["contractBaselinePending"], facts["baselineStage"]) == (False, "contract")
        rows = changes(client, code)
        restate = [c for c in rows if c["kind"] == "restated"]
        assert {c["field"] for c in restate} >= {"plannedPersonDays", "projectManager"}
        assert {c["reason"] for c in restate} == {"商机转合同"}
        assert next(c for c in restate if c["field"] == "plannedPersonDays")["oldValue"] == "10.00"
        assert {c["stage"] for c in rows if c["kind"] == "established"} == {"opportunity"}
        assert any(e["stage"] == "opportunity" and e["level"] == "attention" for e in events(client, code))


def test_budget_alert_events_record_each_level_change_once(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        d92_lines(client)
        code = opportunity(client)
        assert configure(client, code, plannedPersonDays="10").status_code == 200
        assert events(client, code) == []
        work(client, code, 7)
        first = events(client, code)
        assert [(e["previousLevel"], e["level"], e["thresholdPercent"], e["usedPersonDays"], e["trigger"]) for e in first] == [
            (None, "attention", "70.00", "7.00", "工时导入")]
        client.post("/api/v1/time-entries/import", json=[{
            "external_id": "W-HALF", "project_number": code, "employee_id": "E-BL", "employee_name": "基线测试",
            "work_date": "2026-11-20", "hours": "20", "approved_hours": "20", "approval_status": "approved",
            "work_content": "测试", "source_updated_at": "2026-11-28T18:00:00+08:00"}])
        assert [(e["previousLevel"], e["level"]) for e in events(client, code)][0] == ("attention", "high")
        assert client.post("/api/v1/ontology/index/refresh").status_code == 200
        assert len(events(client, code)) == 2  # checking again adds nothing
        assert configure(client, code, plannedPersonDays="20", changeReason="追加预算").status_code == 200
        latest = events(client, code)[0]
        assert (latest["previousLevel"], latest["level"], latest["thresholdPercent"], latest["trigger"]) == ("high", "none", None, "修改基线")


def test_project_detail_and_ai_analysis_include_the_baseline_history(tmp_path):
    from app.project_analysis import fact_sheet

    with TestClient(create_app(settings(tmp_path))) as client:
        d92_lines(client)
        code = opportunity(client)
        assert configure(client, code, plannedPersonDays="10").status_code == 200
        work(client, code, 8)
        assert configure(client, code, plannedPersonDays="12", changeReason="客户追加范围").status_code == 200
        overview = client.get(f"/api/v1/projects/{code}").json()["data"]
        assert [c["kind"] for c in overview["baseline_changes"]][:2] == ["changed", "established"]
        assert overview["budget_alert_events"][0]["level"] in ("none", "attention")
        facts = "\n".join(fact_sheet(overview, {}))
        assert "基线变更（新的在前）" in facts and "客户追加范围" in facts
        assert "预算预警记录（新的在前）" in facts and "预算（商机阶段）" in facts
