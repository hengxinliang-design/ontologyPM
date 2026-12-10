"""Record budget alert level changes and the starting baseline (requirements baseline D91, D94; ontology 10.5.0).

Alerts are derived from today's data, so once hours or the budget change nobody can see when a line was crossed. After
every import, the baseline actions and at startup, each project's alert level is compared with the last level recorded
for its stage; a difference is appended as a BudgetAlertEvent. Projects whose baseline was entered before 10.5.0 get
one batch of baseline entries (kind ``migrated``) so later changes have a starting point. Rows are only ever added.
"""
from __future__ import annotations

from decimal import Decimal
from typing import Any

from .derivations.budget_stage import level_line, stage_thresholds
from ..maintenance_rules import BASELINE_FIELDS, baseline_value

ACTION_TRIGGERS = {"configureProject": "修改基线", "completeProjectSetup": "修改基线", "acceptBudgetOverrun": "登记接受超支"}


def sync_budget_records(ctx, projects, trigger: str, project_numbers: set[str] | None = None) -> dict[str, int]:
    with projects.database.connect() as connection:
        latest = {
            (row["project_number"], row["stage"]): row["level"]
            for row in connection.execute(
                """SELECT project_number, stage, level FROM budget_alert_events AS e
                   WHERE rowid = (SELECT MAX(rowid) FROM budget_alert_events
                                  WHERE project_number = e.project_number AND stage = e.stage)""")
        }
        recorded = {row["project_number"] for row in connection.execute(
            "SELECT DISTINCT project_number FROM project_baseline_changes")}
    settings = projects.all_settings()
    policy = projects.get_worktime_baseline()
    events, starts = [], []
    for project in ctx.objects("Project"):
        number = project["projectNumber"]
        if project_numbers is not None and number not in project_numbers:
            continue
        stage = project.get("budgetStage")
        stored = settings.get(number)
        if stage and number not in recorded and stored and any(
            baseline_value(field, stored.get(field)) is not None for field in BASELINE_FIELDS
        ):
            starts.append({"project_number": number, "stage": stage, "settings": stored})
        level = project.get("budgetAlertLevel")
        if not stage or level is None:
            continue
        previous = latest.get((number, stage))
        if previous == level or (previous is None and level == "none"):
            continue
        line = level_line(level, stage_thresholds(stage, policy))
        events.append({
            "project_number": number, "stage": stage, "level": level, "previous_level": previous,
            "threshold_percent": f"{line:.2f}" if isinstance(line, Decimal) else None,
            "used_person_days": project.get("stageReportedPersonDays"),
            "budget_person_days": project.get("plannedPersonDays"),
            "utilization_percent": None if project.get("budgetUtilization") is None else str(project["budgetUtilization"]),
            "trigger": trigger,
        })
    return {"baselineStarts": projects.record_baseline_starts(starts),
            "alertEvents": projects.record_budget_alert_events(events)}
