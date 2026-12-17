"""Code-side rules for the TSG PM ontology.

Ontology structure lives in ``metadata/*.yaml``.  Anything that needs
behaviour is registered here under a stable name and referenced from
metadata: datasources materialize objects, resolvers traverse derived links,
criteria guard actions, handlers write back through ``ProjectRepository`` and
functions compute business judgements.  Keeping writes inside the repository
means the semantic layer and the legacy REST endpoints share the same rules.
"""
from __future__ import annotations

import re
from decimal import Decimal, InvalidOperation
from typing import Any, Callable

import json
import uuid
from datetime import datetime, timedelta, timezone

from .derivations import ai_basis
from .derivations.budget_stage import baseline_scope
from .derivations.economics import SIGNAL_LABELS, DepartmentAnalysis, payment_follow_up, plan_targets
from .derivations.workbench import workbench
from .derivations.finance import department_finance, week_change
from .derivations.invoice_match import match_invoices, project_invoices
from .derivations import margin as margin_rules
from ..finance_receivables import BUCKET_LABELS, latest_lines, week_context
from ..ai_findings import FINDING_TABLES, AiFindingRepository
from .derivations.resources import ResourceMetrics
from .derivations.load_forecast import LoadForecastService
from .derivations.project import (
    _budget_thresholds,
    derive_project,
    is_commission_contract,
    list_group,
    project_kind,
    project_base,
    project_health_view,
    project_list_view,
)
from ..investment import InvestmentService, _phase, contract_conversion_date
from ..plans import AnnualPlanRepository
from .. import maintenance_rules
from ..project_repository import (
    CAPPED_TYPES,
    POLICY_RANGES,
    _counts_as_effort,
    _project_number_from_subject,
    _total_entry_hours,
    _signed_year,
)
from .runtime import OntologyContext
from ..crm_conversions import is_won


Datasource = Callable[[OntologyContext], list[dict[str, Any]]]
LinkResolver = Callable[[OntologyContext, dict[str, Any]], list[dict[str, Any]]]
Criterion = Callable[..., "str | None"]
Handler = Callable[[OntologyContext, dict[str, Any], "dict[str, Any] | None", str], dict[str, Any]]
Implementation = Callable[[OntologyContext, dict[str, Any]], Any]
Derivation = Callable[[OntologyContext, list[dict[str, Any]]], dict[Any, dict[str, Any]]]


class RuleRegistry:
    def __init__(self) -> None:
        self.datasources: dict[str, Datasource] = {}
        self.resolvers: dict[str, LinkResolver] = {}
        self.criteria: dict[str, Criterion] = {}
        self.handlers: dict[str, Handler] = {}
        self.functions: dict[str, Implementation] = {}
        self.derivations: dict[str, Derivation] = {}

    def _register(self, table: dict[str, Any], name: str):
        def decorator(fn):
            if name in table:
                raise ValueError(f"rule {name} registered twice")
            table[name] = fn
            return fn

        return decorator

    def datasource(self, name: str):
        return self._register(self.datasources, name)

    def derivation(self, name: str):
        """A derivation computes derived properties for every object a datasource materialized.

        It receives the objects and returns ``{primary key: {property: value}}``; keys starting with ``__``
        are internal facts for later derivations and functions and are never serialized.
        """
        return self._register(self.derivations, name)

    def resolver(self, name: str):
        return self._register(self.resolvers, name)

    def criterion(self, name: str):
        return self._register(self.criteria, name)

    def handler(self, name: str):
        return self._register(self.handlers, name)

    def function(self, name: str):
        return self._register(self.functions, name)

    def catalog(self) -> dict[str, list[str]]:
        return {
            "datasources": sorted(self.datasources),
            "resolvers": sorted(self.resolvers),
            "criteria": sorted(self.criteria),
            "handlers": sorted(self.handlers),
            "functions": sorted(self.functions),
            "derivations": sorted(self.derivations),
        }


RULES = RuleRegistry()


def _money(value: Any) -> str | None:
    if isinstance(value, dict):
        return value.get("amount")
    return value


def _record_project_number(record: dict[str, Any]) -> str | None:
    return record.get("project_number") or _project_number_from_subject(record.get("subject") or "")


def _finance_visible(ctx: OntologyContext) -> bool:
    marking = ctx.ontology.marking("FINANCE")
    return marking is not None and ctx.principal.holds_any(marking.permissions)


def _quantize(value: Decimal) -> str:
    return format(value.quantize(Decimal("0.01")), "f")


# ------------------------------------------------------- investment helpers
def _investment(ctx: OntologyContext) -> InvestmentService:
    return ctx.dataset(
        "investment_service",
        lambda: InvestmentService(ctx.database, ctx.projects, ctx.records, ctx.projects.timezone),
    )


def _plans(ctx: OntologyContext) -> AnnualPlanRepository:
    return ctx.dataset("annual_plans", lambda: AnnualPlanRepository(ctx.database, ctx.projects.timezone))


def _resources(ctx: OntologyContext) -> ResourceMetrics:
    """Utilization, capacity and resource health: one implementation (derivations/resources.py, G4)."""
    return ctx.dataset("resource_metrics", lambda: ResourceMetrics(ctx.projects))


def _department(ctx: OntologyContext) -> DepartmentAnalysis:
    return ctx.dataset(
        "department_analysis",
        lambda: DepartmentAnalysis(ctx.database, ctx.projects, ctx.records, _plans(ctx), ctx.projects.timezone,
                                   project_facts=ctx.project_facts),
    )


def _cost_objects(ctx: OntologyContext) -> dict[str, dict[str, Any]]:
    return ctx.dataset("investment:cost_objects", lambda: {item["code"]: item for item in _investment(ctx).cost_objects()})


def _cost_object_or_error(ctx: OntologyContext, code: str) -> dict[str, Any]:
    item = _cost_objects(ctx).get(code)
    if item is None:
        raise ValueError(f"项目代码 {code} 不存在")
    return item


# --------------------------------------------------------------- datasources
@RULES.datasource("projects")
def load_projects(ctx: OntologyContext) -> list[dict[str, Any]]:
    """Projects as maintained in the base programs; everything else is added by the derivations below."""
    result = []
    for bundle in sorted(ctx.projects.project_sources(), key=lambda b: b["project_number"]):
        base = project_base(bundle)
        setting = base["settings"]
        result.append({
            "projectNumber": base["project_number"],
            "subject": base["subject"],
            "customerName": base["customer"],
            "crmOwner": base["owner"],
            "projectManager": setting.get("project_manager"),
            "category": base["category"],
            "contractType": base["contract_type"],
            "lifecycleStatus": base["lifecycle_status"],
            "plannedStart": setting.get("planned_start"),
            "plannedEnd": setting.get("planned_end"),
            "hoursPerPersonDay": setting.get("hours_per_person_day") or "8.00",
            "projectBaselineMarginPercent": setting.get("target_gross_margin_percent"),
            "notes": setting.get("notes"),
            "contractValue": base["contract_value"],
            "invoicedAmount": base["invoiced_amount"],
            "crmReceivedAmount": base["crm_received_amount"],
            "plannedPersonDays": base["planned_person_days"],
            "commissionMark": bundle.get("commission_mark") or "auto",
            "__sources": bundle,
        })
    return result


COMMISSION_SOURCE_LABELS = {"subject": "合同主题均含「佣金」", "manual": "人工标记"}


@RULES.derivation("projectKind")
def derive_project_kind(ctx: OntologyContext, objects: list[dict[str, Any]], object_type: str) -> dict[Any, dict[str, Any]]:
    """D70 / D90: 主数据类别 (项目 = has a contract / 商机 / 软件佣金) before the maintenance checklist; D108: whether
    the project needs a baseline at all (软件佣金 and the CRM categories that bring no work do not)."""
    no_workload = set(_investment(ctx).get_settings()["no_workload_categories"])
    result = {}
    for item in objects:
        bundle = item["__sources"]
        kind = project_kind(bundle["crm_records"], bundle.get("commission_mark"))
        result[item["projectNumber"]] = {"masterCategory": kind["master_category"],
                                         "commissionSource": COMMISSION_SOURCE_LABELS.get(kind["commission_source"]),
                                         "baselineScope": baseline_scope(kind["master_category"], item.get("category"), no_workload)}
    return result


@RULES.derivation("maintenanceStatus")
def derive_maintenance_status(ctx: OntologyContext, objects: list[dict[str, Any]], object_type: str) -> dict[Any, dict[str, Any]]:
    """What still needs maintenance, from the requirements declared on the object type (metadata, not code)."""
    definition = ctx.ontology.object_type(object_type)
    counts: dict[str, Any] = {}
    for req in definition.maintenance_requirements:
        if req.link and req.link not in counts:
            link = next(l for l in ctx.ontology.link_types if l.source_type == object_type and l.api_name == req.link)
            counted: dict[str, int] = {}
            for target in ctx.objects(link.target_type):
                key = str(target.get(link.target_key))
                counted[key] = counted.get(key, 0) + 1
            counts[req.link] = (link.source_key, counted)
    result = {}
    for item in objects:
        checklist = []
        for req in definition.maintenance_requirements:
            if not req.applies_to(item):
                continue
            if req.property:
                value = item.get(req.property)
                met = value not in (None, "") and str(value) not in req.missing_values
            else:
                source_key, counted = counts[req.link]
                met = counted.get(str(item.get(source_key)), 0) >= req.min_count
            checklist.append({"requirement": req.api_name, "label": req.display_name, "met": met,
                              "action": req.action, "property": req.property, "link": req.link})
        gaps = [entry for entry in checklist if not entry["met"]]
        result[item[definition.primary_key]] = {
            "maintenanceChecklist": checklist,
            "maintenanceGapCount": len(gaps),
            "maintenanceComplete": not gaps,
        }
    return result


def _cost_entered(row: dict[str, Any]) -> bool:
    return row.get("cost_entered") in (None, 1, "1", True)


def _rows_by_project(ctx: OntologyContext, table: str, order_by: str) -> dict[str, list[dict[str, Any]]]:
    grouped: dict[str, list[dict[str, Any]]] = {}
    for row in ctx.table(table, order_by):
        grouped.setdefault(row["project_number"], []).append(row)
    return grouped


BASELINE_FIELD_API = {"contract_type": "contractType", "lifecycle_status": "lifecycleStatus",
                      "planned_person_days": "plannedPersonDays", "hours_per_person_day": "hoursPerPersonDay",
                      "planned_start": "plannedStart", "planned_end": "plannedEnd", "project_manager": "projectManager"}


@RULES.datasource("baselineChanges")
def load_baseline_changes(ctx: OntologyContext) -> list[dict[str, Any]]:
    """D91: every recorded baseline entry and change, newest first (rows are only ever added)."""
    return [
        {
            "changeId": row["change_id"], "batchId": row["batch_id"], "projectNumber": row["project_number"],
            "stage": row.get("stage"), "kind": row["kind"], "field": BASELINE_FIELD_API.get(row["field"], row["field"]),
            "fieldLabel": maintenance_rules.BASELINE_FIELDS.get(row["field"], row["field"]),
            "oldValue": row.get("old_value"), "newValue": row.get("new_value"), "reason": row.get("reason"),
            "actor": row["actor"], "changedAt": row["changed_at"],
            "usedPersonDays": row.get("used_person_days"), "utilizationPercent": row.get("utilization_percent"),
        }
        for row in reversed(ctx.table("project_baseline_changes", "rowid"))
    ]


RECEIPT_SOURCE_LABELS = {"manual": "手工确认", "financeReport": "按财务周报", "migrated": "迁移", "correction": "更正"}


@RULES.datasource("paymentReceipts")
def load_payment_receipts(ctx: OntologyContext) -> list[dict[str, Any]]:
    """D103: every receipt confirmed on a live payment node; the node's received amount is their sum."""
    names = {row["payment_node_id"]: row["name"] for row in ctx.table("payment_nodes", "payment_node_id")}
    return [
        {
            "receiptId": row["receipt_id"], "paymentNodeId": row["payment_node_id"], "projectNumber": row["project_number"],
            "title": f"{row['project_number']} · {names[row['payment_node_id']]} · {row['received_on']}",
            "amount": row["amount"], "receivedOn": row["received_on"], "receivedYear": int(row["received_on"][:4]),
            "source": row["source"], "financeReportDate": row.get("finance_report_date"),
            "financeInvoiceKey": row.get("finance_invoice_key"),
            "shortfallAfter": row["shortfall_after"], "confirmedBy": row["confirmed_by"], "confirmedAt": row["confirmed_at"],
            "notes": row.get("notes"),
        }
        for row in ctx.table("payment_receipts", "received_on, confirmed_at") if row["payment_node_id"] in names
    ]


@RULES.datasource("shortfallDueChanges")
def load_shortfall_due_changes(ctx: OntologyContext) -> list[dict[str, Any]]:
    """D103: each time a shortfall's expected date was set (on a partial receipt) or moved, with the reason."""
    names = {row["payment_node_id"]: row["name"] for row in ctx.table("payment_nodes", "payment_node_id")}
    return [
        {
            "changeId": row["change_id"], "paymentNodeId": row["payment_node_id"], "projectNumber": row["project_number"],
            "title": f"{row['project_number']} · {names[row['payment_node_id']]} · 缺口预计 {row['to_date']}",
            "fromDate": row.get("from_date"), "toDate": row["to_date"], "shortfallAmount": row["shortfall_amount"],
            "reason": row.get("reason"), "changedBy": row["changed_by"], "changedAt": row["changed_at"],
        }
        for row in ctx.table("payment_shortfall_changes", "changed_at") if row["payment_node_id"] in names
    ]


@RULES.datasource("projectCosts")
def load_project_costs(ctx: OntologyContext) -> list[dict[str, Any]]:
    """D95, D99: every project's cost snapshots, newest cutoff first, each with the cost of its period."""
    result = []
    for project_number, rows in _rows_by_project(ctx, "project_costs", "cutoff_date").items():
        previous = None  # the period cost runs from the last snapshot with costs entered (D102)
        for index, row in enumerate(rows):
            total = margin_rules.dec(row["cost_total"])
            entered = _cost_entered(row)
            amount = (lambda value: value) if entered else (lambda value: None)  # D102: blank is not 0
            result.append({
                "costId": row["cost_id"], "projectNumber": project_number, "cutoffDate": row["cutoff_date"],
                "isLatest": index == len(rows) - 1, "costEntered": entered,
                "contractAmount": row.get("contract_amount"), "invoicedAmount": row.get("invoiced_amount"),
                "receivedAmount": row.get("received_amount"), "costTotal": amount(row["cost_total"]),
                "periodCost": _quantize(total - margin_rules.dec(previous["cost_total"])) if entered and previous else None,
                "laborCost": amount(row.get("labor_cost")), "travelCost": amount(row.get("travel_cost")),
                "outsourcingCost": amount(row.get("outsourcing_cost")), "entertainmentCost": amount(row.get("entertainment_cost")),
                "rentCost": amount(row.get("rent_cost")), "businessCost": amount(row.get("business_cost")),
                "otherCost": amount(row.get("other_cost")),
                "categoryDifference": amount(_quantize(total - margin_rules.dec(row.get("category_total") or row["cost_total"]))),
            })
            previous = row if entered else previous
    return sorted(result, key=lambda r: (r["cutoffDate"], r["projectNumber"]), reverse=True)


@RULES.datasource("remainingEffortEstimates")
def load_remaining_effort_estimates(ctx: OntologyContext) -> list[dict[str, Any]]:
    """D97: every estimate a project manager entered, newest first; the newest of a project is the one in use."""
    rows = ctx.table("project_effort_estimates", "rowid")
    latest = {row["project_number"]: row["estimate_id"] for row in rows}
    return [
        {"estimateId": row["estimate_id"], "projectNumber": row["project_number"],
         "remainingPersonDays": row.get("remaining_person_days"), "reason": row["reason"],
         "estimatedBy": row["estimated_by"], "estimatedAt": row["estimated_at"], "estimatedOn": row["estimated_on"],
         "isCurrent": latest[row["project_number"]] == row["estimate_id"]}
        for row in reversed(rows)
    ]


@RULES.datasource("budgetAlertEvents")
def load_budget_alert_events(ctx: OntologyContext) -> list[dict[str, Any]]:
    """D94: each change of a project's budget alert level, newest first."""
    return [
        {
            "eventId": row["event_id"], "projectNumber": row["project_number"], "stage": row["stage"],
            "level": row["level"], "previousLevel": row.get("previous_level"),
            "thresholdPercent": row.get("threshold_percent"), "usedPersonDays": row.get("used_person_days"),
            "budgetPersonDays": row.get("budget_person_days"), "utilizationPercent": row.get("utilization_percent"),
            "trigger": row["trigger"], "recordedAt": row["recorded_at"],
        }
        for row in reversed(ctx.table("budget_alert_events", "rowid"))
    ]


