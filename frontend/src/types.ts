export type DataType = "contract_order" | "sales_opportunity";

export type MenuPermission = "projects" | "health" | "resource" | "crm" | "investment" | "department" | "employeeWorktime" | "sync" | "ontology" | "settings";

export type UserRole = "admin" | "pmo" | "department_head" | "project_manager" | "analyst";

export interface AuthenticatedUser {
  username: string;
  is_admin: boolean;
  permissions: MenuPermission[];
  is_active: boolean;
  // Roles and data scope (ontology 7.7.0); absent when authentication is disabled.
  role?: UserRole | null;
  role_label?: string;
  person_name?: string | null;
  data_scope?: "all" | "own";
}

export interface AuthSession {
  token: string;
  user: AuthenticatedUser;
  expires_at: string | null;
}

export interface ManagedUser extends AuthenticatedUser {
  created_at: string;
  updated_at: string;
}

export interface Money {
  amount: string;
  currency: "CNY";
  display: string;
}

export interface CrmRecord {
  record_id: string;
  data_type: DataType;
  project_number: string | null;
  subject: string;
  customer: string | null;
  category: string | null;
  signed_at: string | null;
  total_amount: Money | null;
  received_amount: Money | null;
  invoiced_amount: Money | null;
  owner: string;
  probability: number | null;
  sales_stage: string | null;
  status: string | null;
  source_updated_at: string | null;
  merged_from_opportunity: boolean;
  updated_at: string;
}

export interface ChinaHolidayCalendarDay {
  date: string;
  name: string;
  kind: "holiday" | "makeup_workday";
}

export interface ChinaHolidayCalendarResponse {
  data: ChinaHolidayCalendarDay[];
  meta: {
    available: boolean;
    stale: boolean;
    cached_at: string | null;
    source: string;
  };
}

export interface RecordsResponse {
  data: CrmRecord[];
  meta: {
    page_size: number;
    total_records: number;
    total_pages: number;
    next_cursor: string | null;
    schema_version: string;
    updated_at: string;
  };
  links: { self: string; next: string | null; previous: string | null };
}

// A write the assistant proposes (requirements baseline D16): pre-checked against the action's rules, never executed.
export interface PmAssistantSuggestion {
  actionType: string;
  displayName: string;
  parameters: Record<string, unknown>;
  reason?: string | null;
  valid: boolean;
  reasons: string[];
  /** submitAiProposal only (8.6.0): how each cited fact reads now, e.g. 「项目 SEY103 的预算使用率 ≥ 80（当前 85.0）」. */
  basisTexts?: string[];
  /** submitAiProposal only (8.7.0, D56): what the pre-check changed, e.g. an uncovered category submitted as 其他. */
  notes?: string[];
  /** submitAiProposal only (8.8.0): what became of this card — who submitted it when, and its decision. */
  submission?: CardSubmission;
}

export interface CardSubmission {
  proposalId: string;
  status: "pending" | "approved" | "rejected" | "expired" | "superseded";
  statusLabel: string;
  submittedBy: string;
  submittedAt: string;
  expiresOn: string;
  decidedBy: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
}

export interface PmAssistantResponse {
  answer: string;
  sources: string[];
  suggestions?: PmAssistantSuggestion[];
  model: string;
  /** Project review only: the checked result and the ontology facts it rests on. */
  review?: ProjectReview;
  facts?: string[];
}

export interface ProjectReview {
  conclusion: string;
  /** What the rules cannot say: relations between two or more ontology facts, each with the facts it rests on. */
  findings?: { text: string; evidence: string[] }[];
  /** The project's pending items (from the ontology, ranked); action is the model's suggestion, null when none passed the check. */
  items: { level: "高" | "中" | "低"; title: string; evidence: string; action: string | null }[];
  /** Suggested actions withheld because they cited dates, numbers or claims the facts do not support. */
  dropped: number;
  /** False when the model did not answer in the requested format; the conclusion then comes from the facts alone. */
  formatted: boolean;
}

export interface SyncStatus {
  status: "succeeded" | "failed" | "running" | "auth_required" | "never_run";
  last_success_at: string | null;
  next_scheduled_at: string;
  timezone: string;
  source_stats: Record<DataType, number>;
  output_stats: Record<DataType, number>;
  validation: {
    complete: boolean;
    merged_opportunities: number;
    cross_type_duplicate_project_ids: number;
    sync_mode?: "full" | "incremental";
    import_kind?: "manual_upload";
    import_data_type?: DataType;
    import_filename?: string;
    inserted_records?: number;
    updated_records?: number;
    deleted_records?: number;
    unchanged_records?: number;
  };
}

