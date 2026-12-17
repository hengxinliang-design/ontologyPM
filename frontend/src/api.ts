import type { AuthenticatedUser, AuthSession, ChinaHolidayCalendarResponse, ContractType, CrmImportLogsResponse, EmployeeWorktimeResponse, LifecycleStatus, ManagedUser, MenuPermission, PmAssistantResponse, PortfolioResponse, ProjectDetail, ProjectHealthResponse, RecordsResponse, ResourceOperationsResponse, SyncStatus, TimesheetImportResult, UserRole, WorktimeBaseline } from "./types";

const API_BASE = import.meta.env.VITE_API_BASE ?? "";
const API_TOKEN = import.meta.env.VITE_API_TOKEN ?? "";
const SESSION_TOKEN_KEY = "tsg-pm-session-token";
const SESSION_USER_KEY = "tsg-pm-session-user";
let sessionToken = window.localStorage.getItem(SESSION_TOKEN_KEY) ?? "";

export class ApiError extends Error {
  constructor(message: string, public readonly status: number, public readonly body?: unknown) { super(message); }
}

function headers(): HeadersInit {
  const token = sessionToken || API_TOKEN;
  return token ? { Authorization: `Bearer ${token}` } : {};
}

export async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: { ...headers(), ...(init?.headers ?? {}) }
  });
  if (!response.ok) {
    const error = await response.json().catch(() => ({ detail: response.statusText }));
    throw new ApiError(error.detail ?? `HTTP ${response.status}`, response.status, error);
  }
  return response.json() as Promise<T>;
}

export function getStoredUser(): AuthenticatedUser | null {
  try {
    const raw = window.localStorage.getItem(SESSION_USER_KEY);
    return raw ? JSON.parse(raw) as AuthenticatedUser : null;
  } catch {
    return null;
  }
}

export function clearSession(): void {
  sessionToken = "";
  window.localStorage.removeItem(SESSION_TOKEN_KEY);
  window.localStorage.removeItem(SESSION_USER_KEY);
}

function storeSession(session: AuthSession): void {
  sessionToken = session.token;
  window.localStorage.setItem(SESSION_TOKEN_KEY, session.token);
  window.localStorage.setItem(SESSION_USER_KEY, JSON.stringify(session.user));
}

export async function login(username: string, password: string): Promise<AuthSession> {
  const response = await request<{ data: AuthSession }>("/api/v1/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password })
  });
  storeSession(response.data);
  return response.data;
}

export async function fetchCurrentUser(): Promise<AuthenticatedUser> {
  const response = await request<{ data: AuthenticatedUser }>("/api/v1/auth/me");
  window.localStorage.setItem(SESSION_USER_KEY, JSON.stringify(response.data));
  return response.data;
}

export async function logout(): Promise<void> {
  try { await request("/api/v1/auth/logout", { method: "POST" }); }
  finally { clearSession(); }
}

export async function fetchUsers(): Promise<ManagedUser[]> {
  const response = await request<{ data: ManagedUser[] }>("/api/v1/users");
  return response.data;
}

export interface UserPayload {
  password?: string;
  role?: UserRole;
  person_name?: string | null;
  is_active?: boolean;
  permissions?: MenuPermission[];
}

export async function createUser(payload: UserPayload & { username: string; password: string }): Promise<ManagedUser> {
  const response = await request<{ data: ManagedUser }>("/api/v1/users", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload)
  });
  return response.data;
}

export async function updateUser(username: string, payload: UserPayload): Promise<ManagedUser> {
  const response = await request<{ data: ManagedUser }>(`/api/v1/users/${encodeURIComponent(username)}`, {
    method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload)
  });
  return response.data;
}

// Names of active project-manager accounts: the choices for a project's project manager (D10).
export async function fetchProjectManagerNames(): Promise<string[]> {
  return (await request<{ data: string[] }>("/api/v1/project-managers")).data;
}

export interface RecordFilters {
  dataType?: string;
  query?: string;
  status?: string;
  salesStage?: string;
  owner?: string;
  page: number;
  pageSize: number;
  cursor?: string;
}

