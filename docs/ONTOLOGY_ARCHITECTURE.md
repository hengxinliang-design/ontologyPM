# TSG PM 本体（Ontology）语义层架构

> 版本：ontology v7.5.0 · 2026-10-29（元数据驱动；本文第 1–10 节写于 v1.1，后续版本的变化见第 11 节）
> 目标：在不推翻现有 CRM / 工时 / 人工维护数据架构的前提下，引入一层**语义层（Ontology）**，把“表和字段”提升为“业务对象、关系、动作和规则”，让 UI、API、PM Assistant 和后续系统都面向同一套业务语言工作。

## 1. 为什么要加语义层

现有 MVP 的数据架构是“表 → 仓储方法 → REST 接口 → 页面”：

- 业务概念散落在 SQL 列名（`records.data_type`、`project_settings.contract_type`）和仓储函数里（`_build_project` 有 300 行聚合逻辑）。
- 写操作是一组零散的 REST 接口，规则（已完成里程碑锁定、已到账回款不可删除）藏在代码分支里，没有统一的审计记录。
- 权限只到“菜单”一级，无法表达“能看项目但不能看金额”这类语义级规则。

本体层把这些隐性知识显式化、可查询、可治理：

| 本体概念 | 回答的问题 | 在 TSG PM 中的落点 |
|---|---|---|
| **Object Type** 对象类型 | 业务世界里有哪些“东西”？ | 项目、合同、销售机会、客户、员工、工时记录、里程碑、回款节点、管理干预 |
| **Object** 对象 | 某个具体的东西是什么？ | `TPL149` 这个项目、员工 `E001` |
| **Property** 属性 | 这个东西有哪些特征？来自哪里？ | `Project.contractType` ← `project_settings.contract_type`（人工维护） |
| **Link Type** 关系类型 | 东西之间怎么关联？ | 项目 → 里程碑（1:N）、员工 ↔ 项目（M:N，经由工时） |
| **Action Type** 动作类型 | 人可以对它做什么？有什么前置条件？ | 确认里程碑完成、确认回款到账、设置项目 |
| **Function** 函数 | 从事实怎么推导出判断？ | 项目风险评估、预算消耗、员工工时利用率 |
| **Safe** 安全 | 谁能看什么、做什么？ | 对象类型可见性、属性标记（金额/人员）、动作授权、审计 |

## 2. 修订后的逻辑架构

```text
┌──────────────────────────────────────────────────────────────────────────┐
│ 应用层  React 页面 · 本体浏览器 · PM Assistant · 外部系统（REST）           │
├──────────────────────────────────────────────────────────────────────────┤
│ 安全层 Safe   对象类型可见性 · 属性标记脱敏 · 动作授权 · 动作审计日志          │
├──────────────────────────────────────────────────────────────────────────┤
│ 动力层 Kinetic                                                            │
│   Action Types：参数 → 校验 → 提交条件 → 写回（Writeback）→ 审计            │
│   Functions：风险评估 · 预算消耗 · 回款状态 · 健康度 · 员工利用率           │
├──────────────────────────────────────────────────────────────────────────┤
│ 语义层 Semantic（Ontology）                                                │
│   Object Types · Properties（含来源映射 / 派生函数 / 安全标记）· Link Types  │
├──────────────────────────────────────────────────────────────────────────┤
│ 存储层  SQLite                                                            │
│   系统接口数据（只读）：snapshots / records / time_entries                  │
│   人工维护数据（写回）：project_settings / milestones / payment_nodes /     │
│                        interventions / worktime_baseline_config            │
│   本体运行数据：ontology_action_log                                         │
├──────────────────────────────────────────────────────────────────────────┤
│ 集成层  CRM 手工导入（xlsx/csv/json）· 工时导入 · 快照校验与切换             │
├──────────────────────────────────────────────────────────────────────────┤
│ 数据源  CRM（合同/订单、销售机会） · 工时系统                               │
└──────────────────────────────────────────────────────────────────────────┘
```

设计原则：

1. **语义层不复制数据**：对象在查询时由后端数据集“物化”（materialize），物理表仍是唯一事实来源。
2. **读写分离**：系统接口数据只能经集成层更新；人工维护数据只能经 **Action** 写回。两类数据在属性上分别标注 `source_kind = system | manual | derived`。
3. **规则显式化**：派生属性必须指向一个 Function；写操作的前置条件必须登记为 Action 的提交条件（submission criteria）。
4. **安全贯穿**：每次读对象、遍历关系、调用函数、执行动作都经过同一个安全策略判断。
5. **兼容演进**：原有 `/api/v1/projects/...` 写接口保留，但内部同样写入本体动作审计日志；新能力统一走 `/api/v1/ontology/...`。

## 3. 对象类型（Object Types）

| API 名 | 中文名 | 主键 | 标题属性 | 后端数据集 | 可见权限 |
|---|---|---|---|---|---|
| `Project` | 项目 | `projectNumber` | `subject` | CRM 记录按项目编号聚合 + `project_settings` + 工时/里程碑/回款 | projects / health / resource |
| `CostObject` | 成本对象（项目代码） | `code` | `title` | 工时与 CRM 中出现过的全部项目代码 + `opportunity_outcomes` + `investment_settings` | projects / investment / resource |
| `Contract` | 合同/订单 | `recordId` | `subject` | `records`（当前快照，`data_type=contract_order`） | crm / projects |
| `Opportunity` | 销售机会 | `recordId` | `subject` | `records`（当前快照，`data_type=sales_opportunity`） | crm / projects |
| `Customer` | 客户 | `customerName` | `customerName` | `records.customer` 去重聚合 | crm / projects |
| `Employee` | 员工 | `employeeId` | `employeeName` | `time_entries` 按员工聚合 | projects / employeeWorktime / resource |
| `TimeEntry` | 工时记录 | `externalId` | `workContent` | `time_entries` | projects / employeeWorktime / resource |
| `Milestone` | 里程碑 | `milestoneId` | `name` | `milestones` | projects |
| `PaymentNode` | 回款节点 | `paymentNodeId` | `name` | `payment_nodes` | projects |
| `PaymentTerm` | 回款约定 | `paymentTermId` | `name` | `payment_terms` + 关联的回款节点与里程碑 | projects |
| `Intervention` | 管理干预 | `interventionId` | `title` | `interventions` | projects |
| `OperatingPolicy` | 运营口径参数 | `configId` | `configId` | `worktime_baseline_config` + `investment_settings` | projects / health / resource / employeeWorktime / investment / settings |
| `AnnualOperatingPlan` | 年度经营计划（v3.0） | `planId` | `planId` | `annual_operating_plans` | department / settings |

`Customer` 和 `Employee` 在物理层**没有独立的表**——它们是语义层识别出来的业务实体，这正是本体的价值：业务上存在的东西即使在源系统里只是一列，也能成为可查询、可关联的对象。

## 4. 属性（Properties）

每个属性登记：`apiName`（camelCase 语义名）、`displayName`、`dataType`、`sourceKind`、`source`（物理列或派生函数）、`marking`（安全标记）、`enumValues`、`editedBy`（可修改它的动作）。

数据类型：`string`、`integer`、`decimal`、`money`、`percent`、`date`、`datetime`、`boolean`、`enum`、`json`。

`Project` 的关键属性示例：

| 属性 | 类型 | 来源类型 | 来源 | 标记 | 由动作修改 |
|---|---|---|---|---|---|
| `projectNumber` | string | system | `records.project_number` | — | — |
| `subject` | string | system | `records.subject`（主合同） | — | — |
| `contractType` | enum | manual | `project_settings.contract_type` | — | `configureProject` |
| `lifecycleStatus` | enum | manual | `project_settings.lifecycle_status` | — | `configureProject` |
| `plannedPersonDays` | decimal | manual | `project_settings.planned_person_days` | — | `configureProject` |
| `contractValue` | money | system | Σ `records.total_amount` | `FINANCE` | — |
| `receivedAmount` | money | derived | Σ 已确认回款节点 | `FINANCE` | `confirmPaymentReceived` |
| `reportedPersonDays` | decimal | derived | Σ 工时 / 每人天小时数 | — | — |
| `budgetUtilization` | percent | derived | `projectBudgetStatus` | — | — |
| `riskLevel` | enum | derived | `projectRiskAssessment` | — | — |

完整定义见 `backend/app/ontology/metadata/` 下的 YAML 文件，运行时可通过 `GET /api/v1/ontology/schema` 查询。

## 5. 关系类型（Link Types）

| API 名（正向 / 反向） | 源 → 目标 | 基数 | 连接方式 |
|---|---|---|---|
| `contracts` / `project` | Project → Contract | 1:N | `projectNumber` |
| `opportunities` / `project` | Project → Opportunity | 1:N | `projectNumber` |
| `customer` / `projects` | Project → Customer | N:1 | `customerName` |
| `contracts` / `customer` | Customer → Contract | 1:N | `customerName` |
| `opportunities` / `customer` | Customer → Opportunity | 1:N | `customerName` |
| `timeEntries` / `project` | Project → TimeEntry | 1:N | `projectNumber` |
| `timeEntries` / `employee` | Employee → TimeEntry | 1:N | `employeeId` |
| `team` / `workedProjects` | Project ↔ Employee | M:N | 经由 `TimeEntry` |
| `milestones` / `project` | Project → Milestone | 1:N | `projectNumber` |
| `paymentNodes` / `project` | Project → PaymentNode | 1:N | `projectNumber` |
| `paymentNode` / `milestone` | Milestone → PaymentNode | 1:1 | `paymentNodeId` |
| `interventions` / `project` | Project → Intervention | 1:N | `projectNumber` |

关系可双向遍历，例如：`Customer → projects → team` 回答“这个客户的项目都有谁在投入”。

## 6. 动作类型（Action Types）

动作是**唯一**允许修改人工维护数据的入口。执行管线：

```text
请求参数
  → ① 安全：调用者是否具备动作所需权限
  → ② 参数校验：必填、类型、枚举、对象引用存在
  → ③ 提交条件：业务前置条件（例如“已完成的里程碑不可编辑”）
  → ④ 写回：调用领域仓储，写入人工维护表（单事务）
  → ⑤ 审计：写入 ontology_action_log（成功 / 被拒绝 / 失败）
```

| 动作 | 目标对象 | 写回 | 提交条件 |
|---|---|---|---|
| `configureProject` 设置项目 | Project | `project_settings` | 建设类/维护类必须有预算人天；计划结束日不早于开始日 |
| `createMilestone` 新建里程碑 | Project | `milestones`（+`payment_nodes`） | 回款节点需同时提供回款日期与金额 |
| `editMilestone` 编辑里程碑 | Milestone | `milestones` | 已完成的里程碑锁定 |
| `deleteMilestone` 删除里程碑 | Milestone | `milestones` | 已完成锁定；关联回款已到账则不可删除 |
| `confirmMilestoneCompletion` 确认里程碑完成 | Milestone | `milestones` | 未完成 |
| ~~`createPaymentNode` 新建回款节点~~ | Project | `payment_nodes` | 6.0.0 已取消，回款节点由回款约定关联里程碑产生 |
| `editPaymentNode` 编辑回款节点 | PaymentNode | `payment_nodes` | 未到账 |
| `deletePaymentNode` 删除回款节点 | PaymentNode | `payment_nodes` | 未到账；不能是里程碑关联节点 |
| `confirmPaymentReceived` 确认回款到账 | PaymentNode | `payment_nodes` | 未到账 |
| `openIntervention` 发起管理干预 | Project | `interventions` | 截止日期必填，类型为枚举（8.0.0） |
| `updateInterventionStatus` 更新干预状态 | Intervention | `interventions` | 已关闭的干预不可重新打开 |

支持 `validateOnly`：只跑 ①②③，返回每一条提交条件的结果，不写数据——前端可在提交前提示“为什么不能做”。

## 7. 函数（Functions）

函数是**可复用、可解释的业务规则**，输入对象（或对象 + 参数），输出结构化结果。派生属性都指向函数。

| 函数 | 输入 | 输出 |
|---|---|---|
| `projectRiskAssessment` | Project | 风险等级、原因、异常告警 |
| `projectBudgetStatus` | Project | 预算人天、已填报人天、剩余人天、使用率、审批中人天 |
| `projectPaymentStatus` | Project | 合同额、开票、CRM 回款、回款节点计划/到账、下一个回款节点 |
| `projectHealthForPeriod` | Project, startMonth, endMonth | 期间人天、累计人天、趋势、健康状态 |
| `employeeUtilization` | Employee, month | 期间工时、基线、利用率、状态 |
| `portfolioSummary` | 筛选条件 | 项目数、合同总额、回款、风险分布 |

## 8. 安全（Safe）

在原有“菜单权限”之上，增加三层语义安全：

1. **对象类型可见性**：每个 Object Type 声明 `readPermissions`（满足任一即可）。不可见的类型不出现在 schema、搜索和关系遍历结果中。
2. **属性标记（Markings）**：
   - `FINANCE` 财务金额：合同额、回款、开票、计划回款金额。需要 `projects` 或 `crm` 权限。
   - `PERSONNEL` 人员工时：员工个人工时、利用率。需要 `employeeWorktime` 或 `resource` 权限。项目管理人员可以看到项目团队成员和工作内容，但看不到个人工时数。
   - 无权查看的属性值返回 `null`，并在 `redactedProperties` 中列出——调用方能知道“这里有数据但你看不到”，而不是误以为是空值。
