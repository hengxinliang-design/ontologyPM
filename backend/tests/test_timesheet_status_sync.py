"""工时流程状态随每次导入更新 (requirements baseline D88; ontology 10.3.0; user 2026-12-08).

「流转完成」 is the internal OA workflow, not a customer's confirmation, and it keeps moving after the work is filed. Each
timesheet Excel import therefore keeps the 流程状态 as written, lets the latest export's status win in both directions,
lists what changed, and stops counting a 审批中 entry the export should contain but no longer lists.
"""
import base64

from fastapi.testclient import TestClient

from app.main import create_app

from test_api import _minimal_timesheet_xlsx, settings

HEADER = ["姓名", "部门", "日期", "项目代码", "case", "天数", "工作内容", "流程状态"]


def upload(client, *rows):
    workbook = _minimal_timesheet_xlsx([HEADER, *rows])
    response = client.post("/api/v1/time-entries/import-xlsx",
                           json={"filename": "工时.xlsx", "content_base64": base64.b64encode(workbook).decode("ascii")})
    assert response.status_code == 200, response.text
    return response.json()


def entries(client, code):
    project = client.get(f"/api/v1/projects/{code}").json()["data"]
    return {e["work_date"]: e for m in project["monthly_time_entries"] for e in m["entries"]}, project


def row(name, day, content, status, code="SYN101", days="1"):
    return [name, "TSG", day, code, "", days, content, status]


def test_the_status_wording_is_kept_and_the_latest_export_wins(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        first = upload(client, row("张静翔", "2026-07-01", "接口文档", "审批中"), row("张静翔", "2026-07-02", "接口测试", "流转完成"))
        assert (first["imported"], first["status_changes"], first["changes"]) == (2, {}, [])
        stored, project = entries(client, "SYN101")
        assert stored["2026-07-01"]["source_status"] == "审批中" and stored["2026-07-01"]["approval_status"] == "submitted"
        assert stored["2026-07-02"]["source_status"] == "流转完成"
        person = project["pmo_resource_rows"][0]
        assert person["pending_statuses"] == [{"status": "审批中", "entry_count": 1, "first_date": "2026-07-01", "last_date": "2026-07-01"}]

        later = upload(client, row("张静翔", "2026-07-01", "接口文档", "流转完成"), row("张静翔", "2026-07-02", "接口测试", "退回修改"))
        assert later["status_changes"] == {"approved": 1, "submitted": 1}, "both directions"
        assert [(c["work_date"], c["from_text"], c["to_text"]) for c in later["changes"]] == [
            ("2026-07-01", "审批中", "流转完成"), ("2026-07-02", "流转完成", "退回修改")]
        stored, project = entries(client, "SYN101")
        assert (stored["2026-07-01"]["approval_status"], stored["2026-07-02"]["approval_status"]) == ("approved", "submitted")
        assert (project["customer_confirmed_hours"], project["confirmation_gap_hours"]) == ("8.00", "8.00")
        with client.app.state.database.connect() as connection:
            logged = connection.execute("SELECT change_kind, from_status, to_status FROM time_entry_status_changes ORDER BY work_date").fetchall()
        assert [tuple(r) for r in logged] == [("status", "submitted", "approved"), ("status", "approved", "submitted")]

        assert upload(client, row("张静翔", "2026-07-01", "接口文档", "流转完成"), row("张静翔", "2026-07-02", "接口测试", "退回修改"))["changes"] == []


def test_an_entry_imported_before_the_wording_was_kept_gets_it_from_the_next_export(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        upload(client, row("唐旋", "2026-06-06", "需求调研", "审批中"))
        with client.app.state.database.connect() as connection:
            connection.execute("UPDATE time_entries SET source_status = NULL")
            connection.commit()
        again = upload(client, row("唐旋", "2026-06-06", "需求调研", "审批中"))
        assert (again["updated"], again["unchanged"], again["changes"]) == (0, 1, []), "only the wording is filled in"
        assert entries(client, "SYN101")[0]["2026-06-06"]["source_status"] == "审批中"


def test_a_pending_entry_the_export_no_longer_lists_stops_counting_until_it_is_listed_again(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        upload(client,
               row("沈成", "2026-02-15", "第一版内容", "审批中"),
               row("沈成", "2026-02-16", "已审批的工作", "流转完成"),
               row("沈成", "2026-03-20", "范围外的工作", "审批中"),
               row("赵伦", "2026-02-15", "别人的工作", "审批中"))
        # 沈成 rewrote 02-15 in OA (it comes back as another entry); the file covers 02-15 … 02-16 and only 沈成.
        result = upload(client, row("沈成", "2026-02-15", "修改后的内容", "审批中"), row("沈成", "2026-02-16", "已审批的工作", "流转完成"))
        assert (result["imported"], result["missing"]) == (1, 1)
        assert [(c["kind"], c["employee_name"], c["work_date"]) for c in result["changes"]] == [("missing", "沈成", "2026-02-15")]
        _, project = entries(client, "SYN101")
        assert project["reported_hours"] == "32.00", "the rewritten entry counts once: 4 entries × 8 h, the old one left out"
        objects = client.get("/api/v1/ontology/objects/TimeEntry", params={"pageSize": 50, "period": "2026-02"}).json()["data"]
        old = next(o["properties"] for o in objects if o["properties"]["workContent"] == "第一版内容")
        assert old["missingSince"] and old["countsAsEffort"] is False and old["sourceStatus"] == "审批中"
        assert next(o["properties"] for o in objects if o["properties"]["workContent"] == "别人的工作")["missingSince"] is None, \
            "an employee the file does not list is not judged"

        back = upload(client, row("沈成", "2026-02-15", "第一版内容", "审批中"), row("沈成", "2026-02-15", "修改后的内容", "审批中"))
        assert (back["reappeared"], [c["kind"] for c in back["changes"]]) == (1, ["reappeared"])
        assert entries(client, "SYN101")[1]["reported_hours"] == "40.00"


def test_the_labels_say_approval_not_customer_confirmation(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        schema = client.get("/api/v1/ontology/schema").json()["data"]
        approval = next(v for v in schema["valueTypes"] if v["apiName"] == "ApprovalStatus")
        labels = {v["value"]: v["label"] for v in approval["values"]}
        assert (labels["submitted"], labels["approved"]) == ("审批中", "已审批")
        project = next(t for t in schema["objectTypes"] if t["apiName"] == "Project")
        names = {p["apiName"]: p["displayName"] for p in project["properties"]}
        assert (names["customerConfirmedPersonDays"], names["confirmationGapPersonDays"]) == ("已审批人天", "审批中人天")
        upload(client, row("张静翔", "2026-07-01", "接口文档", "审批中"))
        _, project = entries(client, "SYN101")
        assert any("审批中" in reason for reason in project["risk_reasons"])
        assert not any("客户" in reason for reason in project["risk_reasons"])
        person = next(r for r in project["pmo_resource_rows"] if r["employee_name"] == "张静翔")
        assert person["pending_statuses"] == [
            {"status": "审批中", "entry_count": 1, "first_date": "2026-07-01", "last_date": "2026-07-01"}]