@RULES.derivation("projectFacts")
def derive_project_facts(ctx: OntologyContext, objects: list[dict[str, Any]], object_type: str) -> dict[Any, dict[str, Any]]:
    """Risk, budget, collection, milestone and maintenance facts of every project (derivations/project.py)."""
    policy = ctx.projects.get_worktime_baseline()
    thresholds = _budget_thresholds(policy)
    as_of = ctx.projects.today()
    ai_items = _ai_project_items(ctx)
    baseline_changes = _rows_by_project(ctx, "project_baseline_changes", "rowid")
    budget_events = _rows_by_project(ctx, "budget_alert_events", "rowid")
    conversions = {row["project_number"]: row for row in ctx.table("opportunity_conversions", "project_number")}
    result = {}
    sources: list[tuple[dict[str, Any], dict[str, Any], dict[str, Any]]] = []
    for item in objects:
        bundle = item["__sources"]
        p = derive_project(
            bundle["project_number"], bundle["crm_records"], bundle["settings"], bundle["time_entries"],
            bundle["milestones"], bundle["payment_nodes"], bundle["payment_terms"], bundle["interventions"],
            True, thresholds, policy, as_of,
            maintenance_reasons=[entry["label"] for entry in item["maintenanceChecklist"] if not entry["met"]],
            commission_mark=bundle.get("commission_mark"),
            finance_lines=bundle.get("finance_lines"), finance_report_date=bundle.get("finance_report_date"),
            finance_week=bundle.get("finance_week"), invoice_assignments=bundle.get("invoice_assignments"), crm_changes=bundle.get("crm_changes"),
            baseline_changes=baseline_changes.get(item["projectNumber"], []),
            budget_events=budget_events.get(item["projectNumber"], []),
            conversion=conversions.get(item["projectNumber"]) if item.get("baselineScope") == "required" else None,
        )
        p["maintenance_checklist"] = item["maintenanceChecklist"]
        p["baseline_scope"] = item.get("baselineScope")
        _add_ai_alerts(p, ai_items.get(item["projectNumber"], {}))
        result[item["projectNumber"]] = {
            "lifecycleSource": p.get("lifecycle_source"),
            "contractCount": p["contract_count"],
            "signedYear": p["signed_year"],
            "opportunityCount": p["opportunity_count"],
            "revenueSettlementBasis": p.get("revenue_settlement_basis"),
            "receivableAmount": p.get("receivable_amount"),
            "unbilledAmount": p.get("unbilled_amount"),
            "contractUnpaidAmount": p.get("contract_unpaid_amount"),
            # D75–D78: finance's latest weekly receivables report.
            "financeReceivableAmount": p.get("finance_receivable_amount"),
            "financeOverdueAmount": p.get("finance_overdue_amount"),
            "financeBadDebtAmount": p.get("finance_bad_debt_amount"),
            "financeAgingBucket": p.get("finance_aging_bucket"),
            "financeReceivableCheck": p.get("finance_receivable_check"),
            "financeReceivableDifference": p.get("finance_receivable_difference"),
            "financeReportDate": p.get("finance_report_date"),
            # D83, D84: against finance's previous report.
            "financePreviousReceivableAmount": p.get("finance_previous_receivable_amount"),
            "financeWeekChangeAmount": p.get("finance_week_change_amount"),
            "financeDroppedOpen": p.get("finance_dropped_open", 0),
            # D103: finance's receipts on matched invoices that the PM has not yet confirmed.
            "financeUnconfirmedReceiptAmount": p.get("finance_unconfirmed_receipt_amount"),
            "financeInvoicesToAssign": p.get("finance_invoices_to_assign"),
            # D104: nodes holding more than CRM's received total would cover, in plan order.
            "crmOverConfirmedNodes": p.get("crm_over_confirmed_nodes", 0),
            # D86: what the latest 合同 / 商机 uploads changed in this project.
            "crmLatestChange": (p.get("crm_latest_change") or {}).get("kind"),
            "crmChangedAt": (p.get("crm_latest_change") or {}).get("changed_at"),
            "crmChangeSummary": (p.get("crm_latest_change") or {}).get("summary"),
            "receivedAmount": p["received_amount"],
            "crmSyncPendingAmount": p["crm_sync_pending_amount"],
            "crmReceiptDifference": p.get("crm_receipt_difference"),
            "crmReceiptCheck": p.get("crm_receipt_check"),
            "paymentShortfallAmount": p.get("payment_shortfall_amount"),
            "overduePaymentShortfalls": p.get("overdue_payment_shortfalls", 0),
            "reportedPersonDays": p["reported_person_days"],
            "customerConfirmedPersonDays": p["customer_confirmed_person_days"],
            "confirmationGapPersonDays": p["confirmation_gap_person_days"],
            "budgetUtilization": p.get("budget_utilization"),
            # D91–D94: budget stage, alert level and baseline.
            "budgetStage": p.get("budget_stage"),
            "stageReportedPersonDays": p.get("stage_reported_person_days"),
            "opportunityStagePersonDays": p.get("opportunity_stage_person_days"),
            "budgetAlertLevel": p.get("budget_alert_level"),
            "smallOrderPool": p.get("small_order_pool", False),
            "baselineMarginPercent": p.get("baseline_margin_percent"),
            "baselineMarginSource": p.get("baseline_margin_source"),
            "overrunPending": p.get("overrun_pending", False),
            "contractBaselinePending": p.get("contract_baseline_pending", False),
            "contractConversionSeenOn": p.get("contract_conversion_seen_on"),
            "baselineStage": p.get("baseline_stage"),
            "baselineChangeCount": p.get("baseline_change_count", 0),
            "milestoneTotal": p["milestone_total"],
            "milestoneCompleted": p["milestone_completed"],
            "overdueMilestones": p["overdue_milestones"],
            "paymentNodeTotal": p["payment_node_total"],
            "paymentTermCount": p["payment_term_count"],
            "unlinkedPaymentTermCount": p["unlinked_payment_term_count"],
            "overduePaymentNodes": p["overdue_payment_nodes"],
            "openInterventions": p["open_interventions"],
            "overdueInterventions": p["overdue_interventions"],
            "activeAiRiskFlags": p["active_ai_risk_flags"],
            "aiAttention": p["ai_attention"],
            "pendingAiProposals": p["pending_ai_proposals"],
            "riskLevel": p["risk_level"],
            "riskReasons": p["risk_reasons"],
            # D95–D101: filled in by _add_project_margins for the projects finance's cost sheet lists.
            "costCutoffDate": None, "incurredCost": None, "currentMarginPercent": None, "marginCeilingPercent": None,
            "forecastMarginPercent": None, "marginRateBasis": None, "costEntryStatus": None,
            "__facts": p,
        }
        p["project_margin"] = None
        p["project_cost_status"] = None
        sources.append((item, bundle, p))
    _add_project_margins(ctx, sources, policy, as_of, result)
    return result


def _effort_hours(row: dict[str, Any]) -> Decimal:
    return _total_entry_hours(row) if _counts_as_effort(row) else Decimal("0")


def _add_project_margins(ctx: OntologyContext, sources: list[tuple[dict[str, Any], dict[str, Any], dict[str, Any]]],
                         policy: dict[str, Any], as_of: Any, result: dict[Any, dict[str, Any]]) -> None:
    """D95–D101: the margin facts of every project finance's cost sheet lists. The department labour rate (D101) needs
    every listed project first, so this runs after the project facts."""
    costs = _rows_by_project(ctx, "project_costs", "cutoff_date")
    estimates = _rows_by_project(ctx, "project_effort_estimates", "rowid")
    sheets = [str(row["cutoff_date"])[:10] for row in ctx.table("project_cost_imports", "cutoff_date")]
    latest_sheet = sheets[-1] if sheets else None
    days = [str(row.get("work_date"))[:10] for _, bundle, _ in sources for row in bundle["time_entries"] if _counts_as_effort(row)]
    coverage_start = f"{min(days)[:7]}-01" if days else None
    prepared = []
    for item, bundle, p in sources:
        listed = costs.get(item["projectNumber"], [])
        snapshots = [row for row in listed if _cost_entered(row)]  # D102: a blank row is 未录入, not a zero cost
        status = margin_rules.cost_entry_status(listed, snapshots, latest_sheet)
        if status:
            p["project_cost_status"] = {
                "status": status, "latest_sheet_cutoff_date": latest_sheet,
                "listed_cutoff_date": str(listed[-1]["cutoff_date"])[:10] if listed else None,
                "entered_cutoff_date": str(snapshots[-1]["cutoff_date"])[:10] if snapshots else None}
            result[item["projectNumber"]]["costEntryStatus"] = status
        if not snapshots:
            continue
        settings = bundle["settings"] or {}
        hours_per_day = Decimal(settings.get("hours_per_person_day") or "8")
        contracts = [r for r in bundle["crm_records"] if r["data_type"] == "contract_order"]
        signed_at = contract_conversion_date(contracts)
        latest = snapshots[-1]
        labor, cost = margin_rules.dec(latest.get("labor_cost")), margin_rules.dec(latest["cost_total"])
        to_cutoff = margin_rules.person_days(bundle["time_entries"], None, str(latest["cutoff_date"])[:10], hours_per_day, _effort_hours)
        incomplete = margin_rules.hours_incomplete(labor, to_cutoff, signed_at, coverage_start)
        prepared.append((item, bundle, p, snapshots, hours_per_day, signed_at, (labor, cost, to_cutoff, incomplete)))
    department = margin_rules.department_rates(row[-1] for row in prepared)
    for item, bundle, p, snapshots, hours_per_day, signed_at, _ in prepared:
        settings = bundle["settings"] or {}
        # The project tax rate stopped being maintained in 4.0.0; every project uses the operating policy's default.
        tax = Decimal(policy.get("default_tax_rate_percent") or "6")
        planned = Decimal(p["planned_person_days"]) if p.get("planned_person_days") else None
        facts = margin_rules.project_margin(
            snapshots=snapshots, entries=bundle["time_entries"], hours=_effort_hours, hours_per_day=hours_per_day,
            tax_percent=tax, contract_amount=Decimal(p["contract_value"]) if p.get("contract_count") else None,
            open_ended=p.get("revenue_settlement_basis") == "workload",
            crm_received=Decimal(p.get("crm_received_amount") or "0"), budget_days=planned,
            budget_usable=not p.get("contract_baseline_pending") and p.get("revenue_settlement_basis") != "workload",
            stage_start=p.get("budget_basis_start"), used_total=Decimal(p.get("stage_reported_person_days") or "0"),
            planned_end=settings.get("planned_end"), payments=bundle["payment_nodes"],
            estimates=estimates.get(item["projectNumber"], []), signed_at=signed_at, coverage_start=coverage_start,
            department=department, as_of=as_of)
        if p["project_cost_status"]["status"] == "stale":
            facts["notes"].insert(0, margin_rules.stale_note(p["project_cost_status"]))
        # D111: the 基线毛利率 is a reference only — the gap is shown, never alerted.
        baseline_margin = p.get("baseline_margin_percent")
        facts["baseline_margin_percent"] = float(baseline_margin) if baseline_margin is not None else None
        facts["baseline_margin_source"] = p.get("baseline_margin_source")
        facts["forecast_vs_baseline_points"] = (
            round(facts["forecast_margin_percent"] - float(baseline_margin), 2)
            if facts.get("forecast_margin_percent") is not None and baseline_margin is not None else None)
        p["project_margin"] = facts
        alerts = margin_rules.margin_alerts(facts)
        p["anomaly_alerts"].extend(alerts)
        p["anomaly_count"] = len(p["anomaly_alerts"])
        result[item["projectNumber"]].update({
            "costCutoffDate": facts["cutoff_date"],
            "incurredCost": facts["incurred_cost_amount"],
            "currentMarginPercent": facts["current_margin_percent"],
            "marginCeilingPercent": facts["margin_ceiling_percent"],
            "forecastMarginPercent": facts["forecast_margin_percent"],
            "marginRateBasis": facts["rate_basis"],
        })


@RULES.derivation("projectInvestment")
def derive_project_investment(ctx: OntologyContext, objects: list[dict[str, Any]], object_type: str) -> dict[Any, dict[str, Any]]:
    """Cost-to-win, delivery, at-risk and sunk person-days of every project code (investment.py)."""
    investments = _cost_objects(ctx)
    result = {}
    for item in objects:
        investment = investments.get(item["projectNumber"], {})
        result[item["projectNumber"]] = {
            "conversionDate": investment.get("conversion_date"),
            "opportunityOutcome": investment.get("outcome"),
            "listGroup": list_group(item.get("masterCategory"), investment.get("outcome")),
            "costToWinPersonDays": investment.get("presales_converted_person_days"),
            "deliveryPersonDays": investment.get("delivery_person_days"),
            "atRiskPersonDays": investment.get("at_risk_person_days"),
            "sunkPersonDays": investment.get("sunk_person_days"),
        }
    return result


@RULES.datasource("costObjects")
def load_cost_objects(ctx: OntologyContext) -> list[dict[str, Any]]:
    settings = _investment(ctx).get_settings()
    rate = Decimal(settings["standard_person_day_cost"]) if settings["standard_person_day_cost"] else None
    return [
        {
            "code": item["code"],
            "title": item["subject"] or item["code"],
            "customerName": item["customer"],
            "registration": item["registration"],
            "opportunityOutcome": item["outcome"],
            "outcomeSource": item["outcome_source"],
            "outcomeReason": item["outcome_reason"],
            "outcomeDate": item["outcome_date"],
            "winProbability": item["win_probability"],
            "conversionDate": item["conversion_date"],
            "firstWorkDate": item["first_work_date"],
            "lastWorkDate": item["last_work_date"],
            "employeeCount": item["employee_count"],
            "totalPersonDays": item["total_person_days"],
            "presalesPersonDays": item["presales_person_days"],
            "costToWinPersonDays": item["presales_converted_person_days"],
            "deliveryPersonDays": item["delivery_person_days"],
            "atRiskPersonDays": item["at_risk_person_days"],
            "sunkPersonDays": item["sunk_person_days"],
            "expectedSunkPersonDays": item["expected_sunk_person_days"],
            "unregisteredPersonDays": item["unregistered_person_days"],
            "internalPersonDays": item["internal_person_days"],
            "costToWinShare": item["cost_to_win_share"],
            "presalesAgeDays": item["presales_age_days"],
            "stalled": item["stalled"],
            "estimatedCost": _quantize(Decimal(item["total_person_days"]) * rate) if rate is not None else None,
            "dataFlags": item["data_flags"],
        }
        for item in _cost_objects(ctx).values()
    ]


def _load_records(ctx: OntologyContext, data_type: str) -> list[dict[str, Any]]:
    return [
        {
            "recordId": r["record_id"],
            "projectNumber": _record_project_number(r),
            "subject": r["subject"],
            "customerName": r.get("customer"),
            "category": r.get("category"),
            "signedAt": r.get("signed_at"),
            "totalAmount": _money(r.get("total_amount")),
            "receivedAmount": _money(r.get("received_amount")),
            "invoicedAmount": _money(r.get("invoiced_amount")),
            "crmOwner": r.get("owner"),
            "probability": r.get("probability"),
            "status": r.get("status"),
            "mergedFromOpportunity": bool(r.get("merged_from_opportunity")),
            "updatedAt": r.get("updated_at"),
        }
        for r in ctx.crm_records()
        if r["data_type"] == data_type
    ]


@RULES.datasource("contracts")
def load_contracts(ctx: OntologyContext) -> list[dict[str, Any]]:
    years = {r["record_id"]: _signed_year(r) for r in ctx.crm_records() if r["data_type"] == "contract_order"}
    return [{**item, "signedYear": years[item["recordId"]], "commissionContract": is_commission_contract(item)}
            for item in _load_records(ctx, "contract_order")]


@RULES.datasource("opportunities")
def load_opportunities(ctx: OntologyContext) -> list[dict[str, Any]]:
    # Same conversion rule as the import (normalizer._mark_converted_opportunities): once a contract carries the
    # project number the opportunity is converted; its record stays for audit.
    contracted = {
        _record_project_number(r) for r in ctx.crm_records() if r["data_type"] == "contract_order"
    } - {None}
    stages = {r["record_id"]: r.get("sales_stage") for r in ctx.crm_records() if r["data_type"] == "sales_opportunity"}
    return [
        {**item, "convertedToContract": item["projectNumber"] in contracted, "salesStage": stages[item["recordId"]]}
        for item in _load_records(ctx, "sales_opportunity")
    ]


@RULES.datasource("customers")
def load_customers(ctx: OntologyContext) -> list[dict[str, Any]]:
    current_year = ctx.projects.today().year
    customers: dict[str, dict[str, Any]] = {}
    for record in ctx.crm_records():
        name = (record.get("customer") or "").strip()
        if not name:
            continue
        item = customers.setdefault(
            name,
            {
                "customerName": name,
                "contractCount": 0,
                "opportunityCount": 0,
                "projectNumbers": set(),
                "totalContractValue": Decimal("0"),
                "totalReceivedAmount": Decimal("0"),
                "totalInvoicedAmount": Decimal("0"),
                "currentYearContractValue": Decimal("0"),
                "currentYearReceivedAmount": Decimal("0"),
                "currentYearInvoicedAmount": Decimal("0"),
                "latestSignedAt": None,
                "crmOwners": set(),
            },
        )
        if record["data_type"] == "contract_order":
            item["contractCount"] += 1
            this_year = _signed_year(record) == current_year
            for field, total, current in (
                ("total_amount", "totalContractValue", "currentYearContractValue"),
                ("received_amount", "totalReceivedAmount", "currentYearReceivedAmount"),
                ("invoiced_amount", "totalInvoicedAmount", "currentYearInvoicedAmount"),
            ):
                amount = _money(record.get(field))
                if amount:
                    item[total] += Decimal(amount)
                    if this_year:
                        item[current] += Decimal(amount)
        else:
            item["opportunityCount"] += 1
        project_number = _record_project_number(record)
        if project_number:
            item["projectNumbers"].add(project_number)
        if record.get("owner"):
            item["crmOwners"].add(record["owner"])
        # An opportunity's signed_at is its expected signing date, not a signing.
        signed = record.get("signed_at") if record["data_type"] == "contract_order" else None
        if signed and not re.match(r"\d{4}-\d{2}-\d{2}", str(signed)):
            signed = None  # not a date (see crm_import relative dates); never let text outrank real dates
        if signed and (item["latestSignedAt"] is None or signed > item["latestSignedAt"]):
            item["latestSignedAt"] = signed
    return [
        {
            **item,
            "projectCount": len(item.pop("projectNumbers")),
            "totalContractValue": _quantize(item["totalContractValue"]),
            "totalReceivedAmount": _quantize(item["totalReceivedAmount"]),
            "totalInvoicedAmount": _quantize(item["totalInvoicedAmount"]),
            "currentYearContractValue": _quantize(item["currentYearContractValue"]),
            "currentYearReceivedAmount": _quantize(item["currentYearReceivedAmount"]),
            "currentYearInvoicedAmount": _quantize(item["currentYearInvoicedAmount"]),
            "crmOwners": sorted(item.pop("crmOwners")),
        }
        for item in sorted(customers.values(), key=lambda c: c["customerName"])
    ]


def _time_entry_rows(ctx: OntologyContext) -> list[dict[str, Any]]:
    return ctx.table("time_entries", "work_date DESC, external_id")


@RULES.datasource("employees")
def load_employees(ctx: OntologyContext) -> list[dict[str, Any]]:
    # Periodic properties use the selected month, by default the latest month with time entries.
    month = ctx.period or _department(ctx).latest_work_month()
    employees: dict[str, dict[str, Any]] = {}
    for row in _time_entry_rows(ctx):
        item = employees.setdefault(
            row["employee_id"],
            {
                "employeeId": row["employee_id"],
                "employeeName": row["employee_name"],
                "entryCount": 0,
                "reportedHours": Decimal("0"),
                "approvedHours": Decimal("0"),
                "projects": set(),
                "projectHours": {},
                "firstWorkDate": row["work_date"],
                "lastWorkDate": row["work_date"],
                "monthEntryCount": 0,
                "monthApprovedHours": Decimal("0"),
                "monthProjectHours": {},
            },
        )
        item["entryCount"] += 1
        in_month = row["work_date"].startswith(month)
        if in_month:
            item["monthEntryCount"] += 1
            if row["approval_status"] == "approved":
                item["monthApprovedHours"] += Decimal(row["approved_hours"])
        if _counts_as_effort(row):
            hours = Decimal(row["hours"]) + Decimal(row.get("overtime_hours") or "0")
            item["reportedHours"] += hours
            item["projectHours"][row["project_number"]] = item["projectHours"].get(row["project_number"], Decimal("0")) + hours
            if in_month:
                item["monthProjectHours"][row["project_number"]] = item["monthProjectHours"].get(row["project_number"], Decimal("0")) + hours
        if row["approval_status"] == "approved":
            item["approvedHours"] += Decimal(row["approved_hours"])
        item["projects"].add(row["project_number"])
        item["firstWorkDate"] = min(item["firstWorkDate"], row["work_date"])
        item["lastWorkDate"] = max(item["lastWorkDate"], row["work_date"])
    health = {
        str(row["employee_id"] or row["employee_name"]): row
        for row in ctx.dataset(f"department:resource_health:{month}", lambda: _department(ctx).resource_health(month))["data"]
    }

    def health_fields(employee_id: str) -> dict[str, Any]:
        row = health.get(str(employee_id))
        if row is None:
            return {"healthStatus": None, "healthReasons": None, "monthUtilizationPercent": None,
                    "overtimeSharePercent": None, "consecutiveOverloadMonths": None, "concurrentProjectCount": None}
        return {
            "healthStatus": row["status"],
            "healthReasons": {"month": row["month"], "statuses": row["statuses"], "reasons": row["reasons"]},
            "monthUtilizationPercent": row["utilization_percent"],
            "overtimeSharePercent": row["overtime_share_percent"],
            "consecutiveOverloadMonths": row["consecutive_overload_months"],
            "concurrentProjectCount": row["concurrent_project_count"],
        }

    cost_objects = _cost_objects(ctx)

    def effort_shares(project_hours: dict[str, Decimal], total: Decimal) -> list[dict[str, Any]]:
        rows = sorted(project_hours.items(), key=lambda pair: (-pair[1], pair[0]))
        return [{
            "projectNumber": code,
            "projectName": (cost_objects.get(code) or {}).get("subject"),
            "internal": (cost_objects.get(code) or {}).get("registration") == "internal",
            "hours": _quantize(hours),
            "sharePercent": format((hours / total * 100).quantize(Decimal("0.1")), "f") if total else None,
        } for code, hours in rows]

    def month_fields(item: dict[str, Any]) -> dict[str, Any]:
        hours = item.pop("monthProjectHours")
        total = sum(hours.values(), Decimal("0"))
        return {
            "statMonth": month,
            "monthReportedHours": _quantize(total),
            "monthApprovedHours": _quantize(item.pop("monthApprovedHours")),
            "monthProjectCount": len(hours),
            "monthProjectEffortShares": effort_shares(hours, total),
        }

    return [
        {
            **item,
            "reportedHours": _quantize(item["reportedHours"]),
            "approvedHours": _quantize(item["approvedHours"]),
            "projectEffortShares": effort_shares(item.pop("projectHours"), item["reportedHours"]),
            "projectCount": len(item.pop("projects")),
            **month_fields(item),
            **health_fields(item["employeeId"]),
        }
        for item in sorted(employees.values(), key=lambda e: e["employeeName"])
    ]