export interface CrmImportLog {
  log_id: number;
  snapshot_id: number;
  data_type: DataType;
  filename: string;
  parsed_rows: number;
  inserted_records: number;
  updated_records: number;
  unchanged_records: number;
  imported_at: string;
}

export interface CrmImportLogsResponse {
  data: CrmImportLog[];
  meta: {
    page: number;
    page_size: number;
    total_records: number;
    total_pages: number;
  };
}

export type ContractType = "construction" | "maintenance" | "open_ended" | "sales" | "unknown";
export type LifecycleStatus = "planned" | "active" | "on_hold" | "completed" | "closed";
export type RiskLevel = "healthy" | "warning" | "critical";

export interface CurrentMilestone {
  milestone_id: string;
  name: string;
  status: string;
  planned_start: string | null;
  planned_end: string;
  deadline: Deadline;
}

export interface PaymentSummary {
  total_nodes: number;
  paid_nodes: number;
  planned_amount: string;
  actual_amount: string;
  next_node: {
    payment_node_id: string;
    name: string;
    planned_date: string;
    planned_amount: string;
    status: string;
    /** D71: what is still missing on a partly received node. */
    shortfall_amount?: string | null;
    deadline: Deadline;
  } | null;
}

export interface TimeEntry {
  external_id: string;
  employee_name: string;
  work_date: string;
  hours: string;
  overtime_hours: string;
  approved_hours: string;
  approval_status: string;
  work_content: string;
  /** D88: the Excel 流程状态 as written (null: imported before it was kept, or the 导出明细 format). */
  source_status?: string | null;
  /** D88: 审批中 but the latest export no longer lists it — not counted until it is listed again. */
  missing_since?: string | null;
}

/** D88: the 流程状态 wording behind one person's 审批中 days. */
export interface PendingStatus {
  status: string | null;
  entry_count: number;
  first_date: string;
  last_date: string;
}

export interface MonthlyTimeEntries {
  month: string;
  entry_count: number;
  reported_hours: string;
  overtime_hours: string;
  approved_hours: string;
  confirmation_gap_hours: string;
  reported_person_days: string;
  /** D94: the month's person-days that count against the stage's budget (a contract's from its signing date). */
  budget_person_days?: string;
  overtime_person_days: string;
  approved_person_days: string;
  confirmation_gap_person_days: string;
  excluded_entry_count: number;
  excluded_person_days: string;
  entries: TimeEntry[];
}

export interface PmoResourceSummary {
  cost_basis: "人天";
  monetary_cost_available: boolean;
  participant_count: number;
  normal_person_days: string;
  overtime_person_days: string;
  reported_person_days: string;
  approved_person_days: string;
  confirmation_gap_person_days: string;
}

export interface PmoResourceRow {
  employee_name: string;
  employee_id: string | null;
  entry_count: number;
  active_day_count: number;
  active_month_count: number;
  normal_person_days: string;
  overtime_person_days: string;
  reported_person_days: string;
  approved_person_days: string;
  confirmation_gap_person_days: string;
  project_effort_share_percent: number;
  overtime_ratio_percent: number;
  monthly_average_person_days: string;
  pending_statuses?: PendingStatus[];
}

export type FinanceAgingBucket = "none" | "normal" | "doubtful" | "1_30" | "31_60" | "61_90" | "91_plus";
export const FINANCE_AGING_LABELS: Record<FinanceAgingBucket, string> = {
  none: "已结清", normal: "未到期", doubtful: "疑难（已计提坏账）", "1_30": "逾期 1–30 天", "31_60": "逾期 31–60 天", "61_90": "逾期 61–90 天", "91_plus": "逾期 91 天以上",
};

/** D75: one invoice line of finance's weekly report, as the project detail carries it. */
export interface FinanceReceivableLine {
  line_id: string;
  sheet: "receivable" | "bad_debt" | "received_not_invoiced";
  customer: string | null;
  project_code: string;
  project_numbers: string[];
  invoice_date: string | null;
  invoiced_amount: string | null;
  received_amount: string | null;
  outstanding_amount: string | null;
  overdue_amount: string | null;
  aging_bucket: FinanceAgingBucket;
  owner_name: string | null;
  notes: string | null;
  report_date: string;
}

