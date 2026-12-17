from __future__ import annotations

import json
import math
import sqlite3
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterator

from .normalizer import customer_name


SCHEMA = """
PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;

CREATE TABLE IF NOT EXISTS snapshots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    schema_version TEXT NOT NULL,
    source_updated_at TEXT NOT NULL,
    imported_at TEXT NOT NULL,
    source_contract_count INTEGER NOT NULL,
    source_opportunity_count INTEGER NOT NULL,
    output_contract_count INTEGER NOT NULL,
    output_opportunity_count INTEGER NOT NULL,
    merged_opportunity_count INTEGER NOT NULL,
    validation_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS records (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    snapshot_id INTEGER NOT NULL REFERENCES snapshots(id) ON DELETE CASCADE,
    record_id TEXT NOT NULL,
    data_type TEXT NOT NULL CHECK (data_type IN ('contract_order', 'sales_opportunity')),
    project_number TEXT,
    subject TEXT NOT NULL,
    customer TEXT,
    category TEXT,
    signed_at TEXT,
    total_amount TEXT,
    total_amount_display TEXT,
    received_amount TEXT,
    received_amount_display TEXT,
    invoiced_amount TEXT,
    invoiced_amount_display TEXT,
    owner TEXT NOT NULL,
    probability INTEGER CHECK (probability IS NULL OR probability BETWEEN 0 AND 100),
    sales_stage TEXT,
    status TEXT,
    source_updated_at TEXT,
    merged_from_opportunity INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    UNIQUE(snapshot_id, record_id)
);

CREATE INDEX IF NOT EXISTS idx_records_snapshot ON records(snapshot_id);
CREATE INDEX IF NOT EXISTS idx_records_project ON records(snapshot_id, project_number);
CREATE INDEX IF NOT EXISTS idx_records_type ON records(snapshot_id, data_type);
CREATE INDEX IF NOT EXISTS idx_records_owner ON records(snapshot_id, owner);
CREATE INDEX IF NOT EXISTS idx_records_status ON records(snapshot_id, status);
CREATE INDEX IF NOT EXISTS idx_records_snapshot_signed_id
    ON records(snapshot_id, signed_at DESC, id ASC);

CREATE TABLE IF NOT EXISTS sync_jobs (
    job_id TEXT PRIMARY KEY,
    status TEXT NOT NULL,
    created_at TEXT NOT NULL,
    started_at TEXT,
    completed_at TEXT,
    message TEXT,
    validation_json TEXT
);

CREATE TABLE IF NOT EXISTS crm_import_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    snapshot_id INTEGER NOT NULL REFERENCES snapshots(id) ON DELETE CASCADE,
    data_type TEXT NOT NULL CHECK (data_type IN ('contract_order', 'sales_opportunity')),
    filename TEXT NOT NULL,
    parsed_rows INTEGER NOT NULL,
    inserted_records INTEGER NOT NULL DEFAULT 0,
    updated_records INTEGER NOT NULL DEFAULT 0,
    unchanged_records INTEGER NOT NULL DEFAULT 0,
    imported_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_crm_import_logs_imported_at
    ON crm_import_logs(imported_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS service_state (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS project_settings (
    project_number TEXT PRIMARY KEY,
    contract_type TEXT NOT NULL DEFAULT 'unknown'
        CHECK (contract_type IN ('construction', 'maintenance', 'open_ended', 'sales', 'unknown')),
    lifecycle_status TEXT NOT NULL DEFAULT 'planned'
        CHECK (lifecycle_status IN ('planned', 'active', 'on_hold', 'completed', 'closed')),
    planned_person_days TEXT,
    hours_per_person_day TEXT NOT NULL DEFAULT '8.00',
    planned_start TEXT,
    planned_end TEXT,
    project_manager TEXT,
    notes TEXT,
    contract_person_day_rate TEXT,
    tax_rate_percent TEXT,
    external_procurement_amount TEXT,
    commercial_expense_amount TEXT,
    target_gross_margin_percent TEXT,
    target_margin_reason TEXT,
    remaining_person_days_estimate TEXT,
    remaining_estimate_updated_at TEXT,
    updated_at TEXT NOT NULL
);

-- Operating costs (requirements baseline D24): provided offline by finance, entered per month and department in six
-- categories. A month without a row is "not entered", which is not the same as zero.
CREATE TABLE IF NOT EXISTS operating_costs (
    cost_id TEXT PRIMARY KEY,
    month TEXT NOT NULL,
    department TEXT NOT NULL,
    labor_cost TEXT NOT NULL DEFAULT '0.00',
    bonus_cost TEXT NOT NULL DEFAULT '0.00',
    travel_cost TEXT NOT NULL DEFAULT '0.00',
    outsourcing_cost TEXT NOT NULL DEFAULT '0.00',
    training_cost TEXT NOT NULL DEFAULT '0.00',
    other_cost TEXT NOT NULL DEFAULT '0.00',
    notes TEXT,
    updated_by TEXT,
    updated_at TEXT NOT NULL,
    UNIQUE(month, department)
);

-- D68 (8.11.0): how each contract's cumulative CRM 回款金额 changed between uploads, dated the upload day;
-- operating revenue for projects without confirmed 回款节点 (app/crm_receipts.py).
CREATE TABLE IF NOT EXISTS crm_receipt_changes (
    change_id TEXT PRIMARY KEY,
    record_id TEXT NOT NULL,
    project_number TEXT,
    subject TEXT,
    signed_at TEXT,
    observed_on TEXT NOT NULL,
    previous_amount TEXT,
    received_amount TEXT NOT NULL,
    change_amount TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('opening_estimate', 'baseline', 'change')),
    revenue_date TEXT,
    import_log_id INTEGER,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_crm_receipt_changes_record ON crm_receipt_changes(record_id);
CREATE INDEX IF NOT EXISTS idx_crm_receipt_changes_revenue ON crm_receipt_changes(revenue_date);

-- D70 (9.1.0): a project marked 软件佣金 or 普通项目 by hand; without a row the subjects decide (「佣金」 in every contract).
CREATE TABLE IF NOT EXISTS project_commission_marks (
    project_number TEXT PRIMARY KEY,
    mark TEXT NOT NULL CHECK (mark IN ('commission', 'normal')),
    reason TEXT,
    updated_by TEXT,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS annual_operating_plans (
    plan_id TEXT PRIMARY KEY,
    year INTEGER NOT NULL,
    department TEXT NOT NULL,
    new_contract_target TEXT,
    confirmed_revenue_target TEXT,
    revenue_target TEXT,
    gross_margin_target_percent TEXT,
    capacity_person_days_target TEXT,
    headcount_target TEXT,
    utilization_target_percent TEXT,
    notes TEXT,
    updated_by TEXT,
    updated_at TEXT NOT NULL,
    UNIQUE(year, department)
);

-- D75: finance's weekly receivables report, one snapshot per report date.
CREATE TABLE IF NOT EXISTS finance_receivable_imports (
    import_id TEXT PRIMARY KEY,
    report_date TEXT NOT NULL,
    filename TEXT,
    imported_at TEXT NOT NULL,
    imported_by TEXT,
    line_count INTEGER NOT NULL DEFAULT 0,
    outstanding_total TEXT
);

CREATE TABLE IF NOT EXISTS finance_receivables (
    line_id TEXT PRIMARY KEY,
    import_id TEXT NOT NULL,
    report_date TEXT NOT NULL,
    sheet TEXT NOT NULL CHECK (sheet IN ('receivable', 'bad_debt', 'received_not_invoiced')),
    seq INTEGER,
    customer TEXT,
    project_code TEXT,
    project_numbers TEXT NOT NULL DEFAULT '[]',
    invoice_date TEXT,
    invoiced_amount TEXT, month_invoiced_amount TEXT, received_amount TEXT, outstanding_amount TEXT,
    week_received_amount TEXT, month_received_amount TEXT, normal_amount TEXT, overdue_amount TEXT,
    aging_bucket TEXT,
    overdue_1_30 TEXT, overdue_31_60 TEXT, overdue_61_90 TEXT, overdue_91_plus TEXT,
    period_increase TEXT, period_decrease TEXT, doubtful_amount TEXT,
    owner_name TEXT,
    notes TEXT,
    received_on TEXT,
    line_key TEXT
);

CREATE INDEX IF NOT EXISTS idx_finance_receivables_date ON finance_receivables(report_date);

-- D95, D99: finance's per-project cost sheet, one snapshot per cutoff date (a month end); amounts as booked (D100).
CREATE TABLE IF NOT EXISTS project_cost_imports (
    import_id TEXT PRIMARY KEY,
    cutoff_date TEXT NOT NULL,
    filename TEXT,
    imported_at TEXT NOT NULL,
    imported_by TEXT,
    line_count INTEGER NOT NULL DEFAULT 0,
    cost_total TEXT
);

CREATE TABLE IF NOT EXISTS project_costs (
    cost_id TEXT PRIMARY KEY,
    import_id TEXT NOT NULL,
    cutoff_date TEXT NOT NULL,
    project_number TEXT NOT NULL,
    seq INTEGER,
    contract_amount TEXT, invoiced_amount TEXT, received_amount TEXT,
    labor_cost TEXT, travel_cost TEXT, outsourcing_cost TEXT, entertainment_cost TEXT, rent_cost TEXT, business_cost TEXT,
    other_cost TEXT,
    cost_total TEXT NOT NULL,
    category_total TEXT,
    cost_entered INTEGER NOT NULL DEFAULT 1,  -- D102: 0 = listed, every cost cell blank (未录入)
    UNIQUE(cutoff_date, project_number)
);

CREATE INDEX IF NOT EXISTS idx_project_costs_project ON project_costs(project_number, cutoff_date);

-- D97: a project manager's estimate of the person-days still needed, kept for every entry (an empty value withdraws it).
CREATE TABLE IF NOT EXISTS project_effort_estimates (
    estimate_id TEXT PRIMARY KEY,
    project_number TEXT NOT NULL,
    remaining_person_days TEXT,
    reason TEXT NOT NULL,
    estimated_by TEXT NOT NULL,
    estimated_at TEXT NOT NULL,
    estimated_on TEXT NOT NULL
);

-- D103: every confirmed receipt on a payment node, so a partial receipt and the later rest are both kept.
-- payment_nodes.actual_amount is their sum and actual_date the latest; source says who prompted it.
CREATE TABLE IF NOT EXISTS payment_receipts (
    receipt_id TEXT PRIMARY KEY,
    payment_node_id TEXT NOT NULL,
    project_number TEXT NOT NULL,
    amount TEXT NOT NULL,
    received_on TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'financeReport', 'migrated', 'correction')),
    finance_report_date TEXT,
    shortfall_after TEXT NOT NULL DEFAULT '0.00',
    confirmed_by TEXT NOT NULL,
    confirmed_at TEXT NOT NULL,
    notes TEXT,
    finance_invoice_key TEXT  -- D105: the finance invoice this receipt was confirmed from
);
CREATE INDEX IF NOT EXISTS idx_payment_receipts_node ON payment_receipts(payment_node_id, received_on);

-- D103: each time a shortfall's expected date is set (on a partial receipt) or moved, with the reason.
CREATE TABLE IF NOT EXISTS payment_shortfall_changes (
    change_id TEXT PRIMARY KEY,
    payment_node_id TEXT NOT NULL,
    project_number TEXT NOT NULL,
    from_date TEXT,
    to_date TEXT NOT NULL,
    shortfall_amount TEXT NOT NULL,
    reason TEXT,
    changed_by TEXT NOT NULL,
    changed_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_payment_shortfall_changes_node ON payment_shortfall_changes(payment_node_id, changed_at);

-- D80: finance's Chinese 责任人 mapped to the CRM owner (confirmed by an administrator).
CREATE TABLE IF NOT EXISTS finance_owner_map (
    owner_name TEXT PRIMARY KEY,
    crm_owner TEXT,
    updated_by TEXT,
    updated_at TEXT NOT NULL
);

-- D85: what finance said about an invoice that left the weekly report while still owing. The key is
-- 「last report date|sheet|line_key|occurrence」 (the report has no invoice number); one row per invoice.
CREATE TABLE IF NOT EXISTS finance_dropped_reviews (
    dropped_key TEXT PRIMARY KEY,
    outcome TEXT NOT NULL CHECK (outcome IN ('paid', 'reversed', 'moved', 'other')),
    note TEXT,
    reviewed_by TEXT,
    reviewed_at TEXT NOT NULL
);

-- D105: which payment node a finance invoice belongs to, when a person chose it (payment_node_id empty: it belongs to
-- no node). The key is the invoice's 「项目代码|开票日期|开票合计」 (the report has no invoice number), so the choice holds
-- for every later report. One current choice per invoice; earlier ones are in the audit log.
CREATE TABLE IF NOT EXISTS finance_invoice_assignments (
    project_number TEXT NOT NULL,
    invoice_key TEXT NOT NULL,
    payment_node_id TEXT,
    note TEXT,
    assigned_by TEXT NOT NULL,
    assigned_at TEXT NOT NULL,
    PRIMARY KEY (project_number, invoice_key)
);

-- D91: the project's baseline (项目类型, 项目状态, 初始预算人天, 每人天小时数, 计划起止, 项目经理) and every later change,
-- one row per field per save (batch_id groups a save). kind: established (empty → value), changed (value → other value,
-- reason required), restated (re-entered after the opportunity became a contract, D94), overrun_accepted (D93: the
-- manager accepted an opportunity's overrun of the budget in new_value), migrated (a baseline that existed before 10.5.0).
-- Rows are only ever added.
CREATE TABLE IF NOT EXISTS project_baseline_changes (
    change_id TEXT PRIMARY KEY,
    batch_id TEXT NOT NULL,
    project_number TEXT NOT NULL,
    stage TEXT CHECK (stage IS NULL OR stage IN ('opportunity', 'contract')),
    kind TEXT NOT NULL CHECK (kind IN ('established', 'changed', 'restated', 'overrun_accepted', 'migrated')),
    field TEXT NOT NULL,
    old_value TEXT,
    new_value TEXT,
    reason TEXT,
    actor TEXT NOT NULL,
    changed_at TEXT NOT NULL,
    used_person_days TEXT,
    utilization_percent TEXT
);
CREATE INDEX IF NOT EXISTS idx_project_baseline_changes_project
    ON project_baseline_changes(project_number, changed_at);

-- D109: the day the system first saw a project number's won opportunity (商机成功) next to a CRM contract with the same
-- number — the opportunity became a contract. source: import (seen in a CRM upload, reminded until the contract
-- baseline is confirmed) or launch (already converted when 10.11.0 first ran, or in the very first CRM data: only the
-- relationship is kept, no reminder). Rows are only ever added.
CREATE TABLE IF NOT EXISTS opportunity_conversions (
    project_number TEXT PRIMARY KEY,
    seen_on TEXT NOT NULL,
    source TEXT NOT NULL CHECK (source IN ('import', 'launch')),
    import_log_id INTEGER,
    created_at TEXT NOT NULL
);

-- D94: each time a project's budget alert level differs from the last one recorded for its stage, one row: what it
-- was, what it became, the line crossed, and the budget-basis person-days, budget and utilization at that moment.
CREATE TABLE IF NOT EXISTS budget_alert_events (
    event_id TEXT PRIMARY KEY,
    project_number TEXT NOT NULL,
    stage TEXT NOT NULL CHECK (stage IN ('opportunity', 'contract')),
    level TEXT NOT NULL CHECK (level IN ('none', 'attention', 'high', 'over')),
    previous_level TEXT CHECK (previous_level IS NULL OR previous_level IN ('none', 'attention', 'high', 'over')),
    threshold_percent TEXT,
    used_person_days TEXT,
    budget_person_days TEXT,
    utilization_percent TEXT,
    trigger TEXT NOT NULL,
    recorded_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_budget_alert_events_project
    ON budget_alert_events(project_number, stage, recorded_at);

CREATE TABLE IF NOT EXISTS time_entries (
    external_id TEXT PRIMARY KEY,
    project_number TEXT NOT NULL,
    employee_id TEXT NOT NULL,
    employee_name TEXT NOT NULL,
    work_date TEXT NOT NULL,
    hours TEXT NOT NULL,
    overtime_hours TEXT NOT NULL DEFAULT '0.00',
    approved_hours TEXT NOT NULL,
    approval_status TEXT NOT NULL
        CHECK (approval_status IN ('draft', 'submitted', 'approved', 'rejected')),
    work_content TEXT NOT NULL,
    source_updated_at TEXT NOT NULL,
    imported_at TEXT NOT NULL,
    source_status TEXT,
    missing_since TEXT
);

-- D88: every change an Excel import made to a time entry's OA workflow status (流程状态).
CREATE TABLE IF NOT EXISTS time_entry_status_changes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    external_id TEXT NOT NULL,
    project_number TEXT NOT NULL,
    employee_name TEXT NOT NULL,
    work_date TEXT NOT NULL,
    change_kind TEXT NOT NULL CHECK (change_kind IN ('status', 'missing', 'reappeared')),
    from_status TEXT NOT NULL,
    to_status TEXT NOT NULL,
    from_text TEXT,
    to_text TEXT,
    changed_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_time_project_date
    ON time_entries(project_number, work_date DESC);

CREATE INDEX IF NOT EXISTS idx_time_employee_date
    ON time_entries(employee_name, work_date DESC);

-- Date-leading indexes serve monthly/range monitoring without scanning every
-- employee or project first.  The existing indexes remain useful for a known
-- employee/project across a long time range.
CREATE INDEX IF NOT EXISTS idx_time_date_employee_project
    ON time_entries(work_date, employee_name, project_number);

CREATE INDEX IF NOT EXISTS idx_time_date_project
    ON time_entries(work_date, project_number);

CREATE TABLE IF NOT EXISTS worktime_baseline_config (
    config_id TEXT PRIMARY KEY DEFAULT 'default',
    standard_work_days_per_year TEXT NOT NULL DEFAULT '230.00',
    standard_hours_per_day TEXT NOT NULL DEFAULT '8.00',
    annual_baseline_hours TEXT NOT NULL DEFAULT '1840.00',
    effective_baseline_hours TEXT NOT NULL DEFAULT '1564.00',
    monthly_baseline_hours TEXT NOT NULL DEFAULT '153.00',
    quarterly_baseline_hours TEXT NOT NULL DEFAULT '460.00',
    minimum_utilization_percent TEXT NOT NULL DEFAULT '75.00',
    excellent_utilization_percent TEXT NOT NULL DEFAULT '90.00',
    attention_utilization_percent TEXT NOT NULL DEFAULT '60.00',
    overload_utilization_percent TEXT NOT NULL DEFAULT '100.00',
    budget_attention_percent TEXT NOT NULL DEFAULT '80.00',
    budget_high_risk_percent TEXT NOT NULL DEFAULT '90.00',
    opportunity_budget_attention_percent TEXT NOT NULL DEFAULT '60.00',
    opportunity_budget_high_risk_percent TEXT NOT NULL DEFAULT '80.00',
    small_order_person_days TEXT NOT NULL DEFAULT '20.00',
    default_tax_rate_percent TEXT NOT NULL DEFAULT '6.00',
    default_target_margin_percent TEXT NOT NULL DEFAULT '30.00',
    cost_ahead_warning_points TEXT NOT NULL DEFAULT '20.00',
    overtime_share_attention_percent TEXT NOT NULL DEFAULT '20.00',
    overload_consecutive_months TEXT NOT NULL DEFAULT '2',
    max_concurrent_projects TEXT NOT NULL DEFAULT '4',
    backlog_coverage_percent TEXT NOT NULL DEFAULT '50.00',
    plan_lag_tolerance_points TEXT NOT NULL DEFAULT '5.00',
    control_cost_exceeded_projects TEXT NOT NULL DEFAULT '2',
    forecast_min_history_months TEXT NOT NULL DEFAULT '12',
    forecast_min_person_months TEXT NOT NULL DEFAULT '600',
    forecast_mae_improvement_percent TEXT NOT NULL DEFAULT '20.00',
    forecast_min_auc TEXT NOT NULL DEFAULT '0.75',
    forecast_max_calibration_error TEXT NOT NULL DEFAULT '0.05',
    ai_proposal_pending_days TEXT NOT NULL DEFAULT '7',
    ai_finding_valid_days TEXT NOT NULL DEFAULT '30',
    notes TEXT,
    updated_at TEXT NOT NULL
);

-- AI suggestions written back after a person approves them (requirements baseline D51-D55, ontology 8.6.0).
-- A proposal is a candidate (pending -> approved / rejected / expired / superseded); an approved one becomes a
-- management intervention, an AI risk flag or an AI strategy note. basis_json holds the system facts it rests on,
-- rechecked every hour; dedupe_key keeps one item per subject + kind + facts.
CREATE TABLE IF NOT EXISTS ai_proposals (
    proposal_id TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('intervention', 'riskFlag', 'strategyNote')),
    project_number TEXT,
    category TEXT,
    proposed_category TEXT,
    title TEXT NOT NULL,
    detail TEXT,
    basis_json TEXT NOT NULL,
    parameters_json TEXT NOT NULL DEFAULT '{}',
    dedupe_key TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'assistant',
    source_ref TEXT,
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'approved', 'rejected', 'expired', 'superseded')),
    submitted_by TEXT NOT NULL,
    submitted_at TEXT NOT NULL,
    expires_on TEXT NOT NULL,
    decided_by TEXT,
    decided_at TEXT,
    decision_note TEXT,
    result_id TEXT,
    basis_holds INTEGER NOT NULL DEFAULT 1,
    basis_note TEXT,
    checked_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_ai_proposals_status ON ai_proposals(status, dedupe_key);

CREATE TABLE IF NOT EXISTS ai_risk_flags (
    flag_id TEXT PRIMARY KEY,
    project_number TEXT NOT NULL,
    title TEXT NOT NULL,
    detail TEXT,
    basis_json TEXT NOT NULL,
    dedupe_key TEXT NOT NULL,
    proposal_id TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'closed', 'expired', 'superseded')),
    approved_by TEXT NOT NULL,
    approved_at TEXT NOT NULL,
    valid_until TEXT NOT NULL,
    closed_by TEXT,
    closed_at TEXT,
    closed_reason TEXT,
    basis_holds INTEGER NOT NULL DEFAULT 1,
    basis_note TEXT,
    checked_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_ai_risk_flags_project ON ai_risk_flags(project_number, status);

CREATE TABLE IF NOT EXISTS ai_strategy_notes (
    note_id TEXT PRIMARY KEY,
    category TEXT NOT NULL,
    proposed_category TEXT,
    title TEXT NOT NULL,
    detail TEXT,
    basis_json TEXT NOT NULL,
    dedupe_key TEXT NOT NULL,
    proposal_id TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'closed', 'expired', 'superseded')),
    approved_by TEXT NOT NULL,
    approved_at TEXT NOT NULL,
    valid_until TEXT NOT NULL,
    closed_by TEXT,
    closed_at TEXT,
    closed_reason TEXT,
    basis_holds INTEGER NOT NULL DEFAULT 1,
    basis_note TEXT,
    checked_at TEXT
);

-- Load forecast model versions (requirements baseline D46-D48): one row per monthly training, with the backtest,
-- the gates it was judged against and which outputs passed. The model itself is kept only when an output passed.
CREATE TABLE IF NOT EXISTS load_forecast_models (
    version INTEGER PRIMARY KEY AUTOINCREMENT,
    trained_at TEXT NOT NULL,
    data_cutoff_month TEXT NOT NULL,
    target_month TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('active', 'not_enabled', 'insufficient_data')),
    history_months INTEGER NOT NULL,
    person_months INTEGER NOT NULL,
    sample_count INTEGER NOT NULL,
    backtest_json TEXT NOT NULL DEFAULT '{}',
    outputs_json TEXT NOT NULL DEFAULT '{}',
    thresholds_json TEXT NOT NULL DEFAULT '{}',
    features_json TEXT NOT NULL DEFAULT '[]',
    library_json TEXT NOT NULL DEFAULT '{}',
    data_fingerprint TEXT NOT NULL DEFAULT '',
    model_blob BLOB,
    notes TEXT,
    actor TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS milestones (
    milestone_id TEXT PRIMARY KEY,
    project_number TEXT NOT NULL,
    sequence_no INTEGER,
    name TEXT NOT NULL,
    planned_date TEXT NOT NULL,
    planned_start TEXT,
    planned_end TEXT,
    completed_date TEXT,
    status TEXT NOT NULL DEFAULT 'planned'
        CHECK (status IN ('planned', 'in_progress', 'completed', 'blocked')),
    owner TEXT,
    deliverable TEXT,
    is_payment_node INTEGER NOT NULL DEFAULT 0,
    payment_node_id TEXT,
    confirmed_by TEXT,
    confirmed_at TEXT,
    notes TEXT,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_milestone_project
    ON milestones(project_number, planned_date);

CREATE TABLE IF NOT EXISTS payment_nodes (
    payment_node_id TEXT PRIMARY KEY,
    project_number TEXT NOT NULL,
    name TEXT NOT NULL,
    planned_date TEXT NOT NULL,
    planned_amount TEXT NOT NULL,
    actual_date TEXT,
    actual_amount TEXT NOT NULL DEFAULT '0.00',
    status TEXT NOT NULL DEFAULT 'planned'
        CHECK (status IN ('planned', 'invoiced', 'partially_paid', 'paid')),
    -- D71: when a node is partly received, the date the shortfall is expected.
    remaining_due_date TEXT,
    notes TEXT,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_payment_project
    ON payment_nodes(project_number, planned_date);

-- Contract payment terms are deliberately separate from payment events.  At
-- project initialization a contract normally defines a ratio, clause and
-- amount, but has no calendar date yet.  A date-bound payment event is only
-- created after the term is associated with a project milestone.
CREATE TABLE IF NOT EXISTS payment_terms (
    payment_term_id TEXT PRIMARY KEY,
    project_number TEXT NOT NULL,
    name TEXT NOT NULL,
    payment_ratio TEXT,
    planned_amount TEXT NOT NULL,
    notes TEXT,
    linked_milestone_id TEXT UNIQUE,
    payment_node_id TEXT UNIQUE,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_payment_term_project
    ON payment_terms(project_number, linked_milestone_id);

CREATE TABLE IF NOT EXISTS interventions (
    intervention_id TEXT PRIMARY KEY,
    project_number TEXT NOT NULL,
    title TEXT NOT NULL,
    intervention_type TEXT NOT NULL DEFAULT 'management',
    status TEXT NOT NULL DEFAULT 'open'
        CHECK (status IN ('open', 'in_progress', 'closed')),
    owner TEXT,
    due_date TEXT,
    notes TEXT,
    updated_at TEXT NOT NULL,
    source_proposal_id TEXT,
    conclusion TEXT
);

CREATE INDEX IF NOT EXISTS idx_intervention_project
    ON interventions(project_number, status);

CREATE TABLE IF NOT EXISTS users (
    username TEXT PRIMARY KEY,
    password_hash TEXT NOT NULL,
    is_admin INTEGER NOT NULL DEFAULT 0,
    permissions_json TEXT NOT NULL DEFAULT '[]',
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

-- PM Assistant audit (requirements baseline D17): question, tools and suggestions; the answer is not kept.
CREATE TABLE IF NOT EXISTS assistant_log (
    log_id TEXT PRIMARY KEY,
    actor TEXT NOT NULL,
    question TEXT NOT NULL,
    tools_json TEXT NOT NULL DEFAULT '[]',
    suggestions_json TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL CHECK (status IN ('succeeded', 'failed')),
    message TEXT,
    created_at TEXT NOT NULL
);

-- PM Assistant conversations (requirements baseline D50, amends D17): each user's own questions and answers, kept until
-- that user deletes them; only the owner can read them. The audit log above still keeps no answers.
CREATE TABLE IF NOT EXISTS assistant_conversations (
    conversation_id TEXT PRIMARY KEY,
    owner TEXT NOT NULL,
    title TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_assistant_conversations_owner ON assistant_conversations(owner, updated_at);

CREATE TABLE IF NOT EXISTS assistant_messages (
    message_id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES assistant_conversations(conversation_id) ON DELETE CASCADE,
    seq INTEGER NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
    content TEXT NOT NULL,
    sources_json TEXT NOT NULL DEFAULT '[]',
    suggestions_json TEXT NOT NULL DEFAULT '[]',
    model TEXT,
    created_at TEXT NOT NULL,
    UNIQUE (conversation_id, seq)
);

CREATE TABLE IF NOT EXISTS auth_sessions (
    token_hash TEXT PRIMARY KEY,
    username TEXT NOT NULL REFERENCES users(username) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_auth_sessions_username
    ON auth_sessions(username);

CREATE TABLE IF NOT EXISTS ontology_action_log (
    log_id TEXT PRIMARY KEY,
    action_type TEXT NOT NULL,
    object_type TEXT NOT NULL,
    object_pk TEXT NOT NULL,
    parameters_json TEXT NOT NULL,
    edits_json TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL CHECK (status IN ('succeeded', 'rejected', 'failed')),
    message TEXT,
    actor TEXT NOT NULL,
    channel TEXT NOT NULL DEFAULT 'ontology',
    executed_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ontology_action_log_object
    ON ontology_action_log(object_type, object_pk, executed_at DESC);

CREATE TABLE IF NOT EXISTS opportunity_outcomes (
    project_code TEXT PRIMARY KEY,
    outcome TEXT NOT NULL CHECK (outcome IN ('lost', 'abandoned')),
    reason TEXT NOT NULL,
    outcome_date TEXT NOT NULL,
    notes TEXT,
    recorded_by TEXT NOT NULL,
    recorded_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS investment_settings (
    config_id TEXT PRIMARY KEY DEFAULT 'default',
    standard_person_day_cost TEXT,
    stall_days INTEGER NOT NULL DEFAULT 90,
    lost_statuses_json TEXT NOT NULL DEFAULT '["失败", "失效", "丢单", "输单", "关闭", "放弃"]',
    internal_codes_json TEXT NOT NULL DEFAULT '["TSG999"]',
    no_workload_categories_json TEXT NOT NULL DEFAULT '["INFOR软件销售", "硬件系统销售", "其他软件销售", "ISL软件维护费"]',
    updated_at TEXT NOT NULL
);

INSERT OR IGNORE INTO worktime_baseline_config(config_id, notes, updated_at)
VALUES ('default', '默认工时基线参数，可在页面人工维护。', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'));

INSERT OR IGNORE INTO investment_settings(config_id, updated_at)
VALUES ('default', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'));

CREATE TABLE IF NOT EXISTS ontology_dataset_versions (
    dataset TEXT PRIMARY KEY,
    version INTEGER NOT NULL DEFAULT 0,
    changed_at TEXT
);

CREATE TABLE IF NOT EXISTS ontology_versions (
    version TEXT PRIMARY KEY,
    checksum TEXT NOT NULL,
    api_name TEXT NOT NULL,
    display_name TEXT NOT NULL,
    description TEXT,
    documents_json TEXT NOT NULL,
    registered_at TEXT NOT NULL,
    last_activated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS api_request_metrics (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    endpoint TEXT NOT NULL,
    method TEXT NOT NULL,
    status_code INTEGER NOT NULL,
    duration_ms REAL NOT NULL,
    returned_rows INTEGER,
    is_import INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_api_request_metrics_endpoint_created
    ON api_request_metrics(endpoint, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_api_request_metrics_import_created
    ON api_request_metrics(is_import, created_at DESC);
"""