@RULES.datasource("timeEntries")
def load_time_entries(ctx: OntologyContext) -> list[dict[str, Any]]:
    investments = _cost_objects(ctx)

    def phase(row: dict[str, Any]) -> str:
        item = investments.get(row["project_number"])
        if item is None:
            return "unregistered"
        return _phase(item["registration"], item["outcome"], item["conversion_date"], row["work_date"])

    return [
        {
            "externalId": row["external_id"],
            "projectNumber": row["project_number"],
            "employeeId": row["employee_id"],
            "employeeName": row["employee_name"],
            "workDate": row["work_date"],
            "hours": row["hours"],
            "overtimeHours": row.get("overtime_hours") or "0.00",
            "approvedHours": row["approved_hours"],
            "approvalStatus": row["approval_status"],
            "sourceStatus": row.get("source_status"),
            "missingSince": row.get("missing_since"),
            "countsAsEffort": _counts_as_effort(row),
            "costPhase": phase(row),
            "workContent": row["work_content"],
            "sourceUpdatedAt": row["source_updated_at"],
        }
        for row in _time_entry_rows(ctx)
    ]


def _milestone_rows(ctx: OntologyContext) -> list[dict[str, Any]]:
    return ctx.table("milestones", "project_number, sequence_no, planned_date")


@RULES.datasource("milestones")
def load_milestones(ctx: OntologyContext) -> list[dict[str, Any]]:
    return [
        {
            "milestoneId": row["milestone_id"],
            "projectNumber": row["project_number"],
            "sequenceNo": row.get("sequence_no"),
            "name": row["name"],
            "plannedStart": row.get("planned_start") or row["planned_date"],
            "plannedEnd": row.get("planned_end") or row["planned_date"],
            "completedDate": row.get("completed_date"),
            "status": row["status"],
            "owner": row.get("owner"),
            "deliverable": row.get("deliverable"),
            "isPaymentNode": bool(row.get("is_payment_node")),
            "paymentNodeId": row.get("payment_node_id"),
            "confirmedBy": row.get("confirmed_by"),
            "confirmedAt": row.get("confirmed_at"),
            "notes": row.get("notes"),
            "updatedAt": row["updated_at"],
        }
        for row in _milestone_rows(ctx)
    ]


@RULES.datasource("paymentNodes")
def load_payment_nodes(ctx: OntologyContext) -> list[dict[str, Any]]:
    receipts: dict[str, list[dict[str, Any]]] = {}
    for receipt in ctx.table("payment_receipts", "received_on"):
        if receipt["source"] != "correction":  # D104: a correction is not a payment that arrived
            receipts.setdefault(receipt["payment_node_id"], []).append(receipt)
    milestone_by_payment = {
        row["payment_node_id"]: row["milestone_id"]
        for row in _milestone_rows(ctx)
        if row.get("payment_node_id")
    }
    return [
        {
            "paymentNodeId": row["payment_node_id"],
            "projectNumber": row["project_number"],
            "name": row["name"],
            "plannedDate": row["planned_date"],
            "plannedAmount": row["planned_amount"],
            "actualDate": row.get("actual_date"),
            # D30: the year the receipt counts towards (received nodes, fully or in part — D71).
            "receivedYear": int(row["actual_date"][:4]) if row["status"] in ("paid", "partially_paid") and row.get("actual_date") else None,
            "actualAmount": row.get("actual_amount") or "0.00",
            "status": row["status"],
            # D71: what is still to arrive on a partly received node, and when it is expected.
            "shortfallAmount": format(maintenance_rules.outstanding_amount(row["planned_amount"], row.get("actual_amount"), row["status"]), ".2f")
            if row["status"] == "partially_paid" else None,
            "remainingDueDate": row.get("remaining_due_date") if row["status"] == "partially_paid" else None,
            "linkedMilestoneId": milestone_by_payment.get(row["payment_node_id"]),
            # D103: how many receipts make up the received amount, and when the first arrived.
            "receiptCount": len(receipts.get(row["payment_node_id"], [])),
            "firstReceivedDate": min((r["received_on"] for r in receipts.get(row["payment_node_id"], [])), default=None),
            "notes": row.get("notes"),
            "updatedAt": row["updated_at"],
        }
        for row in ctx.table("payment_nodes", "project_number, planned_date")
    ]


@RULES.datasource("paymentTerms")
def load_payment_terms(ctx: OntologyContext) -> list[dict[str, Any]]:
    """Payment terms as maintained; the node they produced and its schedule come from paymentTermFacts."""
    return [
        {
            "paymentTermId": row["payment_term_id"],
            "projectNumber": row["project_number"],
            "name": row["name"],
            "paymentRatio": row.get("payment_ratio"),
            "plannedAmount": row["planned_amount"],
            "linkedMilestoneId": row.get("linked_milestone_id"),
            "notes": row.get("notes"),
            "updatedAt": row["updated_at"],
            "__node_id": row.get("payment_node_id"),
        }
        for row in ctx.table("payment_terms", "project_number, created_at")
    ]


@RULES.derivation("paymentTermFacts")
def derive_payment_term_facts(ctx: OntologyContext, objects: list[dict[str, Any]], object_type: str) -> dict[Any, dict[str, Any]]:
    """The payment node a linked term produced, its planned date and status (unscheduled until linked)."""
    nodes = {row["payment_node_id"]: row for row in ctx.table("payment_nodes", "project_number, planned_date")}
    milestones = {row["milestone_id"]: row for row in _milestone_rows(ctx)}
    result = {}
    for item in objects:
        node = nodes.get(item["__node_id"] or "", {})
        milestone = milestones.get(item["linkedMilestoneId"] or "", {})
        result[item["paymentTermId"]] = {
            "paymentNodeId": item["__node_id"],
            "plannedDate": node.get("planned_date") or milestone.get("planned_end"),
            "nodeStatus": node.get("status") or "unscheduled",
        }
    return result


OPERATING_POLICY_FIELDS = {
    "standardHoursPerDay": "standard_hours_per_day",
    "standardWorkDaysPerYear": "standard_work_days_per_year",
    "attentionUtilizationPercent": "attention_utilization_percent",
    "minimumUtilizationPercent": "minimum_utilization_percent",
    "excellentUtilizationPercent": "excellent_utilization_percent",
    "overloadUtilizationPercent": "overload_utilization_percent",
    "budgetAttentionPercent": "budget_attention_percent",
    "budgetHighRiskPercent": "budget_high_risk_percent",
    "opportunityBudgetAttentionPercent": "opportunity_budget_attention_percent",
    "opportunityBudgetHighRiskPercent": "opportunity_budget_high_risk_percent",
    "smallOrderPersonDays": "small_order_person_days",
    "defaultBaselineMarginPercent": "default_target_margin_percent",
    "overtimeShareAttentionPercent": "overtime_share_attention_percent",
    "overloadConsecutiveMonths": "overload_consecutive_months",
    "maxConcurrentProjects": "max_concurrent_projects",
    "planLagTolerancePoints": "plan_lag_tolerance_points",
    "defaultTaxRatePercent": "default_tax_rate_percent",
    "forecastMinHistoryMonths": "forecast_min_history_months",
    "forecastMinPersonMonths": "forecast_min_person_months",
    "forecastMaeImprovementPercent": "forecast_mae_improvement_percent",
    "forecastMinAuc": "forecast_min_auc",
    "forecastMaxCalibrationError": "forecast_max_calibration_error",
    "aiProposalPendingDays": "ai_proposal_pending_days",
    "aiFindingValidDays": "ai_finding_valid_days",
    "notes": "notes",
}


# Stored as text like every other parameter; the ontology declares them as integers.
INTEGER_POLICY_FIELDS = frozenset({"overloadConsecutiveMonths", "maxConcurrentProjects",
                                   "forecastMinHistoryMonths", "forecastMinPersonMonths",
                                   "aiProposalPendingDays", "aiFindingValidDays"})


@RULES.datasource("operatingPolicy")
def load_operating_policy(ctx: OntologyContext) -> list[dict[str, Any]]:
    baseline = ctx.projects.get_worktime_baseline()
    investment = _investment(ctx).get_settings()
    def value(api: str, column: str) -> Any:
        raw = baseline.get(column)
        return int(Decimal(raw)) if api in INTEGER_POLICY_FIELDS and raw not in (None, "") else raw

    return [{
        "configId": baseline["config_id"],
        **{api: value(api, column) for api, column in OPERATING_POLICY_FIELDS.items()},
        "stallDays": investment["stall_days"],
        "lostStatuses": investment["lost_statuses"],
        "internalCodes": investment["internal_codes"],
        "noWorkloadCategories": investment["no_workload_categories"],
        "updatedAt": baseline["updated_at"],
    }]


ANNUAL_PLAN_FIELDS = {
    "department": "department",
    "newContractTarget": "new_contract_target",
    "revenueTarget": "revenue_target",
    "operatingCostTarget": "operating_cost_target",
    "capacityPersonDaysTarget": "capacity_person_days_target",
    "headcountTarget": "headcount_target",
    "utilizationTargetPercent": "utilization_target_percent",
    "notes": "notes",
}


@RULES.datasource("annualOperatingPlans")
def load_annual_operating_plans(ctx: OntologyContext) -> list[dict[str, Any]]:
    return [
        {
            "planId": row["plan_id"],
            "year": row["year"],
            **{api: row.get(column) for api, column in ANNUAL_PLAN_FIELDS.items()},
            **plan_targets(row.get("revenue_target"), row.get("operating_cost_target")),
            "updatedAt": row["updated_at"],
        }
        for row in ctx.table("annual_operating_plans", "year DESC, department")
    ]


COST_FIELDS_API = {"laborCost": "labor_cost", "bonusCost": "bonus_cost", "travelCost": "travel_cost",
                   "outsourcingCost": "outsourcing_cost", "trainingCost": "training_cost", "otherCost": "other_cost"}


@RULES.datasource("operatingCosts")
def load_operating_costs(ctx: OntologyContext) -> list[dict[str, Any]]:
    return [
        {
            "costId": row["cost_id"], "month": row["month"], "year": int(row["month"][:4]), "department": row["department"],
            **{api: row[column] for api, column in COST_FIELDS_API.items()},
            "totalCost": _money_sum(row[column] for column in COST_FIELDS_API.values()),
            "notes": row["notes"], "updatedBy": row["updated_by"], "updatedAt": row["updated_at"],
        }
        for row in ctx.table("operating_costs", "month DESC, department")
    ]


def _finance_lines(ctx: OntologyContext) -> list[dict[str, Any]]:
    return latest_lines(ctx.table("finance_receivables", "report_date, sheet, seq"))


def _finance_week(ctx: OntologyContext) -> dict[str, Any]:
    """D82–D85: the latest report against the previous one, and invoices that left the report still owing."""
    return week_context(ctx.table("finance_receivables", "report_date, sheet, seq"),
                        ctx.table("finance_dropped_reviews", "dropped_key"))


def _finance_owner_map(ctx: OntologyContext) -> dict[str, str | None]:
    return {row["owner_name"]: row["crm_owner"] for row in ctx.table("finance_owner_map", "owner_name")}


def _invoice_matches(ctx: OntologyContext, week: dict[str, Any]) -> dict[tuple[str, str], dict[str, Any]]:
    """D105: (project, line of the latest report) → its invoice key, the node it belongs to and on what basis."""
    receipts = {}
    for row in ctx.table("payment_receipts", "received_on, confirmed_at"):
        receipts.setdefault(row["payment_node_id"], []).append(row)
    assignments = _rows_by_project(ctx, "finance_invoice_assignments", "assigned_at")
    nodes = _rows_by_project(ctx, "payment_nodes", "planned_date, payment_node_id")
    result = {}
    for project_number in {code for invoice in week["invoices"] for code in invoice["project_numbers"]}:
        invoices = project_invoices(week, project_number)
        mine = [{**node, "receipts": receipts.get(node["payment_node_id"], [])} for node in nodes.get(project_number, [])]
        found = match_invoices(invoices, mine, assignments.get(project_number, []))
        for invoice in invoices:
            result[(project_number, invoice["line_id"])] = {"invoice_key": invoice["invoice_key"], **found[invoice["invoice_key"]]}
    return result


@RULES.datasource("financeReceivables")
def load_finance_receivables(ctx: OntologyContext) -> list[dict[str, Any]]:
    """D75, D79: one object per invoice line and project code of finance's latest report; a 「A/B」 line appears on
    both projects and is counted once (on its first code) in department totals."""
    owners = _finance_owner_map(ctx)
    week = _finance_week(ctx)
    changes = {e["line_id"]: e for e in week["entries"] if e["line_id"]}
    matches = _invoice_matches(ctx, week)
    result = []
    for line in _finance_lines(ctx):
        codes = line["project_numbers"] or [line.get("project_code") or "—"]
        change = changes.get(line["line_id"])
        for index, code in enumerate(codes):
            match = matches.get((code, line["line_id"]), {})
            result.append({
                "receivableId": f"{line['line_id']}:{code}", "lineId": line["line_id"], "projectNumber": code,
                "projectCode": line.get("project_code"), "customer": line.get("customer"), "sheet": line["sheet"],
                "reportDate": line["report_date"], "invoiceDate": line.get("invoice_date"),
                "invoicedAmount": line.get("invoiced_amount"), "receivedAmount": line.get("received_amount"),
                "outstandingAmount": line.get("outstanding_amount"), "overdueAmount": line.get("overdue_amount"),
                "agingBucket": line.get("aging_bucket"), "weekReceivedAmount": line.get("week_received_amount"),
                "monthReceivedAmount": line.get("month_received_amount"), "ownerName": line.get("owner_name"),
                "crmOwner": owners.get(line.get("owner_name") or ""), "notes": line.get("notes"),
                "sharedInvoice": len(codes) > 1, "countedInTotals": index == 0,
                # D83: against the previous report (null when there is none).
                "weekChange": change["change"] if change else None,
                "previousOutstandingAmount": change["previous_outstanding_amount"] if change else None,
                "previousAgingBucket": change["previous_aging_bucket"] if change else None,
                # D105: the payment node this invoice belongs to, and how that was decided.
                "invoiceKey": match.get("invoice_key"), "paymentNodeId": match.get("node_id"), "nodeMatchBasis": match.get("basis"),
            })
    return result


DROPPED_OUTCOMES = {"paid": "已回款", "reversed": "作废或红冲", "moved": "转到其他表", "other": "其他"}


@RULES.datasource("financeDroppedInvoices")
def load_finance_dropped_invoices(ctx: OntologyContext) -> list[dict[str, Any]]:
    """D84, D85: invoices that left finance's report while still owing, one object per project code; each stays a
    to-do until someone confirms with finance what happened, or the invoice is listed again."""
    result = []
    for item in _finance_week(ctx)["dropped"]:
        codes = item["project_numbers"] or [item.get("project_code") or "—"]
        for code in codes:
            result.append({
                "droppedInvoiceId": f"{item['dropped_id']}:{code}", "droppedKey": item["dropped_id"], "projectNumber": code,
                "projectCode": item.get("project_code"), "customer": item.get("customer"), "sheet": item["sheet"],
                "invoiceDate": item.get("invoice_date"), "invoicedAmount": item.get("invoiced_amount"),
                "outstandingAmount": item.get("outstanding_amount"), "agingBucket": item.get("aging_bucket"),
                "ownerName": item.get("owner_name"), "notes": item.get("notes"),
                "lastReportDate": item["last_report_date"], "missingFromReportDate": item["missing_from_report_date"],
                "status": item["status"], "outcome": item.get("outcome"), "reviewNote": item.get("note"),
                "reviewedBy": item.get("reviewed_by"), "reviewedAt": item.get("reviewed_at"),
            })
    return sorted(result, key=lambda r: (r["status"] != "open", r["missingFromReportDate"], r["projectNumber"]))


@RULES.criterion("droppedReviewValid")
def dropped_review_valid(ctx, values, target) -> str | None:
    """D85: an invoice listed again needs no check; 「其他」 needs a note saying what finance said."""
    if target is None:
        return "未找到这张发票"
    if target.get("status") == "reappeared":
        return "这张发票已在之后的周报中重新列出，不需要核对"
    if values.get("outcome") == "other" and not str(values.get("note") or "").strip():
        return "选择「其他」时请写明财务的说明"
    return None


@RULES.handler("reviewFinanceDroppedInvoice")
def review_finance_dropped_invoice(ctx, values, target, actor):
    """D85: record what finance said about an invoice that left the report (or clear it to make it a to-do again)."""
    outcome = values.get("outcome") or None
    note = str(values.get("note") or "").strip() or None
    with ctx.database.connect() as connection:
        if outcome is None:
            connection.execute("DELETE FROM finance_dropped_reviews WHERE dropped_key = ?", (target["droppedKey"],))
        else:
            connection.execute(
                """INSERT INTO finance_dropped_reviews(dropped_key, outcome, note, reviewed_by, reviewed_at) VALUES (?, ?, ?, ?, ?)
                   ON CONFLICT(dropped_key) DO UPDATE SET outcome = excluded.outcome, note = excluded.note,
                   reviewed_by = excluded.reviewed_by, reviewed_at = excluded.reviewed_at""",
                (target["droppedKey"], outcome, note, actor, datetime.now(timezone.utc).isoformat(timespec="seconds")))
        connection.commit()
    return {"edits": [_edit("FinanceDroppedInvoice", target["droppedInvoiceId"], "update")]}


@RULES.datasource("financeOwners")
def load_finance_owners(ctx: OntologyContext) -> list[dict[str, Any]]:
    """D80: finance's 责任人 names, the CRM owner each maps to, and a suggestion — the CRM owner most often on the
    projects of that name's invoices (finance writes 程龙玉, CRM Cheng Longyu)."""
    owners = _finance_owner_map(ctx)
    crm_owner = {p["project_number"]: p.get("sales_owner") for p in ctx.project_facts()}
    names: dict[str, dict[str, Any]] = {}
    for line in _finance_lines(ctx):
        name = line.get("owner_name")
        if not name:
            continue
        item = names.setdefault(name, {"lines": 0, "outstanding": Decimal("0"), "seen": {}})
        item["lines"] += 1
        item["outstanding"] += Decimal(line.get("outstanding_amount") or "0")
        for code in line["project_numbers"]:
            if crm_owner.get(code):
                item["seen"][crm_owner[code]] = item["seen"].get(crm_owner[code], 0) + 1
    for name in owners:
        names.setdefault(name, {"lines": 0, "outstanding": Decimal("0"), "seen": {}})
    return [{
        "ownerName": name, "crmOwner": owners.get(name),
        "suggestedCrmOwner": max(item["seen"], key=item["seen"].get) if item["seen"] else None,
        "confirmed": bool(owners.get(name)), "lineCount": item["lines"],
        "outstandingAmount": format(item["outstanding"], ".2f"),
    } for name, item in sorted(names.items())]


@RULES.handler("setFinanceOwnerMapping")
def set_finance_owner_mapping(ctx, values, target, actor):
    """D80: confirm (or clear) the CRM owner for one of finance's 责任人 names."""
    crm_owner = (values.get("crmOwner") or "").strip() or None
    with ctx.database.connect() as connection:
        if crm_owner is None:
            connection.execute("DELETE FROM finance_owner_map WHERE owner_name = ?", (target["ownerName"],))
        else:
            connection.execute(
                """INSERT INTO finance_owner_map(owner_name, crm_owner, updated_by, updated_at) VALUES (?, ?, ?, ?)
                   ON CONFLICT(owner_name) DO UPDATE SET crm_owner = excluded.crm_owner, updated_by = excluded.updated_by,
                   updated_at = excluded.updated_at""",
                (target["ownerName"], crm_owner, actor, datetime.now(timezone.utc).isoformat(timespec="seconds")))
        connection.commit()
    return {"edits": [_edit("FinanceOwner", target["ownerName"], "update")]}