export interface ProjectSummary {
  project_number: string;
  subject: string;
  customer: string | null;
  /** Imported CRM owner / signer, representing the salesperson. */
  sales_owner: string | null;
  owner: string | null;
  project_manager: string | null;
  master_category: "项目" | "商机" | "软件佣金";
  /** Corresponds to the imported contract/order CSV's “分类” field. */
  category: string | null;
  contract_type: ContractType;
  lifecycle_status: LifecycleStatus;
  status: LifecycleStatus;
  planned_start: string | null;
  planned_end: string | null;
  contract_count: number;
  opportunity_count: number;
  contract_value: string;
  crm_received_amount: string;
  /** 本体 Project.crmSyncPendingAmount（D44）：系统已确认到账但 CRM 尚未记录的金额；无财务权限时为 null。 */
  crm_sync_pending_amount: string | null;
  /** 本体 Project.crmReceiptCheck（D72）：系统确认与 CRM 回款比对；没有回款节点时为 null。只作提醒。 */
  crm_receipt_check?: "matched" | "crm_behind" | "system_behind" | null;
  /** 系统确认到账 − CRM 已回款（D72）；无财务权限时为 null。 */
  crm_receipt_difference?: string | null;
  /** 部分到账回款节点的缺口合计（D71）。 */
  payment_shortfall_amount?: string | null;
  overdue_payment_shortfalls?: number;
  /** 开口合同按已确认工作量结算，不以框架合同额计算回款比例。 */
  revenue_settlement_basis: "contract" | "workload";
  /** D81: 应收账款 = 已开票 − 已回款 (finance's 待收款项); 未开票 = 合同额 − 已开票; 合同未回款 = 合同额 − 已回款 (includes
   * 未开票). 已开票 means the work is done and invoiced — not revenue, not a receipt. A 开口合同 has no 未开票 / 合同未回款. */
  receivable_amount: string | null;
  unbilled_amount: string | null;
  contract_unpaid_amount: string | null;
  /** D75–D78: finance's latest weekly receivables report (null when the project is not in it). */
  finance_receivable_amount?: string | null;
  finance_overdue_amount?: string | null;
  finance_bad_debt_amount?: string | null;
  finance_aging_bucket?: FinanceAgingBucket | null;
  finance_receivable_check?: "matched" | "finance_higher" | "crm_higher" | null;
  finance_receivable_difference?: string | null;
  finance_report_date?: string | null;
  /** D83, D84: against finance's previous report. */
  finance_previous_report_date?: string | null;
  finance_previous_receivable_amount?: string | null;
  finance_week_change_amount?: string | null;
  finance_dropped_open?: number;
  received_amount: string;
  invoiced_amount: string;
  planned_person_days: string | null;
  budget_hours: string | null;
  actual_hours: string;
  actual_person_days: string;
  reported_hours: string;
  reported_person_days: string;
  customer_confirmed_hours: string;
  customer_confirmed_person_days: string;
  confirmation_gap_hours: string;
  confirmation_gap_person_days: string;
  budget_utilization: number | null;
  billable_person_days: string | null;
  milestone_total: number;
  milestone_completed: number;
  overdue_milestones: number;
  current_milestone: CurrentMilestone | null;
  payment_node_total: number;
  overdue_payment_nodes: number;
  payment_summary: PaymentSummary;
  payment_term_summary: Array<{
    name: string;
    payment_ratio: string | null;
    planned_amount: string;
    linked_milestone_id: string | null;
    payment_node_id: string | null;
    node_status: string | null;
    planned_date: string | null;
  }>;
  open_interventions: number;
  maintenance_complete: boolean;
  maintenance_reasons: string[];
  /** Every applicable maintenance requirement and whether it is met (ontology derivation maintenanceStatus). */
  maintenance_checklist?: Array<{ requirement: string; label: string; met: boolean; action: string; property: string | null; link: string | null }>;
  pending_todos: number;
  overdue_todos: number;
  next_todo: TodoEvent | null;
  anomaly_count: number;
  anomaly_alerts: Array<{
    code: string;
    severity: "critical" | "warning" | "info";
    title: string;
    detail: string;
    /** D105: FINANCE_INVOICE_AMBIGUOUS names the invoice a person has to assign. */
    invoice_key?: string;
    /** D103: FINANCE_RECEIPT_UNCONFIRMED names the node it belongs to. */
    payment_node_id?: string;
  }>;
  risk_level: RiskLevel;
  risk_reasons: string[];
}

/** D91: one baseline entry or change (a row of BaselineChange; raw columns). */
export interface BaselineChangeRow {
  change_id: string;
  batch_id: string;
  stage: "opportunity" | "contract" | null;
  kind: "established" | "changed" | "restated" | "overrun_accepted" | "migrated";
  field: string;
  old_value: string | null;
  new_value: string | null;
  reason: string | null;
  actor: string;
  changed_at: string;
  used_person_days?: string | null;
  utilization_percent?: string | null;
}