# Physical datasets that back ontology objects.  Every write to one of these
# tables bumps its version through a trigger, so the ontology object index can
# detect staleness no matter which code path (import, action, legacy API)
# changed the data.
# Operating-policy parameters added after the first release; migrations add any that are missing.
POLICY_COLUMN_DEFAULTS = {
    "budget_attention_percent": "80.00",
    "budget_high_risk_percent": "90.00",
    "opportunity_budget_attention_percent": "60.00",  # D112 (was 70 / 90, D92)
    "opportunity_budget_high_risk_percent": "80.00",
    "small_order_person_days": "20.00",  # D110
    "default_tax_rate_percent": "6.00",
    "default_target_margin_percent": "30.00",
    "cost_ahead_warning_points": "20.00",
    "overtime_share_attention_percent": "20.00",
    "overload_consecutive_months": "2",
    "max_concurrent_projects": "4",
    "backlog_coverage_percent": "50.00",
    "plan_lag_tolerance_points": "5.00",
    "control_cost_exceeded_projects": "2",
    "forecast_min_history_months": "12",
    "forecast_min_person_months": "600",
    "forecast_mae_improvement_percent": "20.00",
    "forecast_min_auc": "0.75",
    "forecast_max_calibration_error": "0.05",
    "ai_proposal_pending_days": "7",
    "ai_finding_valid_days": "30",
}