@RULES.datasource("crmReceiptChanges")
def load_crm_receipt_changes(ctx: OntologyContext) -> list[dict[str, Any]]:
    """D68: the CRM 回款金额 ledger (app/crm_receipts.py)."""
    return [
        {
            "changeId": row["change_id"], "recordId": row["record_id"], "projectNumber": row.get("project_number"),
            "subject": row.get("subject") or row["record_id"], "signedAt": row.get("signed_at"), "observedOn": row["observed_on"],
            "kind": row["kind"], "previousAmount": row.get("previous_amount"), "receivedAmount": row["received_amount"],
            "changeAmount": row["change_amount"], "revenueDate": row.get("revenue_date"),
            "revenueYear": int(row["revenue_date"][:4]) if row.get("revenue_date") else None,
        }
        for row in ctx.table("crm_receipt_changes", "observed_on DESC, created_at DESC")
    ]


@RULES.datasource("interventions")
def load_interventions(ctx: OntologyContext) -> list[dict[str, Any]]:
    today = ctx.projects.today().isoformat()
    return [
        {
            "interventionId": row["intervention_id"],
            "projectNumber": row["project_number"],
            "title": row["title"],
            "interventionType": row["intervention_type"],
            "status": row["status"],
            "owner": row.get("owner"),
            "dueDate": row.get("due_date"),
            # D32: open past its due date; stored interventions without a due date are never overdue.
            "overdue": row["status"] != "closed" and bool(row.get("due_date")) and row["due_date"] < today,
            "notes": row.get("notes"),
            "updatedAt": row["updated_at"],
            # 8.6.0 (D51): opened by approving an AI suggestion; the suggestion keeps checking its facts (D54).
            "sourceProposalId": row.get("source_proposal_id"),
            "conclusion": row.get("conclusion"),  # 8.8.0 (D63)
        }
        for row in ctx.table("interventions", "project_number, updated_at DESC")
    ]


# ------------------------------------------------------------ link resolvers
@RULES.resolver("projectTeam")
def project_team(ctx: OntologyContext, project: dict[str, Any]) -> list[dict[str, Any]]:
    ids = {
        row["employee_id"] for row in _time_entry_rows(ctx)
        if row["project_number"] == project["projectNumber"]
    }
    return [e for e in ctx.objects("Employee") if e["employeeId"] in ids]


@RULES.resolver("employeeProjects")
def employee_projects(ctx: OntologyContext, employee: dict[str, Any]) -> list[dict[str, Any]]:
    numbers = {
        row["project_number"] for row in _employee_period_rows(ctx, employee)
    }
    return [p for p in ctx.objects("Project") if p["projectNumber"] in numbers]


@RULES.resolver("costObjectTeam")
def cost_object_team(ctx: OntologyContext, cost_object: dict[str, Any]) -> list[dict[str, Any]]:
    ids = {row["employee_id"] for row in _time_entry_rows(ctx) if row["project_number"] == cost_object["code"]}
    return [e for e in ctx.objects("Employee") if e["employeeId"] in ids]


def _won(opportunity: dict[str, Any]) -> bool:
    return is_won({"status": opportunity.get("status"), "probability": opportunity.get("probability")})


@RULES.resolver("opportunityConvertedContracts")
def opportunity_converted_contracts(ctx: OntologyContext, opportunity: dict[str, Any]) -> list[dict[str, Any]]:
    """D109: a won opportunity (成功, 赢率 100%) became the CRM contracts with its project number."""
    if not _won(opportunity) or not opportunity.get("projectNumber"):
        return []
    return [c for c in ctx.objects("Contract") if c.get("projectNumber") == opportunity["projectNumber"]]


@RULES.resolver("contractSourceOpportunities")
def contract_source_opportunities(ctx: OntologyContext, contract: dict[str, Any]) -> list[dict[str, Any]]:
    """D109: the won opportunities with the contract's project number."""
    if not contract.get("projectNumber"):
        return []
    return [o for o in ctx.objects("Opportunity") if o.get("projectNumber") == contract["projectNumber"] and _won(o)]


def _employee_period_rows(ctx: OntologyContext, employee: dict[str, Any]) -> list[dict[str, Any]]:
    """An employee's time entries; with a selected month only that month's effective entries (link periodProperty)."""
    rows = [row for row in _time_entry_rows(ctx) if row["employee_id"] == employee["employeeId"]]
    if ctx.period:
        rows = [row for row in rows if row["work_date"].startswith(ctx.period) and _counts_as_effort(row)]
    return rows


@RULES.resolver("employeeCostObjects")
def employee_cost_objects(ctx: OntologyContext, employee: dict[str, Any]) -> list[dict[str, Any]]:
    codes = {row["project_number"] for row in _employee_period_rows(ctx, employee)}
    return [c for c in ctx.objects("CostObject") if c["code"] in codes]


# ------------------------------------------------------- submission criteria
def _effective(values: dict[str, Any], target: dict[str, Any] | None, key: str) -> Any:
    if key in values:
        return values[key]
    return (target or {}).get(key)


@RULES.criterion("cappedBudget")
def capped_budget(ctx, values, target) -> str | None:
    return maintenance_rules.capped_budget(_effective(values, target, "contractType"), _effective(values, target, "plannedPersonDays"))


SETUP_FILL_FIELDS = ("contractType", "projectManager", "plannedStart", "plannedEnd", "plannedPersonDays")


def setup_fill(values: dict[str, Any], target: dict[str, Any] | None) -> dict[str, Any]:
    """D74 补齐项目基础配置: of the values given, only those for fields the project has not set (项目类型 「未分类」
    counts as not set). One implementation for the criterion and the handler, so the check sees what is written."""
    target = target or {}
    filled = {}
    for key in SETUP_FILL_FIELDS:
        if values.get(key) in (None, ""):
            continue
        current = target.get(key)
        if current in (None, "") or (key == "contractType" and current == "unknown"):
            filled[key] = values[key]
    return filled


@RULES.criterion("setupFill")
def setup_fill_rules(ctx, values, target) -> str | None:
    """The project's settings after the fill keep the configureProject rules: budget for 系统实施 / TSnT365, budget
    above 0, plan end not before start."""
    after = {**(target or {}), **setup_fill(values, target)}
    return (maintenance_rules.capped_budget(after.get("contractType"), after.get("plannedPersonDays"))
            or maintenance_rules.positive_budget(after.get("plannedPersonDays"))
            or maintenance_rules.date_order(after.get("plannedStart"), after.get("plannedEnd"), "计划结束日期"))


@RULES.criterion("dateOrder")
def date_order(ctx, values, target, *, start: str, end: str, label: str, ignore_target: bool = False) -> str | None:
    """``ignore_target`` for actions that create a new object: the target is its parent, whose dates do not apply."""
    source = None if ignore_target else target
    return maintenance_rules.date_order(_effective(values, source, start), _effective(values, source, end), label)


@RULES.criterion("nonNegative")
def non_negative(ctx, values, target, *, parameters: list[str]) -> str | None:
    return next((reason for key in parameters if (reason := maintenance_rules.non_negative(values.get(key)))), None)


@RULES.criterion("statusIsNot")
def status_is_not(ctx, values, target, *, status: str, reason: str) -> str | None:
    return reason if target and target.get("status") == status else None


@RULES.criterion("notLocked")
def not_locked(ctx, values, target, *, lock: str) -> str | None:
    """Status locks (completed milestone, received payment, closed intervention): one table for actions and base program."""
    return maintenance_rules.locked(lock, (target or {}).get("status"))


@RULES.criterion("closingConclusion")
def closing_conclusion(ctx, values, target) -> str | None:
    """D63: closing needs a conclusion (maintenance_rules.closing_conclusion, shared with the base program)."""
    return maintenance_rules.closing_conclusion(values.get("status"), values.get("conclusion"))


@RULES.criterion("linkedPaymentNotPaid")
def linked_payment_not_paid(ctx, values, target) -> str | None:
    payment = ctx.get("PaymentNode", (target or {}).get("paymentNodeId") or "")
    return maintenance_rules.linked_payment_unpaid(payment["status"] if payment else None)


@RULES.criterion("positiveBudget")
def positive_budget(ctx, values, target) -> str | None:
    # Effective value, like the base program's guard on the merged settings: preview and execution agree (L32).
    return maintenance_rules.positive_budget(_effective(values, target, "plannedPersonDays"))


@RULES.criterion("hoursPerPersonDayRange")
def hours_per_person_day_range(ctx, values, target) -> str | None:
    return maintenance_rules.hours_per_person_day(_effective(values, target, "hoursPerPersonDay"))


@RULES.criterion("notAfterToday")
def not_after_today(ctx, values, target, *, parameter: str, label: str) -> str | None:
    return maintenance_rules.not_after_today(values.get(parameter), ctx.projects.today().isoformat(), label)


@RULES.criterion("notBeforeToday")
def not_before_today(ctx, values, target, *, parameter: str, label: str) -> str | None:
    return maintenance_rules.not_before_today(values.get(parameter), ctx.projects.today().isoformat(), label)


@RULES.criterion("paymentReceipt")
def payment_receipt(ctx, values, target) -> str | None:
    """D71: a receipt is more than 0 and at most what is outstanding; a partial one needs the shortfall's date."""
    target = target or {}
    return maintenance_rules.payment_receipt(target.get("plannedAmount"), target.get("actualAmount"), target.get("status"),
                                             values.get("actualAmount"), values.get("remainingDueDate"),
                                             ctx.projects.today().isoformat())


@RULES.criterion("shortfallDueDate")
def shortfall_due_date(ctx, values, target) -> str | None:
    return maintenance_rules.shortfall_due_date((target or {}).get("status"), values.get("remainingDueDate"),
                                                ctx.projects.today().isoformat())


@RULES.criterion("paymentRatioRange")
def payment_ratio_range(ctx, values, target) -> str | None:
    return maintenance_rules.payment_ratio(values.get("paymentRatio"))


@RULES.criterion("termAvailable")
def term_available(ctx, values, target) -> str | None:
    """Linking a payment term: it may not already belong to another milestone (create: target is the project)."""
    term_id = values.get("paymentTermId")
    term = ctx.get("PaymentTerm", term_id) if term_id else None
    milestone_id = (target or {}).get("milestoneId")
    return maintenance_rules.term_available(term.get("linkedMilestoneId"), milestone_id) if term else None


@RULES.criterion("notLinkedToMilestone")
def not_linked_to_milestone(ctx, values, target) -> str | None:
    return maintenance_rules.node_not_milestone_managed((target or {}).get("linkedMilestoneId"))


@RULES.criterion("termNotPaid")
def term_not_paid(ctx, values, target) -> str | None:
    return maintenance_rules.term_locked((target or {}).get("nodeStatus"))


@RULES.criterion("termNotLinked")
def term_not_linked(ctx, values, target) -> str | None:
    return maintenance_rules.term_unlinked((target or {}).get("linkedMilestoneId"))


def _text_list(value: Any) -> list[str] | None:
    """Accept a JSON list or text separated by 、 , ； or new lines (what the action form sends)."""
    if isinstance(value, list):
        items = [str(item).strip() for item in value]
    elif isinstance(value, str):
        items = [item.strip() for item in re.split(r"[、,，;；\n]", value)]
    else:
        return None
    return [item for item in items if item]


def _policy_number(values: dict[str, Any], target: dict[str, Any] | None, key: str) -> Decimal | None:
    value = _effective(values, target, key)
    try:
        return Decimal(str(value)) if value not in (None, "") else None
    except InvalidOperation:
        return None


POLICY_THRESHOLD_GROUPS = {
    "utilization": (
        ("attentionUtilizationPercent", "利用率关注线"),
        ("minimumUtilizationPercent", "最低线"),
        ("excellentUtilizationPercent", "优秀线"),
        ("overloadUtilizationPercent", "过载线"),
    ),
    "budget": (
        ("budgetAttentionPercent", "预算关注线"),
        ("budgetHighRiskPercent", "预算高风险线"),
    ),
    "opportunityBudget": (
        ("opportunityBudgetAttentionPercent", "商机预算关注线"),
        ("opportunityBudgetHighRiskPercent", "商机预算高风险线"),
    ),
}


@RULES.criterion("policyThresholdOrder")
def policy_threshold_order(ctx, values, target, *, group: str, upper: str, inclusive: bool = True) -> str | None:
    """Thresholds of one group must increase strictly and stay above 0 and within the upper bound."""
    fields = POLICY_THRESHOLD_GROUPS[group]
    numbers = [(label, _policy_number(values, target, key)) for key, label in fields]
    missing = [label for label, number in numbers if number is None]
    if missing:
        return f"{'、'.join(missing)}必须是数字"
    limit = Decimal(upper)
    chain = " < ".join(f"{label} {number.normalize():f}%" for label, number in numbers)
    above_limit = numbers[-1][1] > limit if inclusive else numbers[-1][1] >= limit
    if numbers[0][1] <= 0 or above_limit:
        bound = "不超过" if inclusive else "小于"
        return f"阈值必须大于 0 且{bound} {limit.normalize():f}%：{chain}"
    if any(left[1] >= right[1] for left, right in zip(numbers, numbers[1:])):
        return f"阈值必须逐级递增：{chain}"
    return None


@RULES.criterion("policyValuesValid")
def policy_values_valid(ctx, values, target) -> str | None:
    hours = _policy_number(values, target, "standardHoursPerDay")
    if hours is None or not Decimal("0") < hours <= Decimal("24"):
        return "标准每日小时数必须在 0 到 24 之间"
    days = _policy_number(values, target, "standardWorkDaysPerYear")
    if days is None or not Decimal("1") <= days <= Decimal("366"):
        return "年度参考工作日必须在 1 到 366 之间"
    stall_days = _effective(values, target, "stallDays")
    if stall_days is not None and not 7 <= int(stall_days) <= 730:
        return "商机停滞天数必须在 7 到 730 之间"
    for key, label in (("lostStatuses", "丢单状态"), ("internalCodes", "内部代码")):
        if key in values:
            items = _text_list(values[key])
            if not items:
                return f"{label}至少要有一项，多项用「、」分隔"
    if "noWorkloadCategories" in values and values["noWorkloadCategories"] not in (None, "", []) and not _text_list(values["noWorkloadCategories"]):
        return "不产生工作量的 CRM 分类多项用「、」分隔"
    return None


@RULES.criterion("policyRangesValid")
def policy_ranges_valid(ctx, values, target) -> str | None:
    """Same ranges as the settings page (POLICY_RANGES), so both write paths agree (lesson L10)."""
    for api, column in OPERATING_POLICY_FIELDS.items():
        if column not in POLICY_RANGES or api not in values:
            continue
        low, high, label, integer = POLICY_RANGES[column]
        number = _policy_number(values, target, api)
        if number is None or not low <= number <= high or (integer and number != number.to_integral_value()):
            kind = "整数" if integer else "数字"
            return f"{label}必须是 {low.normalize():f} 到 {high.normalize():f} 之间的{kind}"
    return None


@RULES.criterion("operatingCostValid")
def operating_cost_valid(ctx, values, target) -> str | None:
    """D24: the same checks as the base program (maintenance_rules), visible in a dry run.

    Only given values are checked (the action list evaluates criteria with the target parameter alone).
    """
    month = values.get("month")
    reason = maintenance_rules.cost_month(month, _plans(ctx).current_month()) if month not in (None, "") else None
    for api in COST_FIELDS_API:
        reason = reason or maintenance_rules.non_negative(values.get(api))
    return reason


@RULES.criterion("annualPlanValuesValid")
def annual_plan_values_valid(ctx, values, target) -> str | None:
    # Criteria also run for the action list of an object with only the target parameter: check what is given;
    # a missing required parameter is reported by parameter validation when the action is applied.
    if values.get("year") not in (None, "") and not 2000 <= int(values["year"]) <= 2100:
        return "年度必须在 2000 到 2100 之间"
    for api, column in ANNUAL_PLAN_FIELDS.items():
        if column not in AnnualPlanRepository.PLAN_FIELDS or values.get(api) in (None, ""):
            continue
        try:
            number = Decimal(str(values[api]))
        except InvalidOperation:
            return f"{api} 必须是数字"
        if not number.is_finite() or number < 0:
            return f"{api} 不能为负数"
        if column.endswith("_percent") and number > 100:
            return f"{api} 不能超过 100%"
    return None


@RULES.criterion("outcomeApplicable")
def outcome_applicable(ctx, values, target) -> str | None:
    registration = (target or {}).get("registration")
    if registration == "contracted":
        return "该项目代码已签约，不能标记丢单"
    if registration == "internal":
        return "内部代码不是商机，不能标记丢单"
    if (target or {}).get("opportunityOutcome") == "won":
        return "CRM 中该商机已成功，不能标记丢单"
    return None


@RULES.criterion("outcomeDateValid")
def outcome_date_valid(ctx, values, target) -> str | None:
    outcome_date = values.get("outcomeDate") or _investment(ctx)._today().isoformat()
    if outcome_date > _investment(ctx)._today().isoformat():
        return "结论日期不能晚于今天"
    first = (target or {}).get("firstWorkDate")
    if first and outcome_date < first:
        return f"结论日期不能早于首次投入日 {first}"
    return None


@RULES.criterion("outcomeIsManual")
def outcome_is_manual(ctx, values, target) -> str | None:
    if (target or {}).get("outcomeSource") != "人工确认":
        return "该项目代码没有人工确认的丢单 / 放弃结论"
    return None


# ------------------------------------------------------------ action handlers
PROJECT_SETTING_FIELDS = {
    "contractType": "contract_type",
    "lifecycleStatus": "lifecycle_status",
    "plannedPersonDays": "planned_person_days",
    "hoursPerPersonDay": "hours_per_person_day",
    "plannedStart": "planned_start",
    "plannedEnd": "planned_end",
    "projectManager": "project_manager",
    "projectBaselineMarginPercent": "target_gross_margin_percent",
    "notes": "notes",
}
MILESTONE_FIELDS = {
    "name": "name",
    "plannedStart": "planned_start",
    "plannedEnd": "planned_end",
    "owner": "owner",
    "deliverable": "deliverable",
    "status": "status",
    "notes": "notes",
    "sequenceNo": "sequence_no",
    "paymentTermId": "payment_term_id",
}
PAYMENT_FIELDS = {
    "name": "name",
    "plannedDate": "planned_date",
    "plannedAmount": "planned_amount",
    "notes": "notes",
}
INTERVENTION_FIELDS = {
    "title": "title",
    "interventionType": "intervention_type",
    "owner": "owner",
    "dueDate": "due_date",
    "notes": "notes",
}


def _snake(values: dict[str, Any], mapping: dict[str, str], keep_none: frozenset[str] = frozenset()) -> dict[str, Any]:
    return {
        mapping[key]: value
        for key, value in values.items()
        if key in mapping and (value is not None or key in keep_none)
    }


def _edit(object_type: str, primary_key: str, operation: str) -> dict[str, str]:
    return {"objectType": object_type, "primaryKey": primary_key, "operation": operation}


def _baseline_change(target: dict[str, Any], actor: str, reason: Any = None) -> dict[str, Any]:
    """D91, D94: who changes the baseline, in which stage, why; a contract still on the opportunity's baseline restates it."""
    return {"actor": actor, "stage": target.get("budgetStage"), "reason": reason,
            "restate": bool(target.get("contractBaselinePending"))}


def _baseline_ids(ctx, project_number: str) -> list[str]:
    with ctx.projects.database.connect() as connection:
        return [row["change_id"] for row in connection.execute(
            "SELECT change_id FROM project_baseline_changes WHERE project_number = ?", (project_number,))]


def _baseline_edits(ctx, project_number: str, before: list[str]) -> list[dict[str, str]]:
    """The BaselineChange rows a save added (edits of the action log)."""
    known = set(before)
    return [_edit("BaselineChange", change_id, "create") for change_id in _baseline_ids(ctx, project_number)
            if change_id not in known]


@RULES.criterion("baselineChangeReason")
def baseline_change_reason(ctx, values, target) -> str | None:
    """D91: changing a baseline value that was set needs a reason; not when a contract restates its baseline (D94).
    The same check guards the base program (ProjectRepository.upsert_settings)."""
    if target is None or target.get("contractBaselinePending"):
        return None
    clearable = frozenset(PROJECT_SETTING_FIELDS) - {"contractType", "lifecycleStatus"}
    payload = _snake(values, PROJECT_SETTING_FIELDS, clearable)
    default_margin = ctx.projects.get_worktime_baseline().get("default_target_margin_percent")
    if payload.get("target_gross_margin_percent") not in (None, "") and default_margin not in (None, "") \
            and Decimal(str(payload["target_gross_margin_percent"])) == Decimal(default_margin):
        payload["target_gross_margin_percent"] = None  # same normalisation as the base program (D111)
    changes = maintenance_rules.baseline_diff(ctx.projects.settings_row(target["projectNumber"]), payload, default_margin)
    return maintenance_rules.baseline_reason(changes, values.get("changeReason"))