export function fetchRecords(filters: RecordFilters): Promise<RecordsResponse> {
  const params = new URLSearchParams({
    page: String(filters.page),
    page_size: String(filters.pageSize),
    sort: "-signed_at"
  });
  if (filters.cursor) params.set("cursor", filters.cursor);
  if (filters.dataType) params.set("data_type", filters.dataType);
  if (filters.query) params.set("q", filters.query);
  if (filters.status) params.set("status", filters.status);
  if (filters.salesStage) params.set("sales_stage", filters.salesStage);
  if (filters.owner) params.set("owner", filters.owner);
  return request(`/api/v1/records?${params}`);
}

export function fetchSyncStatus(): Promise<SyncStatus> {
  return request("/api/v1/sync-status");
}

export function fetchChinaHolidayCalendar(): Promise<ChinaHolidayCalendarResponse> {
  return request("/api/v1/calendar/china-holidays");
}

export function fetchCrmImportLogs(filters: { page: number; pageSize: number }): Promise<CrmImportLogsResponse> {
  const params = new URLSearchParams({ page: String(filters.page), page_size: String(filters.pageSize) });
  return request(`/api/v1/crm-imports?${params}`);
}

export function fetchProjects(filters: {
  query?: string;
  contractType?: string;
  lifecycleStatus?: string;
  category?: string;
  riskLevel?: string;
  cursor?: string;
  pageSize?: number;
}): Promise<PortfolioResponse> {
  const params = new URLSearchParams();
  if (filters.query) params.set("q", filters.query);
  if (filters.contractType) params.set("contract_type", filters.contractType);
  if (filters.lifecycleStatus) params.set("lifecycle_status", filters.lifecycleStatus);
  if (filters.category) params.set("category", filters.category);
  if (filters.riskLevel) params.set("risk_level", filters.riskLevel);
  if (filters.cursor) params.set("cursor", filters.cursor);
  if (filters.pageSize) params.set("page_size", String(filters.pageSize));
  const query = params.toString();
  return request(`/api/v1/projects${query ? `?${query}` : ""}`);
}

export function fetchProjectHealth(filters: {
  month?: string;
  startMonth?: string;
  endMonth?: string;
  projectNumber?: string;
  lifecycleStatus?: string;
  contractType?: string;
  riskLevel?: string;
  maintenance?: string;
  paymentFollowUp?: string;
  quickFilter?: string;
  sort?: string;
  masterCategory?: string;
  listGroup?: string;
  category?: string;
  query?: string;
  cursor?: string;
  pageSize?: number;
}): Promise<ProjectHealthResponse> {
  // Project monitoring is derived in the ontology (function portfolioHealth); amounts follow the FINANCE marking.
  return ontologyFunction<ProjectHealthResponse>("portfolioHealth", {
    month: filters.month, startMonth: filters.startMonth, endMonth: filters.endMonth, projectNumber: filters.projectNumber,
    lifecycleStatus: filters.lifecycleStatus, contractType: filters.contractType, riskLevel: filters.riskLevel,
    maintenance: filters.maintenance, paymentFollowUp: filters.paymentFollowUp, quickFilter: filters.quickFilter, sort: filters.sort,
    masterCategory: filters.masterCategory, listGroup: filters.listGroup,
    category: filters.category, query: filters.query, cursor: filters.cursor, pageSize: filters.pageSize
  });
}

export function fetchEmployeeWorktime(filters: {
  period: "month" | "year";
  month?: string;
  year?: string;
  employeeName?: string;
}): Promise<EmployeeWorktimeResponse> {
  const params = new URLSearchParams({ period: filters.period });
  if (filters.month) params.set("month", filters.month);
  if (filters.year) params.set("year", filters.year);
  if (filters.employeeName) params.set("employee_name", filters.employeeName);
  return request(`/api/v1/employee-worktime?${params}`);
}