3. **动作授权**：每个 Action Type 声明 `requiredPermissions`；函数同理。
4. **审计**：所有动作（含旧 REST 写接口）写入 `ontology_action_log`：谁、何时、对哪个对象、用什么参数、结果如何。对象详情可直接查看其动作历史。

管理员（`is_admin`）拥有全部权限。新增菜单权限 `ontology`，用于访问“本体浏览器”页面。

## 9. API

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/v1/ontology/schema` | 当前用户可见的完整本体定义 |
| GET | `/api/v1/ontology/objects/{objectType}` | 对象列表：`q` 全文、`where.<property>=` 精确筛选、`orderBy`、`page`、`pageSize` |
| GET | `/api/v1/ontology/objects/{objectType}/{primaryKey}` | 单个对象（含关系计数） |
| GET | `/api/v1/ontology/objects/{objectType}/{primaryKey}/links/{linkApiName}` | 关系遍历 |
| GET | `/api/v1/ontology/objects/{objectType}/{primaryKey}/actions` | 该对象可执行的动作及提交条件结果 |
| POST | `/api/v1/ontology/actions/{actionType}/apply` | 执行动作；`{"parameters": {...}, "validateOnly": false}` |
| GET | `/api/v1/ontology/action-log` | 动作审计日志，可按对象过滤 |
| POST | `/api/v1/ontology/functions/{functionName}/execute` | 执行函数 |
| POST | `/api/v1/ontology/objectSets/loadObjects` | 对象集查询（OSDK 结构）：`objectSet`、`select`、`orderBy`、`pageSize`、`pageToken` |
| POST | `/api/v1/ontology/objectSets/aggregate` | 对象集聚合：`objectSet`、`aggregation`、`groupBy` |
| GET | `/api/v1/ontology/index` | 对象索引状态（需要 `ontology` 权限） |
| POST | `/api/v1/ontology/index/refresh` | 强制重建全部对象索引（需要 `ontology` 权限） |

## 10. 元数据驱动与版本治理（v1.1）

参考 Hasura OpenDD 和 operational-ontology，采用“**结构写成数据，规则写成代码**”的原则：

| 放在 YAML 元数据（`backend/app/ontology/metadata/`） | 放在代码（`rules.py`，按名称注册） |
|---|---|
| 本体清单与版本号、值类型（枚举）、安全标记 | 数据源（datasource）：把物理表物化为对象 |
| 对象类型、属性、物理映射、来源类型、标记 | 关系解析器（resolver）：多对多等派生关系 |
| 关系类型（join 键或 resolver 名称） | 提交条件（criterion），可带参数，例如 `statusIsNot(status, reason)` |
| 动作类型：参数、权限、修改范围、写回数据集、提交条件引用 | 动作处理器（handler）：经 `ProjectRepository` 写回 |
| 函数：参数、输出类型、权限、实现名称 | 函数实现（function） |

每个元数据文档统一为 `{kind, version, definition}`，kind 包括 `Ontology / ValueType / Marking / ObjectType / LinkType / ActionType / Function`。

**编译流程**（`compiler.py`）：解析 YAML → 按 kind 做结构校验（未知字段、类型、格式即报错，并定位到文件和第几个文档） → 解析引用（值类型、标记、权限、对象类型、属性、规则名称、提交条件参数签名） → 派生 `editedBy`（由动作的 `edits` 自动反推，不在属性上重复声明） → 计算内容指纹（规范化 JSON 的 SHA-256，与格式和注释无关）。任何错误都会让服务启动失败，并一次性列出所有问题。

**版本治理**（`versioning.py`，表 `ontology_versions`）：

- 启动时登记 `Ontology.version`（语义化版本号）和内容指纹。
- 同一版本号内容不同 → 拒绝启动，提示升级版本号。
- 新版本号低于已登记的最高版本 → 拒绝启动；重新启用已登记的旧版本（内容一致）允许，用于回滚。
- 每个版本保存完整元数据快照，可按对象、属性、参数、提交条件逐项比较；删除对象/属性/参数、修改类型或主键、新增必填参数、收紧权限会标记为**破坏性变更**。

接口：`GET /api/v1/ontology/versions`、`GET /api/v1/ontology/versions/{version}`、`GET /api/v1/ontology/versions/diff?from=&to=`（需要 `ontology` 权限）。前端“本体浏览器 → 元数据与版本”页签展示定义文件、值类型、版本历史和差异。

**修改本体的流程**：编辑 YAML → 升级 `metadata/ontology.yaml` 中的 `version` → 运行 `pytest` → 重启服务。新增规则时先在 `rules.py` 注册，再在 YAML 中按名称引用。

## 11. 对象集查询与对象索引（v1.2）

### 11.1 对象集（Object Set）

请求结构按 Palantir 官方 SDK（`foundry-platform-python` 的 Ontology v2 模型）对齐，概念可以直接迁移：

| 对象集类型 | 结构 | 含义 |
|---|---|---|
| `base` | `{type, objectType}` | 某对象类型的全部对象 |
| `static` | `{type, objectType, objects: [主键]}` | 指定对象 |
| `filter` | `{type, objectSet, where}` | 按条件过滤 |
| `union` / `intersect` / `subtract` | `{type, objectSets: [...]}` | 并集 / 交集 / 差集（同一对象类型） |
| `searchAround` | `{type, objectSet, link}` | 沿关系检索，结果变为目标对象类型，自动去重 |

where 条件：`eq`、`in`、`gt`、`gte`、`lt`、`lte`、`isNull`、`startsWith`、`contains`（数组元素/文本包含）、`containsAnyTerm`、`containsAllTerms`、`and`、`or`、`not`。比较按属性类型进行：金额、人天按十进制，日期按 ISO 字符串，枚举值会校验取值范围。

聚合指标：`count`、`sum`、`avg`、`min`、`max`、`exactDistinct`、`approximateDistinct`（当前为精确计算）；分组：`exact`（支持 `maxGroupCount`，超出部分计入 `excludedItems`）、`fixedWidth`、`ranges`。

与 Foundry 的差异（有意为之）：
- `static` 用主键而不是 RID，因此需要带 `objectType`；
- 数值聚合结果返回十进制字符串，不用浮点，保证金额精确；
- 数组属性（如 `riskReasons`）按元素分组，可直接统计“各风险原因涉及多少项目”。

安全：对象集中每个对象类型都要可见；按带标记的属性过滤、排序、分组或计算指标，需要该标记的权限（否则 403），防止通过查询结果反推敏感值。

示例——“逾期里程碑所在项目的项目团队”：

```json
{"type": "searchAround", "link": "team",
 "objectSet": {"type": "searchAround", "link": "project",
   "objectSet": {"type": "filter",
     "objectSet": {"type": "base", "objectType": "Milestone"},
     "where": {"type": "and", "value": [
       {"type": "lt", "field": "plannedEnd", "value": "2026-10-23"},
       {"type": "not", "value": {"type": "eq", "field": "status", "value": "completed"}}]}}}}
