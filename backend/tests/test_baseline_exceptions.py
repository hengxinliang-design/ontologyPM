"""The exception table of build package 2026-12-10-baseline-history (D91–D94, ontology 10.5.0): one test per exception,
named after the rule it bends, so every boundary the package lists is checked in code."""
from fastapi.testclient import TestClient

from app.main import create_app
from app.project_analysis import fact_sheet

from test_api import settings
from test_baseline_history import d92_lines, accept, changes, configure, events, opportunity, work
from test_commission_projects import upload
from test_project_list import project
from test_project_list_groups import opportunities


def contract(client, code, signed="2026-10-01", subject="合同", contract_id=None):
    upload(client, [{"ID": contract_id or f"C-{code}", "主题": f"{code}-{subject}", "所有者": "Sales A",
                     "签约时间": signed, "总金额": "100000"}])
    return code


# ------------------------------------------------------------------ R1

def test_r1_baselines_from_before_10_5_get_one_starting_batch_once(tmp_path):
    """Startup seeds 「上线时的基线」 for projects that had settings but no record; restarts add nothing."""
    with TestClient(create_app(settings(tmp_path))) as client:
        rows = changes(client, "TPL149")
        assert {r["kind"] for r in rows} == {"migrated"} and {r["actor"] for r in rows} == {"system"}
        assert len({r["batchId"] for r in rows}) == 1
        assert {r["field"]: r["newValue"] for r in rows}["plannedPersonDays"] == "30.00"
        assert all(r["oldValue"] is None and r["reason"] == "10.5.0 上线时已有的基线" for r in rows)
        facts = project(client, "TPL149")
        assert (facts["baselineChangeCount"], facts["baselineStage"]) == (0, "contract"), "a seed is not a change"
        before = len(rows)
    with TestClient(create_app(settings(tmp_path))) as client:  # same database, second startup
        assert len(changes(client, "TPL149")) == before
        # The first edit after the seed compares with it and needs a reason.
        refused = configure(client, "TPL149", plannedPersonDays="40")
        assert refused.status_code == 422 and "初始预算人天 30.00 → 40.00" in refused.text


def test_r1_a_lifecycle_from_the_crm_is_kept_and_established_by_the_first_save(tmp_path):
    """A first save that leaves 项目状态 out keeps the status the CRM gives (it used to fall to 计划中 silently)."""
    with TestClient(create_app(settings(tmp_path))) as client:
        upload(client, [{"ID": "C-BLF101", "主题": "BLF101-执行中合同", "所有者": "Sales A", "签约时间": "2026-10-01",
                         "总金额": "1000", "状态": "执行中"}])
        before = project(client, "BLF101")
        assert (before["lifecycleStatus"], before["lifecycleSource"]) == ("active", "contract_status")
        assert configure(client, "BLF101", plannedPersonDays="10").status_code == 200
        after = project(client, "BLF101")
        assert after["lifecycleStatus"] == "active", "the CRM status is not replaced by the default 计划中"
        row = next(c for c in changes(client, "BLF101") if c["field"] == "lifecycleStatus")
        assert (row["kind"], row["oldValue"], row["newValue"]) == ("established", None, "active")
        # A status entered on the first save is established too (no reason); changing it later needs one.
        upload(client, [{"ID": "C-BLF102", "主题": "BLF102-执行中合同", "所有者": "Sales A", "签约时间": "2026-10-01",
                         "总金额": "1000", "状态": "执行中"}])
        assert configure(client, "BLF102", lifecycleStatus="on_hold").status_code == 200
        assert configure(client, "BLF102", lifecycleStatus="active").status_code == 422


# ------------------------------------------------------------------ R2