@RULES.criterion("baselineMarginRange")
def baseline_margin_range(ctx, values, target) -> str | None:
    """D111: 基线毛利率 from 0 to below 100; empty returns to the default."""
    return maintenance_rules.baseline_margin(values.get("projectBaselineMarginPercent"))


@RULES.handler("configureProject")
def configure_project(ctx, values, target, actor):
    clearable = frozenset(PROJECT_SETTING_FIELDS) - {"contractType", "lifecycleStatus"}
    payload = _snake(values, PROJECT_SETTING_FIELDS, clearable)
    if "lifecycle_status" not in payload and target.get("lifecycleSource") != "manual" and target.get("lifecycleStatus"):
        # The first saved settings would otherwise default 项目状态 to 计划中 over the CRM status (L62), silently and
        # without a baseline record; keep the status shown, established in this save (D91).
        payload["lifecycle_status"] = target["lifecycleStatus"]
    before = _baseline_ids(ctx, target["projectNumber"])
    ctx.projects.upsert_settings(target["projectNumber"], payload,
                                 change=_baseline_change(target, actor, values.get("changeReason")))
    return {"edits": [_edit("Project", target["projectNumber"], "update"),
                      *_baseline_edits(ctx, target["projectNumber"], before)]}


@RULES.handler("completeProjectSetup")
def complete_project_setup(ctx, values, target, actor):
    """D74: fill the project's empty setup fields; fields already set are left as they are."""
    filled = setup_fill(values, target)
    if filled:
        payload = _snake(filled, PROJECT_SETTING_FIELDS)
        if target.get("lifecycleSource") != "manual" and target.get("lifecycleStatus"):
            # The first saved settings would otherwise default 项目状态 to 计划中 over the CRM status (L62).
            payload["lifecycle_status"] = target["lifecycleStatus"]
        before = _baseline_ids(ctx, target["projectNumber"])
        # Only empty fields are filled, so this establishes baseline fields and needs no reason (D91).
        ctx.projects.upsert_settings(target["projectNumber"], payload,
                                     change={**_baseline_change(target, actor), "restate": False})
        edits = [_edit("Project", target["projectNumber"], "update"), *_baseline_edits(ctx, target["projectNumber"], before)]
    return {"edits": edits if filled else [],
            "record": {"project_number": target["projectNumber"], "filled": sorted(filled)}}


@RULES.criterion("remainingEffortValid")
def remaining_effort_valid(ctx, values, target) -> str | None:
    """D97: a number from 0 to 100000 or empty (withdraws the estimate), always with a reason."""
    return maintenance_rules.remaining_effort_valid(values.get("remainingPersonDays"), values.get("reason"))


@RULES.handler("estimateRemainingEffort")
def estimate_remaining_effort(ctx, values, target, actor):
    """D97: keep the manager's estimate (never overwrite an earlier one); the newest is the base case."""
    value = values.get("remainingPersonDays")
    row = {
        "estimate_id": f"ree_{uuid.uuid4().hex[:12]}", "project_number": target["projectNumber"],
        "remaining_person_days": None if value in (None, "") else _quantize(Decimal(str(value))),
        "reason": str(values["reason"]).strip(), "estimated_by": actor,
        "estimated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "estimated_on": ctx.projects.today().isoformat(),
    }
    with ctx.projects.database.connect() as connection:
        connection.execute(
            f"INSERT INTO project_effort_estimates({', '.join(row)}) VALUES ({', '.join('?' for _ in row)})", tuple(row.values()))
        connection.commit()
    return {"edits": [_edit("Project", target["projectNumber"], "update"), _edit("RemainingEffortEstimate", row["estimate_id"], "create")],
            "record": row}


@RULES.criterion("overrunAcceptable")
def overrun_acceptable(ctx, values, target) -> str | None:
    """D93: only an opportunity over its budget and not yet handled, with a reason (maintenance_rules, one rule)."""
    target = target or {}
    return maintenance_rules.overrun_acceptable(target.get("budgetStage"), target.get("overrunPending"), values.get("reason"))


@RULES.handler("acceptBudgetOverrun")
def accept_budget_overrun(ctx, values, target, actor):
    """D93: record that the manager accepts the opportunity's overrun of its current budget."""
    row = ctx.projects.accept_budget_overrun(
        target["projectNumber"], stage=target["budgetStage"], budget=target.get("plannedPersonDays"),
        used_person_days=target.get("stageReportedPersonDays"),
        utilization_percent=None if target.get("budgetUtilization") is None else str(target["budgetUtilization"]),
        reason=str(values["reason"]), actor=actor)
    return {"edits": [_edit("Project", target["projectNumber"], "update"), _edit("BaselineChange", row["change_id"], "create")],
            "record": row}


@RULES.handler("setCommissionMark")
def set_commission_mark(ctx, values, target, actor):
    """D70: mark a project 软件佣金 or 普通项目 by hand, or return it to the subject rule (auto)."""
    mark = None if values["mark"] == "auto" else values["mark"]
    ctx.projects.set_commission_mark(target["projectNumber"], mark, actor, values.get("reason"))
    return {"edits": [_edit("Project", target["projectNumber"], "update")]}


@RULES.handler("createMilestone")
def create_milestone(ctx, values, target, actor):
    milestone = ctx.projects.create_milestone(target["projectNumber"], _snake(values, MILESTONE_FIELDS))
    edits = [_edit("Milestone", milestone["milestone_id"], "create")]
    if milestone.get("payment_node_id"):
        edits.append(_edit("PaymentNode", milestone["payment_node_id"], "create"))
    return {"edits": edits, "record": milestone}


@RULES.handler("editMilestone")
def edit_milestone(ctx, values, target, actor):
    payload = _snake(values, MILESTONE_FIELDS, frozenset({"owner", "deliverable", "notes", "paymentTermId"}))
    milestone = ctx.projects.update_milestone(target["projectNumber"], target["milestoneId"], payload, actor)
    edits = [_edit("Milestone", target["milestoneId"], "update")]
    if milestone.get("payment_node_id"):
        operation = "update" if target.get("paymentNodeId") else "create"
        edits.append(_edit("PaymentNode", milestone["payment_node_id"], operation))
    elif target.get("paymentNodeId"):
        edits.append(_edit("PaymentNode", target["paymentNodeId"], "delete"))
    return {"edits": edits, "record": milestone}


@RULES.handler("deleteMilestone")
def delete_milestone(ctx, values, target, actor):
    ctx.projects.delete_milestone(target["projectNumber"], target["milestoneId"], actor)
    edits = [_edit("Milestone", target["milestoneId"], "delete")]
    if target.get("paymentNodeId"):
        edits.append(_edit("PaymentNode", target["paymentNodeId"], "delete"))
    return {"edits": edits}


@RULES.handler("confirmMilestone")
def confirm_milestone(ctx, values, target, actor):
    milestone = ctx.projects.confirm_milestone(
        target["projectNumber"], target["milestoneId"], values.get("confirmedBy") or actor
    )
    return {"edits": [_edit("Milestone", target["milestoneId"], "update")], "record": milestone}


@RULES.handler("editPaymentNode")
def edit_payment_node(ctx, values, target, actor):
    payload = _snake(values, PAYMENT_FIELDS, frozenset({"notes"}))
    node = ctx.projects.update_payment_node(target["projectNumber"], target["paymentNodeId"], payload)
    return {"edits": [_edit("PaymentNode", target["paymentNodeId"], "update")], "record": node}


@RULES.handler("deletePaymentNode")
def delete_payment_node(ctx, values, target, actor):
    ctx.projects.delete_payment_node(target["projectNumber"], target["paymentNodeId"], actor)
    return {"edits": [_edit("PaymentNode", target["paymentNodeId"], "delete")]}


@RULES.handler("confirmPayment")
def confirm_payment(ctx, values, target, actor):
    node = ctx.projects.confirm_payment_node(
        target["projectNumber"],
        target["paymentNodeId"],
        values.get("confirmedBy") or actor,
        values.get("actualAmount"),
        values.get("actualDate"),
        values.get("remainingDueDate"),
        values.get("receiptSource"),
        values.get("financeReportDate"),
        values.get("financeInvoiceKey"),
    )
    receipt = _latest_child(ctx, "payment_receipts", "receipt_id", target["paymentNodeId"], "confirmed_at")
    shortfall = _latest_child(ctx, "payment_shortfall_changes", "change_id", target["paymentNodeId"], "changed_at")
    return {
        "edits": [
            _edit("PaymentNode", target["paymentNodeId"], "update"),
            _edit("Project", target["projectNumber"], "update"),
            _edit("PaymentReceipt", receipt, "create"),
            *([_edit("ShortfallDueChange", shortfall, "create")] if node["status"] == "partially_paid" and shortfall else []),
        ],
        "record": node,
    }


def _latest_child(ctx: OntologyContext, table: str, key: str, node_id: str, order: str) -> str | None:
    """D103: the record a receipt or a date change just wrote (the newest for the node)."""
    with ctx.projects.database.connect() as connection:
        row = connection.execute(f"SELECT {key} FROM {table} WHERE payment_node_id=? ORDER BY {order} DESC, rowid DESC LIMIT 1",
                                 (node_id,)).fetchone()
    return row[key] if row else None


def _known_invoice(ctx: OntologyContext, project_number: str, key: str) -> bool:
    return any(i["invoice_key"] == key for i in project_invoices(_finance_week(ctx), project_number))


@RULES.criterion("financeInvoiceKnown")
def finance_invoice_known(ctx, values, target) -> str | None:
    """D105: an invoice is named by the key of finance's weekly report and must belong to the project."""
    key = str(values.get("financeInvoiceKey") or "").strip()
    if key and not _known_invoice(ctx, (target or {}).get("projectNumber"), key):
        return f"这个项目的财务周报中没有这张发票：{key}"
    return None


@RULES.criterion("invoiceAssignment")
def invoice_assignment(ctx, values, target) -> str | None:
    """D105: the node must be the project's own; 「不对应回款节点」 needs a note; the two exclude each other."""
    node_id = values.get("paymentNode")
    if node_id and values.get("noNode"):
        return "已选择回款节点，不能同时选「不对应回款节点」"
    if node_id and not any(row["payment_node_id"] == node_id and row["project_number"] == target["projectNumber"]
                           for row in ctx.table("payment_nodes", "payment_node_id")):
        return "这个回款节点不属于本项目"
    if values.get("noNode") and not str(values.get("note") or "").strip():
        return "选择「不对应回款节点」时请写明原因"
    return None


@RULES.handler("assignFinanceInvoice")
def assign_finance_invoice(ctx, values, target, actor):
    """D105: which payment node an invoice belongs to, as a person chose it; empty returns it to the matching rules."""
    project_number, key = target["projectNumber"], str(values["financeInvoiceKey"]).strip()
    node_id, note = values.get("paymentNode") or None, str(values.get("note") or "").strip() or None
    with ctx.database.connect() as connection:
        if node_id or values.get("noNode"):
            connection.execute(
                """INSERT INTO finance_invoice_assignments(project_number, invoice_key, payment_node_id, note, assigned_by, assigned_at)
                   VALUES (?, ?, ?, ?, ?, ?)
                   ON CONFLICT(project_number, invoice_key) DO UPDATE SET payment_node_id = excluded.payment_node_id,
                   note = excluded.note, assigned_by = excluded.assigned_by, assigned_at = excluded.assigned_at""",
                (project_number, key, node_id, note, actor, datetime.now(timezone.utc).isoformat(timespec="seconds")))
        else:
            connection.execute("DELETE FROM finance_invoice_assignments WHERE project_number = ? AND invoice_key = ?", (project_number, key))
        connection.commit()
    return {"edits": [_edit("Project", project_number, "update")]}


@RULES.criterion("receiptCorrection")
def receipt_correction(ctx, values, target, *_args) -> str | None:
    target = target or {}
    return maintenance_rules.receipt_correction(target.get("plannedAmount"), target.get("actualAmount"), target.get("status"),
                                                values.get("receivedAmount"), values.get("reason"),
                                                values.get("remainingDueDate"), ctx.projects.today().isoformat())


@RULES.handler("correctPaymentReceipt")
def correct_payment_receipt(ctx, values, target, actor):
    node = ctx.projects.correct_payment_node(target["projectNumber"], target["paymentNodeId"], values["receivedAmount"],
                                             values["reason"], values.get("confirmedBy") or actor, values.get("remainingDueDate"))
    receipt = _latest_child(ctx, "payment_receipts", "receipt_id", target["paymentNodeId"], "confirmed_at")
    change = _latest_child(ctx, "payment_shortfall_changes", "change_id", target["paymentNodeId"], "changed_at")
    return {
        "edits": [_edit("PaymentNode", target["paymentNodeId"], "update"), _edit("Project", target["projectNumber"], "update"),
                  _edit("PaymentReceipt", receipt, "create"),
                  *([_edit("ShortfallDueChange", change, "create")] if node["status"] == "partially_paid" and change else [])],
        "record": node,
    }


@RULES.handler("setShortfallDueDate")
def set_shortfall_due_date(ctx, values, target, actor):
    node = ctx.projects.set_shortfall_due_date(target["projectNumber"], target["paymentNodeId"],
                                               values["remainingDueDate"], actor, values.get("reason"))
    change = _latest_child(ctx, "payment_shortfall_changes", "change_id", target["paymentNodeId"], "changed_at")
    return {
        "edits": [_edit("PaymentNode", target["paymentNodeId"], "update"), _edit("Project", target["projectNumber"], "update"),
                  *([_edit("ShortfallDueChange", change, "create")] if change else [])],
        "record": node,
    }


PAYMENT_TERM_FIELDS = {
    "name": "name",
    "paymentRatio": "payment_ratio",
    "plannedAmount": "planned_amount",
    "notes": "notes",
}


@RULES.handler("createPaymentTerm")
def create_payment_term(ctx, values, target, actor):
    term = ctx.projects.create_payment_term(target["projectNumber"], _snake(values, PAYMENT_TERM_FIELDS))
    return {"edits": [_edit("PaymentTerm", term["payment_term_id"], "create")], "record": term}


@RULES.handler("editPaymentTerm")
def edit_payment_term(ctx, values, target, actor):
    current = {"name": target["name"], "planned_amount": target["plannedAmount"],
               "payment_ratio": target.get("paymentRatio"), "notes": target.get("notes")}
    payload = {**current, **_snake(values, PAYMENT_TERM_FIELDS, frozenset({"notes", "paymentRatio"}))}
    term = ctx.projects.update_payment_term(target["projectNumber"], target["paymentTermId"], payload)
    return {"edits": [_edit("PaymentTerm", target["paymentTermId"], "modify")], "record": term}


@RULES.handler("deletePaymentTerm")
def delete_payment_term(ctx, values, target, actor):
    ctx.projects.delete_payment_term(target["projectNumber"], target["paymentTermId"], actor)
    return {"edits": [_edit("PaymentTerm", target["paymentTermId"], "delete")]}


@RULES.handler("updateOperatingPolicy")
def update_operating_policy(ctx, values, target, actor):
    baseline_changes = _snake(values, OPERATING_POLICY_FIELDS)
    if baseline_changes:
        ctx.projects.update_worktime_baseline(baseline_changes)
    investment_changes = {}
    if "stallDays" in values:
        investment_changes["stall_days"] = values["stallDays"]
    for api, key in (("lostStatuses", "lost_statuses"), ("internalCodes", "internal_codes"),
                     ("noWorkloadCategories", "no_workload_categories")):
        if api in values:
            investment_changes[key] = _text_list(values[api])
    if investment_changes:
        _investment(ctx).update_settings(investment_changes)
    return {"edits": [_edit("OperatingPolicy", target["configId"], "modify")]}


@RULES.handler("setAnnualOperatingPlan")
def set_annual_operating_plan(ctx, values, target, actor):
    service = _plans(ctx)
    year = int(values["year"])
    department = (values.get("department") or "").strip() or None
    existed = service.get_plan(year, department or "实施交付部") is not None
    plan = service.upsert_plan(year, _snake(values, ANNUAL_PLAN_FIELDS, frozenset(ANNUAL_PLAN_FIELDS) - {"department"}), actor)
    return {"edits": [_edit("AnnualOperatingPlan", plan["plan_id"], "update" if existed else "create")], "record": plan}


@RULES.handler("recordOperatingCost")
def record_operating_cost(ctx, values, target, actor):
    service = _plans(ctx)
    month = str(values["month"])
    existed = any(c["month"] == month for c in service.list_costs(int(month[:4])))
    row = service.upsert_cost(month, {**{column: values.get(api) for api, column in COST_FIELDS_API.items()},
                                      "notes": values.get("notes")}, actor)
    return {"edits": [_edit("OperatingCost", row["cost_id"], "update" if existed else "create")], "record": row}


@RULES.handler("openIntervention")
def open_intervention(ctx, values, target, actor):
    row = ctx.projects.create_intervention(target["projectNumber"], _snake(values, INTERVENTION_FIELDS))
    return {"edits": [_edit("Intervention", row["intervention_id"], "create")], "record": row}


@RULES.handler("updateInterventionStatus")
def update_intervention_status(ctx, values, target, actor):
    ctx.projects.update_intervention_status(
        target["projectNumber"], target["interventionId"], values["status"], values.get("notes"), values.get("conclusion")
    )
    return {"edits": [_edit("Intervention", target["interventionId"], "update")]}


@RULES.handler("recordOpportunityOutcome")
def record_opportunity_outcome(ctx, values, target, actor):
    service = _investment(ctx)
    service.record_outcome(
        target["code"], values["outcome"], values["reason"],
        values.get("outcomeDate") or service._today().isoformat(), values.get("notes"), actor,
    )
    edits = [_edit("CostObject", target["code"], "update")]
    if target.get("registration") == "opportunity":
        edits.append(_edit("Project", target["code"], "update"))
    return {"edits": edits}


@RULES.handler("reopenOpportunity")
def reopen_opportunity(ctx, values, target, actor):
    _investment(ctx).reopen(target["code"])
    edits = [_edit("CostObject", target["code"], "update")]
    if target.get("registration") == "opportunity":
        edits.append(_edit("Project", target["code"], "update"))
    return {"edits": edits}


# ------------------------------------------------------------------ functions
def _project_detail(ctx: OntologyContext, project_number: str) -> dict[str, Any]:
    project = ctx.project_fact(project_number)
    if project is None:
        raise ValueError(f"项目 {project_number} 不存在")
    return project


@RULES.function("projectRiskAssessment")
def fn_project_risk(ctx: OntologyContext, params: dict[str, Any]) -> dict[str, Any]:
    project = _project_detail(ctx, params["project"])
    finance = _finance_visible(ctx)
    alerts = project["anomaly_alerts"] if finance else mask_alert_amounts(project["anomaly_alerts"])
    return {
        "riskLevel": project["risk_level"],
        "riskReasons": project["risk_reasons"],
        "anomalyAlerts": alerts,
        "maintenanceComplete": project["maintenance_complete"],
        "maintenanceReasons": project["maintenance_reasons"],
        "overdueMilestones": project["overdue_milestones"],
        "overduePaymentNodes": project["overdue_payment_nodes"],
    }