/** D94: a change of the budget alert level, as recorded. */
export interface BudgetAlertEventRow {
  event_id: string;
  stage: "opportunity" | "contract";
  level: BudgetAlertLevel;
  previous_level: BudgetAlertLevel | null;
  threshold_percent: string | null;
  used_person_days: string | null;
  budget_person_days: string | null;
  utilization_percent: string | null;
  trigger: string;
  recorded_at: string;
}

export type BudgetAlertLevel = "none" | "attention" | "high" | "over";

export interface ProjectDetail extends ProjectSummary {
  lifecycle_source?: "manual" | "contract_status" | "default" | null;
  /** D91–D94: budget stage and baseline. */
  budget_stage?: "opportunity" | "contract" | null;
  stage_reported_person_days?: string | null;
  opportunity_stage_person_days?: string | null;
  budget_basis_start?: string | null;
  budget_alert_level?: BudgetAlertLevel | null;
  overrun_pending?: boolean;
  overrun_accepted?: boolean;
  overrun_acceptance?: BaselineChangeRow | null;
  contract_baseline_pending?: boolean;
  baseline_stage?: "opportunity" | "contract" | null;
  baseline_change_count?: number;
  baseline_changes?: BaselineChangeRow[];
  budget_alert_events?: BudgetAlertEventRow[];
  /** D95–D101: finance's cost sheet, the two margins and the forecast; null when no cost sheet lists the project. */
  project_margin?: ProjectMargin | null;
  /** D102: whether finance has entered this project's costs; null until a cost sheet has been uploaded. */
  project_cost_status?: ProjectCostStatus | null;
  /** D75: the project's invoice lines in finance's latest weekly report. */
  finance_receivables?: FinanceReceivableLine[];
  /** D105: every invoice of the project over the stored reports, with the payment node it belongs to. */
  finance_invoices?: FinanceInvoice[];
  /** D83–D85: this project's invoices against the previous report, and invoices that left it still owing. */
  finance_week_change?: import("./finance/weekModel").ProjectWeekChange | null;
  /** Why it is 软件佣金 (D70): "subject" = every contract subject names 佣金, "manual" = marked by hand. */
  commission_source?: "subject" | "manual" | null;
  commission_mark?: "commission" | "normal" | null;
  crm_records: CrmRecord[];
  monthly_time_entries: MonthlyTimeEntries[];
  pmo_resource_summary: PmoResourceSummary;
  pmo_resource_rows: PmoResourceRow[];
  milestones: Array<{
    milestone_id: string;
    sequence_no: number | null;
    name: string;
    planned_date: string;
    planned_start: string;
    planned_end: string;
    completed_date: string | null;
    status: string;
    owner: string | null;
    deliverable: string | null;
    is_payment_node: number;
    payment_node_id: string | null;
    payment_term_id?: string | null;
    payment_date: string | null;
    payment_amount: string | null;
    payment_status: string | null;
    confirmed_by: string | null;
    confirmed_at: string | null;
    deadline: Deadline;
  }>;
  payment_nodes: Array<{
    payment_node_id: string;
    name: string;
    planned_date: string;
    planned_amount: string;
    actual_amount: string;
    status: string;
    /** D71: when a partly received node's shortfall is expected. */
    remaining_due_date?: string | null;
    /** D77, D105: finance's invoice for this node (shown only; the node is not changed). */
    finance_invoice?: FinanceInvoiceMatch | null;
    /** D103: every receipt confirmed on the node, oldest first. */
    receipts?: NodeReceipt[];
    /** D103: every time the shortfall's expected date was set or moved, oldest first. */
    shortfall_changes?: ShortfallChange[];
    /** D104: the system holds more than CRM's received total would cover on this node, laid over in plan order. */
    crm_allocation?: { crm_expected_amount: string; confirmed_amount: string; excess_amount: string } | null;
    notes?: string | null;
  }>;
  payment_terms: Array<{
    payment_term_id: string;
    name: string;
    payment_ratio: string | null;
    planned_amount: string;
    notes?: string | null;
    linked_milestone_id: string | null;
    payment_node_id: string | null;
  }>;
  interventions: Array<{
    intervention_id: string;
    title: string;
    intervention_type: string;
    status: "open" | "in_progress" | "closed";
    owner: string | null;
    due_date: string | null;
    notes: string | null;
    /** D63 (8.8.0): what was done, written when it was closed; empty for interventions closed before 8.8.0. */
    conclusion?: string | null;
    /** Open past its due date (D32); computed on the server. */
    overdue: boolean;
  }>;
  todo_events: TodoEvent[];
  settings: {
    project_number?: string;
    hours_per_person_day?: string;
    notes?: string | null;
    /** D111: the project's adjustment of the 基线毛利率; empty follows the default. */
    target_gross_margin_percent?: string | null;
  };
  /** D110: a budget below the 零星池上限 (no 关注 / 高风险, over budget still shown). */
  small_order_pool?: boolean;
  /** D111: 基线毛利率 in effect, where it comes from, and the department default (FINANCE; null when redacted). */
  baseline_margin_percent?: string | null;
  baseline_margin_source?: "project" | "default" | null;
  default_baseline_margin_percent?: string | null;
  /** Markings the viewer lacks; their values are null (FINANCE: amounts, PERSONNEL: per-person hours). */
  redacted_markings?: string[];
}