```

### 11.2 对象索引

之前每次请求都从头计算全部对象；现在每个对象类型的物化结果缓存在进程内的对象索引中（`index.py`）：

- **变更感知**：`ontology_dataset_versions` 表记录每个底层数据集的版本号，由 SQLite 触发器在任何写入（CRM 导入、工时导入、动作写回、原有接口、快照切换）时自动加一。无论数据从哪条路径写入都不会漏掉。
- **按需失效**：对象类型的缓存签名 = 当天日期 + 其 `backingDatasets` 的版本号。只有相关数据集变化（或跨天，因为逾期状态依赖日期）才重建，其余类型继续命中缓存。例如改项目设置只重建“项目”，员工和工时保持缓存。
- **导入时刷新**：CRM 导入和工时导入成功后，在后台任务中立即重建失效的类型；服务启动时也会预热全部索引。
- **元数据约束**：`backingDatasets` 必须是已登记触发器的数据集，否则编译失败，避免缓存永远不失效。
- **可观测**：`GET /api/v1/ontology/index` 返回每个类型的对象数、是否最新、构建耗时、构建次数和命中次数；前端“对象集查询”页顶部可查看和强制重建。

当前粒度是“对象类型级重建”。后续数据量变大时，可以改为按主键的增量更新，或把索引落到 SQLite/外部搜索引擎。

### 11.3 计算口径如何落在本体里（v2.0）

业务口径分成两类，各自放在本体的固定位置：

- **可调的数值**放在 `OperatingPolicy`（运营口径参数）这个对象上，例如预算关注线、利用率阈值、商机停滞天数、丢单状态。修改只能经由「调整运营口径」动作或系统设置页，两条路径都写审计日志。参数所在的表已登记为对象索引的数据集，所以修改后依赖它的项目风险和健康度会自动重算。
- **计算方法**写在属性的 `source` 说明和规则代码中。例如 `Project.outstandingReceivableAmount` 的说明就是待回款的公式；本体浏览器的「本体模型」页可以直接查到。

完整的口径清单，以及每条口径对应的对象、属性或函数，见 [BUSINESS_RULES.md](./BUSINESS_RULES.md)。

### 11.4 部门经营（v3.0.0）

v3.0.0 是破坏性变更：`Project.recognizedRevenueAmount` 退役，由经营口径的 `Project.confirmedRevenue` 取代。新增内容：

- **项目**：人工维护的经营输入（合同人天单价、税率、外部采购、商务费用、目标毛利率及覆盖原因、剩余人天估算），以及派生的暂估收入、可用成本、可支配人天、动态成本、三种毛利率、成本超前和经营状态。派生属性的 `derivedFrom` 都指向函数 `projectEconomics`，计算在 `backend/app/economics.py`。
- **员工、客户、回款节点**：员工增加资源健康属性，客户增加经营汇总属性，回款节点增加「计入确认收入」。
- **新对象 `AnnualOperatingPlan`**：部门年度目标。它和 `OperatingPolicy` 一样不与其他对象关联，说明里以「独立对象：原因」声明，lint 据此跳过孤立对象检查。
- **动作**：「设置项目」增加经营输入与校验条件 `economicsInputsValid`（直接调用仓储的校验函数）；「调整运营口径」增加 9 个经营参数与 `economicsPolicyValid`（与系统设置页同一取值范围）；新增「设定年度经营计划」。
- **函数**：`projectEconomics`、`customerEconomics`、`resourceHealth`、`departmentOperatingReview`。没有 `FINANCE` 标记的用户执行时，金额和含金额的依据文本被脱敏。
- **权限**：新增菜单权限 `department`。它可以读取项目、客户和员工对象，并持有 `FINANCE` 与 `PERSONNEL` 标记，与部门经营页面 `/api/v1/department/*` 的数据范围一致。
- **值类型**：`RevenueRecognitionMethod`、`EconomicsStatus`、`ResourceHealthStatus`。

规模：13 个对象类型、18 种关系、18 个动作、14 个函数、2 个安全标记。构建包见 [2026-10-26-pmo-economics.yaml](./ontology-builds/2026-10-26-pmo-economics.yaml)。

### 11.5 分析从本体推导（v3.1.0，第一阶段）

用户 2026-10-26 要求：基础程序只维护项目主数据和关键字段，分析和监控都从本体推导。第一阶段覆盖项目管理页、项目详情和部门经营。

- **分层**：`ProjectRepository` 只负责导入、维护、写入校验和审计，用 `project_sources()` 交出每个项目的原始数据，不再含任何项目分析计算，也不引用本体（有测试守护）。原先的计算代码原样移到 `backend/app/ontology/derivations/`（`project.py`、`economics.py`），年度计划的维护移到 `app/plans.py`。
- **推导规则（derivation）**：新增的元数据概念。对象类型用 `derivations` 声明推导顺序，规则在 `rules.py` 中以 `@RULES.derivation` 注册；每个派生属性的 `derivedFrom` 必须是本对象的推导规则之一。运行时先由数据源物化主数据，再依次执行推导规则；规则的输出与元数据声明不一致时直接报错（`DerivationError`）。规则之间以「__」开头的内部字段传递中间结果，这些字段不是属性，永远不会序列化。Project 的三条规则：`projectFacts`（风险、预算、回款、里程碑、待办与异常提醒）、`projectEconomics`（人天经营口径）、`projectInvestment`（投入阶段）。
- **页面函数**：`projectList`、`portfolioHealth`、`projectOverview`、`portfolioEconomics`、`customerEconomicsRollup`，加上已有的 `departmentOperatingReview`、`resourceHealth`。页面直接调用这些函数；原有的分析接口保留一个版本，内部调用同一批函数，返回格式不变。
- **脱敏**：页面函数按 FINANCE / PERSONNEL 标记隐藏金额和个人工时，结果中的 `redacted_markings` 列出被隐藏的标记。
- **缓存**：推导结果随 Project 对象缓存在对象索引中，写入通过数据集版本失效，跨天重建。
- **尚未迁移**：资源运营监控、调度沙盘、员工工时评价（第二阶段）和投入成本分析（第三阶段）。它们的计算暂留在基础程序，但读取的项目事实已经来自本体。

规模：13 个对象类型、18 种关系、18 个动作、19 个函数、3 条推导规则、2 个安全标记。构建包见 [2026-10-26-ontology-first-phase1.yaml](./ontology-builds/2026-10-26-ontology-first-phase1.yaml)。

### 11.6 暂停人天经营口径（v4.0.0）

财务数据还不能对应到项目，用户决定暂不维护财务字段，并连同经营口径一起暂停（破坏性变更）：

- 删除项目的 7 个经营输入（合同人天单价、税率、外部采购、商务费用、目标毛利率、覆盖原因、剩余人天估算）与 15 个经营属性、推导规则 `projectEconomics`、客户的经营汇总属性、回款节点的「计入确认收入」、值类型 `RevenueRecognitionMethod` 与 `EconomicsStatus`。
- 删除函数 `projectEconomics`、`customerEconomics`、`portfolioEconomics`、`customerEconomicsRollup`，以及接口 `/api/v1/department/customers`、`/api/v1/department/projects`。
- 「设置项目」动作和基础程序的项目设置接口不再接收经营输入；运营口径参数移除只服务经营口径的五项；校验规则改名为 `policyRangesValid`；年度计划不再维护确认收入与毛利率目标。
- 部门复盘（`DepartmentAnalysis.department_review`）只保留新签、回款、投入人天、利用率、人数与不依赖单价的信号。
- 保留：数据库列与已录数据、`derivations/economics.py` 中的纯计算函数及 SEY 示例测试、3.0.0 构建包的规则卡，供恢复时使用。

规模：13 个对象类型、18 种关系、18 个动作、15 个函数、2 条推导规则、2 个安全标记。构建包见 [2026-10-27-pause-economics.yaml](./ontology-builds/2026-10-27-pause-economics.yaml)。

### 11.7 属性量纲（v4.1.0）

每个数值属性（integer、decimal、money、percent）都要声明量纲 `unit`：`yuan`（元）、`personDay`（人天）、`hour`（小时）、`day`（天）、`month`（个月）、`percent`（%）、`percentagePoint`（个百分点）、`person`（人）、`count`（个）或 `none`（无量纲，用于年度、序号等编号）。编译器检查三件事：数值属性必须有量纲；非数值属性不能有量纲；money 当且仅当 `yuan`，percent 当且仅当 `percent`。

- 本体结构接口为每个属性返回 `unit` 和中文单位名 `unitLabel`；本体浏览器的属性表在类型后显示单位，对象详情按量纲加单位（个数和编号不加）。
- lint 按量纲识别金额（`yuan` 没有 FINANCE 标记即提示），不再按属性名猜测——这条规则曾两次误报（经验库 L06、L15）。
- 依据：Kokar 等《Ontology-based situation awareness》(2009) 为属性值引入量纲类型。构建包见 [2026-10-27-property-units.yaml](./ontology-builds/2026-10-27-property-units.yaml)。

### 11.8 维护在本体中进行（v4.2.0）

导入（CRM、工时的新增和修改）仍由基础程序完成；导入后的补充维护全部在本体中进行。

- **维护要求**：对象类型用 `maintenanceRequirements` 声明导入后必须补充的内容。每条要求二选一：某个人工维护属性必须有值（`property`，可用 `missingValues` 排除「未分类」这类占位值），或至少有若干关联对象（`link` + `minCount`）；可加适用条件 `when`（一条或多条，全部满足才适用；每条写 `in` 或 `notIn`，枚举取值由编译器核对），并用 `action` 指明由哪个动作维护。编译器检查属性是人工维护的、关系带连接键、动作确实修改该属性或创建关联对象。
- **维护状态**：通用推导规则 `maintenanceStatus` 按声明给出 `maintenanceChecklist`（每条适用要求是否已维护）、`maintenanceGapCount` 和 `maintenanceComplete`；项目事实中的「人工维护尚未完成」提醒用同一结果。函数 `maintenanceWorklist` 列出待维护对象，并统计每条要求的已维护与待维护数量；`portfolioHealth` 增加维护状态筛选和待维护项目数。
- **写入**：项目设置、里程碑、回款约定、回款节点、管理干预、年度计划的写入都是本体动作。页面直接调用动作；原维护接口保留一个版本，改为调用同一动作并按原格式返回写入的记录（动作以 `include_record` 返回）。审计日志只剩本体动作一种渠道。系统设置页的运营参数和投入成本参数暂时仍走基础程序接口。
- **顺带修复**：新建里程碑的日期校验曾读取目标对象（项目）的计划开始日；对象索引预热时漏报被连带重建的对象类型。

规模：13 个对象类型、18 种关系、18 个动作、16 个函数、3 条推导规则、2 个安全标记。构建包见 [2026-10-27-ontology-maintenance.yaml](./ontology-builds/2026-10-27-ontology-maintenance.yaml)。

### 11.9 追加维护要求（v4.3.0）

只改元数据就追加了要求，没有改维护状态的代码，验证了 4.2.0 的声明式设计。

- **项目**：新增「指定项目经理」「填写计划开始日期」「填写计划结束日期」，由「设置项目」维护，共 6 条要求。
- **回款约定**：新增「关联里程碑」（`linkedMilestoneId`），由「编辑里程碑」维护；「新建里程碑」也可以带 `paymentTermId` 直接关联。回款约定的派生属性（回款节点、计划回款日、回款状态）移入推导规则 `paymentTermFacts`，数据源只物化维护的数据。

规模：13 个对象类型、18 种关系、18 个动作、16 个函数、4 条推导规则、2 个安全标记。构建包见 [2026-10-27-maintenance-requirements.yaml](./ontology-builds/2026-10-27-maintenance-requirements.yaml)。

### 11.10 维护要求的豁免条件（v4.4.0）

售前阶段和已结束、已关闭的项目不要求项目经理和计划起止。适用条件新增 `notIn` 并支持多条件：

```yaml
when: [{property: contractType, notIn: [sales]}, {property: lifecycleStatus, notIn: [completed, closed]}]
```

用「不在」表达豁免，以后新增项目类型时要求默认适用。构建包见 [2026-10-27-maintenance-exemptions.yaml](./ontology-builds/2026-10-27-maintenance-exemptions.yaml)。

### 11.11 取消资源调度沙盘（v5.0.0）

用户 2026-10-27 决定取消资源调度沙盘，后续基于本体重新设计资源分析测算。删除函数会让调用方失效，属于破坏性变更，升主版本。

- **删除**：函数 `resourceSandbox`；基础程序中的沙盘计算与新项目需求模拟；接口 `GET /api/v1/resource-sandbox`、`POST /api/v1/resource-sandbox/simulate`；前端「资源调度沙盘」页面和本体浏览器中的沙盘结果视图。
- **保留**：资源运营监控与 `resourceHealth`、中国工作日历 `workingCalendar`；运营口径参数的利用率最低线和优秀线（资源运营监控的可调剂人天和负荷分级仍在使用），说明中去掉了沙盘用途。
- 历史构建包和设计稿中关于沙盘的内容保留原文，记录当时的决定。

规模：13 个对象类型、18 种关系、18 个动作、15 个函数、4 条推导规则、2 个安全标记。构建包见 [2026-10-27-retire-resource-sandbox.yaml](./ontology-builds/2026-10-27-retire-resource-sandbox.yaml)。

### 11.12 有效工时（v5.1.0）

用户 2026-10-28 决定：已驳回和草稿工时不计入统计，已提交仍计入（不以审批通过为前提）。

- **工时记录**新增派生属性「计入有效工时」（`countsAsEffort`），可以用对象集查出不计入的工时。判定写在基础程序的 `_counts_as_effort`，项目推导、员工、资源运营监控、部门资源健康和投入成本分析共用同一判定，保证项目和员工两侧同口径。
- 项目详情的月度工时清单仍列出全部工时，不计入的单独标明条数和人天。
- **Excel 重复导入**：同一条工时的审批状态只向前更新（已提交 → 已确认或已驳回），因为 Excel 没有可靠的更新时间，不能让旧文件把已确认改回去。接口导入仍按源更新时间覆盖。

规模不变（新增 1 个属性）。构建包见 [2026-10-28-effective-worktime.yaml](./ontology-builds/2026-10-28-effective-worktime.yaml)。

### 11.13 销售机会的转化状态（v5.2.0）

用户 2026-10-28 发现已签合同的 TPL149 仍出现在「销售机会」中。原因是对象说明写着「尚未被合同合并的销售机会」，数据源却从未过滤，页面上也看不出商机已转化。用户选择保留已转化的商机并标明状态：

- 「已转化」是商机的状态而不是另一种对象（原则 3）。新增派生属性「已转化为合同」（`convertedToContract`），判定与导入时的转化规则一致：同一项目编号已有合同或订单即为已转化。对象说明改为与数据一致。
- 字段与 CRM 商机模板对齐：`signedAt` 显示为「预计签单日期」（合同的签订日期不变，同名异义按对象拆开），新增「销售阶段」（`salesStage`）。
- 对象列表固定显示前四个属性，因此调整属性顺序为项目编号、状态、赢率、已转化为合同；原来的客户、分类在商机模板中不存在，列表一直为空。

规模不变（新增 2 个属性）。构建包见 [2026-10-28-opportunity-conversion.yaml](./ontology-builds/2026-10-28-opportunity-conversion.yaml)。

### 11.14 客户的已回款与已开票（v5.3.0）

客户新增「已回款」（`totalReceivedAmount`）和「已开票」（`totalInvoicedAmount`），与「合同总额」同源：都取该客户合同/订单的 CRM 金额，对应项目上的 `crmReceivedAmount`、`invoicedAmount`；加 FINANCE 标记，在客户详情的「CRM 汇总」中紧接合同总额显示。回款节点的人工到账不混入，避免两个来源相加。构建包见 [2026-10-28-customer-receipts.yaml](./ontology-builds/2026-10-28-customer-receipts.yaml)。

### 11.15 签约年度维度（v5.4.0）

用户 2026-10-28 要求以 CRM 合同的「签约时间」划分年度，测算按年度的运营指标。

- **属性**：`Contract.signedYear`（签约时间的年份）；`Project.signedYear`（最早一份合同的年份，由推导规则 `projectFacts` 计算）。年份判定写在基础程序的 `_signed_year`，合同、项目、客户和函数共用。
- **客户本年度**：`currentYearContractValue`、`currentYearReceivedAmount`、`currentYearInvoicedAmount`，只汇总签约年度等于服务器当前年度的合同；对象索引的缓存键含当天日期，跨年自动切换。
- **函数**：`customerAnnualSummary(year?)` 按年度、客户汇总合同数、项目数、新签额、开票、回款，金额按 FINANCE 脱敏。CRM 的开票、回款没有发生日期，按签约年度归集。
- **浏览器**：对象浏览中，带 `signedYear` 的对象类型显示年度筛选（列表接口的 `where.signedYear`）；对象集查询可按签约年度筛选和精确值分组。

规模：13 个对象类型、18 种关系、18 个动作、16 个函数、4 条推导规则、2 个安全标记。构建包见 [2026-10-28-signing-year.yaml](./ontology-builds/2026-10-28-signing-year.yaml)。

### 11.16 客户最近签订只取合同（v5.4.1）

`Customer.latestSignedAt` 原取客户全部 CRM 记录 `signed_at` 的最大值，而商机把「预计签单日期」存在同一列，客户有商机时会显示尚未签约的日期。改为只取合同/订单的签订日期（与 L30「同一物理列在两类记录中含义不同」同类）。只改派生口径与说明，升修订号。构建包见 [2026-10-28-customer-latest-signing.yaml](./ontology-builds/2026-10-28-customer-latest-signing.yaml)。

### 11.17 引用参数的候选与带出（v5.5.0）

- **候选**：对象动作接口为 `object_ref` 参数返回候选对象（与目标同一项目，按 `projectNumber` 限定）和 `currentValue`（已指向目标的对象，如已关联该里程碑的回款约定）；本体浏览器显示为下拉框，可「解除关联」。
- **fills**（7.0.0 起改为 `optionDetails`，见 11.19）：参数元数据新增 `fills: {参数: 被引用对象的属性 | "=本动作参数"}`。选中被引用对象后，表单带出这些参数并锁定、提交时不发送；编译器校验键和值都存在。新建、编辑里程碑的「关联回款约定」声明 `fills: {paymentAmount: plannedAmount, paymentDate: "=plannedEnd"}`，与基础程序实际写入回款节点的口径一致；校验条件 `paymentFieldsComplete` 在关联约定时不再要求另填日期和金额。
- **项目**：新增 `paymentTermCount`、`unlinkedPaymentTermCount`（推导规则 `projectFacts`），与 `paymentNodeTotal` 并列，说明约定未关联里程碑时还没有回款节点。

构建包见 [2026-10-28-term-linked-milestone-form.yaml](./ontology-builds/2026-10-28-term-linked-milestone-form.yaml)。

### 11.18 取消新建回款节点（v6.0.0）

用户 2026-10-28 说明回款都按合同条款登记，独立新建回款节点用不到。删除动作 `createPaymentNode` 和接口 `POST /api/v1/projects/{项目编号}/payment-nodes`（返回 404），属于破坏性变更，升主版本。新的回款计划只有一条路径：新建回款约定 → 新建或编辑里程碑时关联 → 生成回款节点。编辑、确认到账、删除回款节点的动作不变，存量节点照常维护；里程碑上不关联约定的「商务回款节点」（历史回款事件）本次保留。基础程序的 `create_payment_node` 仍供示例数据初始化使用，不对外提供。

规模：13 个对象类型、18 种关系、17 个动作、16 个函数、4 条推导规则、2 个安全标记。构建包见 [2026-10-28-retire-create-payment-node.yaml](./ontology-builds/2026-10-28-retire-create-payment-node.yaml)。

### 11.19 回款节点只由回款约定产生（v7.0.0）

用户 2026-10-28 决定一并取消里程碑上单独填写回款日期和金额的写法。新建、编辑里程碑删除参数 `isPaymentNode`、`paymentDate`、`paymentAmount` 和对应校验条件（破坏性变更，升主版本）；里程碑只有关联回款约定时才有回款节点。5.5.0 的 `fills` 随目标参数删除而失去用途，改为 `optionDetails`：选中候选对象后在下方显示其若干属性（回款约定显示约定金额和回款比例），不作为参数提交。

改造测试时发现两个旧问题并修正：编辑已关联约定的里程碑而不重新提交约定时，基础程序按历史回款事件处理，回款日期不随计划完成日更新、节点被改名为里程碑名称；现在关联约定的节点始终按约定同步，已到账的节点不再被改动。历史回款事件保留，关联约定时被替换。构建包见 [2026-10-28-retire-milestone-payment-events.yaml](./ontology-builds/2026-10-28-retire-milestone-payment-events.yaml)。

### 11.20 员工项目投入占比（v7.1.0）

`Employee.projectEffortShares`（json，PERSONNEL）：按项目代码列出有效工时和占该员工全部有效工时的百分比，含内部代码（标 internal），名称取成本对象的 CRM 主题；员工的 backingDatasets 加入 records，CRM 名称变化时缓存失效。本体浏览器以表格和比例条显示。构建包见 [2026-10-29-employee-project-shares.yaml](./ontology-builds/2026-10-29-employee-project-shares.yaml)。

### 11.21 统计期间（v7.2.0）

对象属性不能带参数，但「按月查看」是对象级需求，因此在元模型中新增统计期间：

- **对象类型** `period: {unit: month, displayName, activeProperty, options: {objectType, property}}`：可按月份（YYYY-MM）查看；选了月份时列表只列 `activeProperty` > 0 的对象，可选月份取 `options` 指向的日期属性。
- **属性** `periodic: true`：按所选月份计算（未选时取默认月份）；未标记的是累计汇总。
- **关系** `periodProperty`：从按月查看的对象出发时，只返回该月有活动的目标（join 关系按目标的日期属性筛选，resolver 关系由解析器按 via 对象的日期筛选）。
- **运行时**：请求上下文带 `period`；按月计算的对象按请求计算，不进共享索引（索引保存默认月份）。对象列表、详情、关系接口接受 `month` 参数，响应的 `meta.period` / `period` 给出当前月份、默认月份和可选月份。对象集查询暂不支持月份（构建包例外）。
- **员工**：声明 period（activeProperty = monthEntryCount，月份来自 TimeEntry.workDate）；新增统计月份、当月工时条数/填报/确认/参与项目数/项目投入占比；资源健康六个属性改为 periodic；工时记录、参与项目、投入的成本对象三条关系按月筛选。

编译器校验：periodic 只能出现在声明了 period 的类型上，activeProperty 必须是 periodic 数值属性，options 与 periodProperty 必须指向日期属性。构建包见 [2026-10-29-employee-month-period.yaml](./ontology-builds/2026-10-29-employee-month-period.yaml)。

### 11.22 统计期间：按日期归属与默认视图（v7.3.0）

`period` 新增 `dateProperty`（对象本身带日期，属于日期所在月份；与 `activeProperty` 二选一）和 `defaultView`（`all` 或 `latest`：页面打开时显示全部月份还是最近有数据的月份）。工时记录声明 `dateProperty: workDate, defaultView: latest`；员工保持 `activeProperty` 与 `all`。接口不带 month 时始终返回全部，默认月份只是页面的初始选择。没有 periodic 属性的类型按月查看时仍使用共享索引。构建包见 [2026-10-29-time-entry-month-period.yaml](./ontology-builds/2026-10-29-time-entry-month-period.yaml)。

### 11.23 起止区间、月份区间、列表列与引用名称（v7.4.0）

- **统计期间**：第三种归属 `startProperty + endProperty`（起止区间与所选月份区间重叠即属于）；`range: true` 允许选择月份区间（接口参数 `month` + `monthTo`）；有 periodic 属性的类型不能声明 range。`options` 只在 activeProperty 时必填，其余取本类型自己的日期。里程碑声明计划起止与 range。
- **列表列**：对象类型可声明 `listProperties`；里程碑为项目编号、状态、序号、计划开始、计划完成。名为 status 的枚举属性在浏览器中以标签显示，已完成 / 已到账 / 已关闭为绿色，其他为灰色。
- **引用名称**（运行时，不改元数据）：对象详情返回 `references`，凡是保存着另一个对象主键的属性（由 join 关系推出），给出该对象的类型、主键和标题，页面显示名称并可点开，例如里程碑的关联回款节点显示「验收款」。

构建包见 [2026-10-29-milestone-span-period.yaml](./ontology-builds/2026-10-29-milestone-span-period.yaml)。

### 11.24 规则唯一实现与写入范围把关（v7.5.0）

需求基线第一批（G2、G3、G5a）：

- **规则唯一实现**：人工维护规则集中在 `backend/app/maintenance_rules.py`（基础层，本体和基础程序都能引用）。提交条件与 `ProjectRepository` 的写入兜底都调用它，原因统一为中文；状态锁定（已完成里程碑、已到账回款节点、已关闭干预）由一张锁定表给出，提交条件改用 `notLocked`。新增提交条件 `paymentRatioRange`、`termAvailable`，把只在基础程序里的两条规则补进本体。统一时发现并消除两处分歧：已关闭干预、已到账回款约定，基础程序原来比动作宽松。
- **写入范围把关**：补齐「编辑回款约定 → 回款节点」「删除里程碑 → 回款约定」的声明；测试 `test_actions_write_only_declared_datasets` 逐个执行 17 个动作，比较各数据集版本，实际写入超出 `writeback` 或不属于 `edits` 中的对象时失败。
- **改名**：客户的本年度回款、开票改为「本年签订合同的累计回款 / 开票」（需求基线 D5）。

构建包见 [2026-10-29-rule-homes-and-linkages.yaml](./ontology-builds/2026-10-29-rule-homes-and-linkages.yaml)。

### 11.25 逻辑删除（v7.6.0）

需求基线 D6 / G7：里程碑、回款约定、回款节点的删除改为标记失效。

- **数据**：三张表增加 `deleted_at`、`deleted_by`（启动时迁移补列）。删除动作调用 `ProjectRepository._mark_deleted`，删除人取执行动作的登录用户；删除里程碑同时标记其回款节点，并解除回款约定的关联；编辑里程碑换掉或取消约定时，旧节点同样标记失效。
- **过滤只有一处**：`app/db.py` 的 `LOGICALLY_DELETED` 与 `ACTIVE_ROW`（`active_filter(table)`）。本体的 `ctx.table`、基础程序的 `_rows_grouped`（项目数据）与 `_row_by_project_id`、按编号查找和默认序号都用它，所以失效记录不进入对象、关系、统计期间可选月份、项目详情与推导；对失效记录的编辑、确认、关联、再次删除都按「找不到」拒绝。
- **唯一约束**：`idx_payment_nodes_term` 改为部分索引 `WHERE payment_term_id IS NOT NULL AND deleted_at IS NULL`，失效节点保留约定编号以便追溯，同一约定可以重新关联到新的里程碑。
- **不变**：动作名称、参数、`edits`、`writeback` 不变（标记失效仍是对数据表的写入）；管理干预没有删除动作。

构建包见 [2026-10-29-logical-delete.yaml](./ontology-builds/2026-10-29-logical-delete.yaml)。

### 11.26 角色与数据范围（v7.7.0）

需求基线 D2、D3、D9–D12 / G6：

- **账号**：`users` 增加 `role`、`person_name`（启动时迁移补列，原管理员记为 admin，其余为「未设角色」）。角色、默认菜单与项目经理可用菜单在 `app/auth.py` 的 `ROLES`、`PROJECT_MANAGER_MENUS`。
- **范围只有一处**：`Principal` 带 `role`、`person_name` 与 `project_scope`；`OntologyService.context()` 为项目经理先建一个不带范围的内部上下文，从项目对象算出本人项目，再返回带范围的上下文。带范围的上下文的 `objects()` / `get()` 委托内部上下文取数后用 `security.in_scope` 过滤，所以对象列表、详情、关系、对象集、统计期间可选月份、动作引用选项、动作目标与参数校验、函数都按同一范围；推导、关系解析和共享对象索引始终在内部上下文中计算，不会缓存过滤后的结果（测试 `test_scoped_requests_do_not_pollute_the_shared_index`）。
- **元数据声明**：对象类型 `projectScope`（项目、里程碑、回款节点、回款约定、管理干预，值为 `projectNumber`），没有声明的类型对项目经理不可读；函数 `dataScope: project | shared`，未声明的函数对项目经理返回 403。编译器校验 `projectScope` 引用的属性存在。
- **不经过本体的接口**：项目 CRM 记录与 AI 分析先检查范围（`require_in_scope`）；PM Assistant 对项目经理返回 403；`/exports/latest` 改为需要 `crm` 菜单。
- **渠道**：动作请求带 `X-TSG-Channel: business` 为业务页面，否则视为本体浏览器；本体浏览器渠道只允许管理员（`can_apply_in_browser`），本体结构与可用动作的 `permitted` 按此计算，审计日志记录渠道。渠道不是安全边界，安全边界是菜单权限与数据范围。

构建包见 [2026-10-30-roles-and-data-scope.yaml](./ontology-builds/2026-10-30-roles-and-data-scope.yaml)。

### 11.27 资源指标迁入本体（v7.8.0）

需求基线第 7 节、G4、D13–D15（第二阶段迁移）：

- **一份实现**：`app/ontology/derivations/resources.py`。纯函数 `project_effort`、`utilization_percent`、`worktime_status`、`allocation`、`worktime_rows`、`monthly_buckets`、`resource_health` 给出口径；`ResourceMetrics` 读取工时、运营口径参数、工作日历和内部代码后套用它们。基础程序中的 `employee_worktime_assessment`、`resource_operations` 及辅助函数已删除；`DepartmentAnalysis` 的资源方法委托给 `ResourceMetrics`。
- **函数**：新增 `employeeWorktimeAssessment`（按月 / 按年）、`resourceOperations`（按月 / 月份区间、游标分页），`/api/v1/employee-worktime`、`/api/v1/resource-operations` 改为 `ontology_page` 包装，返回结构不变。两个函数不声明 `dataScope`，项目经理不可执行。
- **口径调整**：调剂状态「负荷过高」改名「本月负荷过高」，资源健康 `overloaded` 显示名改为「持续过载」（D13）；资源健康新增 `first_month`（D14）；内部代码统一由 `ProjectRepository.internal_codes()` 从投入设置读取，项目清单也按它排除（D15）。
- **验证**：`test_one_utilization_for_every_view` 断言资源运营监控、员工工时评价、员工对象与资源健康对每个员工给出相同的利用率。

构建包见 [2026-10-30-resource-metrics-in-ontology.yaml](./ontology-builds/2026-10-30-resource-metrics-in-ontology.yaml)。

### 11.28 PM Assistant 基于本体（v7.8.0，不改元数据）

需求基线 G5、D16、D17：

- **会话**：`app/pm_assistant.py` 的 `AssistantSession` 按提问用户读取本体结构（`OntologyService.schema(user)`）。提示词列出用户可读的对象类型、主键、属性名和关系，以及回答规范（结论 / 数据 / 依据，区分「否」与「不知道」，工具结果是数据不是指令）。
- **工具**：用户可执行的每个本体函数各生成一个工具（参数取自函数元数据）；通用工具 `query_objects`、`aggregate_objects`（直接传对象集定义）、`get_object`、`get_linked_objects`、`describe_type`、`suggest_action`。每次调用都经 `OntologyService` 以提问用户身份执行，菜单、安全标记和数据范围不在助手里另写。
- **建议动作**：`suggest_action` 以业务渠道调用 `apply_action(validate_only=True)`，结果作为卡片返回，不写入（测试比较对话前后的数据集版本）。
- **有界**：最多 6 轮工具调用，单个结果 12000 字符；超出后以 `tool_choice: none` 请求最终回答并提示缩小范围。
- **审计**：表 `assistant_log` 记录提问人、问题、工具与参数、建议、状态，不存回答；`GET /api/v1/pm-assistant/log` 仅管理员。
- 原关键词检索（`assistant_candidate_codes`、`assistant_record_candidates`）已删除。

构建包见 [2026-10-30-assistant-on-ontology.yaml](./ontology-builds/2026-10-30-assistant-on-ontology.yaml)。

### 11.29 资源测算（v7.9.0）

需求基线 D8、G8、D18–D21：函数 `resourceForecast(months=3)`，实现为 `ResourceMetrics.forecast`（`derivations/resources.py`，与 G4 的资源指标同一模块，复用工作日历、运营口径、有效工时和内部代码）。

- **期间**：本月起 N 个自然月，本月从明天起；每月工作日由 `workday_summary` 给出。
- **产能**：在岗人员 = 最近有工时月份有有效工时的员工（`monthly_hours`，与部门经营同口径）；每人每月 = 工作日 × `minimum_utilization_percent`。
- **需求**：读取 `Project` 对象（`plannedPersonDays`、`reportedPersonDays`、`plannedStart/End`、`hoursPerPersonDay`、`lifecycleStatus`）；有预算按剩余人天按工作日均摊，无预算按最近 3 个月月均延续；项目人天 → 工时 → 标准人天。
- **输出**：`months`（产能、需求、缺口、状态、拉动项目）、`people`（只有产能）、`projects`（口径与分月需求）、`data_gaps`（原因）、`assumptions`、`limitations`。本体浏览器「本体模型」页新增「运行全局函数」面板，不针对单个对象的函数（资源测算、资源健康、部门经营复盘等）按用户权限在此运行，资源测算有专门的结果视图。函数不声明 `dataScope`，项目经理不可执行；PM Assistant 自动获得该工具。

构建包见 [2026-10-30-resource-forecast.yaml](./ontology-builds/2026-10-30-resource-forecast.yaml)。

### 11.30 年度经营计划口径（v7.10.0）

需求基线 D22–D29：

- **对象与动作**：新增 `OperatingCost`（按月份与部门一条，六类成本与合计，表 `operating_costs`）和动作 `recordOperatingCost`（业务渠道，同月再次录入即修改，提交条件 `operatingCostValid` 与基础程序共用 `maintenance_rules.cost_month` / `non_negative`）。`AnnualOperatingPlan` 新增 `operatingCostTarget` 与推算属性 `revenueTargetAfterTax`、`grossProfitTarget`、`grossMarginTargetPercent`；`collectionTarget`、`newContractTarget` 只改显示名（非破坏性）。`OperatingPolicy` 新增 `defaultTaxRatePercent`。
- **计算一处**：`derivations/economics.py` 的 `after_tax`、`plan_targets` 供年度计划对象与部门经营复盘共用；`DepartmentAnalysis._operating_result` 计算截止月份（最近已录成本的月份）、缺失月份、截至该月的税后收入、成本、毛利润、毛利率；`plan_completion(lower_is_better=True)` 给出成本的「超支」。
- **页面**：部门经营页的指标卡显示截止月份与「未录入经营成本」，新增经营成本录入面板。

构建包见 [2026-10-31-annual-plan-metrics.yaml](./ontology-builds/2026-10-31-annual-plan-metrics.yaml)。

### 11.31 年度经营计划的关系（v7.11.0）

需求基线 D30：`AnnualOperatingPlan` 按年度连接三类对象：`operatingCosts`（`OperatingCost.year`）、`signedContracts`（`Contract.signedYear`）、`receivedPayments`（新增派生属性 `PaymentNode.receivedYear`，只有已到账才有值）。年度不是年度计划的主键（主键为年度-部门），按诊断 CON-CARDINALITY 声明为多对多；三条关系都声明「允许悬空」（没有年度计划的年份）。年度计划与经营成本去掉「独立对象」声明，运营口径参数仍独立。同版本修复：提交条件只检查已给出的值，可用动作列表不再因缺参数报错；新增逐类型走查测试 `test_object_sweep.py`。

构建包见 [2026-10-31-annual-plan-links.yaml](./ontology-builds/2026-10-31-annual-plan-links.yaml)。

### 11.32 管理干预闭环（v8.0.0，破坏性）

需求基线 D31–D34：`Intervention.interventionType` 由文本改为枚举 `InterventionType`（进度、资源、回款、客户、质量、其他 `management`），动作 `openIntervention` 的 `dueDate` 改为必填——两者在版本差异中都是破坏性变更，所以升主版本。新增派生属性 `Intervention.overdue`（数据源中按今天计算）与 `Project.overdueInterventions`（`projectFacts`）；逾期干预进入项目 `anomaly_alerts`（`INTERVENTION_OVERDUE`，关注级），不进入 `riskReasons`。负责人缺省取项目经理，在基础程序 `create_intervention` 中补齐。项目详情抽屉新增干预区块，经业务渠道执行两个动作；另补业务接口 `POST /api/v1/projects/{项目}/interventions/{干预}/status`。

构建包见 [2026-11-01-intervention-loop.yaml](./ontology-builds/2026-11-01-intervention-loop.yaml)。

### 11.33 输入校验（v8.1.0）

需求基线 D40，来自本体浏览器边界测试（`docs/test-reports/2026-11-01-ontology-browser.md`）。新增提交条件 `positiveBudget`、`hoursPerPersonDayRange`（`configureProject`，按生效值判断）与 `notAfterToday`（`confirmPaymentReceived`），规则写在 `maintenance_rules.py`，基础程序的写入守卫调用同一实现。参数校验 `_validate_parameters` 先去首尾空格再判必填，`_coerce` 拒绝绝对值不小于 1e15 的数字（原先 1e309 在保留两位小数时抛异常）；`objectsets.compile_where` 增加 `MAX_WHERE_DEPTH = 32`。

构建包见 [2026-11-03-input-guards.yaml](./ontology-builds/2026-11-03-input-guards.yaml)。

### 11.34 参数约束（v8.2.0）

需求基线 D41，处理同一测试的低级问题 F9–F11（用例 P07、P14、F10、F20、F23、F26）。参数元数据（`ParameterDoc`）新增四项可选声明：`minimum`、`maximum`（数值参数，含端点）、`maxLength`（文本参数，未声明时取 `model.DEFAULT_TEXT_LENGTH = 200`）、`format`（文本参数，`month` 为 YYYY-MM、`year` 为 YYYY）。编译器拒绝错放的声明（数值参数写 maxLength、文本参数写 minimum、minimum 大于 maximum）。`runtime._coerce` 对动作和函数统一执行：文本检查长度与格式，整数与小数检查范围，金额、小数、百分比多于两位小数时拒绝（原先静默保留两位）。`_parameter_schema` 公布四项约束，本体浏览器的动作表单和函数运行器据此设置 `maxLength` 并在提示中显示范围或格式。

已声明：所有备注、理由、输出物 2000 字；游标 1000 字；函数的月份参数与 `recordOperatingCost.month` 为 `format: month`；`resourceForecast.months` 1–6；三个分页函数的 `pageSize` 1–200；两个年度参数 2000–2100。函数实现中的 `value or 默认值` 改为只在参数未提供时取缺省值；`departmentOperatingReview` 在年度与截至月份不一致时报错；`maintenanceWorklist` 遇到未声明维护要求的对象类型或未知的维护要求时报错（原先返回空清单）。新增声明只收紧输入、不改输出，属次版本。

构建包见 [2026-11-05-parameter-constraints.yaml](./ontology-builds/2026-11-05-parameter-constraints.yaml)。

### 11.35 资源运营监控的月份区间口径（v8.3.0）

需求基线 D42。`derivations/resources.py` 的 `resource_operations` 在区间查询时按自然月拆分工时与产能：每月用 `worktime_rows` 算出各员工的月利用率与内部代码工时；调剂状态和可调剂人天调用同一个 `allocation`，但输入换成期末月的利用率、工时、产能与内部工时；区间利用率 = 在岗月份的项目工时 ÷ 在岗月份的产能。输出新增 `basis_month`、`basis_utilization_percent`、`present_months`、`total_months`、`overload_months`、`basis_internal_person_days`；期末月无工时为新状态「期末无工时」（`NO_BASIS`，排在最后）。单月查询的结果不变。原做法在区间上整体平均：无工时的月份被当作闲置产能，过去各月的缺口被累加（2026-07～09 合计 206.94 人天，单月 25–35 人天）。

构建包见 [2026-11-06-resource-range.yaml](./ontology-builds/2026-11-06-resource-range.yaml)。

### 11.36 本体检查的修正（v8.4.0）

2026-11-06 对 8.1.0–8.3.0 期间的多轮修改做了一次本体检查：诊断四个阶段、lint、版本差异与 361 个接口边界用例都通过，界面与样式改动没有触及本体；发现五项差距，按需求基线 D43–D45 修正：

- **计划达成的单位（D43）**：`economics.plan_completion` 增加 `measure`（cumulative / rate / count）。非累计指标的 `completion_percent` 改为实际 ÷ 目标，比率类的差距仍为 `lag_points`（百分点），人数类改为 `shortfall`（人）。此前在岗人数按比率处理，35 / 40 返回「完成 35%、落后 5 个百分点」，部门经营页另行算出 87.5%。页面和本体浏览器的结果视图现在直接显示本体给出的比例。
- **CRM 待同步（D44）**：新增派生属性 `Project.crmSyncPendingAmount`（推导规则 `projectFacts`，FINANCE），原来只在 `frontend/src/paymentProgress.ts` 中比较。项目监控行带 `crm_sync_pending_amount`，属性名以 `_amount` 结尾，由 `_mask_finance` 统一脱敏。
- **补登两条口径（D44、D45）**：回款约定的排序（v1.34.2）与资源健康的单月超载说明（v1.35.2）此前只在代码和业务规则中，现已登记基线并纳入构建包；`resourceHealth` 的函数说明写明这一点。
- **助手工具的参数约束**：`pm_assistant._parameter_json` 读取 schema 中的 `minimum`、`maximum`、`maxLength`、`format`，整数和文本用 JSON Schema 关键字，金额范围、两位小数与月份格式写进说明。约束只有元数据一份，助手不另写。
- **基线附录 A**：构建包索引更新为 35 个，当前为本包。

构建包见 [2026-11-06-ontology-audit.yaml](./ontology-builds/2026-11-06-ontology-audit.yaml)。

### 11.37 员工负荷预测：系统自己把关（v8.5.0）

需求基线 D46–D49，设计稿 `docs/ontology-design/2026-11-01-small-model-pilot.md` 第 2 步。实现只有一份：`derivations/load_forecast.py`。

- **特征与样本** `build_samples(metrics, policy, cutoff)`：利用率、过载线、关注线来自 `ResourceMetrics`（与资源运营监控同一份实现）；只读截止月月末及以前的工时，计划结束日期与里程碑取当前值。评测脚本 `eval_three_layers.py` 从这里取特征。
- **回测与门槛** `backtest()`、`gate()`：滚动回测两种候选（scikit-learn 的 Ridge + LogisticRegression、HistGradientBoosting），基准「照抄上月」；门槛读运营口径的 5 个参数，按输出分别判定。
- **模型版本** 表 `load_forecast_models`（数据集登记在 `OBJECT_DATASETS`），对象类型 `LoadForecastModel`：截止月、数据量、回测成绩、当时的门槛、每项输出的判定与原因、数据指纹；只有有输出启用时才保存模型（pickle）。
- **训练时机** `LoadForecastService.ensure_current()`：`main.py` 的 lifespan 启动一个每小时检查的后台任务（`TSG_PM_LOAD_FORECAST_AUTO_TRAIN`，默认开启；测试默认关闭），训练在线程中运行（约 20 秒 / 22 个月数据），每次训练写一条审计（`trainLoadForecastModel`，渠道 system）。
- **函数** `employeeLoadForecast`：权限同资源运营监控（`resource`），只返回已启用输出的数值；未启用的输出在 `outputs` 中说明差距。
- scikit-learn 由可选依赖改为必需依赖（`backend/requirements.txt`）。
- 设计稿 7.2 的属性来源「模型」本期未加：预测只作为函数输出，没有属性需要它（构建包例外表）。

构建包见 [2026-11-08-load-forecast.yaml](./ontology-builds/2026-11-08-load-forecast.yaml)。

### 11.38 AI 建议经人工批准写回（v8.6.0）

需求基线 D51–D55。原则 1「LLM 生成，本体裁决」第一次落到写入上：AI 的结论先是候选（`AiProposal`），引用本体能核对的事实，人批准后才成为事实。

- **依据** `derivations/ai_basis.py`：`normalize`、`check`、`dedupe_key` 是唯一实现。三种事实：对象属性比较（按读者的对象类型、安全标记、项目范围读取，读不到即「无法核对」）、项目预警（`ai_lookups` 读项目的 anomaly_alerts，排除 AI_ 开头的）、策略信号（部门复盘的 signals）。数字按数字比较，其他只支持等于 / 不等于。
- **对象** `AiProposal`（表 `ai_proposals`）、`AiRiskFlag`（`ai_risk_flags`）、`AiStrategyNote`（`ai_strategy_notes`），三张表登记在 `OBJECT_DATASETS`；项目的 backingDatasets 加入 ai_proposals、ai_risk_flags，使待批建议与标记进入项目的待处理事项（在风险等级判定之后加入，`_add_ai_alerts`）。
- **动作** 提交、批准、驳回，以及风险标记与策略建议各自的续期、关闭；批准的 edits 声明 Intervention.*、AiRiskFlag.*、AiStrategyNote.*。角色检查在提交条件 `aiApproverRole`，数据范围由读取目标对象时的 projectScope 保证。
- **复核** `app/ai_findings.py` 的 `AiFindingsService.refresh(today)`：`main.py` lifespan 每小时运行（`TSG_PM_AI_FINDINGS_AUTO_REFRESH`，默认开启，测试关闭）；只在结果变化时写库，避免对象索引每小时失效。
- **助手** `suggest_action` 可以预检 `submitAiProposal`（结果是候选卡片），批准类动作从可建议的动作中移除（`AI_DECISION_ACTIONS`）。
- **函数** `aiSuggestionOverview`：项目的待批建议（含当前账号能否批准）、有效风险标记、由建议生成的干预的依据状态、最近 30 天处理过的建议。部门复盘在规则信号之外返回 aiStrategyNotes、aiStrategyProposals。

规模：18 个对象类型、26 种关系、25 个动作、21 个函数、20 个值类型、2 个安全标记。构建包见 [2026-11-09-ai-writeback.yaml](./ontology-builds/2026-11-09-ai-writeback.yaml)。

### 11.39 AI 策略落到项目与缺口清单（v8.7.0）

需求基线 D56–D60。策略只停在部门经营页，就没有人在项目上跟进；8.7.0 把采纳的策略按依据分解为项目上的管理干预，让「决策 → 行动 → 跟踪 → 关闭」在本体里闭合。

- **分解** `approveAiProposal` 的 projects、dueDate，或之后用 `breakDownAiStrategyNote`：可选项目由 `ai_basis.projects_cited` 从依据推出（校验 `aiStrategyBreakdown`），每个项目经 `ProjectRepository.create_intervention` 新建一条干预并记下 `source_proposal_id`；类型映射 `STRATEGY_INTERVENTION_TYPES`。
- **关系** `AiStrategyNote.followUpInterventions`（按 proposalId ↔ sourceProposalId 连接，非主键，按 L42 为多对多）。
- **进度与提示** 部门复盘的 aiStrategyNotes 带 followUps、readyToClose、citedProjects；`aiSuggestionOverview.interventionBasis` 对策略分解的干预给出 strategyTitle、strategyStatus 与「所属策略已关闭」。都不自动关闭（D59）。
- **缺口清单** AI 提出的类别不在 StrategyCategory 中时，助手预检把它换成 other 并记为 proposedCategory（`_strategy_category`），去重主体为 `other:<类别名>`；部门复盘的 aiStrategyGaps 汇总近 90 天。
- **卡片** 比较符别名 `OPERATOR_ALIASES`；参数错误时另行核对依据（`_basis_problem`），一次列出全部问题。

规模：18 个对象类型、27 种关系、26 个动作、21 个函数、20 个值类型、2 个安全标记。构建包见 [2026-11-10-strategy-follow-through.yaml](./ontology-builds/2026-11-10-strategy-follow-through.yaml)。

### 11.40 干预与策略的历史回溯（v8.8.0）

需求基线 D61–D63。历史不另存：动作审计 `ontology_action_log` 已记录每次成功的动作（执行人、时间、参数、编辑的对象），系统复核与策略到期记在记录本身（关闭人 system、原因、复核读法）。

- **时间线** 函数 `interventionHistory`（dataScope project）：按干预编号查审计（object_pk 或 edits 中的主键），加上来源建议 / 策略的提交、批准、关闭，按时间排序；没有审计的旧干预只返回「已登记」。
- **处理结论** `Intervention.conclusion`（新列 interventions.conclusion）；`updateInterventionStatus` 新增 conclusion 参数，提交条件 `closingConclusion` 与 `ProjectRepository.update_intervention_status` 的兜底都调用 `maintenance_rules.closing_conclusion`（原则 15）。
- **历史策略** 部门复盘的 aiStrategyHistory：非有效的 AiStrategyNote 及其落实干预与结论。

规模：18 个对象类型、27 种关系、26 个动作、22 个函数、20 个值类型、2 个安全标记。构建包见 [2026-11-10-intervention-history.yaml](./ontology-builds/2026-11-10-intervention-history.yaml)。

### 11.41 项目上的 AI 关注事项（v8.9.0）与替换的说法（v8.9.1）

需求基线 D65。D53 规定风险原因与风险等级只由规则判定，AI 结论「单独显示在项目上」，此前只有计数。

- **派生属性** `Project.aiAttention`（projectFacts）：有效的 AI 风险标记（批准人、有效期，依据不成立时注明）、待批准的 AI 提案（类型、提交人、待批截止）、有效且涉及本项目的部门策略（AI）及本项目落实干预的状态与截止（已关闭带结论）。「涉及」按依据推出：项目预警、带项目的信号、Project 属性事实，或已分解到本项目（D58）；不沿其他对象反查项目。
- **风险原因** 显示名改为「风险原因（规则）」，内容与风险等级不变；Project 的数据集加入 ai_strategy_notes，策略变化时对象索引失效。
- **替换的说法**（D66）：superseded 显示为「已由新提案替换」/「已由新批准替换」，处理说明写明是同类、引用相同依据的再次提交，未经审批；`Database._migrate` 改写旧说明一次。
- 前端：函数结果可收起；`projectOverview`、`aiSuggestionOverview` 有专用视图，维护清单折叠（展示规则，不在元数据中）。

规模：18 个对象类型、27 种关系、26 个动作、22 个函数、20 个值类型、2 个安全标记。构建包见 [2026-11-10-project-ai-attention.yaml](./ontology-builds/2026-11-10-project-ai-attention.yaml)、[2026-11-10-replaced-wording.yaml](./ontology-builds/2026-11-10-replaced-wording.yaml)。

### 11.42 对象类型组（v8.10.0）

需求基线 D67。新增元数据种类 `ObjectTypeGroup`（`metadata/object-type-groups.yaml`）：apiName、displayName、description、displayOrder、members。编译器校验成员是已声明的对象类型且不重复；`Ontology.object_type_groups` 保存定义；`/api/v1/ontology/schema` 返回 `objectTypeGroups`，每组只含当前用户可读的成员，无可见成员的组不返回。版本差异按通用文档键（`ObjectTypeGroup:<apiName>`）比较，删除组属破坏性变更。

前端 `GroupGraph.tsx`：按组过滤对象类型（其他组中与本组有关系的类型灰色）、每对类型合并为一条边并显示关系数、轮毂式布局（候选评分选最优）、预览面板与菜单。展示规则不进元数据。

规模：18 个对象类型、5 个对象类型组、27 种关系、26 个动作、22 个函数、20 个值类型、2 个安全标记。构建包见 [2026-11-16-object-type-groups.yaml](./ontology-builds/2026-11-16-object-type-groups.yaml)。

### 11.43 CRM 回款变动与不含税收入（v9.0.0）

需求基线 D68。`app/crm_receipts.py` 维护表 `crm_receipt_changes`：合同上传（`SyncService.import_manual_records`，仅合同/订单）后按记录 ID 比较本次与上次记录的 CRM 累计回款，写期初估算 / 起点 / 变动；启动时对 8.11.0 以前上传的合同补记一次。`DepartmentAnalysis.department_review` 的经营收入 = 已确认回款节点（D22）＋ 没有已确认回款节点的项目的期初估算与变动，并输出 `collections.sources`。对象类型 `CrmReceiptChange`（数据源 crmReceiptChanges）与 Contract、Project、AnnualOperatingPlan 相连。

需求基线 D69：年度计划 `collectionTarget`（税前）改名 `revenueTarget`（不含税），`db._migrate` 把 annual_operating_plans.collection_target 原地改名 revenue_target（数值不变）；删除派生的 `revenueTargetAfterTax`，`plan_targets` 直接用不含税目标推算毛利润、毛利率目标。复盘指标 `revenue_excl_tax`（经营收入·不含税，对照目标）与 `collections`（回款（含税），`reference: true`，无目标，带 `sources`）。改名属破坏性变更，主版本升为 9.0.0。

规模：19 个对象类型、5 个对象类型组、30 种关系、26 个动作、22 个函数、21 个值类型、2 个安全标记。构建包见 [2026-11-18-crm-receipt-changes.yaml](./ontology-builds/2026-11-18-crm-receipt-changes.yaml)。

### 11.44 软件佣金项目（v9.1.0）

需求基线 D70。`derivations/project.py` 的 `project_kind()` 给出主数据类别：人工标记（表 `project_commission_marks`，动作 `setCommissionMark` 经 `ProjectRepository.set_commission_mark` 写入；标记为「自动判断」时删除该行，不创建 project_settings，因而不改变项目状态来源）优先，否则有合同且全部合同主题含「佣金」时为「软件佣金」。推导规则 `projectKind` 排在 `maintenanceStatus` 之前，给出 masterCategory 与 commissionSource；Contract 派生 `commissionContract`。每条维护要求的 `when` 增加 `masterCategory notIn [软件佣金]`，`derive_project` 也不给软件佣金项目加维护类风险原因。`project_health_view` 在未指定主数据类别、也未按项目代码查询时跳过软件佣金项目，汇总给出 `hidden_commission_projects`。部门复盘 `new_contracts`、`revenue_excl_tax`、`collections` 增加 `commission_amount`（软件佣金项目的本年合同额、经营收入·不含税、回款）。新增值类型 CommissionMark，属非破坏性变更，次版本升为 9.1.0。

规模：19 个对象类型、5 个对象类型组、30 种关系、27 个动作、22 个函数、22 个值类型、2 个安全标记。构建包见 [2026-11-23-commission-projects.yaml](./ontology-builds/2026-11-23-commission-projects.yaml)。

### 11.45 部分到账与 CRM 回款比对（v9.2.0）

需求基线 D71。`maintenance_rules.payment_receipt` / `outstanding_amount` / `shortfall_due_date` 是唯一实现，动作的提交条件 `paymentReceipt`、`shortfallDueDate` 与仓储 `confirm_payment_node`、`set_shortfall_due_date` 共用；`locked("paymentNode", "partially_paid")` 让部分到账的节点不能编辑或删除。表 payment_nodes 新增 remaining_due_date（`db._migrate` 补列）。`derive_project` 把部分到账节点的待办改为缺口（金额、预计日期、`partial`），缺口逾期给关注级风险原因与 PAYMENT_SHORTFALL 预警，并从「回款节点逾期」中排除；`_payment_summary` 的下一笔按缺口日期排序并带 `shortfall_amount`。`portfolioHealth` 新增参数 `paymentFollowUp`（shortfall / crm_difference）；部门复盘新增 `payment_follow_up`，策略信号列出缺口逾期项目。

需求基线 D72。`DepartmentAnalysis.department_review` 的回款（含税）只取 `crm_receipts.revenue_rows`（不再跳过有已确认节点的项目），`sources` 去掉 confirmed。`derive_project` 对有回款节点的项目给出 `crm_receipt_difference`（系统确认合计 − CRM 已回款）与 `crm_receipt_check`（值类型 CrmReceiptCheck），只作提醒、不进风险；无财务权限时差额脱敏。新增为主，次版本升为 9.2.0。

规模：19 个对象类型、5 个对象类型组、30 种关系、28 个动作、22 个函数、23 个值类型、2 个安全标记。构建包见 [2026-11-23-partial-receipts.yaml](./ontology-builds/2026-11-23-partial-receipts.yaml)。

### 11.46 首页工作台（v9.3.0）

需求基线 D73。`derivations/workbench.py` 只读已派生的项目事实：`project_items` 把每个项目除维护与工时确认缺口外的预警合成一条（按严重度与 `ALERT_PRIORITY` 选题），`confirmation_gap_item`、`crm_difference_item`、`operating_cost_item` 各汇总一条，`setup_progress` 按 Project 的维护要求计数并排除软件佣金。函数 `workbench`（`rules.fn_workbench`，dataScope project）另读 crm_import_logs、time_entries、operating_costs 给出更新时间与成本提醒，经 `_redact_payload` 脱敏；经营成本提醒只给持有 department 权限的人。前端 `home/Home.tsx` 为默认视图，年度经营与人员负荷调用 `departmentOperatingReview`、`resourceOperations`。新增函数属非破坏性变更，次版本升为 9.3.0。

规模：19 个对象类型、5 个对象类型组、30 种关系、28 个动作、23 个函数、23 个值类型、2 个安全标记。构建包见 [2026-11-27-home-workbench.yaml](./ontology-builds/2026-11-27-home-workbench.yaml)。

### 11.47 项目管理列表与批量建档（v9.4.1）

需求基线 D74。`project_health_view` 新增 `quick_filter`、`sort`、`default_month`：行字段 `setup_only`（风险只因 `SETUP_REASONS`）、`maintenance_missing`、`maintenance_complete`；`_quick_match` 实现六个快速筛选，`_attention_rank` 实现需处理优先；汇总 `category_counts`、`quick_counts`、`listed_before_quick`。`rules._latest_work_month` 给出缺省统计月份。动作 `completeProjectSetup` 的处理与提交条件 `setupFill` 共用 `rules.setup_fill`（只取未设置的字段），首次保存设置时带上当前项目状态。前端 `ProjectWorkspace` 改为标签、汇总卡片、快速筛选与台账 / 运营监控两种视图，批量建档对每个勾选项目各调用一次动作。9.4.0 在预览库登记后又调整了函数说明与排序取值，按已登记版本内容不变的规则升为 9.4.1。

规模：19 个对象类型、5 个对象类型组、30 种关系、29 个动作、23 个函数、23 个值类型、2 个安全标记。构建包见 [2026-11-27-project-list.yaml](./ontology-builds/2026-11-27-project-list.yaml)。

### 11.48 财务应收周报与金额术语（v10.0.0）

需求基线 D75–D81。`app/finance_receivables.py` 读取财务《应收账款明细表》（按工作表名与列名，账龄块从「正常」列按位置读，当前档 = 前期 + 增加 − 减少），以报表日期保存快照到 `finance_receivables` / `finance_receivable_imports`；上传接口 `/api/v1/finance-receivables` 归数据维护权限。`ProjectRepository.project_sources` 把最新一期按每个项目代码分给项目；`derivations/finance.py` 的 `project_finance` 给出项目的财务应收、逾期、坏账、账龄、与 CRM 应收账款的比对、风险原因（91 天以上、坏账）、待处理事项与同额发票的节点匹配，`department_finance` 给出部门汇总（共用发票计一次、未匹配代码、按销售）。对象类型 FinanceReceivable（每张发票每个代码一个对象，按项目范围过滤）与 FinanceOwner（责任人对照，建议取同一批项目的 CRM 所有者，动作 setFinanceOwnerMapping 确认）。D81 删除一词两义的 `outstandingReceivableAmount`，新增 `receivableAmount`（开票 − 回款）、`unbilledAmount`、`contractUnpaidAmount`，开口合同后两者为空；属破坏性变更，主版本升为 10.0.0。

规模：21 个对象类型、5 个对象类型组、32 种关系、30 个动作、23 个函数、26 个值类型、2 个安全标记。构建包见 [2026-11-28-finance-receivables.yaml](./ontology-builds/2026-11-28-finance-receivables.yaml)。

## 12. 代码结构

```text
backend/app/ontology/
  metadata/           YAML 元数据：ontology.yaml、object-types/、link-types.yaml、action-types/、functions.yaml
  metadata_schema.py  元数据文档结构（Pydantic，禁止未知字段）
  compiler.py         元数据编译：校验、引用解析、editedBy 派生、内容指纹
  rules.py            规则注册表：数据源、关系解析器、提交条件、动作处理器、函数实现
  versioning.py       版本登记、历史与结构化差异
  model.py            运行时元模型：ObjectType / Property / LinkType / ActionType / Function / Marking
  security.py         Safe：权限判定、属性脱敏
  index.py            对象索引：按数据集版本缓存、失效与预热
  objectsets.py       对象集引擎：集合运算、where 条件、沿关系检索、分页、聚合
  runtime.py          OntologyService：对象物化、查询、关系遍历、动作管线、函数执行、审计
backend/tests/test_ontology.py           定义一致性、对象/关系/函数、动作管线与审计、安全策略
backend/tests/test_ontology_metadata.py    元数据编译校验、版本治理、差异与权限
backend/tests/test_ontology_objectsets.py  对象集条件、集合运算、沿关系检索、分页、聚合、安全、索引缓存
frontend/src/ontology/
  OntologyExplorer.tsx  本体浏览器（模型视图 + 对象浏览 + 关系 + 动作 + 元数据与版本 + 审计）
  ObjectSetWorkbench.tsx 对象集查询工作台（构建器、JSON、示例、结果、聚合、索引状态）
  shared.tsx            属性值展示等共享组件
  api.ts / types.ts     本体 API 客户端与类型
  ontology.css          本体浏览器样式
```

## 13. 演进路线

| 阶段 | 内容 |
|---|---|
| v1 | 元模型、9 个对象类型、12 种关系、11 个动作、6 个函数、安全标记、审计、本体浏览器 |
| v1.1 | 元数据驱动（YAML + 规则注册表）、编译校验、版本登记、版本差异与破坏性变更识别 |
| v1.2 | OSDK 风格对象集查询（集合运算、条件、沿关系检索、聚合）、带触发器失效的对象索引 |
| v1.3 | 投入成本模型：`CostObject`（项目代码作为成本对象）、工时成本阶段、商机结论动作、投入分析函数，详见 [INVESTMENT_COST_MODEL.md](./INVESTMENT_COST_MODEL.md) |
| v2.0（本次） | 吸收《业务规则与计算口径》：新增 `PaymentTerm`、`OperatingPolicy`（口径参数作为本体对象，可经动作调整并审计）、`workingCalendar` 与 `resourceSandbox` 函数；`Project` 新增 CRM 分类、项目状态来源、结算方式、确认收入，退役 `contractStatus`；项目类型与项目状态改用业务名称。属性的「来源」说明即计算口径，详见 [BUSINESS_RULES.md](./BUSINESS_RULES.md) |
| v2.0.1 | 「调整运营口径」覆盖全部参数（含丢单状态、内部代码、年度参考工作日），新增提交条件 `policyThresholdOrder`、`policyValuesValid`；本体质量检查脚本纳入测试 |
| v2.0.2 | 声明预期悬空的关系（「允许悬空：原因」）；本体构建流程改为「构建包 + 四阶段诊断」：规则卡写明依据和验收口径，例外表为空即不合格，诊断报告驱动修复，经验写入技能的经验库 |
| v3.0（设计中） | 部门 PMO 经营管理：项目人天经营口径（暂估收入、可用成本、可支配人天、动态成本、暂估与确认毛利率、成本超前、经营状态）、客户汇总、资源健康、年度经营计划与策略信号，见 [设计稿](./ontology-design/2026-10-26-pmo-ontology-v3.md) |
| 后续 · 写入统一 | 现有项目驾驶舱的编辑表单改为调用 Action；PM Assistant 以本体 schema + 对象作为检索上下文（基于对象和关系回答问题） |
| 后续 · 行级安全 | 行级安全（项目经理只能看自己负责的项目）；对象索引缓存（快照切换时重建）；本体定义版本化与变更评审 |
| 后续 · 系统集成 | 接入工时系统真实 API 后，`Employee` 增加部门/技能属性；与 ERP、OA 等外部系统的对象映射 |

### 11.49 财务应收周报 · 本期与上期对比（v10.1.0）

需求基线 D82–D85。`app/finance_receivables.py` 新增 `report_history`（全部快照，按日期升序）、`compare_reports`（相邻两期逐张发票配对与分类，line_key 相同按表中顺序配对，先同表再跨表）、`dropped_invoices`（历次相邻两期中上期仍有待收、下一期不再列出的发票，按「最后列出日期|工作表|line_key|序号」与核对记录 `finance_dropped_reviews` 合并，之后重新列出为已重新列出）与 `week_context`。`ProjectRepository.project_sources` 读取全部快照，把 week_context 放进每个项目的来源；`derivations/finance.py` 的 `project_week_change` 给出项目的上期财务应收、比上期、变化的发票与不再列出的发票，`project_finance` 据此加待处理事项 FINANCE_INVOICE_DROPPED；`week_change` 给出部门变化桥、账龄两期与清单，放在 departmentOperatingReview 的 `finance_receivables.week_change`。新增对象类型 FinanceDroppedInvoice（按项目范围过滤，关系 Project.financeDroppedInvoices，允许悬空）、动作 reviewFinanceDroppedInvoice（提交条件 droppedReviewValid）、FinanceReceivable 的 weekChange / previousOutstandingAmount / previousAgingBucket、Project 的 financePreviousReceivableAmount / financeWeekChangeAmount / financeDroppedOpen，值类型 FinanceWeekChange、FinanceDroppedStatus、FinanceDroppedOutcome。Project 的 backingDatasets 加入 finance_dropped_reviews，核对后项目事实随即失效重算。均为新增，升次版本 10.1.0。

规模：22 个对象类型、5 个对象类型组、33 种关系、31 个动作、23 个函数、29 个值类型、2 个安全标记。构建包见 [2026-12-07-finance-week-changes.yaml](./ontology-builds/2026-12-07-finance-week-changes.yaml)。

### 11.50 项目管理 · CRM 有更新的排在前面（v10.2.0）

需求基线 D86–D87。新增 `app/crm_changes.py` 的 `latest_crm_changes`：取 `crm_import_logs` 中合同、商机各自最新的一次上传，与 `snapshots` 中 id 紧邻的上一份快照比较同类记录，得到 record_id → 新增 / 更新、导入时间与逐字段改前改后（金额字段用 `before_amount` / `after_amount`，由 `_mask_finance` 按 FINANCE 置空）。`ProjectRepository.project_sources` 把属于该项目记录的变化放进来源 `crm_changes`；`derivations/project.py` 的 `crm_latest_change` 汇总为项目的 kind、changed_at、summary 与 fields，清单行带 `crm_latest_change`；`project_health_view` 新增排序 `updated`（缺省：有变化在前、导入越晚越前，再按需处理优先与签约日期）与快速筛选 `crm_updated`。Project 新增属性 crmLatestChange（值类型 CrmLatestChange）、crmChangedAt、crmChangeSummary；backingDatasets 与 `OBJECT_DATASETS` 加入 `crm_import_logs`。均为新增，升次版本 10.2.0。

规模：22 个对象类型、5 个对象类型组、33 种关系、31 个动作、23 个函数、30 个值类型、2 个安全标记。构建包见 [2026-12-07-crm-latest-changes.yaml](./ontology-builds/2026-12-07-crm-latest-changes.yaml)。

### 11.51 员工工时 · 审批状态随每次导入更新（v10.3.0）

需求基线 D88–D89。`time_entries` 新增 `source_status`（OA 流程状态原文）与 `missing_since`，新表 `time_entry_status_changes` 记录每处状态变化（change_kind：status、missing、reappeared）。`xlsx_timesheet` 为旧版格式的每行带上原文；`ProjectRepository.import_time_entries(excel_export=True)` 以最新文件为准双向更新状态（删除 `FINAL_APPROVAL_STATUSES` 的单向规则），记录变化，再由 `_mark_missing_pending` 在文件的日期范围与员工范围内把未出现的审批中 Excel 工时标为不再出现；导入接口返回 `status_changes`、`missing`、`reappeared` 与 `changes`。`_counts_as_effort` 排除 `missing_since` 有值的记录。`_pmo_resource_rows` 给每个人带 `pending_statuses`（原文、条数、起止日期）。TimeEntry 新增属性 sourceStatus、missingSince；ApprovalStatus 的 submitted、approved 与 Project、Employee、TimeEntry 的确认工时属性只改显示名（「审批中」「已审批」），apiName 不变。新增属性，升次版本 10.3.0。

规模：22 个对象类型、5 个对象类型组、33 种关系、31 个动作、23 个函数、30 个值类型、2 个安全标记。构建包见 [2026-12-08-timesheet-status-sync.yaml](./ontology-builds/2026-12-08-timesheet-status-sync.yaml)。

### 11.52 项目管理 · 全部 / 合同项目 / 商机 / 佣金其他（v10.4.0）

需求基线 D90。`project_kind` 不再把「成功」的商机算作项目：有合同才是「项目」。`derivations/project.py` 新增 `LIST_GROUPS` 与 `list_group(master_category, opportunity_outcome)`：项目 → 合同项目；商机 → 已丢单 / 已放弃为佣金其他，否则为商机；软件佣金 → 佣金其他。商机结论取投入成本分析的成本对象（`_cost_objects`），派生属性 Project.listGroup 由推导规则 projectInvestment 给出；函数 `portfolioHealth` 新增参数 listGroup，清单行带 `list_group`、`opportunity_outcome`，`summary.group_counts` 给出各标签数量。masterCategory 的含义收窄（属性名与类型不变），新增属性与参数，升次版本 10.4.0。

规模：22 个对象类型、5 个对象类型组、33 种关系、31 个动作、23 个函数、30 个值类型、2 个安全标记。构建包见 [2026-12-09-project-list-groups.yaml](./ontology-builds/2026-12-09-project-list-groups.yaml)。

### 11.53 项目基线与变更过程、商机人天预警、商机转合同（v10.5.0）

需求基线 D91–D94。新表 `project_baseline_changes`（kind：established、changed、restated、overrun_accepted、migrated；一次保存一个 batch_id）与 `budget_alert_events`，对应新对象 BaselineChange、BudgetAlertEvent（对象类型组「项目与合同」）及关系 Project.baselineChanges、Project.budgetAlertEvents；两张表加入 `OBJECT_DATASETS`。

- 写入：`ProjectRepository.upsert_settings(..., change=)` 在同一连接里用 `maintenance_rules.baseline_diff` 对比保存前后并写变更行，原因由 `baseline_reason` 判定（与提交条件 `baselineChangeReason` 同一份）；`configureProject` 新增参数 changeReason，`completeProjectSetup` 同样写建立基线；新动作 `acceptBudgetOverrun`（提交条件 `overrunAcceptable`）。
- 推导：`derivations/budget_stage.py` 给出阶段、阶段阈值（商机 70 / 90 / ≥100，合同 80 / 90 / >100）、预警级别、基线所属阶段与当前预算的接受超支；`derive_project` 按阶段取预算口径实耗（合同阶段从 `investment.contract_conversion_date` 起算）、合同基线待录入、超预算待处理，并在明细中带出 baseline_changes 与 budget_alert_events。变更行与事件按写入顺序（rowid）读取：同一秒写入的多行不能靠时间或随机 ID 排序。
- 预警事件：`ontology/budget_events.sync_budget_records` 在 `warm_index(trigger)`（启动、工时导入、合同 / 商机导入）与 `ACTION_TRIGGERS` 中的三个动作执行后运行，级别与该阶段上一条不同才写；同一次检查为 10.5.0 之前已有设置的项目补一条 migrated 基线。
- 运营口径新增 opportunityBudgetAttentionPercent、opportunityBudgetHighRiskPercent（「调整运营口径」的 opportunityBudget 阈值组）。新增值类型 BudgetStage、BudgetAlertLevel、BaselineChangeKind。
- 新增对象、关系、动作、属性与参数，升次版本 10.5.0。

规模：24 个对象类型、5 个对象类型组、35 种关系、32 个动作、23 个函数、33 个值类型、2 个安全标记。构建包见 [2026-12-10-baseline-history.yaml](./ontology-builds/2026-12-10-baseline-history.yaml)。

### 11.54 项目已发生成本与动态毛利率（v10.6.0）

需求基线 D95–D102。新表 `project_cost_imports`、`project_costs`（每个项目每个截止日期一行）与 `project_effort_estimates`，对应新对象 ProjectCost（对象类型组「交付与回款」）、RemainingEffortEstimate（「项目与合同」）及关系 Project → projectCosts、remainingEffortEstimates。

- 导入：`app/project_costs.py` 读两行表头（已发生成本跨各类合并），按截止日期整期替换；`POST /api/v1/project-costs`（同步权限，与财务周报相同）。
- 推导：`derivations/margin.py` 是纯函数（毛利率、三档剩余人天、项目经理估算换算、部门平均单价、走势）；`rules._add_project_margins` 在 `projectFacts` 之后运行，因为部门平均单价要先看全部有成本的项目；结果写入 Project 属性 costCutoffDate、incurredCost、currentMarginPercent、marginCeilingPercent、forecastMarginPercent、marginRateBasis 与明细 `project_margin`（只在项目详情，列表行不带）。
- 录入状态（D102）：导入时整行成本格为空记 `project_costs.cost_entered = 0`；`margin.cost_entry_status` 给出 entered / stale / notEntered / notListed，写入 `Project.costEntryStatus` 与详情的 `project_cost_status`；毛利率只用已录入的快照。
- 动作 `estimateRemainingEffort`（提交条件 `remainingEffortValid`，`maintenance_rules.remaining_effort_valid`）。
- 安全：新标记 COST_DETAIL（权限 department）。ProjectCost 的分类与本期成本带该标记；页面载荷由 `_redact_payload` 去掉 `project_margin.cost_breakdown`；`project_margin` 整体属于 FINANCE。
- 新增值类型 MarginRateBasis、CostEntryStatus。新增对象、关系、动作、属性与标记，升次版本 10.6.0。

规模：26 个对象类型、5 个对象类型组、37 种关系、33 个动作、23 个函数、35 个值类型、3 个安全标记。构建包见 [2026-12-10-project-margin.yaml](./ontology-builds/2026-12-10-project-margin.yaml)。

### 11.55 本体检查修正（v10.7.0）

2026-12-12 按用户要求检查本体浏览器与本体模型（诊断、严格 lint、规则注册表与元数据交叉核对、预览库逐对象扫描、六个浏览器页面实测），共 11 项，全部修正。

- 项目成本：未录入的一期（`costEntered` 为否）金额属性为空而不是 0（`rules` 的 projectCosts 数据源）；列表加「已录入成本」。
- 管理干预：新判定 `notBeforeToday`（`maintenance_rules.not_before_today`），用于动作 `openIntervention` 的提交条件，AI 提案与策略分解改用同一函数、同一句提示。
- 毛利率税率：只读运营口径 `defaultTaxRatePercent`，不再读 `project_settings.tax_rate_percent`（4.0.0 起无人维护）。
- 显示名：`crmOwner`、`crmOwners` 一律「销售人员」；`OperatingPolicy.overloadConsecutiveMonths` 改为「过载判定连续月数」。apiName 不变。
- 列表与分组：6 个对象类型的 listProperties 去掉标题属性；lint 新增「列表」检查；对象类型组「项目与合同」「交付与回款」说明写全成员。
- 本体浏览器：动作按对象类型组分组（`groupActions(actions, objectTypeGroups)`）；函数页面补 `projectList`；`PRODUCT_RELEASES` 补齐并由测试对照 CHANGELOG.md。诊断的 verifiedBy 现在也认前端 vitest 用例名。
- 只改显示名、说明、列表与新增提交条件，升次版本 10.7.0（新增提交条件会拒绝原来能保存的写入）。

规模不变：26 个对象类型、5 个对象类型组、37 种关系、33 个动作、23 个函数、35 个值类型、3 个安全标记。构建包见 [2026-12-12-ontology-review.yaml](./ontology-builds/2026-12-12-ontology-review.yaml)。

### 11.56 部分到账的全过程留痕（v10.8.0）

需求基线 D103。用户以 SEY101「上线」为例：约定 376,225.80，财务全额开票，客户只付 188,112.90，系统仍是未到账。

- 新表 `payment_receipts`（每次确认一条）与 `payment_shortfall_changes`（缺口日期每次设定或调整一条），对应新对象 PaymentReceipt、ShortfallDueChange（对象类型组「交付与回款」），关系 PaymentNode → receipts / shortfallDueChanges。
- `project_repository.confirm_payment_node` 在同一事务里更新节点合计并写记录，部分到账时同时写缺口日期；`set_shortfall_due_date` 写调整记录。节点备注不再自动追加到账文字。
- 迁移：`db._migrate` 给已到账、部分到账且没有记录的节点各插一条来源为 migrated 的合计记录，可重复执行。
- 财务证据：`finance_receivables.week_context` 新增 `received_history`（每张发票每期周报的已收）；`derivations/finance.receipt_evidence` 算出每周增加、已确认、未确认与首次显示日期，放进节点的 `finance_invoice`；未确认大于 0 时加提醒 FINANCE_RECEIPT_UNCONFIRMED（带 payment_node_id）与 `Project.financeUnconfirmedReceiptAmount`。
- 动作 `confirmPaymentReceived` 新参数 `receiptSource`、`financeReportDate`，修改范围与写回加入两张新表；`setShortfallDueDate` 写回 `payment_shortfall_changes`。
- 前端：计划行显示已收/待收与未确认提示，「按财务周报确认到账」打开预填表单；每个节点有折叠的「回款过程」。
- 新增对象、关系、属性与动作参数，升次版本 10.8.0。

规模：28 个对象类型、5 个对象类型组、39 种关系、33 个动作、23 个函数、36 个值类型、3 个安全标记。构建包见 [2026-12-12-partial-receipt-trail.yaml](./ontology-builds/2026-12-12-partial-receipt-trail.yaml)。

### 11.57 更正多确认的到账与按 CRM 推算（v10.9.0）

需求基线 D104。用户指出新宏昌（XHC101）蓝图款也只付了一部分：该节点在部分到账功能上线前按全额确认，CRM 只有 350,000，财务周报因发票已收清不再列出。

- 动作 `correctPaymentReceipt`（提交条件 `receiptCorrection`，`maintenance_rules.receipt_correction`）；`project_repository.correct_payment_node` 在同一事务里改节点、追加来源为 correction 的负数到账记录，部分到账时写缺口日期调整。`payment_receipts.source` 的 CHECK 加入 correction，`db._migrate` 重建 10.8.0 建的表。
- 推算：`maintenance_rules.crm_receipt_allocation` 把 CRM 已回款按计划日期依次分配；`derivations/project` 在 crm_behind 时得出每个多确认节点的 `crm_allocation`，加提醒 CRM_RECEIPT_OVER_CONFIRMED（带 payment_node_id）与 `Project.crmOverConfirmedNodes`。
- 值类型 CrmReceiptCheck 的 crm_behind 改显示名「系统多于 CRM」，ReceiptSource 增加 correction；首页、项目页的说明给出两种可能。
- 前端：`CorrectionForm`（CRM 推算值预填）；已完成节点有「更正到账」，有待核对节点时「已完成」区块默认展开并在摘要中说明；回款过程把更正单列一行。
- 新增动作、属性与取值，升次版本 10.9.0。

规模：28 个对象类型、5 个对象类型组、39 种关系、34 个动作、23 个函数、36 个值类型、3 个安全标记。构建包见 [2026-12-12-receipt-correction.yaml](./ontology-builds/2026-12-12-receipt-correction.yaml)。

### 11.58 财务发票对应回款节点：先看证据，分不清就手工对应（v10.10.0）

需求基线 D105，修订 D77 的同额匹配。YKD108 的签订与上线验收同为 60,000；签订确认到账后，原匹配跳过已到账节点，同一张发票被推给上线验收。

- 判断集中在 `derivations/invoice_match.match_invoices`（纯函数）：手工对应 → 到账记录里的发票 → 金额互为唯一；定下一对后重新计算剩余可能。项目详情（`project_finance`）与对象 FinanceReceivable 用同一个函数。
- `finance_receivables.invoice_history` 取代 `received_history`：跨全部周报按发票标识汇总已收、待收；收齐后不再列出的保留（listed = False），仍欠款就消失的留给 D84。
- 存储：新表 `finance_invoice_assignments`（项目 + 发票标识，当前选择一条，历次修改在审计日志）；`payment_receipts` 增加 `finance_invoice_key`，旧记录不回填，读取时按周报日期与金额找回。
- 动作 `assignFinanceInvoice` 作用于 Project（不再列出的发票不是 FinanceReceivable 对象）；`confirmPaymentReceived` 增加 financeInvoiceKey。
- 前端 `finance/InvoiceNode.tsx`：「需要处理」里直接选择节点；「财务应收」每张发票一行写明对应节点与依据，可「改对应」。
- 新增动作、属性、关系与值类型，升次版本 10.10.0。

规模：28 个对象类型、5 个对象类型组、40 种关系、35 个动作、23 个函数、37 个值类型、3 个安全标记。构建包见 [2026-12-14-invoice-node-matching.yaml](./ontology-builds/2026-12-14-invoice-node-matching.yaml)。

### 11.59 财务成本表按项目替换、读取全部工作表（v10.10.1）

需求基线 D106，修订 D99。财务 2026-11-30 的成本表分 6 张工作表，解析只读第一张；用户随后一个项目一个文件地上传，整期替换让后一个文件冲掉前一个。

- `project_costs.parse_project_costs`：读取全部带成本表头的工作表，截止日期必须一致；以「工资」开头的列按工资及社保公积金（`CATEGORY_PREFIXES`）；项目代码格只含代码的行才是项目行。
- `project_costs.store_cost_snapshot`：只删除并重写本次列出的项目（同一截止日期 + 项目代码），`project_cost_imports` 每次上传一条、不再删除；`period_totals` 按截止日期汇总快照，供导入结果和上传记录列表使用。
- 前端 `sync/syncModel.costPeriodText`：导入结果写明本期合计与替换、新增、保留的项目。
- 元数据只改 ProjectCost 说明，升修订号 10.10.1；对象、属性、关系不变。

规模不变。构建包见 [2026-12-15-cost-sheet-per-project.yaml](./ontology-builds/2026-12-15-cost-sheet-per-project.yaml)。

### 11.60 预算类型、基线范围与商机转合同（v10.11.0）

需求基线 D107–D109，需求建议见 [2026-12-15-基线录入与商机转项目-需求建议.md](./requirements/2026-12-15-基线录入与商机转项目-需求建议.md)。

- 预算类型（D107）：不新增属性，`Project.revenueSettlementBasis` 显示名改为「预算类型」，`SettlementBasis` 标签改为「固定总价 / 按人天计费」。前端项目档案显示预算类型，系统判断（非开口合同却按人天计费）时注明原因；开口合同不再清空初始预算人天。
- 基线范围（D108）：值类型 `BaselineScope`，`Project.baselineScope` 在 `projectKind` 中计算（`derivations/budget_stage.baseline_scope`），维护要求的条件由 `masterCategory notIn [软件佣金]` 改为 `baselineScope in [required]`，「设置预算人天」扩到开口合同。运营口径参数 `OperatingPolicy.noWorkloadCategories`（`investment_settings.no_workload_categories_json`），由 `updateOperatingPolicy` 修改，系统设置 › 运营口径 › 基线范围。编译器新增检查：维护要求 `when` 引用的派生属性，其派生必须排在 `maintenanceStatus` 之前（经验 L83）。
- 商机转合同（D109）：关系 `Opportunity.convertedContracts` / `Contract.sourceOpportunities`（resolver，商机成功且合同同编号）。`crm_conversions.record_conversions` 在 CRM 上传、同步后记 `import`，启动时 `record_from_active` 记 `launch`；表 `opportunity_conversions` 只增不改。`budget_stage.contract_baseline_pending` 合并 D94 与 D109 两种待录入；`Project.contractConversionSeenOn` 给出看到的日期。`workbench` 把 `CONTRACT_BASELINE_PENDING` 归入汇总项，`setup.contract_baselines_pending` 供首页「项目建档」列出。

规模：41 种关系（+1），值类型 +1，Project 属性 +2，OperatingPolicy 属性 +1。构建包见 [2026-12-15-baseline-scope-conversion.yaml](./ontology-builds/2026-12-15-baseline-scope-conversion.yaml)。

### 11.61 运维及零星支持池、基线毛利率、商机预警线 60 / 80（v10.12.0）

需求基线 D110–D112，来源是《梯升科技（TSG）2026—2027 年度经营计划（正式版）》第二章与 3.3 节；用户 2026-12-17 只确认这三项进系统。

- 零星池（D110）：`derivations/budget_stage.small_order` 判断当前预算人天是否小于运营口径 `smallOrderPersonDays`（新列 `worktime_baseline_config.small_order_person_days`，默认 20）；`stage_thresholds` 带上 `small_order`，`alert_level` 在零星池只返回 none 或 over，预警事件、风险原因随之不变；运营监控 `_stage_list_thresholds` 对零星池不设需关注 / 高风险线。新属性 `Project.smallOrderPool`。
- 基线毛利率（D111）：复用 `project_settings.target_gross_margin_percent` 与 `worktime_baseline_config.default_target_margin_percent`（v1.4 暂停的人天经营口径），改名启用。`maintenance_rules.BASELINE_FIELDS` 加入该字段，`baseline_diff` 把空值当作默认值比较，所以偏离默认与恢复默认都是「变更」、须写原因；与默认相同的值存为空。Project 属性 `projectBaselineMarginPercent`（人工）、`baselineMarginPercent`、`baselineMarginSource`（值类型 `BaselineMarginSource`），OperatingPolicy 属性 `defaultBaselineMarginPercent`。毛利数据加 `baseline_margin_percent`、`forecast_vs_baseline_points`，只显示不提醒；三个键进金额屏蔽清单。
- 商机预警线（D112）：建表默认与代码兜底改为 60 / 80；已有库不迁移，预览库用「修改运营口径」改值。

规模：Project 属性 +4，OperatingPolicy 属性 +2，值类型 +1，提交条件 +1。构建包见 [2026-12-17-small-order-baseline-margin.yaml](./ontology-builds/2026-12-17-small-order-baseline-margin.yaml)。

