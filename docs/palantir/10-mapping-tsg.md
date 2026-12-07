# Palantir 本体概念 ↔ TSG PM 本体（10.0.0）对照与可借鉴做法

> 2026-12-03。依据：本目录 01–05 的学习笔记（每条注明来源页）+ 对本仓库代码的只读核对（`backend/app/ontology/metadata_schema.py`、`objectsets.py`、`security.py`、`versioning.py`、`metadata/*.yaml`、`app/pm_assistant.py`）。
> 本文只是学习结论和建议，**没有改动任何本体元数据或代码**。任何采纳都要按 tsg-ontology 技能走需求探索（工作流 F）和构建包。
> 「已有」一栏是对代码的快速核对，未逐条跑测试验证。

## 一、逐项对照

### 1. 对象类型 Object types
- **我们已有**：21 个对象类型、5 个对象类型组（`object-type-groups.yaml`，对应 Palantir 的 Object type groups）；`primaryKey`、`titleProperty`、`backingDatasets`、`readPermissions`、`projectScope`（行级范围）、`maintenanceRequirements`（导入后必须补齐的属性/关联）、`period`（期间视图）。
- **差异**：
  - Palantir 允许**无数据源、只由动作创建**的对象类型，并要求这类类型必须配对象安全策略。我们的 `backingDatasets` 必填（min_length=1）。AI 提案、干预等其实就是“只由动作创建”的对象。
  - Palantir 把“只能通过动作编辑”作为新对象类型的**默认**写入策略；我们实际上也是只经动作写入，但没有在元数据中显式声明。
- **可借鉴**：
  - 在对象类型上显式声明 `editPolicy: actionsOnly`（或 `importOnly` / `actionsAndImport`），lint 检查“声明为 actionsOnly 的类型不得被导入代码直接写”。来源：https://www.palantir.com/docs/foundry/action-types/permissions/
  - 区分“由数据源支撑”与“由动作创建”两类对象，后者在规则卡里必须回答“谁能看到它的实例”。来源：https://www.palantir.com/docs/foundry/object-permissioning/ontology-permissions/

### 2. 属性 Properties（含共享属性、值类型、结构体、派生属性）
- **我们已有**：`sourceKind`（system/manual/derived）+ `source` 口径说明（比 Palantir 文档要求更严）；`unit` 量纲；`marking`；`valueType`（目前只是**枚举**值类型）；`derivedFrom` + `derivations` 推导规则；`searchable`；`periodic`。
- **差异**：
  - **值类型**：Palantir 的值类型是“语义包装 + 约束（如正则）+ 权限 + 版本（区分破坏性修改）”，可跨对象和管道复用；我们的 ValueType 只有枚举。
  - **共享属性**：Palantir 让多个对象类型共用一份属性元数据；我们没有，同义属性（如负责人、项目代码、金额字段）在多个对象上各写一遍说明。
  - **派生属性**：Palantir 明确规则——沿链接最多 3 跳、可选聚合、**派生属性不能取自另一个派生属性**、界面标出“计算得出”。我们的推导规则更自由（任意 Python），没有这些结构性约束。
  - **结构体**：Palantir 有 Struct 属性；我们用 `json` 类型参数（如 AI 提案的 `basis`）承载结构化内容，没有声明字段。
  - Palantir 属性类型表给出“能否作主键/标题键”；我们只有命名约束。
- **可借鉴**：
  - 把 ValueType 从“仅枚举”扩为“枚举 | 约束型”：如 `Money`（两位小数、元）、`ProjectCode`（正则）、`Percent`（0–100、一位小数）、`CrmOpportunityId`，在导入和动作参数校验中统一执行；值类型带自己的版本号。来源：https://www.palantir.com/docs/foundry/object-link-types/value-types-overview/
  - 引入轻量“共享属性”：在 `ontology.yaml` 定义一次显示名/单位/标记/说明，属性用 `sharedProperty: xxx` 引用，避免同义多写。来源：https://www.palantir.com/docs/foundry/object-link-types/shared-property-overview/
  - 推导规则元数据增加 `via`（链接链）和 `aggregation`，lint 增加“派生取自派生”的告警（不是禁止，因为我们有合理的多级口径，但需要在规则卡中说明）。来源：https://www.palantir.com/docs/foundry/object-link-types/derived-properties/
  - `json` 参数改为声明字段的结构体（例如 `basis` 的 fact / alert / signal 三种形状），让校验在元数据层完成。来源：https://www.palantir.com/docs/foundry/object-link-types/structs-overview/