@RULES.function("projectBudgetStatus")
def fn_project_budget(ctx: OntologyContext, params: dict[str, Any]) -> dict[str, Any]:
    project = _project_detail(ctx, params["project"])
    planned = Decimal(project["planned_person_days"]) if project.get("planned_person_days") else None
    reported = Decimal(project["reported_person_days"])
    utilization = project.get("budget_utilization")
    if planned is None:
        status = "无上限（按已审批工时结算）" if project["contract_type"] == "open_ended" else "未设置预算"
    elif utilization is not None and utilization > 100:
        status = "已超预算"
    elif utilization is not None and utilization >= 80:
        status = "接近上限"
    else:
        status = "正常"
    return {
        "contractType": project["contract_type"],
        "hoursPerPersonDay": (project.get("settings") or {}).get("hours_per_person_day") or "8.00",
        "plannedPersonDays": project.get("planned_person_days"),
        "budgetHours": project.get("budget_hours"),
        "reportedPersonDays": project["reported_person_days"],
        "remainingPersonDays": _quantize(planned - reported) if planned is not None else None,
        "budgetUtilization": utilization,
        "customerConfirmedPersonDays": project["customer_confirmed_person_days"],
        "confirmationGapPersonDays": project["confirmation_gap_person_days"],
        "billablePersonDays": project.get("billable_person_days"),
        "status": status,
    }


@RULES.function("projectPaymentStatus")
def fn_project_payment(ctx: OntologyContext, params: dict[str, Any]) -> dict[str, Any]:
    project = _project_detail(ctx, params["project"])
    contract_value = Decimal(project["contract_value"])
    crm_received = Decimal(project["crm_received_amount"])
    return {
        "contractStatus": project.get("contract_status"),
        "contractValue": project["contract_value"],
        "invoicedAmount": project["invoiced_amount"],
        "crmReceivedAmount": project["crm_received_amount"],
        # D81: 应收账款 (invoiced, not yet paid) and 未开票 — not one ambiguous 待回款.
        "receivableAmount": project.get("receivable_amount"),
        "unbilledAmount": project.get("unbilled_amount"),
        "contractUnpaidAmount": project.get("contract_unpaid_amount"),
        "collectionRate": round(float(crm_received / contract_value * 100), 1) if contract_value > 0 else None,
        "paymentPlan": project["payment_summary"],
        "overduePaymentNodes": project["overdue_payment_nodes"],
        # D71: partly received nodes and what is still missing; D72: system confirmations against CRM (a reminder).
        "paymentShortfallAmount": project.get("payment_shortfall_amount"),
        "overduePaymentShortfalls": project.get("overdue_payment_shortfalls", 0),
        "crmReceiptCheck": project.get("crm_receipt_check"),
        "crmReceiptDifference": project.get("crm_receipt_difference"),
    }


@RULES.function("projectHealthForPeriod")
def fn_project_health(ctx: OntologyContext, params: dict[str, Any]) -> dict[str, Any]:
    result = project_health_view(
        ctx.project_facts(), ctx.projects._crm_search_terms_by_project, ctx.projects.get_worktime_baseline(), ctx.projects._now(),
        start_month=params["startMonth"],
        end_month=params.get("endMonth") or params["startMonth"],
        project_number=params["project"],
    )
    return {"period": result["meta"], "health": result["data"][0] if result["data"] else None}


@RULES.function("employeeUtilization")
def fn_employee_utilization(ctx: OntologyContext, params: dict[str, Any]) -> dict[str, Any]:
    employee = ctx.get("Employee", params["employee"])
    result = _resources(ctx).worktime_assessment(
        period="month", month=params["month"], employee_name=employee["employeeName"]
    )
    return {
        "employeeId": employee["employeeId"],
        "employeeName": employee["employeeName"],
        "period": result["meta"]["period_label"],
        "baselineHours": result["meta"]["baseline_hours"],
        "assessment": result["data"][0] if result["data"] else None,
    }


def _money_sum(values: Any) -> str:
    return f"{sum((Decimal(v) for v in values), Decimal('0')).quantize(Decimal('0.01'))}"


@RULES.function("portfolioSummary")
def fn_portfolio_summary(ctx: OntologyContext, params: dict[str, Any]) -> dict[str, Any]:
    filters = {key: params.get(param) for key, param in (
        ("contract_type", "contractType"), ("lifecycle_status", "lifecycleStatus"), ("risk_level", "riskLevel"))}
    projects = [
        p for p in ctx.project_facts()
        if all(value is None or p[key] == value for key, value in filters.items())
    ]

    def count_by(key: str) -> dict[str, int]:
        counts: dict[str, int] = {}
        for project in projects:
            counts[project[key]] = counts.get(project[key], 0) + 1
        return counts

    return {
        "total_projects": len(projects),
        "contract_value": _money_sum(p["contract_value"] for p in projects),
        "received_amount": _money_sum(p["received_amount"] for p in projects),
        "receivable_amount": _money_sum(p["receivable_amount"] or "0" for p in projects),
        "unbilled_amount": _money_sum(p["unbilled_amount"] or "0" for p in projects),
        "critical_projects": sum(p["risk_level"] == "critical" for p in projects),
        "warning_projects": sum(p["risk_level"] == "warning" for p in projects),
        "healthy_projects": sum(p["risk_level"] == "healthy" for p in projects),
        "by_contract_type": count_by("contract_type"),
        "by_lifecycle_status": count_by("lifecycle_status"),
        "incomplete_maintenance": sum(not p["maintenance_complete"] for p in projects),
    }


@RULES.function("customerAnnualSummary")
def fn_customer_annual_summary(ctx: OntologyContext, params: dict[str, Any]) -> dict[str, Any]:
    wanted = int(params["year"]) if params.get("year") not in (None, "") else None
    years: dict[int, dict[str, dict[str, Any]]] = {}
    undated = 0
    for record in ctx.crm_records():
        if record["data_type"] != "contract_order":
            continue
        year = _signed_year(record)
        if year is None:
            undated += 1
            continue
        if wanted is not None and year != wanted:
            continue
        name = (record.get("customer") or "").strip() or "未填写客户"
        row = years.setdefault(year, {}).setdefault(name, {
            "customer_name": name, "contract_count": 0, "projects": set(),
            "signed_amount": Decimal("0"), "invoiced_amount": Decimal("0"), "received_amount": Decimal("0"),
        })
        row["contract_count"] += 1
        if project_number := _record_project_number(record):
            row["projects"].add(project_number)
        for field, key in (("total_amount", "signed_amount"), ("invoiced_amount", "invoiced_amount"),
                           ("received_amount", "received_amount")):
            if amount := _money(record.get(field)):
                row[key] += Decimal(amount)

    def totals(rows: list[dict[str, Any]], key: str) -> str:
        return _money_sum(row[key] for row in rows)

    result = []
    for year in sorted(years, reverse=True):
        rows = sorted(years[year].values(), key=lambda r: (-r["signed_amount"], r["customer_name"]))
        projects = set().union(*(row["projects"] for row in rows))
        customers = [
            {**{k: v for k, v in row.items() if k != "projects"}, "project_count": len(row["projects"]),
             **{k: _quantize(row[k]) for k in ("signed_amount", "invoiced_amount", "received_amount")}}
            for row in rows
        ]
        result.append({
            "year": year, "customer_count": len(rows), "project_count": len(projects),
            "contract_count": sum(row["contract_count"] for row in rows),
            "signed_amount": totals(rows, "signed_amount"), "invoiced_amount": totals(rows, "invoiced_amount"),
            "received_amount": totals(rows, "received_amount"), "customers": customers,
        })
    return _redact_payload(ctx, {
        "year": wanted, "current_year": ctx.projects.today().year,
        "years": result, "undated_contract_count": undated,
    })


@RULES.function("workingCalendar")
def fn_working_calendar(ctx: OntologyContext, params: dict[str, Any]) -> dict[str, Any]:
    summary = ctx.projects.workday_summary(params["startDate"], params["endDate"])
    hours_per_day = Decimal(ctx.projects.get_worktime_baseline()["standard_hours_per_day"])
    return {**summary, "baseline_hours": f"{(Decimal(summary['working_days']) * hours_per_day).quantize(Decimal('0.01'))}"}


@RULES.function("costObjectInvestment")
def fn_cost_object_investment(ctx: OntologyContext, params: dict[str, Any]) -> dict[str, Any]:
    item = _cost_object_or_error(ctx, params["costObject"])
    settings = _investment(ctx).get_settings()
    rate = Decimal(settings["standard_person_day_cost"]) if settings["standard_person_day_cost"] and _finance_visible(ctx) else None
    return {
        **{k: v for k, v in item.items() if k != "contract_value" or _finance_visible(ctx)},
        "estimated_cost": _quantize(Decimal(item["total_person_days"]) * rate) if rate is not None else None,
    }


@RULES.function("portfolioInvestmentAnalysis")
def fn_portfolio_investment(ctx: OntologyContext, params: dict[str, Any]) -> dict[str, Any]:
    return _investment(ctx).analysis(
        start_month=params.get("startMonth"), end_month=params.get("endMonth"), include_cost=_finance_visible(ctx)
    )


def _page_size(params: dict[str, Any]) -> int:
    """Default 50 when not given; the declared range (1–200, D41) has already been checked."""
    return 50 if params.get("pageSize") is None else int(params["pageSize"])


@RULES.function("resourceHealth")
def fn_resource_health(ctx: OntologyContext, params: dict[str, Any]) -> dict[str, Any]:
    return _department(ctx).resource_health(params.get("month"))


@RULES.function("employeeWorktimeAssessment")
def fn_employee_worktime_assessment(ctx: OntologyContext, params: dict[str, Any]) -> dict[str, Any]:
    period = params.get("period") or "month"
    if period not in ("month", "year"):
        raise ValueError("period 只能是 month 或 year")
    return _resources(ctx).worktime_assessment(
        period=period, month=params.get("month"), year=params.get("year"), employee_name=params.get("employeeName"))


@RULES.function("resourceForecast")
def fn_resource_forecast(ctx: OntologyContext, params: dict[str, Any]) -> dict[str, Any]:
    months = 3 if params.get("months") is None else int(params["months"])  # D41: 0 is rejected, not read as 3
    if not 1 <= months <= 6:
        raise ValueError("测算月数必须在 1 到 6 之间")
    return _resources(ctx).forecast(ctx.objects("Project"), months)


@RULES.function("resourceOperations")
def fn_resource_operations(ctx: OntologyContext, params: dict[str, Any]) -> dict[str, Any]:
    return _resources(ctx).resource_operations(
        month=params.get("month"), start_month=params.get("startMonth"), end_month=params.get("endMonth"),
        employee_name=params.get("employeeName"), cursor=params.get("cursor"), page_size=_page_size(params),
        project_names={p["project_number"]: p["subject"] for p in ctx.project_facts()},
    )


def _load_forecast(ctx: OntologyContext) -> LoadForecastService:
    return ctx.dataset("load_forecast", lambda: LoadForecastService(ctx.database, ctx.projects))


@RULES.datasource("loadForecastModels")
def load_forecast_models(ctx: OntologyContext) -> list[dict[str, Any]]:
    """D46: every monthly training, newest first: what it was judged on and which outputs passed."""
    rows = []
    for model in _load_forecast(ctx).versions():
        outputs = model["outputs"]
        rows.append({
            "version": str(model["version"]), "trainedAt": model["trained_at"], "status": model["status"],
            "dataCutoffMonth": model["data_cutoff_month"], "targetMonth": model["target_month"],
            "historyMonths": model["history_months"], "personMonths": model["person_months"], "sampleCount": model["sample_count"],
            "utilizationEnabled": bool(outputs.get("utilization", {}).get("enabled")),
            "overloadEnabled": bool(outputs.get("overload", {}).get("enabled")),
            "idleEnabled": bool(outputs.get("idle", {}).get("enabled")),
            "outputs": outputs, "backtest": model["backtest"], "thresholds": model["thresholds"], "notes": model["notes"],
        })
    return rows


@RULES.function("employeeLoadForecast")
def fn_employee_load_forecast(ctx: OntologyContext, params: dict[str, Any]) -> dict[str, Any]:
    """D35/D48: next month's estimate per person, only for the outputs whose backtest passed its gate."""
    result = _load_forecast(ctx).forecast(params.get("month"))
    name = (params.get("employeeName") or "").strip()
    if name:
        result["data"] = [row for row in result["data"] if name in (row["employee_name"] or "")]
    return result


@RULES.function("departmentOperatingReview")
def fn_department_review(ctx: OntologyContext, params: dict[str, Any]) -> dict[str, Any]:
    year, month = params.get("year"), params.get("month")
    if year and month and int(month[:4]) != int(year):  # D41: an explicit month must lie in the chosen year
        raise ValueError(f"截至月份 {month} 不在 {year} 年内")
    review = {**_department(ctx).department_review(int(year) if year else None, month), **_ai_strategy_view(ctx)}
    # D75, D79, D80: finance's latest weekly receivables report, for the department.
    lines = _finance_lines(ctx)
    review["finance_receivables"] = department_finance(
        lines, {p["project_number"] for p in ctx.project_facts()}, _finance_owner_map(ctx),
        lines[0]["report_date"] if lines else None)
    week = _finance_week(ctx)
    if review["finance_receivables"] is not None:  # D82–D84: against the previous report
        review["finance_receivables"]["week_change"] = {**week_change(
            week["current"], week["previous"], week["report_date"], week["previous_report_date"], week["dropped"]
        ), "report_count": week["report_count"]} if week["previous_report_date"] else None
    if _finance_visible(ctx):
        return review
    money_kpis = {"new_contracts", "revenue_excl_tax", "collections"}
    plan_money = {"new_contract_target", "revenue_target"}
    return {
        **review,
        "plan": {k: (None if k in plan_money else v) for k, v in review["plan"].items()} if review["plan"] else None,
        # Amount breakdowns (D68 sources, D70 commission share) are money too.
        "kpis": {k: ({**v, "actual": None, "target": None, "sources": None, "commission_amount": None} if k in money_kpis else v)
                 for k, v in review["kpis"].items()},
        "payment_follow_up": {**review["payment_follow_up"], "shortfall_amount": None},  # D71: counts stay
        "finance_receivables": _mask_finance(review["finance_receivables"]) if review.get("finance_receivables") else None,
    }


# ------------------------------------------------------------- page functions (ontology-first, 3.1.0)
FINANCE_PAYLOAD_KEYS = frozenset({
    "contract_value", "received_amount", "crm_received_amount", "invoiced_amount", "receivable_amount",
    "unbilled_amount", "contract_unpaid_amount", "total_amount", "contract_person_day_rate", "crm_receipt_difference",
    "finance_receivable_difference", "invoiced_amount",
    "project_margin",  # D96–D98: margins and forecasts are money too
    "baseline_margin_percent", "target_gross_margin_percent", "default_baseline_margin_percent",  # D111: the 基线毛利率 with the margins
})


def _can_read(ctx: OntologyContext, marking: str) -> bool:
    definition = ctx.ontology.marking(marking)
    return definition is not None and ctx.principal.holds_any(definition.permissions)


# Alerts whose text states an amount, and what the same alert says to someone without the FINANCE marking.
ALERT_TEXT_WITHOUT_AMOUNTS = {
    "PAYMENT_DUE": "回款尚未确认到账（金额已脱敏）",
    "PAYMENT_SHORTFALL": "部分到账，缺口尚未到账（金额已脱敏）",
    "FINANCE_RECEIVABLE_OVERDUE": "财务应收有逾期（金额已脱敏）",
    "FINANCE_INVOICE_DROPPED": "这些发票在最新周报中不再列出，请向财务确认（金额已脱敏）",
    "FINANCE_RECEIPT_UNCONFIRMED": "财务周报显示的已收多于系统确认，核对后确认到账（金额已脱敏）",
    "FINANCE_INVOICE_AMBIGUOUS": "同额的回款节点不止一个，请选择发票对应哪个节点（金额已脱敏）",
    "CRM_RECEIPT_OVER_CONFIRMED": "系统确认的到账多于 CRM 已回款，请核对（金额已脱敏）",
    "COST_CONTRACT_DIFFERENCE": "成本表合同金额与 CRM 不一致，请核对（金额已脱敏）",
}