export function fetchResourceOperations(filters: {
  month?: string;
  startMonth?: string;
  endMonth?: string;
  employeeName?: string;
  cursor?: string;
  pageSize?: number;
} = {}): Promise<ResourceOperationsResponse> {
  const params = new URLSearchParams();
  if (filters.month) params.set("month", filters.month);
  if (filters.startMonth) params.set("start_month", filters.startMonth);
  if (filters.endMonth) params.set("end_month", filters.endMonth);
  if (filters.employeeName) params.set("employee_name", filters.employeeName);
  if (filters.cursor) params.set("cursor", filters.cursor);
  if (filters.pageSize) params.set("page_size", String(filters.pageSize));
  const query = params.toString();
  return request(`/api/v1/resource-operations${query ? `?${query}` : ""}`);
}

export async function fetchWorktimeBaseline(): Promise<WorktimeBaseline> {
  const response = await request<{ data: WorktimeBaseline }>("/api/v1/worktime-baseline");
  return response.data;
}

export async function updateWorktimeBaseline(payload: Partial<WorktimeBaseline>): Promise<WorktimeBaseline> {
  const response = await request<{ data: WorktimeBaseline }>("/api/v1/worktime-baseline", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
  return response.data;
}

export async function importTimeEntriesXlsx(file: File): Promise<TimesheetImportResult> {
  const content_base64 = await fileToBase64(file);
  return request("/api/v1/time-entries/import-xlsx", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ filename: file.name, content_base64 })
  });
}

function fileToBase64(file: File): Promise<string> {
  return file.arrayBuffer().then(buffer => {
    const bytes = new Uint8Array(buffer);
    let binary = "";
    const chunkSize = 0x8000;
    for (let index = 0; index < bytes.length; index += chunkSize) {
      binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize));
    }
    return btoa(binary);
  });
}

export async function fetchProject(projectNumber: string): Promise<ProjectDetail> {
  // Master data plus every derived project fact, from the ontology (function projectOverview).
  return ontologyFunction<ProjectDetail>("projectOverview", { project: projectNumber });
}

/** Run an ontology function; empty parameters are left out so optional filters stay unset. */
export async function ontologyFunction<T>(name: string, parameters: Record<string, unknown>): Promise<T> {
  const body = Object.fromEntries(Object.entries(parameters).filter(([, value]) => value !== undefined && value !== null && value !== ""));
  const response = await request<{ data: { result: T } }>(`/api/v1/ontology/functions/${encodeURIComponent(name)}/execute`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ parameters: body })
  });
  return response.data.result;
}

export async function analyzeProjectWithPmAssistant(projectNumber: string): Promise<PmAssistantResponse> {
  const response = await request<{ data: PmAssistantResponse }>(`/api/v1/projects/${projectNumber}/ai-analysis`, {
    method: "POST"
  });
  return response.data;
}

// Maintenance after import happens in the ontology: every helper below runs an ontology action, which
// validates, checks permissions and writes the audit log. The project view is refreshed afterwards.
/** Like ontologyAction, but returns the edited objects (their properties), e.g. the suggestion just submitted. */
export async function ontologyActionObjects(name: string, parameters: Record<string, unknown>): Promise<Array<{ objectType: string; properties: Record<string, unknown> }>> {
  const body = Object.fromEntries(Object.entries(parameters).filter(([, value]) => value !== undefined));
  const response = await request<{ data: { objects?: Array<{ objectType: string; properties: Record<string, unknown> }> } }>(
    `/api/v1/ontology/actions/${encodeURIComponent(name)}/apply`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-TSG-Channel": "business" },
      body: JSON.stringify({ parameters: body })
    });
  return response.data.objects ?? [];
}

export async function ontologyAction(name: string, parameters: Record<string, unknown>): Promise<void> {
  const body = Object.fromEntries(Object.entries(parameters).filter(([, value]) => value !== undefined));
  await request(`/api/v1/ontology/actions/${encodeURIComponent(name)}/apply`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-TSG-Channel": "business" },
    body: JSON.stringify({ parameters: body })
  });
}