### 3. 链接类型 Link types
- **我们已有**：32 条链接，`source`/`target`/`cardinality`/`join`/`via`/`resolver`，**正反两个 apiName 和显示名**（与 Palantir“一个链接两个侧”的模型一致）；lint 已检查重复或反向关系。
- **差异**：基本一致。Palantir 强调“同一对对象之间可以有多个链接类型，但每个必须代表不同的现实关系”。
- **可借鉴**：在构建包评审清单里加一问：“这条新链接与已有链接是不是同一现实关系？”（我们的 lint 已部分覆盖）。来源：https://www.palantir.com/docs/foundry/object-link-types/link-types-overview/

### 4. 接口 Interfaces
- **我们已有**：没有。
- **差异**：Palantir 用接口给对象类型提供多态（共同属性 + 链接约束 + 动作约束），动作规则可以作用于“某接口的所有对象”。
- **可借鉴**（中期）：抽象 2–3 个接口，如「有负责人和截止日期的事项」（干预、里程碑、AI 提案）、「有金额的财务单据」（合同、开票、回款）。首页工作台“需处理”、提醒、助手的“查我名下待办”就能统一处理，新对象实现接口即自动接入。来源：https://www.palantir.com/docs/foundry/interfaces/interface-overview/

### 5. 动作 Actions
- **我们已有**：30 个动作；`parameters`（类型、必填、取值范围、长度、对象引用）、`permissions`、`edits`（声明会改哪些对象，技能原则 16）、`writeback`、`handler`、`submissionCriteria`（描述 + 规则名 + 参数）、`createsObject`、`tone`（confirm/danger）。这和 Palantir 的动作类型结构高度对应。
- **差异**：
  1. Palantir 的提交条件是**声明式**（当前用户 / 参数 / 执行上下文 三种模板 + 运算符 + all/any/none 嵌套），**每个根条件带失败提示语**，可在管理界面试运行；我们的条件是“规则名 + 参数”，逻辑在 rules.py。
  2. Palantir 有“**执行上下文**”条件（是否在场景中执行）；我们没有场景概念。
  3. Palantir 动作的值来源包括“**当前用户 / 当前时间**”（不可由提交者改）；我们由 handler 代码决定。
  4. Palantir 把通知、webhook 作为动作的**副作用规则**；通知只发给有权看内容的人。
  5. Palantir 明确警告：不要对组/标记成员资格使用 NOT 条件（范围令牌会绕过）。
- **可借鉴**：
  - 每条 `submissionCriteria` 增加 `failureMessage`（中文、面向用户），并提供“试运行”接口供系统设置页使用。来源：https://www.palantir.com/docs/foundry/action-types/submission-criteria/
  - 参数元数据增加 `defaultFrom: currentUser | now`，且此类参数禁止前端传入。来源：https://www.palantir.com/docs/foundry/action-types/rules/
  - lint 新增：提交条件中出现“不属于某角色/不在某组”这类否定判断时告警。来源：同上。
  - 动作若发通知，元数据声明 `sideEffects: [notify]`，并规定收件人可见性检查。来源：https://www.palantir.com/docs/foundry/action-types/side-effects-overview/ 、https://www.palantir.com/docs/foundry/action-types/permissions/

### 6. 函数 Functions
- **我们已有**：23 个函数（`parameters`、`outputType`、`permissions`、`implementation`、`dataScope`），并自动作为 PM Assistant 的工具；“分析计算不放进基础程序”。
- **差异**：Palantir 函数**各自有语义化版本**、发布后不可变、有破坏性变更检查（删函数、删/改顺序输入、加必填输入、输入输出类型变化），消费者按版本范围引用。我们的函数版本跟随整个本体版本。
- **可借鉴**：
  - 诊断脚本加一项“函数签名快照对比”：把每个函数的参数与输出类型存档，变更时自动判定破坏性与否，作为本体版本号升主/次版本的依据（与技能原则 8 一致，但变成机器检查）。来源：https://www.palantir.com/docs/foundry/functions/functions-versioning/
  - 函数分为“确定性计算”和“含 LLM”的两类，后者必须有评测套件。来源：https://www.palantir.com/docs/foundry/logic/core-concepts/