export interface Deadline {
  days_remaining: number;
  urgency: "completed" | "overdue" | "due_today" | "due_soon" | "upcoming";
  label: string;
}

export interface TodoEvent extends Deadline {
  event_type: "milestone" | "payment";
  event_id: string;
  name: string;
  due_date: string;
  amount: string | null;
  deliverable: string | null;
  completed: boolean;
  completed_at: string | null;
  confirmed_by: string | null;
  completion_state: "on_time" | "delayed" | "unknown" | null;
  completion_label: string | null;
  delay_days: number;
  /** D71: a partly received payment node — the to-do is its shortfall (amount), due on the expected date. */
  partial?: boolean;
  received_amount?: string | null;
  planned_amount?: string | null;
}

export interface PortfolioResponse {
  data: ProjectSummary[];
  summary: {
    total_projects: number;
    contract_value: string;
    received_amount: string;
    receivable_amount: string;
    unbilled_amount: string;
    critical_projects: number;
    warning_projects: number;
  };
  meta: {
    page_size: number;
    next_cursor: string | null;
    lifecycle_statuses: LifecycleStatus[];
    categories: string[];
  };
}

export type ListGroup = "合同项目" | "商机" | "佣金其他";

export interface ProjectHealthRow {
  project_number: string;
  project_name: string;
  customer: string | null;
  /** The list's default order (2026-11-20): latest contract 签约时间, or a 商机's 预计签单日期, newest first. */
  signing_date?: string | null;
  signing_date_kind?: "签约" | "预计签单" | null;
  master_category: ProjectSummary["master_category"];
  /** D90: the 项目管理 tab the row belongs to, and the 商机结论 (投入成本分析 rule) behind it. */
  list_group?: ListGroup | null;
  opportunity_outcome?: "won" | "open" | "lost" | "abandoned" | "na" | null;
  category: string | null;
  contract_type: ContractType;
  risk_level: ProjectSummary["risk_level"];
  contract_value: string;
  crm_received_amount: string;
  /** 本体 Project.crmSyncPendingAmount（D44）：系统已确认到账但 CRM 尚未记录的金额；无财务权限时为 null。 */
  crm_sync_pending_amount: string | null;
  crm_receipt_check?: "matched" | "crm_behind" | "system_behind" | null;
  crm_receipt_difference?: string | null;
  payment_shortfall_amount?: string | null;
  overdue_payment_shortfalls?: number;
  revenue_settlement_basis: ProjectSummary["revenue_settlement_basis"];
  invoiced_amount?: string | null;
  /** D81: 应收账款 = 已开票 − 已回款 (finance's 待收款项); 未开票 = 合同额 − 已开票; 合同未回款 = 合同额 − 已回款 (includes
   * 未开票). 已开票 means the work is done and invoiced — not revenue, not a receipt. A 开口合同 has no 未开票 / 合同未回款. */
  receivable_amount: string | null;
  unbilled_amount: string | null;
  contract_unpaid_amount: string | null;
  /** D75–D78: finance's latest weekly receivables report (null when the project is not in it). */
  finance_receivable_amount?: string | null;
  finance_overdue_amount?: string | null;
  finance_bad_debt_amount?: string | null;
  finance_aging_bucket?: FinanceAgingBucket | null;
  finance_receivable_check?: "matched" | "finance_higher" | "crm_higher" | null;
  finance_receivable_difference?: string | null;
  finance_report_date?: string | null;
  /** D83, D84: against finance's previous report. */
  finance_previous_report_date?: string | null;
  finance_previous_receivable_amount?: string | null;
  finance_week_change_amount?: string | null;
  finance_dropped_open?: number;
  payment_term_summary: ProjectSummary["payment_term_summary"];
  anomaly_count: number;
  anomaly_alerts: ProjectSummary["anomaly_alerts"];
  budget_utilization: number | null;
  billable_person_days: string | null;
  actual_person_days: string;
  pm_owner: string | null;
  sales_owner: string | null;
  project_status: LifecycleStatus;
  planned_start: string | null;
  planned_end: string | null;
  budget_person_days: string | null;
  plan_months: number | null;
  monthly_budget_person_days: string | null;
  cumulative_actual_person_days: string;
  period_actual_hours: string;
  period_actual_person_days: string;
  previous_month_person_days: string;
  previous_period: { start_month: string; end_month: string };
  previous_period_person_days: string;
  participant_count: number;
  cumulative_participant_count: number;
  burn_rate_percent: string | null;
  overrun_warning: string;
  monthly_trend: string;
  health_status: "健康" | "需关注" | "额外投入" | "已超预算" | "无基线";
  budget_exhaustion_forecast: {
    label: string;
    basis: string;
  };
  remaining_budget_person_days: string | null;
  current_milestone: CurrentMilestone | null;
  payment_summary: PaymentSummary;
  risk_reasons: string[];
  /** D74: 关注 only because setup is missing (shown as 待建档), and which maintenance requirements are unmet. */
  setup_only?: boolean;
  maintenance_missing?: string[];
  maintenance_complete?: boolean;
  /** D86 (本体 Project.crmLatestChange): what the latest 合同 / 商机 upload changed here; null when nothing. */
  crm_latest_change?: CrmLatestChange | null;
}