PROJECT_ECONOMICS_COLUMNS = (
    "contract_person_day_rate", "tax_rate_percent", "external_procurement_amount",
    "commercial_expense_amount", "target_gross_margin_percent", "target_margin_reason",
    "remaining_person_days_estimate", "remaining_estimate_updated_at",
)

DEFAULT_NO_WORKLOAD_CATEGORIES_JSON = '["INFOR软件销售", "硬件系统销售", "其他软件销售", "ISL软件维护费"]'
DEFAULT_LOST_STATUSES_JSON = '["失败", "失效", "丢单", "输单", "关闭", "放弃"]'

# Logical delete (requirements baseline D6, ontology 7.6.0): deleting one of these marks the row with
# deleted_at/deleted_by and keeps it. Every read of these tables -- the ontology's ctx.table and the
# repository's project data and lookups -- filters with ACTIVE_ROW, so a deleted row takes part in nothing.
LOGICALLY_DELETED = frozenset({"milestones", "payment_nodes", "payment_terms"})
ACTIVE_ROW = "deleted_at IS NULL"


def active_filter(table: str) -> str:
    """The WHERE condition (or "1=1") that keeps only live rows of ``table``."""
    return ACTIVE_ROW if table in LOGICALLY_DELETED else "1=1"


OBJECT_DATASETS = (
    "records",
    "crm_import_logs",
    "finance_receivables",
    "finance_receivable_imports",
    "finance_owner_map",
    "finance_dropped_reviews",
    "finance_invoice_assignments",
    "project_cost_imports",
    "project_costs",
    "project_effort_estimates",
    "payment_receipts",
    "payment_shortfall_changes",
    "project_settings",
    "project_baseline_changes",
    "opportunity_conversions",
    "budget_alert_events",
    "time_entries",
    "milestones",
    "payment_nodes",
    "interventions",
    "opportunity_outcomes",
    "investment_settings",
    "payment_terms",
    "worktime_baseline_config",
    "annual_operating_plans",
    "operating_costs",
    "crm_receipt_changes",
    "project_commission_marks",
    "load_forecast_models",
    "ai_proposals",
    "ai_risk_flags",
    "ai_strategy_notes",
)


