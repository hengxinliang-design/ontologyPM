"""Ontology review of 2026-12-12 (ontology 10.7.0; user: 「Fix all 11」). Build package 2026-12-12-ontology-review.yaml."""
import importlib.util
import shutil
import sys
from datetime import timedelta
from pathlib import Path

from fastapi.testclient import TestClient

from app.main import create_app
from app.ontology.compiler import DEFAULT_METADATA_DIR, load_ontology

from test_api import settings
from test_business_rules import apply
from test_project_margin import contracts, cost_objects, cost_workbook, overview, seeded, upload_costs

SCRIPTS = Path(__file__).resolve().parents[2] / ".claude/skills/tsg-ontology/scripts"


# ------------------------------------------------------------------ R1

def test_a_cost_row_not_entered_has_no_amounts(tmp_path):
    """D102 carried into the ProjectCost object: the blank SEY104 row reads as 「未录入」, not ¥0.00."""
    with TestClient(create_app(settings(tmp_path))) as client:
        contracts(client)
        assert upload_costs(client, cost_workbook()).status_code == 200
        blank = cost_objects(client, "SEY104")[0]
        assert blank["costEntered"] is False
        assert [blank[k] for k in ("costTotal", "laborCost", "travelCost", "otherCost", "categoryDifference", "periodCost")] == [None] * 6
        assert blank["receivedAmount"] == "51675.00", "the sheet's receipts are still finance's figures"
        entered = cost_objects(client, "SEY103")[0]
        assert (entered["costEntered"], entered["costTotal"], entered["travelCost"]) == (True, "247451.97", "0.00")


# ------------------------------------------------------------------ R2

def test_an_intervention_cannot_be_due_before_today_however_it_is_opened(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        today = client.app.state.project_repository.today()
        past = apply(client, "openIntervention", {"project": "TPL149", "title": "补齐回款计划", "dueDate": (today - timedelta(days=1)).isoformat()})
        assert past.status_code == 422 and f"截止日期不能早于今天（{today.isoformat()}）" in past.text
        assert apply(client, "openIntervention", {"project": "TPL149", "title": "补齐回款计划", "dueDate": today.isoformat()}).status_code == 200
        ai = apply(client, "submitAiProposal", {"kind": "intervention", "project": "TPL149", "title": "补齐回款计划",
                                                "dueDate": (today - timedelta(days=1)).isoformat(), "basis": []})
        assert ai.status_code == 422 and "截止日期不能早于今天" in ai.text, "the AI path words it the same way"


# ------------------------------------------------------------------ R3

def test_the_margin_uses_the_policy_tax_rate_not_a_leftover_project_rate(tmp_path):
    with TestClient(create_app(settings(tmp_path))) as client:
        seeded(client)
        database = client.app.state.project_repository.database
        with database.connect() as connection:  # a value left from before 4.0.0, when the project rate was maintained
            connection.execute("UPDATE project_settings SET tax_rate_percent = '13.00' WHERE project_number = 'SEY103'")
            connection.commit()
        client.post("/api/v1/ontology/index/refresh")
        margin = overview(client, "SEY103")["project_margin"]
        assert (margin["tax_rate_percent"], margin["current_margin_percent"]) == (6.0, 25.1)
        policy = client.get("/api/v1/ontology/objects/OperatingPolicy/default").json()["data"]
        assert apply(client, "updateOperatingPolicy", {"policy": policy["primaryKey"], "defaultTaxRatePercent": "9"}).status_code == 200
        assert overview(client, "SEY103")["project_margin"]["tax_rate_percent"] == 9.0


# ------------------------------------------------------------------ R4

def test_one_concept_one_label():
    ontology = load_ontology()
    labels = {(t.api_name, p.api_name): p.display_name for t in ontology.object_types for p in t.properties}
    owners = {key: label for key, label in labels.items() if key[1] in ("crmOwner", "crmOwners")}
    assert set(owners.values()) == {"销售人员"}, owners
    assert labels[("OperatingPolicy", "overloadConsecutiveMonths")] == "过载判定连续月数"
    assert labels[("Employee", "consecutiveOverloadMonths")] == "连续过载月数", "the observed count keeps its name"


# ------------------------------------------------------------------ R5

def test_lint_flags_a_list_that_repeats_the_title(tmp_path):
    spec = importlib.util.spec_from_file_location("lint_ontology", SCRIPTS / "lint_ontology.py")
    lint = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = lint
    spec.loader.exec_module(lint)
    assert not [f for f in lint.lint() if f[0] == "列表"], "no live object type repeats its title"
    metadata = tmp_path / "metadata"
    shutil.copytree(DEFAULT_METADATA_DIR, metadata)
    path = metadata / "object-types/margin.yaml"
    text = path.read_text(encoding="utf-8").replace("listProperties: [cutoffDate, costEntered,", "listProperties: [projectNumber, cutoffDate, costEntered,")
    path.write_text(text, encoding="utf-8")
    assert [f[1] for f in lint.lint(metadata) if f[0] == "列表"] == ["ProjectCost"]


def test_every_group_description_names_its_newer_members():
    groups = {g.api_name: g for g in load_ontology().object_type_groups}
    for word in ("基线", "预算预警", "预计剩余人天"):
        assert word in groups["projectContract"].description, word
    for word in ("财务", "不再列出的发票", "项目成本"):
        assert word in groups["deliveryPayment"].description, word