/** One field the upload changed. Amounts come as before_amount / after_amount and are null without FINANCE. */
export interface CrmFieldChange {
  data_type: "contract_order" | "sales_opportunity";
  field: string;
  label: string;
  before?: string | number | null;
  after?: string | number | null;
  before_amount?: string | null;
  after_amount?: string | null;
}

export interface CrmLatestChange {
  kind: "new" | "updated";
  changed_at: string;
  /** 「新增合同；商机：可能性、状态」 — field names only, never amounts. */
  summary: string;
  fields: CrmFieldChange[];
}

export type QuickFilter = "critical" | "over_budget" | "crm_difference" | "setup_pending" | "active" | "extra_investment" | "crm_updated";
export type ProjectSort = "updated" | "attention" | "signing" | "contract_value" | "period_effort";

export interface ProjectHealthResponse {
  /** Markings the viewer lacks; their values are null. */
  redacted_markings?: string[];
  data: ProjectHealthRow[];
  summary: {
    total_projects: number;
    contract_value: string;
    received_amount: string;
    receivable_amount: string;
    unbilled_amount: string;
    risk_critical_projects: number;
    risk_warning_projects: number;
    /** Projects with unmet maintenance requirements (declared in the ontology metadata). */
    maintenance_pending_projects?: number;
    /** 软件佣金 projects left out of the default list (D70). */
    hidden_commission_projects?: number;
    critical_projects: number;
    warning_projects: number;
    healthy_projects: number;
    no_baseline_projects: number;
    /** D74: per 主数据类别 (the tabs) and per quick filter, counted before that filter applies. */
    category_counts?: Record<string, number>;
    /** D90: rows per tab (全部 / 合同项目 / 商机 / 佣金其他), counted before filters other than the search. */
    group_counts?: Record<string, number>;
    quick_counts?: Record<QuickFilter, number>;
    listed_before_quick?: number;
  };
  meta: {
    sort?: ProjectSort;
    quick_filter?: QuickFilter | null;
    /** The latest month with work hours, used when no period is chosen (D74). */
    default_month?: string | null;
    start_month: string;
    end_month: string;
    mode: "month" | "range";
    page_size: number;
    next_cursor: string | null;
    lifecycle_statuses: LifecycleStatus[];
    categories: string[];
  };
}

