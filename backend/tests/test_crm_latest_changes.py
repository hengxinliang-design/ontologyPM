"""项目管理 · 有更新的排在前面 (requirements baseline D86, D87; ontology 10.2.0; user 2026-12-07).

The latest 合同 upload and the latest 商机 upload are each compared with the snapshot before them — the comparison behind
the 数据来源 page's 「新增 · 更新 · 无变化」. A project those uploads changed carries 新增 / 更新, when and what changed;
the project list puts those projects first by default and can filter to them.
"""
import base64
import json
from dataclasses import replace

from fastapi.testclient import TestClient

from app.main import create_app
from app.ontology.derivations.project import crm_latest_change

from test_api import settings

CONTRACTS = [
    {"ID": "8101", "主题": "CHG101-回款变化的合同", "所有者": "Sales A", "签约时间": "2026-03-01", "总金额": "100000", "回款金额": "0", "状态": "执行中"},
    {"ID": "8102", "主题": "CHG102-没有变化的合同", "所有者": "Sales A", "签约时间": "2026-03-02", "总金额": "50000", "回款金额": "0", "状态": "执行中"},
]


def upload(client, rows, data_type="contract_order", headers=None):
    content = base64.b64encode(json.dumps(rows, ensure_ascii=False).encode("utf-8")).decode()
    response = client.post("/api/v1/crm-imports", headers=headers or {},
                           json={"data_type": data_type, "filename": f"{data_type}.json", "content_base64": content})
    assert response.status_code == 200, response.text
    return response.json()["data"]


def project(client, code, headers=None):
    return client.get(f"/api/v1/ontology/objects/Project/{code}", headers=headers or {}).json()["data"]["properties"]


def listing(client, headers=None, **parameters):
    response = client.post("/api/v1/ontology/functions/portfolioHealth/execute", headers=headers or {},
                           json={"parameters": {"pageSize": 200, **parameters}})
    assert response.status_code == 200, response.text
    return response.json()["data"]["result"]


def second_week(rows):
    changed = [{**rows[0], "回款金额": "50000", "状态": "结束"}, rows[1]]
    return changed + [{"ID": "8104", "主题": "CHG104-新签的合同", "所有者": "Sales B", "签约时间": "2026-12-01", "总金额": "80000"}]


def test_each_project_carries_what_the_latest_upload_changed(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        upload(client, CONTRACTS)
        result = upload(client, second_week(CONTRACTS))
        assert (result["validation"]["inserted_records"], result["validation"]["updated_records"]) == (1, 1)

        changed = project(client, "CHG101")
        assert changed["crmLatestChange"] == "updated" and changed["crmChangeSummary"] == "合同：回款金额、状态"
        assert changed["crmChangedAt"] == result["imported_at"]
        assert project(client, "CHG104")["crmLatestChange"] == "new"
        assert project(client, "CHG104")["crmChangeSummary"] == "新增合同"
        assert project(client, "CHG102")["crmLatestChange"] is None, "unchanged in the upload: no mark"

        row = next(r for r in listing(client)["data"] if r["project_number"] == "CHG101")
        fields = {f["field"]: f for f in row["crm_latest_change"]["fields"]}
        assert (fields["received_amount"]["before_amount"], fields["received_amount"]["after_amount"]) == ("0.00", "50000.00")
        assert (fields["status"]["before"], fields["status"]["after"]) == ("执行中", "结束")

        upload(client, second_week(CONTRACTS))
        assert project(client, "CHG101")["crmLatestChange"] is None, "the same file again changes nothing: the marks clear"
        assert listing(client)["summary"]["quick_counts"]["crm_updated"] == 0


def test_the_list_puts_changed_projects_first_and_each_kind_keeps_its_latest_upload(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        upload(client, CONTRACTS)
        upload(client, second_week(CONTRACTS))
        result = listing(client)
        assert result["meta"]["sort"] == "updated"
        assert {r["project_number"] for r in result["data"][:2]} == {"CHG101", "CHG104"}, "changed projects first"
        assert result["summary"]["quick_counts"]["crm_updated"] == 2
        assert {r["project_number"] for r in listing(client, quickFilter="crm_updated")["data"]} == {"CHG101", "CHG104"}
        assert listing(client, sort="attention")["meta"]["sort"] == "attention", "需处理优先 is still offered"

        upload(client, [{"ID": "9501", "机会主题": "OPP501-新商机", "负责人": "Sales C", "预期金额": "300", "预计签单日期": "2027-01-31",
                         "可能性": "0.3", "状态": "跟踪"}], data_type="sales_opportunity")
        marked = {r["project_number"] for r in listing(client, quickFilter="crm_updated")["data"]}
        assert marked == {"CHG101", "CHG104", "OPP501"}, "a 商机 upload leaves the 合同 upload's marks in place"
        assert {r["project_number"] for r in listing(client)["data"][:3]} == marked


def test_a_project_is_new_only_when_all_its_crm_records_are_new():
    new_contract = {"data_type": "contract_order", "kind": "new", "imported_at": "2026-12-07T11:32:42+08:00", "fields": []}
    updated_opportunity = {"data_type": "sales_opportunity", "kind": "updated", "imported_at": "2026-12-07T11:32:47+08:00",
                           "fields": [{"field": "probability", "label": "可能性", "before": 60, "after": 100},
                                      {"field": "status", "label": "状态", "before": "跟踪", "after": "成功"}]}
    both = crm_latest_change([new_contract, updated_opportunity], 2)
    assert both["kind"] == "updated" and both["summary"] == "新增合同；商机：可能性、状态"
    assert both["changed_at"] == "2026-12-07T11:32:47+08:00", "the later of the two uploads"
    assert crm_latest_change([new_contract], 1)["kind"] == "new"
    assert crm_latest_change([new_contract], 2)["kind"] == "updated", "a new contract under a project that had a 商机"
    assert crm_latest_change([], 3) is None


def test_values_of_changed_amounts_follow_the_finance_marking(tmp_path):
    with TestClient(create_app(replace(settings(tmp_path), auth_enabled=True))) as client:
        admin = {"Authorization": "Bearer " + client.post("/api/v1/auth/login", json={"username": "admin", "password": "Tsnt@2026"}).json()["data"]["token"]}
        upload(client, CONTRACTS, headers=admin)
        upload(client, second_week(CONTRACTS), headers=admin)
        client.post("/api/v1/users", headers=admin, json={"username": "viewer", "password": "viewer-pass-1", "permissions": ["health"]})
        viewer = {"Authorization": "Bearer " + client.post("/api/v1/auth/login", json={"username": "viewer", "password": "viewer-pass-1"}).json()["data"]["token"]}
        row = next(r for r in listing(client, viewer)["data"] if r["project_number"] == "CHG101")
        fields = {f["field"]: f for f in row["crm_latest_change"]["fields"]}
        assert fields["received_amount"]["before_amount"] is None and fields["received_amount"]["after_amount"] is None
        assert fields["status"]["after"] == "结束", "what changed shows; only the amounts are hidden"
        assert project(client, "CHG101", viewer)["crmChangeSummary"] == "合同：回款金额、状态"