export async function updateProjectSettings(projectNumber: string, payload: {
  contract_type: ContractType;
  lifecycle_status: LifecycleStatus;
  planned_person_days: string | null;
  hours_per_person_day: string;
  project_manager: string;
  planned_start?: string;
  planned_end?: string;
  /** D111: the project's 基线毛利率; null returns to the department default; left out keeps it. */
  target_gross_margin_percent?: string | null;
  /** D91: required when a baseline value that was set changes. */
  change_reason?: string;
}): Promise<void> {
  await ontologyAction("configureProject", {
    project: projectNumber, contractType: payload.contract_type, lifecycleStatus: payload.lifecycle_status,
    plannedPersonDays: payload.planned_person_days, hoursPerPersonDay: payload.hours_per_person_day,
    projectManager: payload.project_manager, plannedStart: payload.planned_start, plannedEnd: payload.planned_end,
    ...(payload.target_gross_margin_percent !== undefined ? { projectBaselineMarginPercent: payload.target_gross_margin_percent } : {}),
    ...(payload.change_reason ? { changeReason: payload.change_reason } : {})
  });
}

/** D93: accept an opportunity's overrun of its current budget, with a reason. */
export async function acceptBudgetOverrun(projectNumber: string, reason: string): Promise<void> {
  await ontologyAction("acceptBudgetOverrun", { project: projectNumber, reason });
}

export interface MilestoneInput {
  name: string;
  planned_start: string;
  planned_end: string;
  owner: string;
  deliverable: string;
  is_payment_node: boolean;
  payment_date?: string;
  payment_amount?: string;
  payment_term_id?: string | null;
}

function milestoneParameters(payload: MilestoneInput): Record<string, unknown> {
  return {
    name: payload.name, plannedStart: payload.planned_start, plannedEnd: payload.planned_end, owner: payload.owner,
    deliverable: payload.deliverable, paymentTermId: payload.payment_term_id
  };
}

export async function createMilestone(projectNumber: string, payload: MilestoneInput): Promise<void> {
  await ontologyAction("createMilestone", { project: projectNumber, ...milestoneParameters(payload) });
}

export async function updateMilestone(_projectNumber: string, milestoneId: string, payload: MilestoneInput): Promise<void> {
  await ontologyAction("editMilestone", { milestone: milestoneId, ...milestoneParameters(payload) });
}

export async function deleteMilestone(_projectNumber: string, milestoneId: string): Promise<void> {
  await ontologyAction("deleteMilestone", { milestone: milestoneId });
}

export interface PaymentTermInput {
  name: string;
  payment_ratio?: string;
  planned_amount: string;
  notes?: string;
}

function paymentTermParameters(payload: PaymentTermInput): Record<string, unknown> {
  return { name: payload.name, paymentRatio: payload.payment_ratio, plannedAmount: payload.planned_amount, notes: payload.notes };
}

export async function createPaymentTerm(projectNumber: string, payload: PaymentTermInput): Promise<void> {
  await ontologyAction("createPaymentTerm", { project: projectNumber, ...paymentTermParameters(payload) });
}

export async function updatePaymentTerm(_projectNumber: string, paymentTermId: string, payload: PaymentTermInput): Promise<void> {
  await ontologyAction("editPaymentTerm", { paymentTerm: paymentTermId, ...paymentTermParameters(payload) });
}

export async function deletePaymentTerm(_projectNumber: string, paymentTermId: string): Promise<void> {
  await ontologyAction("deletePaymentTerm", { paymentTerm: paymentTermId });
}

export interface PaymentNodeInput {
  name: string;
  planned_date: string;
  planned_amount: string;
  notes?: string;
}

export async function updatePaymentNode(_projectNumber: string, paymentNodeId: string, payload: PaymentNodeInput): Promise<void> {
  await ontologyAction("editPaymentNode", {
    paymentNode: paymentNodeId, name: payload.name, plannedDate: payload.planned_date,
    plannedAmount: payload.planned_amount, notes: payload.notes
  });
}

export async function deletePaymentNode(_projectNumber: string, paymentNodeId: string): Promise<void> {
  await ontologyAction("deletePaymentNode", { paymentNode: paymentNodeId });
}

export interface InterventionInput {
  title: string;
  intervention_type: string;
  owner: string;
  due_date: string;
  notes: string;
}