### 7. 对象集 Object sets
- **我们已有**：`objectsets.py` 已按 Foundry Ontology v2 API 实现静态/过滤/沿关系检索/聚合（并有金额用十进制字符串的偏差说明）；助手的 `query_objects`、`aggregate_objects` 直接用它。
- **差异**：Palantir 区分**静态**（主键列表）/**动态**（保存过滤条件）× **临时**（24 小时，仅创建者）/**永久**（保存为可共享资源）。我们的对象集是一次性查询，不可保存。
- **可借鉴**：允许把对象集定义**保存为命名的动态对象集**（如「我名下逾期回款项目」），供首页工作台、提醒订阅（Automate 式“条件 → 效果”）和助手引用；助手回答中引用的对象集也保存为临时对象集，便于“打开明细”。来源：https://www.palantir.com/docs/foundry/object-backend/overview/ 、https://www.palantir.com/docs/foundry/automate/overview/

### 8. 安全标记 Markings 与权限
- **我们已有**：FINANCE、PERSONNEL 两个标记（属性级，由菜单权限决定可见）；对象类型读权限；项目经理的行级范围 `projectScope`（受限视图/对象安全策略的对应物）；动作和函数的权限。看不到的值显示为“已隐藏”而不是“无数据”（技能原则 14）。
- **差异**：
  1. Palantir 的标记是**强制控制、随派生传播**；行列策略是自主控制、**只在读时过滤**，函数返回值、动作写入、**AIP 工具调用进入模型上下文**、OSDK 响应、导出都不再携带源策略。我们的标记目前只在“读属性”时生效，派生属性和函数输出是否继承标记依赖人工标注。
  2. Palantir 可以**按标记限制哪些数据能发给哪个 LLM**（请求令牌上的强制标记必须都在模型允许清单内）。
  3. Palantir 有“检查访问”面板，解释为什么看不到、缺什么。
  4. Palantir 推荐策略中引用**用户/组 ID 而非名称**；我们的 `projectScope` 用 `person_name`（项目经理姓名）匹配。
- **可借鉴**（重点）：
  - **标记传播规则**：派生属性与函数输出的标记 ⊇ 其输入属性的标记，lint 自动检查。来源：https://www.palantir.com/docs/foundry/security/access-control-propagation/ 、https://www.palantir.com/docs/foundry/security/markings/
  - **模型数据边界**：为每个模型提供方（豆包、OpenAI、Cloudflare）配置允许的标记，带 FINANCE/PERSONNEL 的上下文默认不发往不允许的提供方。来源：https://www.palantir.com/docs/foundry/aip/control-llm-data-access-with-markings/
  - **权限解释面板**：一个页面/动作依赖哪些对象、属性、标记、提交条件，当前用户缺哪一项。来源：https://www.palantir.com/docs/foundry/security/checking-permissions/
  - 行级范围改为按员工 ID 匹配（姓名改名或重名时会出错）——需要先走需求探索确认数据是否具备 ID。来源：https://www.palantir.com/docs/foundry/security/restricted-views/

### 9. 版本 Versions、分支与评审
- **我们已有**：本体整体语义化版本（10.0.0）、`ontology_versions` 登记、同版本不同内容拒绝启动、版本差异页；构建包（能力问题、规则卡、非空例外表）+ 四阶段诊断；产品版本与本体版本分开（v1.59.1 / 10.0.0）。
- **差异**：Palantir 通过 Global Branching 在分支上改本体 → 自动生成**本体提案**（相当于 PR）→ 合并检查 → **按资源逐个评审**（每个对象/动作类型是一个任务，审批人资格来自资源所在项目策略）→ Changelog 按作者和时间记录；受保护资源必须走提案。场景（Scenario）则给使用者做“假设分析”。
- **可借鉴**：
  - 构建包按“资源”拆任务：每个被改的对象类型/动作/函数一行，记录评审结论（批准/驳回/要求修改）和评审人。来源：https://www.palantir.com/docs/foundry/ontologies/review-ontology-proposals/
  - “受保护资源”名单：例如涉及 FINANCE 的对象和所有写回动作，改动必须有构建包 + 用户确认（我们已有此纪律，可在诊断中按名单强制）。来源：https://www.palantir.com/docs/foundry/ontologies/branching-ontology/
  - 审计/检查点记录中保存**当时的本体版本号**，回看决策时知道依据的是哪版口径。来源：https://www.palantir.com/docs/foundry/checkpoints/core-concepts/

### 10. AIP 智能体 ↔ PM Assistant
- **我们已有**：PM Assistant（豆包/OpenAI/Cloudflare 可切换）；工具从本体生成（`query_objects`、`aggregate_objects`、`get_object`、`get_linked_objects`、`describe_type`、`suggest_action`，加函数工具）；`suggest_action` 只预检不执行，写回走“AI 提案（AiProposal：待批准/已批准/已驳回/已过期/已由新提案替换）→ 审批 → 动作”；AI 产出标来源、不回流为模型依据；历史对话；用假模型做单测以节约 token。
- **差异**：
  1. Palantir 的 Agent Stack 把一个任务建模为**会话 + 强类型上下文项 + 事件 + 状态机**，可跨应用、跨参与者、无限期挂起等人审阅；我们的“对话”和“提案审批”是两套记录。
  2. Chatbot Studio 工具有“**请求澄清**”类型、动作工具可设“**确认后执行**”、对象查询工具可限定**对象类型和属性白名单**。
  3. AIP Logic：**LLM 要改本体必须经动作**；执行模式分“用户范围/项目范围”；**暂存写入**让一次执行的多条编辑原子化。
  4. AIP Evals：评测套件 + **每个用例在独立的本体模拟中执行**；看多次运行方差、比较模型。
  5. Ontology MCP：动作上有“**给智能体看的工具说明**”字段；用 skill 编码“先查再建、防重复”。
  6. 安全：工具调用受同一套权限；**数据一旦进入模型上下文就不再受行列策略约束**；按标记限制可发给哪个模型。
- **可借鉴**：
  - 动作 YAML 增加 `agentDescription`（何时用、前置查询步骤、防重复规则），助手工具描述由它生成。来源：https://www.palantir.com/docs/foundry/ontology-mcp/mcp-tools-and-agent-configuration/
  - 助手工具补一个 `request_clarification`，模型不确定项目/期间时先问，不猜。来源：https://www.palantir.com/docs/foundry/chatbot-studio/tools/
  - 提案状态机补齐“要求修改”“需要操作（已批准但缺条件）”；一个提案内多条写回按“暂存写入”原子执行。来源：https://www.palantir.com/docs/foundry/approvals/overview/ 、https://www.palantir.com/docs/foundry/logic/staged-writes/
  - “项目 AI 关注事项”这类任务用 Agent Builder 式“**预计算变量 + 结构化输出后结束**”：确定性函数先算好上下文，LLM 只输出固定结构。来源：https://www.palantir.com/docs/foundry/agent-builder/core-concepts/
  - 评测两层：确定性部分（工具选择、写回编辑）用假模型 + 测试库模拟；真实模型评测须用户批准、小批量。来源：https://www.palantir.com/docs/foundry/aip-evals/ontology-edits/

### 11. 其他值得记下的概念（我们暂无）
- **场景 Scenario**：使用者（人和智能体）在本体上做假设分析的沙盒，31 天过期、每 10 分钟自动变基、合并本身是一个受提交条件控制的动作。可用于“部门策略分解的影响预览”。来源：https://www.palantir.com/docs/foundry/ontology/overview-ontology-scenario/
- **Automate**：条件（时间/对象数据/数据集）→ 效果（动作/Logic/函数/通知）；规划时写清目的、数据范围、执行身份、影响与恢复路径。来源：https://www.palantir.com/docs/foundry/automate/overview/
- **检查点**：敏感操作前要求填写理由，记录当时的提示语快照和本体版本。来源：https://www.palantir.com/docs/foundry/checkpoints/overview/
- **审计类别**：按类别（导出、权限变更、本体变更、AI 写回……）而非按接口名组织审计，traceId 串起一次助手提问的多次工具调用。来源：https://www.palantir.com/docs/foundry/security/audit-logs-overview/
- **决策数据/决策血缘**：记录做决定时的上下文、被评估过的选项、所选方案的下游影响、依据的数据版本。来源：https://www.palantir.com/docs/foundry/ontology/why-ontology/

## 二、最值得采纳的 10 条（按收益/成本排序的建议）

| # | 想法 | 落点 | 来源页 |
|---|---|---|---|
| 1 | **标记随派生传播**：派生属性、函数输出的标记 ⊇ 输入标记，lint 自动检查 | lint + 元数据 | access-control-propagation、markings |
| 2 | **模型数据边界**：按模型提供方配置允许的标记，财务/人员数据默认不发往不允许的提供方 | pm_assistant + 系统设置 | control-llm-data-access-with-markings |
| 3 | **提交条件带中文失败提示 + 试运行** | metadata_schema（CriterionDoc 加 failureMessage） | submission-criteria |
| 4 | **动作的 `agentDescription`**：给助手看的用法说明（前置查询、防重复），工具描述由它生成 | action YAML + pm_assistant | ontology-mcp/mcp-tools-and-agent-configuration |
| 5 | **函数签名快照与破坏性变更自动判定**，驱动本体版本号 | diagnose 脚本 | functions-versioning |
| 6 | **约束型值类型**（金额、项目代码、百分比）+ 轻量共享属性 | ontology.yaml + 校验 | value-types-overview、shared-property-overview |
| 7 | **AI 提案 = 会话式状态机**（补“要求修改/需要操作”，多条写回原子执行），对话与审批合并成一条记录 | AiProposal + 历史对话 | agent-stack、approvals/overview、logic/staged-writes |
| 8 | **保存命名的动态对象集**，供工作台、提醒（条件→效果）和助手引用 | objectsets.py | object-backend/overview、automate/overview |
| 9 | **权限解释面板**（为什么看不到/不能执行，缺哪项角色、标记、条件） | 前端 + security.py | checking-permissions |
| 10 | **审计类别 + 记录本体版本号 + 敏感操作理由（检查点）** | 审计表 | audit-logs-overview、checkpoints/core-concepts |

> 以上都是候选。按技能原则 9 与工作流 F，任何一条进入实施前，都要先在需求基线中定位、分 A/B 类、给出带建议的提问，由用户确认。
