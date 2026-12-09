"""项目管理的标签：全部 / 合同项目 / 商机 / 佣金其他 (requirements baseline D90; ontology 10.4.0; user 2026-12-09).

A code with a contract is a 合同项目. A won opportunity whose contract is not in the CRM yet stays a 商机 (marked
已赢单), and moves to 合同项目 by itself once the contract is uploaded. Lost or abandoned opportunities join the
软件佣金 projects under 佣金其他: none of them needs delivery management. 商机结论 is the 投入成本分析 rule.
"""
import base64

from fastapi.testclient import TestClient

from app.main import create_app

from test_api import settings
from test_commission_projects import upload
from test_project_list import listing, project


def opportunities(client, rows):
    csv_text = "ID,机会主题,负责人,可能性,状态,阶段\n" + "".join(f"{i},{subject},Li Qiang,{p},{status},商务谈判\n" for i, subject, p, status in rows)
    response = client.post("/api/v1/crm-imports", json={
        "data_type": "sales_opportunity", "filename": "商机.csv",
        "content_base64": base64.b64encode(csv_text.encode()).decode()})
    assert response.status_code == 200, response.text


SETUP = [
    (9101, "GRP101-已赢单待合同", 100, "成功"),
    (9102, "GRP102-跟进中", 60, "跟踪"),
    (9103, "GRP103-已丢单", 10, "失败"),
]


def test_a_won_opportunity_without_a_contract_is_an_opportunity_until_the_contract_arrives(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        opportunities(client, SETUP[:1])
        won = project(client, "GRP101")
        assert (won["masterCategory"], won["opportunityOutcome"], won["listGroup"]) == ("商机", "won", "商机")
        rows = {r["project_number"]: r for r in listing(client, listGroup="商机")["data"]}
        assert rows["GRP101"]["opportunity_outcome"] == "won"
        assert "GRP101" not in {r["project_number"] for r in listing(client, listGroup="合同项目")["data"]}

        upload(client, [{"ID": "C-GRP101", "主题": "GRP101-已签合同", "所有者": "Sales A", "签约时间": "2026-12-01", "总金额": "100000"}])
        signed = project(client, "GRP101")
        assert (signed["masterCategory"], signed["listGroup"]) == ("项目", "合同项目")
        assert "GRP101" in {r["project_number"] for r in listing(client, listGroup="合同项目")["data"]}


def test_lost_or_abandoned_opportunities_and_commission_projects_are_under_other(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        opportunities(client, SETUP)
        upload(client, [{"ID": "C-GRP105", "主题": "GRP105-LN软件许可-佣金", "所有者": "Sales A", "签约时间": "2026-12-01", "总金额": "50000"}])
        assert project(client, "WDR101")["listGroup"] == "商机"  # fixture opportunity still being pursued
        recorded = client.post("/api/v1/ontology/actions/recordOpportunityOutcome/apply", json={"parameters": {
            "costObject": "WDR101", "outcome": "abandoned", "reason": "预算不足", "outcomeDate": "2026-05-01"}})
        assert recorded.status_code == 200, recorded.text

        groups = {code: project(client, code)["listGroup"] for code in ("GRP102", "GRP103", "WDR101", "GRP105")}
        assert groups == {"GRP102": "商机", "GRP103": "佣金其他", "WDR101": "佣金其他", "GRP105": "佣金其他"}
        other = {r["project_number"] for r in listing(client, listGroup="佣金其他")["data"]}
        assert {"GRP103", "WDR101", "GRP105"} <= other and "GRP102" not in other


def test_the_tabs_count_every_group_and_all_shows_everything(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        opportunities(client, SETUP[:3])
        result = listing(client, listGroup="全部")
        counts = result["summary"]["group_counts"]
        assert counts["全部"] == counts["合同项目"] + counts["商机"] + counts["佣金其他"]
        assert counts["全部"] == result["summary"]["total_projects"] == len(result["data"])
        assert counts["商机"] >= 2 and counts["佣金其他"] >= 1
        for group in ("合同项目", "商机", "佣金其他"):
            assert len(listing(client, listGroup=group)["data"]) == counts[group]
        bad = client.post("/api/v1/ontology/functions/portfolioHealth/execute", json={"parameters": {"listGroup": "项目"}})
        assert bad.status_code in (400, 422) and "清单分组" in bad.text