export interface WorktimeBaseline {
  config_id: string;
  standard_work_days_per_year: string;
  standard_hours_per_day: string;
  annual_baseline_hours: string;
  effective_baseline_hours: string;
  monthly_baseline_hours: string;
  quarterly_baseline_hours: string;
  minimum_utilization_percent: string;
  excellent_utilization_percent: string;
  attention_utilization_percent: string;
  overload_utilization_percent: string;
  budget_attention_percent: string;
  budget_high_risk_percent: string;
  /** D92: an opportunity's budget lines (default 70 / 90; 100% and above is over budget). */
  opportunity_budget_attention_percent?: string;
  opportunity_budget_high_risk_percent?: string;
  // Other operating parameters (OperatingPolicy); the settings page edits them since v1.56.
  default_tax_rate_percent?: string;
  default_target_margin_percent?: string;
  /** D110: 零星池上限 (person-days). */
  small_order_person_days?: string;
  cost_ahead_warning_points?: string;
  overtime_share_attention_percent?: string;
  overload_consecutive_months?: string;
  max_concurrent_projects?: string;
  backlog_coverage_percent?: string;
  plan_lag_tolerance_points?: string;
  control_cost_exceeded_projects?: string;
  forecast_min_history_months?: string;
  forecast_min_person_months?: string;
  forecast_mae_improvement_percent?: string;
  forecast_min_auc?: string;
  forecast_max_calibration_error?: string;
  ai_proposal_pending_days?: string;
  ai_finding_valid_days?: string;
  notes: string | null;
  updated_at: string;
}

export interface EmployeeWorktimeRow {
  employee_id: string;
  employee_name: string;
  reported_hours: string;
  overtime_hours: string;
  approved_hours: string;
  confirmation_gap_hours: string;
  reported_person_days: string;
  overtime_person_days: string;
  approved_person_days: string;
  baseline_hours: string;
  utilization_percent: string;
  entry_count: number;
  project_count: number;
  status: "工时充足" | "基本达标" | "需要关注" | "严重不足";
}

export interface EmployeeWorktimeResponse {
  data: EmployeeWorktimeRow[];
  summary: {
    total_employees: number;
    sufficient_count: number;
    qualified_count: number;
    attention_count: number;
    critical_count: number;
  };
  baseline: WorktimeBaseline;
  meta: {
    period: "month" | "year";
    period_label: string;
    start_date: string;
    end_date: string;
    baseline_hours: string;
    working_days: number;
    holiday_excluded_days: number;
    makeup_workdays: number;
    calendar_available: boolean;
    calendar_stale: boolean;
    latest_work_month: string | null;
  };
}

export interface ResourceOperationProject {
  project_number: string;
  project_name: string;
  reported_person_days: string;
  overtime_person_days: string;
  is_internal_nonproject?: boolean;
}

export interface ResourceOperationRow extends EmployeeWorktimeRow {
  allocation_status: "可优先调剂" | "可适度支持" | "本月负荷过高" | "负荷较高" | "安排基本均衡" | "期末无工时";
  /** D42: the month the advice is based on (a range's last month), and how the range went. */
  basis_month?: string;
  basis_utilization_percent?: string | null;
  present_months?: number;
  total_months?: number;
  overload_months?: number;
  basis_internal_person_days?: string;
  available_person_days: string;
  internal_nonproject_person_days: string;
  internal_nonproject_entry_count: number;
  assignments: ResourceOperationProject[];
}

export interface ResourceOperationsResponse {
  data: ResourceOperationRow[];
  summary: {
    total_employees: number;
    available_count: number;
    high_load_count: number;
    overloaded_count: number;
    available_person_days: string;
  };
  baseline: WorktimeBaseline;
  meta: {
    month: string;
    period_label: string;
    start_month: string;
    end_month: string;
    employee_name: string | null;
    start_date: string;
    end_date: string;
    baseline_hours: string;
    working_days: number;
    holiday_excluded_days: number;
    makeup_workdays: number;
    calendar_available: boolean;
    calendar_stale: boolean;
    latest_work_month: string | null;
    recommendation_limitations: string;
    page_size: number;
    next_cursor: string | null;
  };
}


export interface TimeEntryStatusChange {
  project_number: string;
  employee_name: string;
  work_date: string;
  kind: "status" | "missing" | "reappeared";
  from_status: string;
  to_status: string;
  from_text?: string | null;
  to_text?: string | null;
}

export interface TimesheetImportResult {
  imported: number;
  updated?: number;
  unchanged: number;
  parsed: number;
  filename?: string;
  date_range?: { start: string; end: string };
  status_changes?: Record<string, number>;
  missing?: number;
  reappeared?: number;
  changes?: TimeEntryStatusChange[];
}

/** D97: one case of the remaining-cost forecast. */
export interface MarginCase {
  remaining_person_days: string | null;
  remaining_cost_amount: string | null;
  total_cost_amount: string | null;
  margin_percent: number | null;
  source?: "system" | "manager";
}

export interface MarginTrendPoint {
  month: string;
  kind: "actual" | "forecast";
  received_amount: string | null;
  cost_amount: string | null;
  margin_percent: number | null;
}

