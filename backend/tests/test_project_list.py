"""项目管理 list (requirements baseline D74, ontology 9.4.0, user 2026-11-27).

The list opens on 「需处理优先」, tells a project that is only missing setup (待建档) from one with a real risk, offers
one-click filters with their counts, counts each 主数据类别 for the tabs, defaults to the latest month with work hours,
and lets several 待建档 projects be set up at once — filling only what each project has not set.
"""
from fastapi.testclient import TestClient

from app.main import create_app
from app.ontology import rules

from test_annual_plan_metrics import apply
from test_api import settings
from test_commission_projects import upload


def listing(client, **parameters):
    response = client.post("/api/v1/ontology/functions/portfolioHealth/execute", json={"parameters": {"pageSize": 200, **parameters}})
    assert response.status_code == 200, response.text
    return response.json()["data"]["result"]


def project(client, code):
    return client.get(f"/api/v1/ontology/objects/Project/{code}").json()["data"]["properties"]


def test_attention_first_and_setup_only_rows(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        result = listing(client)
        rows = {r["project_number"]: r for r in result["data"]}
        assert result["meta"]["sort"] == "updated" and result["data"][0]["project_number"] == "TPL149", "no upload changes: 严重 first (D87)"
        assert rows["TPL149"]["setup_only"] is False and rows["TPL149"]["maintenance_complete"] is True
        zmj = rows["ZMJ113"]
        assert zmj["risk_level"] == "warning" and zmj["setup_only"] is True, "only missing setup: 待建档, not a risk"
        assert "制定里程碑计划" in zmj["maintenance_missing"]

        summary = result["summary"]
        assert summary["category_counts"].get("项目", 0) >= 2 and "商机" in summary["category_counts"]
        assert summary["quick_counts"]["critical"] == 1 and summary["quick_counts"]["setup_pending"] >= 1
        assert {r["project_number"] for r in listing(client, quickFilter="critical")["data"]} == {"TPL149"}
        assert "TPL149" not in {r["project_number"] for r in listing(client, quickFilter="setup_pending")["data"]}
        by_date = listing(client, sort="signing")
        assert by_date["meta"]["sort"] == "signing"
        bad = client.post("/api/v1/ontology/functions/portfolioHealth/execute", json={"parameters": {"quickFilter": "nope"}})
        assert bad.status_code in (400, 422) and "快速筛选" in bad.text


def test_the_period_defaults_to_the_latest_month_with_work_hours(tmp_path, monkeypatch):
    with TestClient(create_app(settings(tmp_path))) as client:
        with client.app.state.database.connect() as connection:
            connection.execute(
                """INSERT INTO time_entries(external_id, project_number, employee_id, employee_name, work_date, hours,
                   approved_hours, approval_status, work_content, source_updated_at, imported_at)
                   VALUES ('T-D74', 'TPL149', 'E1', '测试', '2026-09-15', '8', '8', 'approved', '测试', '2026-09-15', '2026-09-15')""")
            connection.commit()
        result = listing(client)
        assert result["meta"]["default_month"] >= "2026-09" and result["meta"]["start_month"] == result["meta"]["default_month"]
        assert listing(client, month="2026-11")["meta"]["start_month"] == "2026-11", "a chosen month wins"
        monitor = listing(client, month="2026-09", sort="period_effort", quickFilter="active")
        assert [r["project_number"] for r in monitor["data"]] == ["TPL149"] and monitor["summary"]["quick_counts"]["active"] == 1


def new_projects(client, *codes):
    upload(client, [{"ID": f"74{i:02d}", "主题": f"{code}-补齐测试项目", "所有者": "Sales A", "签约时间": "2026-02-01",
                     "总金额": "100000"} for i, code in enumerate(codes)])


def test_complete_project_setup_fills_only_what_is_missing(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        new_projects(client, "SET101")
        before = project(client, "SET101")
        assert before["contractType"] == "unknown" and not before["projectManager"] and before["lifecycleSource"] != "manual"
        response = apply(client, "completeProjectSetup", {"project": "SET101", "contractType": "open_ended", "projectManager": "王殿忠",
                                                          "plannedStart": "2026-12-01", "plannedEnd": "2027-03-31"})
        assert response.status_code == 200, response.text
        after = project(client, "SET101")
        assert (after["contractType"], after["projectManager"], after["plannedStart"], after["plannedEnd"]) == (
            "open_ended", "王殿忠", "2026-12-01", "2027-03-31")
        assert after["lifecycleStatus"] == before["lifecycleStatus"], "the project's status is kept, not reset to 计划中"

        again = apply(client, "completeProjectSetup", {"project": "SET101", "contractType": "construction", "projectManager": "刘浪"})
        assert again.status_code == 200, again.text
        kept = project(client, "SET101")
        assert (kept["contractType"], kept["projectManager"]) == ("open_ended", "王殿忠"), "set fields are not overwritten"
        assert apply(client, "completeProjectSetup", {"project": "TPL149", "projectManager": "刘浪"}).status_code == 200
        assert project(client, "TPL149")["projectManager"] == "Li Qiang"


def test_complete_project_setup_keeps_the_project_rules(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        new_projects(client, "SET201", "SET202")
        no_budget = apply(client, "completeProjectSetup", {"project": "SET201", "contractType": "construction"})
        assert no_budget.status_code == 422 and "预算人天" in no_budget.text, "系统实施 needs a budget"
        assert apply(client, "completeProjectSetup", {"project": "SET201", "contractType": "construction",
                                                      "plannedPersonDays": "120"}).status_code == 200
        backwards = apply(client, "completeProjectSetup", {"project": "SET202", "plannedStart": "2027-01-01", "plannedEnd": "2026-12-01"})
        assert backwards.status_code == 422 and "计划结束日期" in backwards.text


def test_setup_fill_is_one_rule_for_the_check_and_the_write():
    target = {"contractType": "unknown", "projectManager": "王", "plannedStart": None}
    assert rules.setup_fill({"contractType": "sales", "projectManager": "李", "plannedStart": "2026-12-01", "plannedEnd": ""}, target) == {
        "contractType": "sales", "plannedStart": "2026-12-01"}