/** D31: raised from the project drawer; the owner defaults to the project manager on the server when left empty. */
export async function openIntervention(projectNumber: string, payload: InterventionInput): Promise<void> {
  await ontologyAction("openIntervention", {
    project: projectNumber, title: payload.title, interventionType: payload.intervention_type,
    owner: payload.owner || undefined, dueDate: payload.due_date, notes: payload.notes || undefined
  });
}

export async function updateInterventionStatus(interventionId: string, status: "in_progress" | "closed", conclusion?: string): Promise<void> {
  // D63 (8.8.0): closing writes a 处理结论 of its own; the original notes stay.
  await ontologyAction("updateInterventionStatus", { intervention: interventionId, status, conclusion: conclusion || undefined });
}

export async function confirmMilestone(_projectNumber: string, milestoneId: string, confirmedBy: string): Promise<void> {
  await ontologyAction("confirmMilestoneCompletion", { milestone: milestoneId, confirmedBy });
}

export interface PaymentReceipt {
  /** This receipt; empty = everything still outstanding (D71). */
  actualAmount?: string;
  actualDate?: string;
  /** Required when the receipt is short of what is outstanding (D71). */
  remainingDueDate?: string;
  /** D103: opened from finance's weekly report, and which report showed the money. */
  receiptSource?: "manual" | "financeReport";
  financeReportDate?: string;
  /** D105: the invoice it was confirmed from, so the invoice stays with this node. */
  financeInvoiceKey?: string;
}

/** D105: a node, 「不对应回款节点」 (with the reason), or neither to go back to the system's matching. */
export interface InvoiceAssignment { paymentNode?: string; noNode?: boolean; note?: string }

export async function assignFinanceInvoice(projectNumber: string, financeInvoiceKey: string, assignment: InvoiceAssignment): Promise<void> {
  const parameters: Record<string, unknown> = { project: projectNumber, financeInvoiceKey };
  for (const [key, value] of Object.entries(assignment)) if (value) parameters[key] = value;
  await ontologyAction("assignFinanceInvoice", parameters);
}

export async function confirmPayment(_projectNumber: string, paymentNodeId: string, confirmedBy: string, receipt: PaymentReceipt = {}): Promise<void> {
  const parameters: Record<string, unknown> = { paymentNode: paymentNodeId, confirmedBy };
  for (const [key, value] of Object.entries(receipt)) if (value) parameters[key] = value;
  await ontologyAction("confirmPaymentReceived", parameters);
}

/** D104: set a node confirmed for more than arrived back to what actually arrived; the first receipt stays. */
export async function correctPaymentReceipt(paymentNodeId: string, confirmedBy: string,
  correction: { receivedAmount: string; reason: string; remainingDueDate?: string }): Promise<void> {
  await ontologyAction("correctPaymentReceipt", { paymentNode: paymentNodeId, confirmedBy, receivedAmount: correction.receivedAmount,
    reason: correction.reason, ...(correction.remainingDueDate ? { remainingDueDate: correction.remainingDueDate } : {}) });
}

/** D71: move the date a partly received node's shortfall is expected. */
export async function setShortfallDueDate(paymentNodeId: string, remainingDueDate: string, reason: string): Promise<void> {
  await ontologyAction("setShortfallDueDate", { paymentNode: paymentNodeId, remainingDueDate, ...(reason ? { reason } : {}) });
}

export interface CrmImportResult {
  filename: string;
  format: string;
  parsed_rows: number;
  importable_rows: number;
  recognized_fields: string[];
  unmatched_project_rows: number;
  unmatched_project_subjects: string[];
  /** Distinct project codes recognised (from a 项目编号 column or the code that opens 主题, e.g. HJA114-…). */
  project_codes?: number;
  /** Opportunity 预期金额 values converted from 千元 to 元 (×1000; XToolsCRM opportunity list, 2026-11-18). */
  thousand_yuan_amounts?: number;
  unreadable_amounts?: string[];
  /** Dates written as 今天 / 昨天 / 前天 … converted against the upload day; unreadable ones are left empty (2026-11-18). */
  relative_dates?: number;
  relative_date_examples?: string[];
  unreadable_dates?: number;
  unreadable_date_examples?: string[];
  mode: "full" | "incremental";
  imported_at: string;
  /** D68: contract uploads record how each contract's CRM 回款金额 changed since it was last seen. */
  receipt_changes?: { opening_estimates: number; baselines: number; changes: number; opening_estimate_amount: string; change_amount: string } | null;
  validation: {
    inserted_records?: number;
    updated_records?: number;
    unchanged_records?: number;
    deleted_records?: number;
    merged_opportunities?: number;
  };
}