/** D95–D101 (ontology 10.6.0): a project's cost, margins and forecast. ``cost_breakdown`` is COST_DETAIL (null for a PM). */
export interface ProjectMargin {
  cutoff_date: string;
  snapshot_count: number;
  incurred_cost_amount: string | null;
  received_at_cutoff_amount: string | null;
  contract_amount: string | null;
  tax_rate_percent: number;
  current_margin_percent: number | null;
  margin_ceiling_percent: number | null;
  forecast_margin_percent: number | null;
  /** D111: the project's 基线毛利率 (its adjustment, else the department default) and the base forecast's gap to it. */
  baseline_margin_percent?: number | null;
  baseline_margin_source?: "project" | "default" | null;
  forecast_vs_baseline_points?: number | null;
  forecast: { optimistic: MarginCase; base: MarginCase; cautious: MarginCase };
  rate_basis: "project" | "department" | null;
  hours_incomplete: boolean;
  person_days_to_cutoff: string;
  logged_after_cutoff_person_days: string;
  monthly_pace_person_days: string;
  months_to_end: string | null;
  overrun_factor: string;
  estimate: { estimate_id: string; remaining_person_days: string | null; reason: string; estimated_by: string; estimated_at: string; estimated_on: string } | null;
  notes: string[];
  checks: string[];
  contract_difference: { finance_contract_amount: string; crm_contract_amount: string } | null;
  trend: MarginTrendPoint[];
  cost_breakdown: null | {
    labor_cost_amount: string | null; travel_cost_amount: string | null; outsourcing_cost_amount: string | null;
    entertainment_cost_amount: string | null; rent_cost_amount: string | null; business_cost_amount: string | null;
    other_cost_amount: string | null; labor_rate_amount: string | null; non_labor_ratio_percent: number | null;
    periods: Array<{ cutoff_date: string; period_cost_amount: string | null }>;
  };
}

export type CostEntryStatus = "entered" | "stale" | "notEntered" | "notListed";
export interface ProjectCostStatus {
  status: CostEntryStatus;
  latest_sheet_cutoff_date: string;
  listed_cutoff_date: string | null;
  entered_cutoff_date: string | null;
}

/** D77, D103: the finance invoice matched to a payment node, with what finance shows as received. */
export interface FinanceInvoiceMatch {
  invoice_date: string | null;
  aging_bucket: FinanceAgingBucket;
  aging_label: string;
  outstanding_amount: string | null;
  report_date: string | null;
  invoiced_amount?: string | null;
  received_amount?: string | null;
  /** Each increase of 已收 across the weekly reports. */
  finance_receipts?: Array<{ report_date: string; amount: string | null; received_amount: string | null }>;
  confirmed_amount?: string | null;
  /** Finance has received more than the node holds: offered for the PM to confirm, never written. */
  unconfirmed_amount?: string | null;
  first_seen_report_date?: string | null;
  /** D105: the invoice's 「项目代码|开票日期|开票合计」, how many invoices are added up, and why they are this node's. */
  invoice_key?: string;
  invoice_count?: number;
  basis?: InvoiceMatchBasis;
}

/** D105: manual / receipt / amount have a node; ambiguous waits for a person to choose. */
export type InvoiceMatchBasis = "manual" | "receipt" | "amount" | "ambiguous" | "settled" | "excluded" | "none";

/** D105: one finance invoice of the project and the payment node it belongs to. */
export interface FinanceInvoice {
  invoice_key: string;
  line_id: string;
  invoice_date: string | null;
  /** False when finance's latest report no longer lists it (settled). */
  listed: boolean;
  report_date: string;
  aging_label: string;
  invoiced_amount: string | null;
  received_amount: string | null;
  outstanding_amount: string | null;
  notes: string | null;
  basis: InvoiceMatchBasis;
  payment_node_id: string | null;
  candidates: string[];
  assignment_note: string | null;
  assigned_by: string | null;
  assigned_at: string | null;
}

export type ReceiptSource = "manual" | "financeReport" | "migrated" | "correction";

export interface NodeReceipt {
  receipt_id: string;
  amount: string | null;
  received_on: string;
  source: ReceiptSource;
  finance_report_date: string | null;
  shortfall_after: string | null;
  confirmed_by: string;
  confirmed_at: string;
  notes: string | null;
}

export interface ShortfallChange {
  change_id: string;
  from_date: string | null;
  to_date: string;
  shortfall_amount: string | null;
  reason: string | null;
  changed_by: string;
  changed_at: string;
}