def _dataset_trigger_sql() -> str:
    statements = []
    for dataset in OBJECT_DATASETS:
        statements.append(
            f"INSERT OR IGNORE INTO ontology_dataset_versions(dataset, version) VALUES ('{dataset}', 0);"
        )
        for operation in ("INSERT", "UPDATE", "DELETE"):
            statements.append(
                f"""
CREATE TRIGGER IF NOT EXISTS trg_dataset_version_{dataset}_{operation.lower()}
AFTER {operation} ON {dataset}
BEGIN
    UPDATE ontology_dataset_versions
    SET version = version + 1, changed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE dataset = '{dataset}';
END;"""
            )
    # Switching the active CRM snapshot changes which records are visible.
    for operation in ("INSERT", "UPDATE"):
        statements.append(
            f"""
CREATE TRIGGER IF NOT EXISTS trg_dataset_version_active_snapshot_{operation.lower()}
AFTER {operation} ON service_state
WHEN NEW.key = 'active_snapshot_id'
BEGIN
    UPDATE ontology_dataset_versions
    SET version = version + 1, changed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE dataset = 'records';
END;"""
        )
    return "\n".join(statements)


class Database:
    def __init__(self, path: Path):
        self.path = path

    @contextmanager
    def connect(self) -> Iterator[sqlite3.Connection]:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        connection = sqlite3.connect(self.path, timeout=30)
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA foreign_keys = ON")
        # Make concurrent browser reads wait briefly for an import transaction
        # instead of immediately returning "database is locked".
        connection.execute("PRAGMA busy_timeout = 5000")
        try:
            yield connection
        finally:
            connection.close()

    def initialize(self) -> None:
        with self.connect() as connection:
            connection.executescript(SCHEMA)
            self._migrate(connection)
            connection.executescript(_dataset_trigger_sql())

    def _migrate(self, connection: sqlite3.Connection) -> None:
        """Apply additive migrations for databases created by earlier MVP builds."""
        payment_columns = {row["name"] for row in connection.execute("PRAGMA table_info(payment_nodes)").fetchall()}
        if payment_columns and "remaining_due_date" not in payment_columns:
            connection.execute("ALTER TABLE payment_nodes ADD COLUMN remaining_due_date TEXT")  # D71
        milestone_columns = {
            row["name"]
            for row in connection.execute("PRAGMA table_info(milestones)").fetchall()
        }
        additions = {
            "sequence_no": "INTEGER",
            "planned_start": "TEXT",
            "planned_end": "TEXT",
            "deliverable": "TEXT",
            "is_payment_node": "INTEGER NOT NULL DEFAULT 0",
            "payment_node_id": "TEXT",
            "confirmed_by": "TEXT",
            "confirmed_at": "TEXT",
        }
        for name, definition in additions.items():
            if name not in milestone_columns:
                connection.execute(
                    f"ALTER TABLE milestones ADD COLUMN {name} {definition}"
                )
        record_columns = {
            row["name"]
            for row in connection.execute("PRAGMA table_info(records)").fetchall()
        }
        record_additions = {
            "sales_stage": "TEXT",
            "source_updated_at": "TEXT",
        }
        for name, definition in record_additions.items():
            if name not in record_columns:
                connection.execute(f"ALTER TABLE records ADD COLUMN {name} {definition}")
        connection.execute(
            "CREATE INDEX IF NOT EXISTS idx_records_snapshot_stage "
            "ON records(snapshot_id, sales_stage)"
        )
        connection.execute(
            "CREATE INDEX IF NOT EXISTS idx_records_snapshot_source_updated "
            "ON records(snapshot_id, source_updated_at DESC, id ASC)"
        )
        connection.execute(
            "UPDATE milestones SET planned_end = planned_date WHERE planned_end IS NULL"
        )
        time_entry_columns = {
            row["name"]
            for row in connection.execute("PRAGMA table_info(time_entries)").fetchall()
        }
        if "overtime_hours" not in time_entry_columns:
            connection.execute(
                "ALTER TABLE time_entries ADD COLUMN overtime_hours TEXT NOT NULL DEFAULT '0.00'"
            )
        if "source_status" not in time_entry_columns:  # D88: the Excel 流程状态 as written; null for older imports
            connection.execute("ALTER TABLE time_entries ADD COLUMN source_status TEXT")
        if "missing_since" not in time_entry_columns:  # D88: 流程中 but no longer in the latest export
            connection.execute("ALTER TABLE time_entries ADD COLUMN missing_since TEXT")
        baseline_columns = {
            row["name"]
            for row in connection.execute("PRAGMA table_info(worktime_baseline_config)").fetchall()
        }
        if "overload_utilization_percent" not in baseline_columns:
            connection.execute(
                "ALTER TABLE worktime_baseline_config ADD COLUMN "
                "overload_utilization_percent TEXT NOT NULL DEFAULT '100.00'"
            )
        for name, default in POLICY_COLUMN_DEFAULTS.items():
            if name not in baseline_columns:
                connection.execute(
                    f"ALTER TABLE worktime_baseline_config ADD COLUMN {name} TEXT NOT NULL DEFAULT '{default}'"
                )
        plan_columns = {row["name"] for row in connection.execute("PRAGMA table_info(annual_operating_plans)").fetchall()}
        if "collection_target" in plan_columns and "revenue_target" not in plan_columns:
            # 9.0.0 (D69): the revenue target is entered 不含税 (回款 ÷ (1 + VAT)); the number entered is kept as is.
            connection.execute("ALTER TABLE annual_operating_plans RENAME COLUMN collection_target TO revenue_target")
        intervention_columns = {
            row["name"] for row in connection.execute("PRAGMA table_info(interventions)").fetchall()
        }
        for table in ("ai_proposals", "ai_strategy_notes"):
            # 8.7.0 (D56): the category the model proposed when no existing one fits (submitted as 其他).
            if "proposed_category" not in {row["name"] for row in connection.execute(f"PRAGMA table_info({table})").fetchall()}:
                connection.execute(f"ALTER TABLE {table} ADD COLUMN proposed_category TEXT")
        # 8.9.1 (D66): 「被新提交的建议 X 取代」 read like a failed check; it was a resubmission of the same proposal.
        connection.execute(
            "UPDATE ai_proposals SET decision_note = '同一项目、同类、引用相同依据的提案再次提交，已由新提案 ' || "
            "substr(decision_note, 9, length(decision_note) - 11) || ' 替换；本条未经审批，与依据复核无关' "
            "WHERE status = 'superseded' AND decision_note LIKE '被新提交的建议 % 取代'"
        )
        for table in ("ai_risk_flags", "ai_strategy_notes"):
            connection.execute(
                f"UPDATE {table} SET closed_reason = '同类、引用相同依据的新结论 ' || "
                "substr(closed_reason, 7, length(closed_reason) - 9) || ' 已批准，替换本条' "
                "WHERE status = 'superseded' AND closed_reason LIKE '被新批准的 % 取代'"
            )
        if "conclusion" not in intervention_columns:
            # 8.8.0 (D63): what was done, written when the intervention is closed.
            connection.execute("ALTER TABLE interventions ADD COLUMN conclusion TEXT")
        if "source_proposal_id" not in intervention_columns:
            # 8.6.0 (D51): an intervention opened by approving an AI suggestion remembers the suggestion.
            connection.execute("ALTER TABLE interventions ADD COLUMN source_proposal_id TEXT")
        settings_columns = {
            row["name"] for row in connection.execute("PRAGMA table_info(project_settings)").fetchall()
        }
        for name in PROJECT_ECONOMICS_COLUMNS:
            if name not in settings_columns:
                connection.execute(f"ALTER TABLE project_settings ADD COLUMN {name} TEXT")
        # Customer names imported before the CRM bracket pair was dropped (〖TPL〗 → TPL).
        for row in connection.execute(
            "SELECT id, customer FROM records WHERE customer LIKE '〖%' OR customer LIKE '【%' "
            "OR customer LIKE '[%' OR customer LIKE '〔%'"
        ).fetchall():
            cleaned = customer_name(row["customer"])
            if cleaned != row["customer"]:
                connection.execute("UPDATE records SET customer = ? WHERE id = ?", (cleaned, row["id"]))
        # 「失效」 opportunities are closed like 「失败」 ones.  Only rows still on the
        # previous built-in default are upgraded, so a customised list is kept.
        connection.execute(
            "UPDATE investment_settings SET lost_statuses_json = ? WHERE lost_statuses_json = ?",
            (DEFAULT_LOST_STATUSES_JSON, '["失败", "丢单", "输单", "关闭", "放弃"]'),
        )
        # Accelerates the non-destructive semantic duplicate check performed
        # for Excel imports.  Existing historical data is deliberately kept;
        # cleanup requires an explicit, backed-up user operation.
        connection.execute(
            """
            CREATE INDEX IF NOT EXISTS idx_xlsx_time_entries_semantic_lookup
            ON time_entries(
                employee_id, project_number, work_date, hours,
                overtime_hours, work_content
            )
            """
        )
        payment_columns = {
            row["name"]
            for row in connection.execute("PRAGMA table_info(payment_nodes)").fetchall()
        }
        if "payment_term_id" not in payment_columns:
            connection.execute("ALTER TABLE payment_nodes ADD COLUMN payment_term_id TEXT")
        # Annual plan metrics (7.10.0, D26): the operating cost target.
        plan_columns = {row["name"] for row in connection.execute("PRAGMA table_info(annual_operating_plans)").fetchall()}
        if "operating_cost_target" not in plan_columns:
            connection.execute("ALTER TABLE annual_operating_plans ADD COLUMN operating_cost_target TEXT")
        # Roles and data scope (7.7.0): every account has a role and, for a project manager, the name that
        # matches Project.projectManager. Accounts created before have no role ("未设角色", all projects).
        user_columns = {row["name"] for row in connection.execute("PRAGMA table_info(users)").fetchall()}
        for name in ("role", "person_name"):
            if name not in user_columns:
                connection.execute(f"ALTER TABLE users ADD COLUMN {name} TEXT")
        connection.execute("UPDATE users SET role = 'admin' WHERE is_admin = 1 AND role IS NULL")
        for table in sorted(LOGICALLY_DELETED):
            columns = {row["name"] for row in connection.execute(f"PRAGMA table_info({table})").fetchall()}
            for name in ("deleted_at", "deleted_by"):
                if name not in columns:
                    connection.execute(f"ALTER TABLE {table} ADD COLUMN {name} TEXT")
        settings_columns = {row["name"] for row in connection.execute("PRAGMA table_info(investment_settings)").fetchall()}
        if "no_workload_categories_json" not in settings_columns:  # D108
            connection.execute("ALTER TABLE investment_settings ADD COLUMN no_workload_categories_json TEXT NOT NULL "
                               f"DEFAULT '{DEFAULT_NO_WORKLOAD_CATEGORIES_JSON}'")
        cost_columns = {row["name"] for row in connection.execute("PRAGMA table_info(project_costs)").fetchall()}
        if "cost_entered" not in cost_columns:  # D102
            connection.execute("ALTER TABLE project_costs ADD COLUMN cost_entered INTEGER NOT NULL DEFAULT 1")
        # D104: a correction (negative amount) is a receipt source; tables made under 10.8.0 lack it in their CHECK.
        receipt_sql = connection.execute(
            "SELECT sql FROM sqlite_master WHERE type='table' AND name='payment_receipts'").fetchone()
        if receipt_sql and "'correction'" not in receipt_sql["sql"]:
            create = receipt_sql["sql"].replace("'migrated')", "'migrated', 'correction')").replace(
                "payment_receipts", "payment_receipts_new", 1)
            connection.execute(create)
            connection.execute("INSERT INTO payment_receipts_new SELECT * FROM payment_receipts")
            connection.execute("DROP TABLE payment_receipts")
            connection.execute("ALTER TABLE payment_receipts_new RENAME TO payment_receipts")
            connection.execute("CREATE INDEX IF NOT EXISTS idx_payment_receipts_node ON payment_receipts(payment_node_id, received_on)")
        receipt_columns = {row["name"] for row in connection.execute("PRAGMA table_info(payment_receipts)").fetchall()}
        if "finance_invoice_key" not in receipt_columns:  # D105
            connection.execute("ALTER TABLE payment_receipts ADD COLUMN finance_invoice_key TEXT")
        # D103: nodes received before receipts were kept get one record for what they hold (only the total and the
        # latest date were stored). Idempotent: a node with any receipt record is left alone.
        connection.execute(
            """
            INSERT INTO payment_receipts (receipt_id, payment_node_id, project_number, amount, received_on, source,
                shortfall_after, confirmed_by, confirmed_at, notes)
            SELECT 'rcpt_migrated_' || n.payment_node_id, n.payment_node_id, n.project_number, n.actual_amount,
                COALESCE(n.actual_date, substr(n.updated_at, 1, 10)), 'migrated',
                CASE WHEN n.status = 'partially_paid'
                     THEN printf('%.2f', CAST(n.planned_amount AS REAL) - CAST(n.actual_amount AS REAL)) ELSE '0.00' END,
                '系统迁移', n.updated_at, '此前只保存累计金额与最近一次到账日期，分次明细不详'
            FROM payment_nodes n
            WHERE n.status IN ('paid', 'partially_paid') AND CAST(n.actual_amount AS REAL) > 0
              AND NOT EXISTS (SELECT 1 FROM payment_receipts r WHERE r.payment_node_id = n.payment_node_id)
            """
        )
        # One live payment node per payment term; a deleted node keeps its term id for tracing (7.6.0).
        term_index = (
            "CREATE UNIQUE INDEX idx_payment_nodes_term ON payment_nodes(payment_term_id) "
            "WHERE payment_term_id IS NOT NULL AND deleted_at IS NULL"
        )
        existing = connection.execute(
            "SELECT sql FROM sqlite_master WHERE type='index' AND name='idx_payment_nodes_term'"
        ).fetchone()
        if not existing or existing["sql"] != term_index:
            connection.execute("DROP INDEX IF EXISTS idx_payment_nodes_term")
            connection.execute(term_index)
        connection.commit()

    def dataset_versions(self) -> dict[str, int]:
        with self.connect() as connection:
            rows = connection.execute(
                "SELECT dataset, version FROM ontology_dataset_versions"
            ).fetchall()
        return {row["dataset"]: int(row["version"]) for row in rows}
    def record_api_metric(
        self,
        *,
        endpoint: str,
        method: str,
        status_code: int,
        duration_ms: float,
        returned_rows: int | None,
        is_import: bool,
        created_at: str,
    ) -> None:
        with self.connect() as connection:
            connection.execute(
                """
                INSERT INTO api_request_metrics(
                    endpoint, method, status_code, duration_ms, returned_rows,
                    is_import, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    endpoint,
                    method,
                    status_code,
                    duration_ms,
                    returned_rows,
                    int(is_import),
                    created_at,
                ),
            )
            connection.commit()

    def performance_summary(self, *, limit: int = 2000) -> dict[str, Any]:
        """Return recent endpoint timings without relying on SQLite extensions."""
        with self.connect() as connection:
            rows = connection.execute(
                """
                SELECT endpoint, method, status_code, duration_ms, returned_rows,
                       is_import, created_at
                FROM api_request_metrics
                ORDER BY id DESC
                LIMIT ?
                """,
                (limit,),
            ).fetchall()
        grouped: dict[tuple[str, str, int], list[sqlite3.Row]] = {}
        for row in rows:
            grouped.setdefault((row["endpoint"], row["method"], row["is_import"]), []).append(row)
        endpoints = []
        for (endpoint, method, is_import), samples in sorted(grouped.items()):
            durations = sorted(float(row["duration_ms"]) for row in samples)
            row_counts = [int(row["returned_rows"]) for row in samples if row["returned_rows"] is not None]
            endpoints.append(
                {
                    "endpoint": endpoint,
                    "method": method,
                    "sample_count": len(samples),
                    "p50_ms": _percentile(durations, 0.50),
                    "p95_ms": _percentile(durations, 0.95),
                    "max_ms": round(durations[-1], 2),
                    "average_returned_rows": round(sum(row_counts) / len(row_counts), 2) if row_counts else None,
                    "error_count": sum(row["status_code"] >= 400 for row in samples),
                    "is_import": bool(is_import),
                    "latest_at": max(row["created_at"] for row in samples),
                }
            )
        return {"sample_limit": limit, "sample_count": len(rows), "endpoints": endpoints}


    def active_snapshot_id(self) -> int | None:
        with self.connect() as connection:
            row = connection.execute(
                "SELECT value FROM service_state WHERE key = 'active_snapshot_id'"
            ).fetchone()
            return int(row["value"]) if row else None

    def save_snapshot(self, snapshot: dict[str, Any]) -> int:
        with self.connect() as connection:
            connection.execute("BEGIN IMMEDIATE")
            cursor = connection.execute(
                """
                INSERT INTO snapshots (
                    schema_version, source_updated_at, imported_at,
                    source_contract_count, source_opportunity_count,
                    output_contract_count, output_opportunity_count,
                    merged_opportunity_count, validation_json
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    snapshot["schema_version"],
                    snapshot["updated_at"],
                    snapshot["imported_at"],
                    snapshot["source_stats"]["contract_order"],
                    snapshot["source_stats"]["sales_opportunity"],
                    snapshot["output_stats"]["contract_order"],
                    snapshot["output_stats"]["sales_opportunity"],
                    snapshot["validation"]["merged_opportunities"],
                    json.dumps(snapshot["validation"], ensure_ascii=False),
                ),
            )
            snapshot_id = int(cursor.lastrowid)
            rows = []
            for item in snapshot["records"]:
                rows.append(
                    (
                        snapshot_id,
                        item["record_id"],
                        item["data_type"],
                        item.get("project_number"),
                        item["subject"],
                        item.get("customer"),
                        item.get("category"),
                        item.get("signed_at"),
                        _money_value(item.get("total_amount")),
                        _money_display(item.get("total_amount")),
                        _money_value(item.get("received_amount")),
                        _money_display(item.get("received_amount")),
                        _money_value(item.get("invoiced_amount")),
                        _money_display(item.get("invoiced_amount")),
                        item["owner"],
                        item.get("probability"),
                        item.get("sales_stage"),
                        item.get("status"),
                        item.get("source_updated_at"),
                        1 if item.get("merged_from_opportunity") else 0,
                        item["updated_at"],
                    )
                )
            connection.executemany(
                """
                INSERT INTO records (
                    snapshot_id, record_id, data_type, project_number, subject,
                    customer, category, signed_at,
                    total_amount, total_amount_display,
                    received_amount, received_amount_display,
                    invoiced_amount, invoiced_amount_display,
                    owner, probability, sales_stage, status, source_updated_at,
                    merged_from_opportunity, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                rows,
            )
            connection.execute(
                """
                INSERT INTO service_state(key, value) VALUES('active_snapshot_id', ?)
                ON CONFLICT(key) DO UPDATE SET value = excluded.value
                """,
                (str(snapshot_id),),
            )
            connection.commit()
            return snapshot_id

    def save_crm_import_log(
        self,
        *,
        snapshot_id: int,
        data_type: str,
        filename: str,
        parsed_rows: int,
        inserted_records: int,
        updated_records: int,
        unchanged_records: int,
        imported_at: str,
    ) -> dict[str, Any]:
        with self.connect() as connection:
            cursor = connection.execute(
                """
                INSERT INTO crm_import_logs (
                    snapshot_id, data_type, filename, parsed_rows,
                    inserted_records, updated_records, unchanged_records, imported_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    snapshot_id,
                    data_type,
                    filename,
                    parsed_rows,
                    inserted_records,
                    updated_records,
                    unchanged_records,
                    imported_at,
                ),
            )
            log_id = int(cursor.lastrowid)
            connection.commit()
        return {
            "log_id": log_id,
            "snapshot_id": snapshot_id,
            "data_type": data_type,
            "filename": filename,
            "parsed_rows": parsed_rows,
            "inserted_records": inserted_records,
            "updated_records": updated_records,
            "unchanged_records": unchanged_records,
            "imported_at": imported_at,
        }


def _money_value(value: dict[str, str] | None) -> str | None:
    return value["amount"] if value else None


def _money_display(value: dict[str, str] | None) -> str | None:
    return value["display"] if value else None


def _percentile(values: list[float], percentile: float) -> float | None:
    if not values:
        return None
    index = max(0, min(len(values) - 1, math.ceil(len(values) * percentile) - 1))
    return round(values[index], 2)
