"""Unit tests of the pure rules behind the project baseline and the budget stage (D91–D94, ontology 10.5.0): value
normalisation, the diff of a save, the reason rule, the stage lines and their boundaries, the signing date."""
from decimal import Decimal

import pytest

from app.investment import contract_conversion_date
from app.maintenance_rules import (
    BASELINE_FIELDS, baseline_diff, baseline_reason, baseline_value, overrun_acceptable,
)
from app.ontology import load_ontology
from app.ontology.derivations.budget_stage import (
    accepted_overrun, alert_level, baseline_stage, budget_basis_hours, budget_stage, level_line, stage_thresholds,
)

POLICY = {"budget_attention_percent": "80.00", "budget_high_risk_percent": "90.00",
          "opportunity_budget_attention_percent": "70.00", "opportunity_budget_high_risk_percent": "90.00"}


# ------------------------------------------------------------------ R1: values and the diff of a save

@pytest.mark.parametrize("field, value, expected", [
    ("planned_person_days", "88", "88.00"),
    ("planned_person_days", 88, "88.00"),
    ("planned_person_days", "88.005", "88.00"),  # quantized like the stored value (banker's rounding of Decimal)
    ("planned_person_days", " 120 ", "120.00"),
    ("planned_person_days", "", None),
    ("planned_person_days", None, None),
    ("planned_person_days", "not a number", "not a number"),
    ("hours_per_person_day", "8", "8.00"),
    ("contract_type", "unknown", None),  # 未分类 is no value
    ("contract_type", "construction", "construction"),
    ("planned_start", "2026-11-01T00:00:00", "2026-11-01"),
    ("project_manager", "  张三 ", "张三"),
    ("project_manager", "   ", None),
])
def test_baseline_values_compare_by_meaning(field, value, expected):
    assert baseline_value(field, value) == expected


def test_the_baseline_has_the_seven_fields_of_the_project_archive_and_the_baseline_margin():
    assert list(BASELINE_FIELDS) == ["contract_type", "lifecycle_status", "planned_person_days", "hours_per_person_day",
                                     "planned_start", "planned_end", "project_manager", "target_gross_margin_percent"]


def test_a_first_save_establishes_and_a_later_one_changes():
    assert baseline_diff(None, {"planned_person_days": "100", "project_manager": "张三", "notes": "备注"}) == [
        {"field": "planned_person_days", "label": "初始预算人天", "old": None, "new": "100.00"},
        {"field": "project_manager", "label": "项目经理", "old": None, "new": "张三"}]
    saved = {"planned_person_days": "100.00", "project_manager": "张三", "hours_per_person_day": "8.00"}
    assert baseline_diff(saved, {"planned_person_days": "100", "project_manager": "张三"}) == []
    assert baseline_diff(saved, {"planned_person_days": "120"}) == [
        {"field": "planned_person_days", "label": "初始预算人天", "old": "100.00", "new": "120.00"}]
    # Clearing a set value is a change (its new value empty).
    assert baseline_diff(saved, {"project_manager": ""}) == [
        {"field": "project_manager", "label": "项目经理", "old": "张三", "new": None}]
    # A column left out of the save keeps its value: no row.
    assert baseline_diff(saved, {"notes": "只改备注"}) == []


def test_hours_per_person_day_never_saved_counts_as_eight_and_clearing_it_is_no_change():
    assert baseline_diff({}, {"hours_per_person_day": "8"}) == []
    assert baseline_diff({"hours_per_person_day": None}, {"hours_per_person_day": "7.5"}) == [
        {"field": "hours_per_person_day", "label": "每人天小时数", "old": "8.00", "new": "7.50"}]
    assert baseline_diff({"hours_per_person_day": "7.50"}, {"hours_per_person_day": ""}) == []


# ------------------------------------------------------------------ R2: the reason

def test_a_reason_is_needed_only_when_a_set_value_changes():
    established = [{"field": "project_manager", "label": "项目经理", "old": None, "new": "张三"}]
    changed = [{"field": "planned_person_days", "label": "初始预算人天", "old": "100.00", "new": "120.00"},
               {"field": "project_manager", "label": "项目经理", "old": "张三", "new": None}]
    assert baseline_reason([], None) is None
    assert baseline_reason(established, None) is None
    assert baseline_reason(changed, None) == "修改基线（初始预算人天 100.00 → 120.00、项目经理 张三 → 空）须填写变更原因（至少 2 个字）"
    assert baseline_reason(changed, " 改 ") is not None, "spaces do not count"
    assert baseline_reason(changed, "追加") is None
    assert baseline_reason(established + changed[:1], "") is not None, "one changed field in the save is enough"


# ------------------------------------------------------------------ R3: stage and lines

def test_the_budget_stage_follows_the_master_category():
    assert [budget_stage(c) for c in ("商机", "项目", "软件佣金", None)] == ["opportunity", "contract", None, None]