def test_r2_a_restatement_keeps_a_reason_that_was_written(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        code = opportunity(client)
        assert configure(client, code, plannedPersonDays="10").status_code == 200
        contract(client, code)
        assert configure(client, code, plannedPersonDays="40", changeReason="合同约定 40 人天").status_code == 200
        assert {c["reason"] for c in changes(client, code) if c["kind"] == "restated"} == {"合同约定 40 人天"}


def test_r2_the_business_page_and_the_ontology_browser_follow_the_same_rule(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        code = opportunity(client)
        assert configure(client, code, plannedPersonDays="10").status_code == 200
        for headers in ({"X-TSG-Channel": "business"}, {}):
            response = client.post("/api/v1/ontology/actions/configureProject/apply", headers=headers,
                                   json={"parameters": {"project": code, "plannedPersonDays": "11"}})
            assert response.status_code == 422 and "须填写变更原因" in response.text, headers
        saved = client.post("/api/v1/ontology/actions/configureProject/apply",
                            json={"parameters": {"project": code, "plannedPersonDays": "11", "changeReason": "本体浏览器调整"}})
        assert saved.status_code == 200
        assert next(c for c in changes(client, code) if c["kind"] == "changed")["actor"] == "test"


# ------------------------------------------------------------------ R3

def test_r3_an_opportunity_without_a_budget_has_no_level_and_no_events(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        code = opportunity(client)
        assert configure(client, code, projectManager="张三").status_code == 200
        work(client, code, 20)
        facts = project(client, code)
        assert (facts["budgetStage"], facts["budgetAlertLevel"], facts["overrunPending"]) == ("opportunity", None, False)
        assert events(client, code) == []


def test_r3_a_lost_opportunity_over_budget_still_records_its_overrun(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        opportunities(client, [(9311, "BLL101-已丢单商机", 10, "失败")])
        assert configure(client, "BLL101", plannedPersonDays="5").status_code == 200
        work(client, "BLL101", 6)
        facts = project(client, "BLL101")
        assert (facts["listGroup"], facts["budgetAlertLevel"]) == ("佣金其他", "over")
        assert [e["level"] for e in events(client, "BLL101")] == ["over"]


def test_r3_open_ended_contracts_have_no_budget_level(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        contract(client, "BLO101")
        assert configure(client, "BLO101", contractType="open_ended").status_code == 200
        work(client, "BLO101", 30)
        facts = project(client, "BLO101")
        assert (facts["budgetStage"], facts["budgetAlertLevel"]) == ("contract", None)
        assert events(client, "BLO101") == []


# ------------------------------------------------------------------ R4

def test_r4_a_contract_over_budget_is_not_an_overrun_to_accept(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        contract(client, "BLC201")
        assert configure(client, "BLC201", contractType="construction", plannedPersonDays="2").status_code == 200
        work(client, "BLC201", 3)
        facts = project(client, "BLC201")
        assert (facts["budgetAlertLevel"], facts["overrunPending"], facts["riskLevel"]) == ("over", False, "critical")


def test_r4_more_hours_after_accepting_keep_the_overrun_accepted(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        code = opportunity(client)
        assert configure(client, code, plannedPersonDays="5").status_code == 200
        work(client, code, 5)
        assert accept(client, code, "客户确认先做方案验证").status_code == 200
        recorded = len(events(client, code))
        work(client, code, 3, start=6)
        assert project(client, code)["overrunPending"] is False
        assert len(events(client, code)) == recorded, "still over: no new event"


# ------------------------------------------------------------------ R5

def test_r5_a_later_supplement_does_not_move_the_start_of_the_contract_stage(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        contract(client, "BLM101", signed="2026-03-01", contract_id="C-BLM101-A")
        contract(client, "BLM101", signed="2026-05-01", subject="补充协议", contract_id="C-BLM101-B")
        work(client, "BLM101", 2, month="2026-02")
        work(client, "BLM101", 3, month="2026-04")
        work(client, "BLM101", 4, month="2026-06")
        assert configure(client, "BLM101", contractType="construction", plannedPersonDays="10").status_code == 200
        facts = project(client, "BLM101")
        assert (facts["stageReportedPersonDays"], facts["opportunityStagePersonDays"]) == ("7.00", "2.00")
        overview = client.get("/api/v1/projects/BLM101").json()["data"]
        assert overview["budget_basis_start"] == "2026-03-01"


# ------------------------------------------------------------------ R6

def test_r6_a_seeded_contract_baseline_is_not_asked_again(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        assert project(client, "TPL149")["contractBaselinePending"] is False


def test_r6_an_opportunity_baseline_without_a_budget_still_asks_for_the_contract_baseline(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        code = opportunity(client)
        assert configure(client, code, projectManager="张三").status_code == 200
        contract(client, code)
        assert project(client, code)["contractBaselinePending"] is True
        assert configure(client, code, contractType="construction", plannedPersonDays="30", projectManager="张三").status_code == 200
        rows = changes(client, code)
        assert {(c["field"], c["kind"]) for c in rows if c["stage"] == "contract"} >= {
            ("projectManager", "restated"), ("plannedPersonDays", "restated"), ("contractType", "restated")}
        assert project(client, code)["contractBaselinePending"] is False


# ------------------------------------------------------------------ R7

def test_r7_one_check_that_jumps_two_lines_records_one_event_at_the_highest_line(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        code = opportunity(client)
        assert configure(client, code, plannedPersonDays="10").status_code == 200
        work(client, code, 5)
        assert events(client, code) == []  # 50%: nothing crossed
        work(client, code, 6, start=6)  # 110% in one import
        assert [(e["previousLevel"], e["level"], e["thresholdPercent"]) for e in events(client, code)] == [(None, "over", "100.00")]


def test_r7_a_changed_line_is_recorded_at_the_next_check_not_when_the_policy_changes(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        d92_lines(client)
        code = opportunity(client)
        assert configure(client, code, plannedPersonDays="20").status_code == 200
        work(client, code, 13)  # 65%
        assert events(client, code) == []
        policy = client.get("/api/v1/ontology/objects/OperatingPolicy").json()["data"][0]["properties"]
        assert client.post("/api/v1/ontology/actions/updateOperatingPolicy/apply", json={"parameters": {
            "policy": policy["configId"], "opportunityBudgetAttentionPercent": "60"}}).status_code == 200
        assert events(client, code) == [], "changing the policy writes no events"
        work(client, code, 1, start=14)
        assert [(e["level"], e["thresholdPercent"], e["trigger"]) for e in events(client, code)] == [("attention", "60.00", "工时导入")]


def test_r7_events_are_kept_per_stage(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        d92_lines(client)
        code = opportunity(client)
        assert configure(client, code, plannedPersonDays="10").status_code == 200
        work(client, code, 8, month="2026-09")
        contract(client, code, signed="2026-10-01")
        assert configure(client, code, contractType="construction", plannedPersonDays="10").status_code == 200
        work(client, code, 8, month="2026-10")
        assert [(e["stage"], e["previousLevel"], e["level"]) for e in reversed(events(client, code))] == [
            ("opportunity", None, "attention"), ("contract", None, "attention")]


# ------------------------------------------------------------------ R8

def test_r8_the_ai_reads_only_the_ten_newest_records_and_the_detail_returns_all(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        code = opportunity(client)
        assert configure(client, code, plannedPersonDays="100").status_code == 200
        for n in range(1, 13):
            assert configure(client, code, plannedPersonDays=str(100 + n), changeReason=f"调整-{n:02d}").status_code == 200
        overview = client.get(f"/api/v1/projects/{code}").json()["data"]
        assert len(overview["baseline_changes"]) == 14  # 12 changes + the first save (budget, 项目状态 shown)
        sheet = "\n".join(fact_sheet(overview, {}))
        assert all(f"调整-{n:02d}" in sheet for n in range(3, 13))
        assert "调整-01" not in sheet and "调整-02" not in sheet


def test_r8_the_ai_facts_say_what_is_pending_and_what_was_accepted(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        code = opportunity(client)
        assert configure(client, code, plannedPersonDays="5").status_code == 200
        work(client, code, 5)
        pending = "\n".join(fact_sheet(client.get(f"/api/v1/projects/{code}").json()["data"], {}))
        assert "预算（商机阶段）" in pending and "已超预算，尚未追加预算或登记接受超支" in pending
        assert accept(client, code, "客户确认先做方案验证").status_code == 200
        accepted = "\n".join(fact_sheet(client.get(f"/api/v1/projects/{code}").json()["data"], {}))
        assert "接受超支（预算 5.00 人天，当时实耗 5.00 人天）" in accepted
        assert "尚未追加预算" not in accepted
        contract(client, code)
        converted = "\n".join(fact_sheet(client.get(f"/api/v1/projects/{code}").json()["data"], {}))
        assert "合同基线待录入" in converted


def test_the_settings_endpoint_also_keeps_the_opportunity_lines_in_order(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        wrong = client.patch("/api/v1/worktime-baseline", json={"opportunity_budget_attention_percent": "95"})
        assert wrong.status_code == 422
        assert client.patch("/api/v1/worktime-baseline", json={"opportunity_budget_attention_percent": "65"}).status_code == 200
        assert client.get("/api/v1/worktime-baseline").json()["data"]["opportunity_budget_attention_percent"] == "65.00"


def test_project_list_rows_do_not_carry_the_history(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        rows = client.post("/api/v1/ontology/functions/projectList/execute", json={"parameters": {"pageSize": 200}}).json()
        text = str(rows)
        assert "baseline_changes" not in text and "budget_alert_events" not in text and "overrun_acceptance" not in text
        detail = client.post("/api/v1/ontology/functions/projectOverview/execute", json={"parameters": {"project": "TPL149"}}).json()
        assert "baseline_changes" in str(detail)