/** D75: the result of uploading finance's weekly 《应收账款明细表》. */
export interface FinanceImportResult {
  report_date: string; replaced: boolean; lines: number; receivable_lines: number; bad_debt_lines: number;
  outstanding_total: string; bad_debt_total: string; filename: string; codes: number; matched_codes: number; unmatched_codes: string[];
}

export async function importFinanceReceivables(file: File): Promise<FinanceImportResult> {
  const content_base64 = await fileToBase64(file);
  return (await request<{ data: FinanceImportResult }>("/api/v1/finance-receivables", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ filename: file.name, content_base64 })
  })).data;
}

export async function fetchFinanceImports(): Promise<Array<{ import_id: string; report_date: string; filename: string | null; imported_at: string; imported_by: string | null; line_count: number; outstanding_total: string | null }>> {
  return (await request<{ data: Array<{ import_id: string; report_date: string; filename: string | null; imported_at: string; imported_by: string | null; line_count: number; outstanding_total: string | null }> }>("/api/v1/finance-receivables")).data;
}

/** D95: the result of uploading finance's per-project cost sheet. */
export interface CostImportResult {
  cutoff_date: string; replaced: boolean; lines: number; cost_total: string; filename: string; codes: number; matched_codes: number;
  unmatched_codes: string[]; skipped_codes: string[]; warnings: string[]; not_entered_codes?: string[];
  /** The sheets that had the cost header, in workbook order (finance may send one sheet per project). */
  sheets?: string[];
  /** D106: an upload replaces only the projects it lists; the cutoff's other projects are kept. */
  replaced_codes?: string[]; added_codes?: string[]; kept_codes?: string[]; period_lines?: number; period_cost_total?: string;
}
export interface CostImport {
  import_id: string; cutoff_date: string; filename: string | null; imported_at: string; imported_by: string | null; line_count: number; cost_total: string | null;
  /** D106: the cutoff's whole snapshot, which several files may have built. */
  period_line_count?: number; period_cost_total?: string;
}

export async function importProjectCosts(file: File): Promise<CostImportResult> {
  const content_base64 = await fileToBase64(file);
  return (await request<{ data: CostImportResult }>("/api/v1/project-costs", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ filename: file.name, content_base64 })
  })).data;
}

export async function fetchCostImports(): Promise<CostImport[]> {
  return (await request<{ data: CostImport[] }>("/api/v1/project-costs")).data;
}

/** D97: a project manager's estimate of the person-days still needed (null withdraws it), with a reason. */
export async function estimateRemainingEffort(projectNumber: string, remainingPersonDays: string | null, reason: string): Promise<void> {
  await ontologyAction("estimateRemainingEffort", { project: projectNumber, remainingPersonDays, reason });
}

export async function importCrmFile(dataType: "contract_order" | "sales_opportunity", file: File): Promise<CrmImportResult> {
  const content_base64 = await fileToBase64(file);
  const response = await request<{ data: CrmImportResult }>("/api/v1/crm-imports", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ data_type: dataType, filename: file.name, content_base64 })
  });
  return response.data;
}

export function exportUrl(format: "json" | "csv"): string {
  return `${API_BASE}/api/v1/exports/latest?format=${format}`;
}

export async function downloadExport(format: "json" | "csv"): Promise<void> {
  const response = await fetch(exportUrl(format), { headers: headers() });
  if (!response.ok) throw new Error(`导出失败：HTTP ${response.status}`);
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `xtcrm-latest.${format}`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}