@pytest.mark.parametrize("utilization, opportunity, contract", [
    ("0", "none", "none"),
    ("69.99", "none", "none"),
    ("70", "attention", "none"),
    ("79.99", "attention", "none"),
    ("80", "attention", "attention"),
    ("89.99", "attention", "attention"),
    ("90", "high", "high"),
    ("99.99", "high", "high"),
    ("100", "over", "high"),  # D92: an opportunity is over at 100%; a contract only above it
    ("100.01", "over", "over"),
    ("250", "over", "over"),
])
def test_alert_levels_at_each_boundary(utilization, opportunity, contract):
    value = Decimal(utilization)
    assert alert_level(value, stage_thresholds("opportunity", POLICY)) == opportunity
    assert alert_level(value, stage_thresholds("contract", POLICY)) == contract


def test_no_level_without_a_measured_budget_and_lines_default_when_the_policy_is_empty():
    assert alert_level(None, stage_thresholds("opportunity", POLICY)) is None
    assert (stage_thresholds("opportunity", {})["attention"], stage_thresholds("opportunity", {})["high"]) == (60, 80)  # D112
    assert (stage_thresholds("contract", {})["attention"], stage_thresholds("contract", {})["high"]) == (80, 90)
    lines = stage_thresholds("opportunity", {**POLICY, "opportunity_budget_attention_percent": "60.00"})
    assert alert_level(Decimal("65"), lines) == "attention"
    assert [level_line(level, lines) for level in ("none", "attention", "high", "over", None)] == [None, 60, 90, 100, None]


# ------------------------------------------------------------------ R4, R6: what the history says

def change(kind, stage, new_value=None, **extra):
    return {"kind": kind, "stage": stage, "new_value": new_value, **extra}


def test_the_baseline_stage_is_that_of_the_newest_entry_that_is_not_an_accepted_overrun():
    assert baseline_stage([]) is None
    newest_first = [change("overrun_accepted", "contract"), change("changed", "opportunity"), change("established", "opportunity")]
    assert baseline_stage(newest_first) == "opportunity"
    assert baseline_stage([change("restated", "contract"), *newest_first]) == "contract"
    assert baseline_stage([change("migrated", "contract")]) == "contract"


def test_an_accepted_overrun_counts_only_for_the_same_stage_and_the_same_budget():
    accepted = change("overrun_accepted", "opportunity", "10.00", reason="方案验证")
    assert accepted_overrun([accepted], "opportunity", "10") is accepted
    assert accepted_overrun([accepted], "opportunity", Decimal("10.00")) is accepted
    assert accepted_overrun([accepted], "opportunity", "12") is None, "a new budget needs its own acceptance"
    assert accepted_overrun([accepted], "contract", "10") is None
    later = change("overrun_accepted", "opportunity", "10.00", reason="再次确认")
    assert accepted_overrun([later, accepted], "opportunity", "10") is later, "the newest one"


def test_overrun_acceptance_rule():
    assert overrun_acceptable("contract", True, "原因").startswith("只有商机阶段")
    assert overrun_acceptable(None, True, "原因").startswith("只有商机阶段")
    assert overrun_acceptable("opportunity", False, "原因") == "这个商机没有待处理的超预算"
    assert "至少 2 个字" in overrun_acceptable("opportunity", True, " 好 ")
    assert overrun_acceptable("opportunity", True, "客户确认") is None


# ------------------------------------------------------------------ R5: the signing date

def test_the_contract_stage_starts_at_the_earliest_signing_date_of_all_contracts():
    assert contract_conversion_date([]) is None
    assert contract_conversion_date([{"signed_at": None}, {"signed_at": ""}]) is None
    assert contract_conversion_date([{"signed_at": "2026-05-01"}, {"signed_at": None}, {"signed_at": "2026-03-01"}]) == "2026-03-01"


def test_budget_basis_hours_from_the_signing_date_for_a_contract_and_all_for_an_opportunity():
    entries = [{"work_date": "2026-02-28", "h": "8"}, {"work_date": "2026-03-01", "h": "8"}, {"work_date": "2026-03-02", "h": "4"}]
    hours = lambda row: Decimal(row["h"])  # noqa: E731
    assert budget_basis_hours(entries, "contract", "2026-03-01", hours) == 12
    assert budget_basis_hours(entries, "contract", "2026-03-01T10:00:00", hours) == 12, "the signing day counts"
    assert budget_basis_hours(entries, "contract", None, hours) == 20, "no signing date: everything"
    assert budget_basis_hours(entries, "opportunity", "2026-03-01", hours) == 20
    assert budget_basis_hours([], "contract", "2026-03-01", hours) == 0


# ------------------------------------------------------------------ the records are only ever added

def test_no_action_edits_budget_alert_events_and_only_the_baseline_actions_write_baseline_changes():
    ontology = load_ontology()
    writers = {a.api_name for a in ontology.action_types if "project_baseline_changes" in a.writeback_datasets}
    assert writers == {"configureProject", "completeProjectSetup", "acceptBudgetOverrun"}
    assert not [a.api_name for a in ontology.action_types if "budget_alert_events" in a.writeback_datasets]
    editing = {a.api_name for a in ontology.action_types if any(e.startswith("BudgetAlertEvent") for e in a.edits)}
    assert editing == set()