def mask_alert_amounts(alerts: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """A project's alerts without amounts, in the text and in the ``amount`` field."""
    return [{**alert, "detail": ALERT_TEXT_WITHOUT_AMOUNTS[alert["code"]], **({"amount": None} if "amount" in alert else {})}
            if alert.get("code") in ALERT_TEXT_WITHOUT_AMOUNTS else alert for alert in alerts]


def _mask_finance(value: Any) -> Any:
    """Amounts in a project payload, at any depth: amounts become null, amount-bearing texts are reworded."""
    if isinstance(value, list):
        return [_mask_finance(item) for item in value]
    if not isinstance(value, dict):
        return value
    masked = {}
    for key, item in value.items():
        if key in FINANCE_PAYLOAD_KEYS or key.endswith("_amount") or key == "amount":
            masked[key] = None
        elif key == "anomaly_alerts" and isinstance(item, list):
            masked[key] = mask_alert_amounts(item)
        else:
            masked[key] = _mask_finance(item)
    return masked


def _mask_personnel(value: Any) -> Any:
    """Per-person hours inside a project payload; project totals stay visible."""
    if not isinstance(value, dict):
        return value
    masked = dict(value)
    if "monthly_time_entries" in masked:
        masked["monthly_time_entries"] = [
            {**month, "entries": [{**entry, **{k: None for k in entry if "hours" in k or "person_days" in k}} for entry in month["entries"]]}
            for month in masked["monthly_time_entries"]
        ]
    if "pmo_resource_rows" in masked:
        masked["pmo_resource_rows"] = [
            {key: (None if "hours" in key or "person_days" in key or key.endswith("_percent") else item) for key, item in row.items()}
            for row in masked["pmo_resource_rows"]
        ]
    return masked


def _redact_payload(ctx: OntologyContext, payload: dict[str, Any]) -> dict[str, Any]:
    """Apply the FINANCE and PERSONNEL markings to a page payload, the same way object properties are redacted."""
    redacted = []
    if not _can_read(ctx, "FINANCE"):
        payload, redacted = _mask_finance(payload), redacted + ["FINANCE"]
    if not _can_read(ctx, "PERSONNEL"):
        payload, redacted = _mask_personnel(payload), redacted + ["PERSONNEL"]
    if not _can_read(ctx, "COST_DETAIL"):
        payload, redacted = _mask_cost_detail(payload), redacted + ["COST_DETAIL"]
    return {**payload, "redacted_markings": redacted}


def _mask_cost_detail(payload: dict[str, Any]) -> dict[str, Any]:
    """D98: a project manager sees the cost total and the margins, not the categories, the labour rate or each period."""
    margin = payload.get("project_margin")
    if not isinstance(margin, dict):
        return payload
    return {**payload, "project_margin": {**margin, "cost_breakdown": None}}


# D91, D94: a project's baseline history is read on its detail (projectOverview) and through its links, not in every list
# row — it would multiply the rows' size (and the PM Assistant's tokens) by the number of projects.
DETAIL_ONLY_FACTS = frozenset({"baseline_changes", "budget_alert_events", "overrun_acceptance", "project_margin", "project_cost_status"})


def _public_facts(facts: dict[str, Any], list_row: bool = False) -> dict[str, Any]:
    return {key: value for key, value in facts.items()
            if not key.startswith("__") and not (list_row and key in DETAIL_ONLY_FACTS)}


@RULES.function("projectList")
def fn_project_list(ctx: OntologyContext, params: dict[str, Any]) -> dict[str, Any]:
    result = project_list_view(
        [_public_facts(p, list_row=True) for p in ctx.project_facts()], ctx.projects._crm_search_terms_by_project,
        contract_type=params.get("contractType"), lifecycle_status=params.get("lifecycleStatus"),
        category=params.get("category"), risk_level=params.get("riskLevel"), query=params.get("query"),
        cursor=params.get("cursor"), page_size=_page_size(params),
    )
    return _redact_payload(ctx, result)


def _latest_work_month(ctx: OntologyContext) -> str | None:
    """D74: the latest month, up to this one, with imported work hours — the default 统计月份."""
    current = ctx.projects.today().isoformat()[:7]
    with ctx.database.connect() as connection:
        row = connection.execute("SELECT MAX(substr(work_date, 1, 7)) FROM time_entries WHERE substr(work_date, 1, 7) <= ?",
                                 (current,)).fetchone()
    return row[0] if row and row[0] else None


@RULES.function("portfolioHealth")
def fn_portfolio_health(ctx: OntologyContext, params: dict[str, Any]) -> dict[str, Any]:
    facts = ctx.project_facts()
    maintenance = params.get("maintenance")
    if maintenance:
        facts = [p for p in facts if p["maintenance_complete"] == (maintenance == "complete")]
    follow_up = params.get("paymentFollowUp")  # D71 / D72
    if follow_up == "shortfall":
        facts = [p for p in facts if p.get("payment_shortfall_nodes")]
    elif follow_up == "crm_difference":
        facts = [p for p in facts if p.get("crm_receipt_check") in ("crm_behind", "system_behind")]
    outcomes = _cost_objects(ctx)  # D90: 清单分组 needs 商机结论, the same won / lost / open rule as 投入成本分析
    facts = [{**p, "opportunity_outcome": outcomes.get(p["project_number"], {}).get("outcome"),
              "list_group": list_group(p.get("master_category"), outcomes.get(p["project_number"], {}).get("outcome"))}
             for p in facts]
    result = project_health_view(
        facts, ctx.projects._crm_search_terms_by_project, ctx.projects.get_worktime_baseline(), ctx.projects._now(),
        month=params.get("month"), start_month=params.get("startMonth"), end_month=params.get("endMonth"),
        project_number=params.get("projectNumber"), lifecycle_status=params.get("lifecycleStatus"),
        contract_type=params.get("contractType"), risk_level=params.get("riskLevel"),
        master_category=params.get("masterCategory"), list_group_filter=params.get("listGroup"),
        category=params.get("category"), query=params.get("query"),
        cursor=params.get("cursor"), page_size=_page_size(params),
        quick_filter=params.get("quickFilter"), sort=params.get("sort"), default_month=_latest_work_month(ctx),
    )
    result["summary"]["maintenance_pending_projects"] = sum(not p["maintenance_complete"] for p in ctx.project_facts())
    return _redact_payload(ctx, result)


@RULES.function("projectOverview")
def fn_project_overview(ctx: OntologyContext, params: dict[str, Any]) -> dict[str, Any]:
    return _redact_payload(ctx, _public_facts(_project_detail(ctx, params["project"])))


@RULES.function("workbench")
def fn_workbench(ctx: OntologyContext, params: dict[str, Any]) -> dict[str, Any]:
    """D73: the home page — what needs attention today, how far project setup has come and how fresh the data is.
    Facts come from the viewer's own scope (a project manager sees only their projects)."""
    facts = ctx.project_facts()
    if not _finance_visible(ctx):  # the items quote the alerts, so the amounts go before they are written
        facts = [{**p, "anomaly_alerts": mask_alert_amounts(p["anomaly_alerts"])} for p in facts]
    project_type = next(t for t in ctx.ontology.object_types if t.api_name == "Project")
    requirements = [(r.api_name, r.display_name) for r in project_type.maintenance_requirements]
    today = ctx.projects.today()
    cost_year = today.year if ctx.principal.holds_any(("department",)) else None  # 经营成本 belongs to 部门经营
    with ctx.database.connect() as connection:
        cost_months = connection.execute("SELECT COUNT(*) FROM operating_costs WHERE substr(month, 1, 4) = ?",
                                          (str(today.year),)).fetchone()[0] if cost_year else 0
        uploads = {row["data_type"]: row["at"] for row in connection.execute(
            "SELECT data_type, MAX(imported_at) AS at FROM crm_import_logs GROUP BY data_type")}
        latest_work = connection.execute("SELECT MAX(work_date) FROM time_entries").fetchone()[0]
    result = workbench(facts, requirements, show_amounts=_finance_visible(ctx), cost_year=cost_year,
                       cost_months=cost_months, limit=int(params.get("limit") or 8))
    follow_up = payment_follow_up(facts)
    result["payments"] = {
        **follow_up,
        "receivable_amount": format(sum((Decimal(p.get("receivable_amount") or "0") for p in facts), Decimal("0")), ".2f"),
        "unbilled_amount": format(sum((Decimal(p.get("unbilled_amount") or "0") for p in facts), Decimal("0")), ".2f"),
    }
    result["freshness"] = {"contracts_uploaded_at": uploads.get("contract_order"),
                           "opportunities_uploaded_at": uploads.get("sales_opportunity"), "worktime_until": latest_work}
    result["today"] = today.isoformat()
    return _redact_payload(ctx, result)


@RULES.function("maintenanceWorklist")
def fn_maintenance_worklist(ctx: OntologyContext, params: dict[str, Any]) -> dict[str, Any]:
    """Objects that still need maintenance, per declared requirement (every object type that declares any)."""
    requirement = params.get("requirement")
    only_pending = params.get("onlyPending", True)
    declaring = [t for t in ctx.ontology.object_types if t.maintenance_requirements]
    wanted = params.get("objectType")
    if wanted and wanted not in {t.api_name for t in declaring}:  # D41: an unknown type is an error, not an empty list
        raise ValueError(f"对象类型 {wanted} 没有声明维护要求，可选：{'、'.join(t.api_name for t in declaring)}")
    known_requirements = {r.api_name for t in declaring for r in t.maintenance_requirements}
    if requirement and requirement not in known_requirements:
        raise ValueError(f"未知的维护要求 {requirement}")
    types = [t for t in declaring if not wanted or t.api_name == wanted]
    summary, rows = [], []
    for definition in types:
        if not ctx.principal.holds_any(definition.read_permissions):
            continue
        objects = ctx.objects(definition.api_name)
        for req in definition.maintenance_requirements:
            applicable = [o for o in objects if any(e["requirement"] == req.api_name for e in o["maintenanceChecklist"])]
            missing = [o for o in applicable if any(e["requirement"] == req.api_name and not e["met"] for e in o["maintenanceChecklist"])]
            summary.append({"objectType": definition.api_name, "requirement": req.api_name, "label": req.display_name,
                            "action": req.action, "applicable": len(applicable), "missing": len(missing),
                            "maintained": len(applicable) - len(missing)})
        for obj in objects:
            gaps = [e for e in obj["maintenanceChecklist"] if not e["met"] and (not requirement or e["requirement"] == requirement)]
            if only_pending and not gaps:
                continue
            rows.append({"objectType": definition.api_name, "primaryKey": str(obj[definition.primary_key]),
                         "title": obj.get(definition.title_property), "checklist": obj["maintenanceChecklist"],
                         "pending": [e["label"] for e in gaps]})
    rows.sort(key=lambda r: (-len(r["pending"]), r["objectType"], r["primaryKey"]))
    return {"summary": summary, "data": rows}


# ------------------------------------------------------------ AI suggestions written back (8.6.0, D51-D55)
AI_KIND_LABELS = {"intervention": "管理干预", "riskFlag": "风险标记", "strategyNote": "部门策略"}
AI_PROPOSAL_STATUS_LABELS = {"pending": "待批准", "approved": "已批准", "rejected": "已驳回", "expired": "已过期",
                             "superseded": "已由新提案替换"}


def _ai_repo(ctx: OntologyContext) -> AiFindingRepository:
    return ctx.dataset("ai:repository", lambda: AiFindingRepository(ctx.database))


def _loads(raw: Any, default: Any) -> Any:
    try:
        return json.loads(raw) if raw else default
    except (TypeError, json.JSONDecodeError):
        return default


def ai_policy_days(ctx: OntologyContext) -> tuple[int, int]:
    """D54: days a suggestion may wait for approval, days an approved flag or note lasts (operating policy)."""
    policy = ctx.projects.get_worktime_baseline()
    return int(Decimal(policy.get("ai_proposal_pending_days") or "7")), int(Decimal(policy.get("ai_finding_valid_days") or "30"))


def ai_lookups(ctx: OntologyContext) -> ai_basis.Lookups:
    """The rule outputs AI facts may cite, read as ``ctx``'s principal. AI's own alerts cannot be cited."""
    def alerts(project_number: str) -> list[dict[str, Any]] | None:
        fact = ctx.project_fact(project_number)
        if fact is None:
            return None
        return [a for a in fact["anomaly_alerts"] if not str(a.get("code") or "").startswith("AI_")]

    def signals() -> list[dict[str, Any]]:
        return ctx.dataset("ai:signals", lambda: _department(ctx).department_review(None, None)["signals"])

    return ai_basis.Lookups(alerts, signals, dict(SIGNAL_LABELS))


def _ai_check(ctx: OntologyContext, raw: Any) -> tuple[list[dict[str, Any]], bool, str]:
    facts = ai_basis.normalize(raw)
    results = ai_basis.check(ctx, facts, ai_lookups(ctx))
    holds, note = ai_basis.summary(results)
    return [{**fact, "text": result["text"]} for fact, result in zip(facts, results)], holds, note


def _ai_project_items(ctx: OntologyContext) -> dict[str, dict[str, list[dict[str, Any]]]]:
    """Active AI risk flags and pending AI suggestions per project, for the project's pending items (D53)."""
    items: dict[str, dict[str, list[dict[str, Any]]]] = {}
    for row in ctx.table("ai_risk_flags", "approved_at DESC, flag_id"):
        if row["status"] == "active":
            items.setdefault(row["project_number"], {"flags": [], "pending": []})["flags"].append(row)
    for row in ctx.table("ai_proposals", "submitted_at DESC, proposal_id"):
        if row["status"] == "pending" and row.get("project_number"):
            items.setdefault(row["project_number"], {"flags": [], "pending": []})["pending"].append(row)
    # D65: the department strategies (AI) in force that concern a project — its facts cite the project, or it was
    # broken down into an intervention there — with that project's follow-up.
    follow_ups: dict[tuple[str, str], dict[str, Any]] = {}
    for row in ctx.table("interventions", INTERVENTION_ORDER):
        if row.get("source_proposal_id"):
            follow_ups[(row["source_proposal_id"], row["project_number"])] = row
    for note in ctx.table("ai_strategy_notes", "approved_at DESC, note_id"):
        if note["status"] != "active":
            continue
        cited = {str(f.get("project") or "") for f in _loads(note["basis_json"], []) if f.get("type") in ("alert", "signal")}
        cited |= {str(f.get("primaryKey") or "") for f in _loads(note["basis_json"], [])
                  if f.get("type") == "fact" and f.get("objectType") == "Project"}
        cited |= {project for (proposal, project) in follow_ups if proposal == note["proposal_id"]}
        for project in cited - {""}:
            items.setdefault(project, {"flags": [], "pending": []}).setdefault("strategies", []).append(
                (note, follow_ups.get((note["proposal_id"], project))))
    return items


def _ai_attention(items: dict[str, Any]) -> list[str]:
    """D65: the AI conclusions about a project, as lines beside the rules' risk reasons (D53 keeps them apart)."""
    lines = []
    for flag in items.get("flags", []):
        stale = "；依据已不成立" if not flag["basis_holds"] else ""
        lines.append(f"AI 风险标记：{flag['title']}（{flag['approved_by']} 批准，有效至 {flag['valid_until']}{stale}）")
    for row in items.get("pending", []):
        lines.append(f"待批准的 AI 提案：{row['title']}（{AI_KIND_LABELS[row['kind']]}，{row['submitted_by']} 提交，"
                     f"{row['expires_on']} 前处理）")
    for note, follow_up in items.get("strategies", []):
        if follow_up is None:
            step = "尚未分解到本项目"
        else:
            status = {"open": "待处理", "in_progress": "处理中", "closed": "已关闭"}.get(follow_up["status"], follow_up["status"])
            step = f"本项目落实干预{status}，截止 {follow_up.get('due_date') or '未设'}"
            if follow_up["status"] == "closed" and follow_up.get("conclusion"):
                step += f"，结论：{follow_up['conclusion']}"
        lines.append(f"部门策略（AI）：{note['title']}（{step}）")
    return lines


def _add_ai_alerts(p: dict[str, Any], items: dict[str, list[dict[str, Any]]]) -> None:
    """D53: AI risk flags and pending suggestions are pending items at attention level; the risk level stays the
    rules' own (it was decided before these are added)."""
    flags, pending = items.get("flags", []), items.get("pending", [])
    for flag in flags:
        stale = "" if flag["basis_holds"] else "；依据已不成立，下次复核时关闭"
        p["anomaly_alerts"].append({
            "code": "AI_RISK_FLAG", "severity": "warning", "title": f"AI 风险标记 · {flag['title']}",
            "detail": f"{flag['approved_by']} {flag['approved_at'][:10]} 批准，有效至 {flag['valid_until']}{stale}",
        })
    for row in pending:
        p["anomaly_alerts"].append({
            "code": "AI_PROPOSAL_PENDING", "severity": "warning", "title": f"AI 提案待批准 · {row['title']}",
            "detail": f"{AI_KIND_LABELS[row['kind']]}，{row['submitted_by']} 提交，{row['expires_on']} 后未处理将过期",
        })
    p["anomaly_count"] = len(p["anomaly_alerts"])
    p["active_ai_risk_flags"] = len(flags)
    p["pending_ai_proposals"] = len(pending)
    p["ai_attention"] = _ai_attention(items)


@RULES.datasource("aiProposals")
def load_ai_proposals(ctx: OntologyContext) -> list[dict[str, Any]]:
    return [{
        "proposalId": row["proposal_id"], "kind": row["kind"], "projectNumber": row.get("project_number"),
        "category": row.get("category"), "proposedCategory": row.get("proposed_category"),
        "title": row["title"], "detail": row.get("detail"),
        "basis": _loads(row["basis_json"], []), "parameters": _loads(row["parameters_json"], {}),
        "source": row["source"], "sourceRef": row.get("source_ref"), "status": row["status"],
        "submittedBy": row["submitted_by"], "submittedAt": row["submitted_at"], "expiresOn": row["expires_on"],
        "decidedBy": row.get("decided_by"), "decidedAt": row.get("decided_at"), "decisionNote": row.get("decision_note"),
        "resultId": row.get("result_id"), "basisHolds": bool(row["basis_holds"]), "basisNote": row.get("basis_note"),
        "checkedAt": row.get("checked_at"),
    } for row in ctx.table("ai_proposals", "submitted_at DESC, proposal_id")]


def _finding_object(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "title": row["title"], "detail": row.get("detail"), "basis": _loads(row["basis_json"], []),
        "proposalId": row["proposal_id"], "status": row["status"], "approvedBy": row["approved_by"],
        "approvedAt": row["approved_at"], "validUntil": row["valid_until"], "closedBy": row.get("closed_by"),
        "closedAt": row.get("closed_at"), "closedReason": row.get("closed_reason"),
        "basisHolds": bool(row["basis_holds"]), "basisNote": row.get("basis_note"), "checkedAt": row.get("checked_at"),
    }


@RULES.datasource("aiRiskFlags")
def load_ai_risk_flags(ctx: OntologyContext) -> list[dict[str, Any]]:
    return [{"flagId": row["flag_id"], "projectNumber": row["project_number"], **_finding_object(row)}
            for row in ctx.table("ai_risk_flags", "approved_at DESC, flag_id")]


@RULES.datasource("aiStrategyNotes")
def load_ai_strategy_notes(ctx: OntologyContext) -> list[dict[str, Any]]:
    return [{"noteId": row["note_id"], "category": row["category"], "proposedCategory": row.get("proposed_category"),
             **_finding_object(row)}
            for row in ctx.table("ai_strategy_notes", "approved_at DESC, note_id")]


@RULES.criterion("aiProposalFields")
def ai_proposal_fields(ctx, values, target) -> str | None:
    """D51/D52: what each kind needs before it can be submitted."""
    kind = values.get("kind")
    if not str(values.get("title") or "").strip():
        return "标题不能为空"
    if values.get("source") not in (None, "", "assistant", "projectAnalysis"):
        return "来源只能是 assistant 或 projectAnalysis"
    if kind in ("intervention", "riskFlag") and not values.get("project"):
        return f"{AI_KIND_LABELS[kind]}必须指明项目"
    if kind == "intervention":
        if not values.get("dueDate"):
            return "管理干预必须有截止日期"
        late = maintenance_rules.not_before_today(values["dueDate"], ctx.projects.today().isoformat(), "截止日期")
        if late:
            return late
    if kind == "strategyNote" and not values.get("category"):
        return "部门策略（AI）必须选择类别"
    if values.get("proposedCategory") and (kind != "strategyNote" or values.get("category") != "other"):
        return "只有类别为「其他」的 部门策略（AI）可以写 AI 提出的类别"
    return None


@RULES.criterion("aiBasisHolds")
def ai_basis_holds(ctx, values, target) -> str | None:
    """D54/D55: the cited facts are well formed, visible to the actor, about the item's project, and hold now."""
    raw = values.get("basis") if values.get("basis") is not None else (target or {}).get("basis")
    try:
        facts, holds, note = _ai_check(ctx, raw)
    except ai_basis.BasisError as exc:
        return str(exc)
    kind = values.get("kind") or (target or {}).get("kind")
    project = values.get("project") or (target or {}).get("projectNumber")
    if kind in ("intervention", "riskFlag") and project and project not in ai_basis.projects_cited(ctx, facts):
        return f"依据中至少要有一条关于项目 {project} 的事实"
    return None if holds else note


# D58: the intervention type a strategy's follow-ups get, by its category (InterventionType values).
STRATEGY_INTERVENTION_TYPES = {"push_acceptance": "payment", "release_resources": "resource", "staffing_support": "resource",
                               "win_contracts": "customer"}
INTERVENTION_ORDER = "project_number, updated_at DESC"  # the interventions datasource's order (ctx.table caches by table, L50)


def _cited_projects(ctx: OntologyContext, raw: Any) -> list[str]:
    """D58: the projects a strategy concerns are the ones its facts are about, not names found in its text."""
    try:
        return sorted(ai_basis.projects_cited(ctx, ai_basis.normalize(raw)))
    except ai_basis.BasisError:
        return []


@RULES.criterion("aiStrategyBreakdown")
def ai_strategy_breakdown(ctx, values, target) -> str | None:
    """D58: projects to break a strategy into must come from its facts, with a due date not before today."""
    projects = values.get("projects")
    if not projects:
        return "至少选择一个项目" if (target or {}).get("noteId") else None
    if not isinstance(projects, list) or not all(isinstance(p, str) for p in projects):
        return "分解到的项目必须是项目编号列表"
    if (target or {}).get("kind") != "strategyNote" and not (target or {}).get("noteId"):
        return "只有 部门策略（AI）可以分解到项目"
    if (target or {}).get("noteId"):
        if target["status"] != "active":
            return "只有有效的策略可以分解到项目"
        open_ones = {row["project_number"] for row in ctx.table("interventions", INTERVENTION_ORDER)
                     if row.get("source_proposal_id") == target["proposalId"] and row["status"] != "closed"}
        repeated = [p for p in projects if p in open_ones]
        if repeated:
            return f"{'、'.join(repeated)} 已有这条策略未关闭的落实干预"
    cited = _cited_projects(ctx, target.get("basis"))
    extra = [p for p in projects if p not in cited]
    if extra:
        return f"{'、'.join(extra)} 不在这条策略的依据涉及的项目中（可选：{'、'.join(cited) or '无'}）"
    if not values.get("dueDate"):
        return "分解到项目时要填干预截止日期"
    return maintenance_rules.not_before_today(values["dueDate"], ctx.projects.today().isoformat(), "截止日期")
    return None


@RULES.criterion("aiProposalPending")
def ai_proposal_pending(ctx, values, target) -> str | None:
    if target is None:
        return "未找到这条 AI 提案"
    if target["status"] != "pending":
        return f"这条建议{AI_PROPOSAL_STATUS_LABELS.get(target['status'], target['status'])}，不能再批准或驳回"
    if target["expiresOn"] < ctx.projects.today().isoformat():
        return f"这条建议已超过待批天数（{target['expiresOn']} 到期）"
    return None


@RULES.criterion("aiApproverRole")
def ai_approver_role(ctx, values, target) -> str | None:
    """D51: one person by role. Project items: whoever may maintain the project (its scope is already applied when
    the target is read); strategy notes: an administrator or the department head."""
    kind = (target or {}).get("kind") or ("strategyNote" if (target or {}).get("noteId") else "riskFlag")
    principal = ctx.principal
    if kind == "strategyNote":
        if principal.is_admin or principal.role == "department_head":
            return None
        return "部门策略（AI）只能由管理员或部门负责人批准和维护"
    if principal.holds_any(("projects",)):
        return None
    return "管理干预和 AI 风险标记只能由能维护该项目的人批准（管理员、PMO、本项目的项目经理）"


@RULES.criterion("aiFindingActive")
def ai_finding_active(ctx, values, target) -> str | None:
    if target is None:
        return "未找到这条记录"
    return None if target["status"] == "active" else "只有有效的记录可以续期或关闭"


@RULES.handler("submitAiProposal")
def submit_ai_proposal(ctx, values, target, actor):
    facts, _holds, note = _ai_check(ctx, values["basis"])
    kind = values["kind"]
    project = values.get("project") or None
    category = values.get("category") or None
    proposed = (str(values.get("proposedCategory") or "").strip() or None) if kind == "strategyNote" and category == "other" else None
    # D56: each uncovered category is its own subject, so two different gaps never replace each other.
    subject = (f"other:{proposed}" if proposed else category) if kind == "strategyNote" else project
    pending_days, _ = ai_policy_days(ctx)
    parameters = {key: values[key] for key in ("interventionType", "owner", "dueDate") if values.get(key)}
    row, superseded = _ai_repo(ctx).submit({
        "kind": kind, "project_number": project, "category": category, "proposed_category": proposed,
        "title": str(values["title"]).strip(),
        "detail": (str(values.get("detail") or "").strip() or None), "basis": facts, "parameters": parameters,
        "dedupe_key": ai_basis.dedupe_key(kind, subject, facts), "source": values.get("source") or "assistant",
        "source_ref": values.get("sourceRef"), "basis_note": note,
    }, actor, ctx.projects.today() + timedelta(days=pending_days))
    edits = [_edit("AiProposal", row["proposal_id"], "create")] + [_edit("AiProposal", old, "update") for old in superseded]
    message = f"已提交，等待批准（{row['expires_on']} 前未处理将过期）" + (f"；替换了 {len(superseded)} 条同类、依据相同的待批提案" if superseded else "")
    return {"edits": edits, "record": row, "message": message}


@RULES.handler("approveAiProposal")
def approve_ai_proposal(ctx, values, target, actor):
    repo = _ai_repo(ctx)
    proposal = repo.proposal(target["proposalId"])
    if proposal is None:
        raise ValueError("未找到这条 AI 提案")
    _facts, _holds, basis_note = _ai_check(ctx, _loads(proposal["basis_json"], []))
    edits = [_edit("AiProposal", proposal["proposal_id"], "update")]
    kind = proposal["kind"]
    if kind == "intervention":
        params = _loads(proposal["parameters_json"], {})
        row = ctx.projects.create_intervention(proposal["project_number"], {
            "title": proposal["title"], "intervention_type": params.get("interventionType"), "owner": params.get("owner"),
            "due_date": params.get("dueDate"), "notes": proposal.get("detail"), "source_proposal_id": proposal["proposal_id"],
        })
        result_id = row["intervention_id"]
        edits.append(_edit("Intervention", result_id, "create"))
    else:
        _, valid_days = ai_policy_days(ctx)
        result_id, superseded = repo.create_finding(kind, proposal, actor, ctx.projects.today() + timedelta(days=valid_days), basis_note)
        object_type = "AiRiskFlag" if kind == "riskFlag" else "AiStrategyNote"
        edits += [_edit(object_type, result_id, "create")] + [_edit(object_type, old, "update") for old in superseded]
    follow_ups = []
    if kind == "strategyNote":
        # D58, D60: approving a strategy is the management decision; each chosen project gets an intervention its PM owns.
        follow_ups = _break_down(ctx, proposal, values.get("projects") or [], values.get("dueDate"))
        edits += [_edit("Intervention", item, "create") for item in follow_ups]
    repo.decide(proposal["proposal_id"], "approved", actor, (values.get("note") or None), result_id)
    message = f"已批准，生成 {AI_KIND_LABELS[kind]} {result_id}" + (f"，并分解为 {len(follow_ups)} 项管理干预" if follow_ups else "")
    return {"edits": edits, "message": message}


def _break_down(ctx: OntologyContext, proposal: dict[str, Any], projects: list[str], due_date: str | None) -> list[str]:
    created = []
    for project in projects:
        row = ctx.projects.create_intervention(project, {
            "title": f"落实部门策略：{proposal['title']}"[:120],
            "intervention_type": STRATEGY_INTERVENTION_TYPES.get(proposal.get("category") or "", "management"),
            "owner": None, "due_date": due_date, "notes": (proposal.get("detail") or "")[:500] or None,
            "source_proposal_id": proposal["proposal_id"],
        })
        created.append(row["intervention_id"])
    return created


@RULES.handler("breakDownAiStrategyNote")
def break_down_ai_strategy_note(ctx, values, target, actor):
    """D58: an adopted strategy broken into project interventions later (approved without, or more projects since)."""
    proposal = _ai_repo(ctx).proposal(target["proposalId"])
    if proposal is None:
        raise ValueError("未找到这条策略的来源建议")
    created = _break_down(ctx, proposal, values["projects"], values["dueDate"])
    return {"edits": [_edit("Intervention", item, "create") for item in created], "message": f"已分解为 {len(created)} 项管理干预"}


@RULES.handler("rejectAiProposal")
def reject_ai_proposal(ctx, values, target, actor):
    _ai_repo(ctx).decide(target["proposalId"], "rejected", actor, (values.get("note") or None))
    return {"edits": [_edit("AiProposal", target["proposalId"], "update")], "message": "已驳回"}


def _finding_handlers(kind: str, object_type: str, key: str, renew_name: str, close_name: str) -> None:
    @RULES.handler(renew_name)
    def renew(ctx, values, target, actor):
        _, valid_days = ai_policy_days(ctx)
        _facts, _holds, note = _ai_check(ctx, target["basis"])
        until = ctx.projects.today() + timedelta(days=valid_days)
        _ai_repo(ctx).renew(kind, target[key], until, note)
        return {"edits": [_edit(object_type, target[key], "update")], "message": f"已续期至 {until.isoformat()}"}

    @RULES.handler(close_name)
    def close(ctx, values, target, actor):
        _ai_repo(ctx).close(kind, target[key], actor, str(values.get("reason") or "").strip() or "人工关闭")
        return {"edits": [_edit(object_type, target[key], "update")], "message": "已关闭"}


_finding_handlers("riskFlag", "AiRiskFlag", "flagId", "renewAiRiskFlag", "closeAiRiskFlag")
_finding_handlers("strategyNote", "AiStrategyNote", "noteId", "renewAiStrategyNote", "closeAiStrategyNote")
assert set(FINDING_TABLES) == {"riskFlag", "strategyNote"}


def _can_approve(ctx: OntologyContext, kind: str) -> bool:
    return ai_approver_role(ctx, {}, {"kind": kind}) is None


@RULES.function("aiSuggestionOverview")
def fn_ai_suggestion_overview(ctx: OntologyContext, params: dict[str, Any]) -> dict[str, Any]:
    """D51-D54 for one project or all visible ones: suggestions waiting for approval, active AI risk flags, the
    facts behind interventions opened from a suggestion, and what was decided recently."""
    project = params.get("project")
    mine = lambda item: not project or item.get("projectNumber") == project  # noqa: E731
    proposals = [p for p in ctx.objects("AiProposal") if mine(p)]
    pending = [{**p, "kindLabel": AI_KIND_LABELS[p["kind"]], "canApprove": _can_approve(ctx, p["kind"])}
               for p in proposals if p["status"] == "pending"]
    cutoff = (ctx.projects.today() - timedelta(days=30)).isoformat()
    recent = [{**p, "kindLabel": AI_KIND_LABELS[p["kind"]], "statusLabel": AI_PROPOSAL_STATUS_LABELS[p["status"]]}
              for p in proposals if p["status"] != "pending" and (p.get("decidedAt") or "")[:10] >= cutoff][:20]
    interventions = {p["resultId"]: {"proposalId": p["proposalId"], "basisHolds": p["basisHolds"], "basisNote": p.get("basisNote")}
                     for p in proposals if p["kind"] == "intervention" and p["status"] == "approved" and p.get("resultId")}
    # D59: interventions a strategy was broken into say which strategy, and whether it is still in force.
    notes = {row["proposal_id"]: row for row in ctx.table("ai_strategy_notes", "approved_at DESC, note_id")}
    for item in ctx.objects("Intervention"):
        note = notes.get(item.get("sourceProposalId") or "")
        if note is None or not mine(item):
            continue
        active = note["status"] == "active"
        interventions[item["interventionId"]] = {
            "proposalId": note["proposal_id"], "strategyTitle": note["title"], "strategyStatus": note["status"],
            "basisHolds": active and bool(note["basis_holds"]),
            "basisNote": note.get("basis_note") if active else f"所属策略已{ {'closed': '关闭', 'expired': '过期', 'superseded': '由新批准替换'}.get(note['status'], note['status']) }"
                         + (f"（{note['closed_reason']}）" if note.get("closed_reason") else ""),
        }
    flags = [f for f in ctx.objects("AiRiskFlag") if mine(f) and f["status"] == "active"]
    return {"pending": pending, "riskFlags": flags, "interventionBasis": interventions, "recent": recent,
            "canApproveProjectItems": _can_approve(ctx, "riskFlag")}


def _category_label(category: str | None, proposed: str | None) -> str:
    return f"其他 · {proposed}" if proposed else SIGNAL_LABELS.get(category or "", "其他")


GAP_WINDOW_DAYS = 90


def _strategy_gaps(ctx: OntologyContext) -> list[dict[str, Any]]:
    """D56: strategies the existing categories do not cover, grouped by the category the model proposed, over the last
    90 days, for decision makers to judge whether a rule signal or a category is missing (D57)."""
    since = (ctx.projects.today() - timedelta(days=GAP_WINDOW_DAYS)).isoformat()
    groups: dict[str, dict[str, Any]] = {}
    for row in ctx.table("ai_proposals", "submitted_at DESC, proposal_id"):
        name = (row.get("proposed_category") or "").strip()
        if row["kind"] != "strategyNote" or not name or row["status"] == "superseded" or row["submitted_at"][:10] < since:
            continue
        group = groups.setdefault(name, {"proposedCategory": name, "count": 0, "pending": 0, "approved": 0, "rejected": 0,
                                         "expired": 0, "latestAt": row["submitted_at"], "examples": []})
        group["count"] += 1
        group[row["status"]] = group.get(row["status"], 0) + 1
        if len(group["examples"]) < 3:
            group["examples"].append({"proposalId": row["proposal_id"], "title": row["title"], "status": row["status"],
                                      "statusLabel": AI_PROPOSAL_STATUS_LABELS.get(row["status"], row["status"]),
                                      "basis": _loads(row["basis_json"], [])})
    newest_first = sorted(groups.values(), key=lambda g: g["latestAt"], reverse=True)
    return sorted(newest_first, key=lambda g: -g["count"])


def _ai_strategy_view(ctx: OntologyContext) -> dict[str, Any]:
    """Beside the rule signals on 部门经营 (D51, D53): active AI strategy notes and strategy suggestions to approve."""
    follow_ups: dict[str, list[dict[str, Any]]] = {}
    today = ctx.projects.today().isoformat()
    for row in ctx.table("interventions", INTERVENTION_ORDER):
        if row.get("source_proposal_id"):
            follow_ups.setdefault(row["source_proposal_id"], []).append({
                "interventionId": row["intervention_id"], "projectNumber": row["project_number"], "status": row["status"],
                "dueDate": row.get("due_date"), "overdue": row["status"] != "closed" and bool(row.get("due_date")) and row["due_date"] < today,
                "conclusion": row.get("conclusion"),
            })
    notes = [_finding_object(row) | {"noteId": row["note_id"], "category": row["category"],
                                     "proposedCategory": row.get("proposed_category"),
                                     "categoryLabel": _category_label(row["category"], row.get("proposed_category")),
                                     # D59: how far the strategy has been carried out on its projects.
                                     "followUps": follow_ups.get(row["proposal_id"], []),
                                     "citedProjects": _cited_projects(ctx, _loads(row["basis_json"], [])),
                                     "readyToClose": bool(follow_ups.get(row["proposal_id"]))
                                     and all(f["status"] == "closed" for f in follow_ups[row["proposal_id"]])}
             for row in ctx.table("ai_strategy_notes", "approved_at DESC, note_id") if row["status"] == "active"]
    pending = [{"proposalId": row["proposal_id"], "title": row["title"], "detail": row.get("detail"),
                "category": row.get("category"), "proposedCategory": row.get("proposed_category"),
                "categoryLabel": _category_label(row.get("category"), row.get("proposed_category")),
                "basis": _loads(row["basis_json"], []), "citedProjects": _cited_projects(ctx, _loads(row["basis_json"], [])),
                "submittedBy": row["submitted_by"], "submittedAt": row["submitted_at"],
                "expiresOn": row["expires_on"], "basisHolds": bool(row["basis_holds"]), "basisNote": row.get("basis_note")}
               for row in ctx.table("ai_proposals", "submitted_at DESC, proposal_id")
               if row["status"] == "pending" and row["kind"] == "strategyNote"]
    return {"aiStrategyNotes": notes, "aiStrategyProposals": pending, "canApproveStrategy": _can_approve(ctx, "strategyNote"),
            "aiStrategyGaps": _strategy_gaps(ctx), "aiStrategyHistory": _strategy_history(ctx)}


# ------------------------------------------------------------ history (8.8.0, D61-D63)
INTERVENTION_STATUS_LABELS = {"open": "待处理", "in_progress": "处理中", "closed": "已关闭"}
FINDING_STATUS_LABELS = {"active": "有效", "closed": "已关闭", "expired": "已过期", "superseded": "已由新批准替换"}
ACTION_LABELS = {
    "openIntervention": "发起干预", "approveAiProposal": "批准 AI 提案，新建干预", "breakDownAiStrategyNote": "部门策略分解到本项目",
    "updateInterventionStatus": "更新状态",
}


def _action_entries(ctx: OntologyContext, key: str) -> list[dict[str, Any]]:
    """Succeeded actions that targeted or created this object, oldest first (the ontology action audit)."""
    with ctx.database.connect() as connection:
        rows = connection.execute(
            "SELECT * FROM ontology_action_log WHERE status = 'succeeded' AND (object_pk = ? OR edits_json LIKE ?) "
            "ORDER BY executed_at, log_id", (key, f'%"primaryKey": "{key}"%')).fetchall()
    return [dict(row) for row in rows]


def _event(at: str | None, actor: str | None, title: str, detail: str | None = None, kind: str = "action") -> dict[str, Any]:
    return {"at": at, "actor": "系统" if actor == "system" else actor, "title": title, "detail": detail, "kind": kind}


@RULES.function("interventionHistory")
def fn_intervention_history(ctx: OntologyContext, params: dict[str, Any]) -> dict[str, Any]:
    """D61/D62: how an intervention came about and what happened to it, from the action audit and the records."""
    item = ctx.get("Intervention", params["intervention"])
    if item is None:
        raise ValueError(f"管理干预 {params['intervention']} 不存在")
    events: list[dict[str, Any]] = []
    origin = None
    proposal = _ai_repo(ctx).proposal(item["sourceProposalId"]) if item.get("sourceProposalId") else None
    note = None
    if proposal is not None:
        basis = [fact.get("text") for fact in _loads(proposal["basis_json"], []) if fact.get("text")]
        if proposal["kind"] == "strategyNote":
            note = next((row for row in ctx.table("ai_strategy_notes", "approved_at DESC, note_id")
                         if row["proposal_id"] == proposal["proposal_id"]), None)
            origin = {"type": "strategy", "title": proposal["title"], "category": _category_label(proposal.get("category"), proposal.get("proposed_category")),
                      "status": note["status"] if note else None, "statusLabel": FINDING_STATUS_LABELS.get(note["status"]) if note else None,
                      "basis": basis}
        else:
            origin = {"type": "suggestion", "title": proposal["title"], "basis": basis, "status": proposal["status"],
                      "statusLabel": AI_PROPOSAL_STATUS_LABELS.get(proposal["status"])}
        events.append(_event(proposal["submitted_at"], proposal["submitted_by"],
                             f"提交 AI 提案「{proposal['title']}」",
                             "依据：" + "；".join(basis) if basis else None, "origin"))
        if proposal.get("decided_at") and proposal["status"] == "approved":
            events.append(_event(proposal["decided_at"], proposal["decided_by"],
                                 "采纳部门策略" if proposal["kind"] == "strategyNote" else "批准 AI 提案",
                                 proposal.get("decision_note"), "origin"))
    for row in _action_entries(ctx, item["interventionId"]):
        values = _loads(row["parameters_json"], {})
        if row["action_type"] == "updateInterventionStatus":
            status = INTERVENTION_STATUS_LABELS.get(values.get("status"), values.get("status"))
            detail = "；".join(part for part in (f"处理结论：{values['conclusion']}" if values.get("conclusion") else "",
                                                 f"备注：{values['notes']}" if values.get("notes") else "") if part)
            events.append(_event(row["executed_at"], row["actor"], f"状态改为「{status}」", detail or None, "status"))
        elif row["action_type"] in ("approveAiProposal", "breakDownAiStrategyNote", "openIntervention"):
            detail = f"截止 {item.get('dueDate') or '未设'}，负责人 {item.get('owner') or '未指定'}"
            from_strategy = proposal is not None and proposal["kind"] == "strategyNote"
            label = "部门策略分解到本项目" if from_strategy and row["action_type"] != "openIntervention" else ACTION_LABELS[row["action_type"]]
            events.append(_event(row["executed_at"], row["actor"], label, detail, "created"))
        else:
            events.append(_event(row["executed_at"], row["actor"], row["action_type"], row.get("message")))
    if note is not None and note["status"] != "active" and note.get("closed_at"):
        events.append(_event(note["closed_at"], note.get("closed_by"),
                             f"所属策略{FINDING_STATUS_LABELS.get(note['status'], note['status'])}", note.get("closed_reason"), "strategy"))
    elif proposal is not None and proposal["kind"] == "intervention" and not proposal["basis_holds"] and proposal.get("checked_at"):
        events.append(_event(proposal["checked_at"], "system", "复核：依据已不成立", proposal.get("basis_note"), "strategy"))
    if not any(e["kind"] == "created" for e in events):
        # Interventions from before the audit (or imported) still show when they were last touched.
        events.append(_event(item.get("updatedAt"), None, "已登记", "早于动作审计的记录，没有更早的经过", "created"))
    events.sort(key=lambda e: e["at"] or "")
    return {"interventionId": item["interventionId"], "projectNumber": item["projectNumber"], "title": item["title"],
            "status": item["status"], "conclusion": item.get("conclusion"), "origin": origin, "events": events}


HISTORY_LIMIT = 50


def _strategy_history(ctx: OntologyContext) -> list[dict[str, Any]]:
    """D61: strategies no longer in force, newest first, each with its interventions and how they ended."""
    follow_ups: dict[str, list[dict[str, Any]]] = {}
    for row in ctx.table("interventions", INTERVENTION_ORDER):
        if row.get("source_proposal_id"):
            follow_ups.setdefault(row["source_proposal_id"], []).append({
                "interventionId": row["intervention_id"], "projectNumber": row["project_number"], "status": row["status"],
                "statusLabel": INTERVENTION_STATUS_LABELS.get(row["status"], row["status"]), "conclusion": row.get("conclusion")})
    rows = [row for row in ctx.table("ai_strategy_notes", "approved_at DESC, note_id") if row["status"] != "active"]
    rows.sort(key=lambda row: row.get("closed_at") or row["approved_at"], reverse=True)
    return [{"noteId": row["note_id"], "title": row["title"], "detail": row.get("detail"),
             "categoryLabel": _category_label(row["category"], row.get("proposed_category")),
             "status": row["status"], "statusLabel": FINDING_STATUS_LABELS.get(row["status"], row["status"]),
             "approvedBy": row["approved_by"], "approvedAt": row["approved_at"], "closedBy": row.get("closed_by"),
             "closedAt": row.get("closed_at"), "closedReason": row.get("closed_reason"),
             "basis": [fact.get("text") for fact in _loads(row["basis_json"], []) if fact.get("text")],
             "followUps": follow_ups.get(row["proposal_id"], [])} for row in rows[:HISTORY_LIMIT]]

