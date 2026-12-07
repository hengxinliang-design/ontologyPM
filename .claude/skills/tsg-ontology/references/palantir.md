# 从 Palantir 官方文档学到的可复用做法

本文件提炼 Palantir Foundry 官方文档（2026-12-03 学习）中对 TSG PM 本体有用的概念和规则，供设计、评审本体变更时引用。完整学习笔记、页面清单（3,198 页）和逐项对照在 `docs/palantir/`，尤其是 `docs/palantir/10-mapping-tsg.md`。

使用方式：设计或评审本体变更时，按下面的“对照问题”逐条自查；要采纳某条做法时，仍按 SKILL.md 走工作流 F（需求探索）和构建包，不能直接改元数据。Palantir 的做法是参考，不是本项目的权威——业务口径以需求基线和用户确认为准。

## 一、Palantir 的本体观（用来解释我们为什么这么建）

- **本体建模的是决策，不只是数据**：每个决策 = 数据 + 逻辑 + 动作 + 安全。对象和链接是“名词”（语义），动作和函数是“动词”（动能）。来源：https://www.palantir.com/docs/foundry/ontology/why-ontology/
- **本体是一个系统，不是薄语义层**：语言（类型定义）+ 引擎（读写、索引、订阅）+ 工具链（SDK、DevOps）。我们：YAML 元数据 = 语言；runtime/objectsets/rules = 引擎；PM Assistant 工具与前端 = 工具链。来源：https://www.palantir.com/docs/foundry/architecture-center/ontology-system/
- **本体以南 / 以北**：以南 = 原始数据到本体数据的转换（我们的 CRM、工时、财务导入与推导规则）；以北 = 本体到用户（页面、助手、提醒）。规则卡可以标注属于哪一侧。来源：https://www.palantir.com/docs/foundry/architecture-center/multimodal-data-plane/
- **智能体和人走同一套权限与变更流程**；智能体像新同事，授权范围逐步放宽；默认只能“暂存”动作，人审批后才执行。来源：why-ontology、https://www.palantir.com/docs/foundry/architecture-center/aip-architecture/

## 二、可直接套用的规则（评审对照问题）

### 类型与属性
1. **链接只有一条、两个侧**：同一现实关系不要正反各建一条；同一对对象之间的多条链接必须代表不同的现实关系。（我们已经这样做，lint 有检查。）来源：https://www.palantir.com/docs/foundry/object-link-types/link-types-overview/
2. **派生属性不链式派生**：Palantir 规定派生属性不能取自另一个派生属性、最多沿链接 3 跳。我们允许多级推导，但评审时要问：这一级是否必要？依赖链在规则卡里写清了吗？来源：https://www.palantir.com/docs/foundry/object-link-types/derived-properties/
3. **值类型 = 语义 + 集中校验 + 版本**：同一种含义的值（金额、项目代码、百分比）应共用一个值类型和一份校验，而不是各处各写。值类型的修改也区分破坏性与非破坏性。来源：https://www.palantir.com/docs/foundry/object-link-types/value-types-overview/
4. **共享属性**：多个对象上含义相同的属性，元数据只维护一份（数据不共享）。来源：https://www.palantir.com/docs/foundry/object-link-types/shared-property-overview/
5. **接口**：多个对象类型有共同形状（负责人 + 截止日期；金额 + 日期）时，可抽象成接口，让工作流和助手对它们统一处理。来源：https://www.palantir.com/docs/foundry/interfaces/interface-overview/
6. **只由动作创建的对象**也是合法的对象类型，但必须回答“谁能看见它的实例”。来源：https://www.palantir.com/docs/foundry/object-permissioning/ontology-permissions/

### 动作与函数
7. **动作 = 一个事务**；同一动作逻辑与校验在所有入口（页面、助手、导入后补录）复用。来源：https://www.palantir.com/docs/foundry/action-types/overview/
8. **提交条件**有三种模板：当前用户 / 参数 / 执行上下文；用 all/any/none 组合；**每个根条件都有面向用户的失败提示**；可以试运行。评审问：失败时用户看到的中文提示是什么？来源：https://www.palantir.com/docs/foundry/action-types/submission-criteria/
9. **不要对组、标记、组织成员资格写否定条件**（“不属于财务组才能……”）：权限子集令牌可能缺这个属性，否定条件会意外放行。来源：同上，以及 https://www.palantir.com/docs/foundry/security/restricted-views/
10. **当前用户、当前时间由动作层填，提交者不能改**。来源：https://www.palantir.com/docs/foundry/action-types/rules/
11. **多条规则编译成每个对象一个最终编辑**：禁止同一次提交里先删后改、先改后建、同一对象建两次。来源：同上。
12. **通知只发给能看到通知内容的人**；通知失败不回滚编辑。来源：https://www.palantir.com/docs/foundry/action-types/permissions/
13. **函数单独版本化、发布后不可变**；破坏性变更：删函数、删输入（含可选）、改输入顺序、加必填输入、改输入/输出类型。可据此自动判定本体版本升主还是升次。内置检查不穷尽，内部实现变化查不出来。来源：https://www.palantir.com/docs/foundry/functions/functions-versioning/
14. **LLM 要改本体必须经动作**（AIP Logic 函数发布后从动作中调用）；一次执行的多条编辑可“暂存后原子应用”。来源：https://www.palantir.com/docs/foundry/logic/core-concepts/ 、https://www.palantir.com/docs/foundry/logic/staged-writes/

### 安全
15. **强制控制随派生传播，行列策略只过滤读**：函数返回值、动作写入、进入模型上下文的工具结果、SDK 响应、导出都不再携带行列策略。要保护下游，就用标记。评审问：这个派生属性/函数输出用到了带 FINANCE/PERSONNEL 的输入吗？它自己带了同样的标记吗？来源：https://www.palantir.com/docs/foundry/security/access-control-propagation/
16. **标记用来限制，不用来授权**：有资格看 ≠ 应该看；授权靠角色。去掉标记属于“扩大访问”，是敏感事件，要单独权限和审计。来源：https://www.palantir.com/docs/foundry/security/markings/ 、https://www.palantir.com/docs/foundry/security/security-glossary/
17. **按标记限制发给 LLM 的数据**：模型请求只在会话里全部强制标记都在该模型允许清单内时放行；可按模型单独配置。来源：https://www.palantir.com/docs/foundry/aip/control-llm-data-access-with-markings/
18. **策略里引用 ID 不引用名称**（避免改名、重名）。来源：https://www.palantir.com/docs/foundry/security/restricted-views/
19. **对象安全策略 = 行级，属性安全策略 = 列级，叠加 = 单元格级**；没通过属性策略的人看到空值（我们显示“已隐藏”）。来源：https://www.palantir.com/docs/foundry/object-permissioning/object-security-policies/
20. **权限要可解释**：能回答“为什么看不到/不能执行，缺哪项”。来源：https://www.palantir.com/docs/foundry/security/checking-permissions/

### 变更、评审与审计
21. **本体提案按资源逐个评审**；受保护资源必须走提案；变更日志按资源、作者、时间记录。对应我们的构建包。来源：https://www.palantir.com/docs/foundry/ontologies/branching-ontology/ 、https://www.palantir.com/docs/foundry/ontologies/review-ontology-proposals/
22. **构建者用分支，使用者用场景**：场景是人和智能体的“假设分析”沙盒，不是历史快照；合并场景本身是一个受提交条件控制的动作。来源：https://www.palantir.com/docs/foundry/ontology/overview-ontology-scenario/
23. **审批请求 = 多个任务全部批准才执行**；状态含“要求修改”“需要操作”；完成的请求保留为决策审计。来源：https://www.palantir.com/docs/foundry/approvals/overview/
24. **检查点记录当时的提示语快照和本体版本**，让回看决策时知道依据的是哪版口径。来源：https://www.palantir.com/docs/foundry/checkpoints/core-concepts/
25. **审计按类别组织**（导出、权限变更、认证……），每条日志是类别的并集，不含自由格式；新功能自动归入已有类别。来源：https://www.palantir.com/docs/foundry/security/audit-logs-overview/
26. **自动化规划四问**：目的、数据范围、执行身份、影响与恢复路径；重大变更先暂存给人审。来源：https://www.palantir.com/docs/foundry/automate/overview/

### 智能体（PM Assistant）
27. **任务 = 会话**：强类型上下文项 + 事件 + 状态机，可挂起等人审阅再继续。来源：https://www.palantir.com/docs/foundry/aip/agent-stack/
28. **工具要有白名单**：对象查询工具限定对象类型和属性（同时省 token）；动作工具可设“确认后执行”；提供“请求澄清”工具，不让模型猜。来源：https://www.palantir.com/docs/foundry/chatbot-studio/tools/
29. **工具描述写“何时用、怎么用”**，动作上有专门给智能体看的说明（含先查再建、防重复）。来源：https://www.palantir.com/docs/foundry/ontology-mcp/mcp-tools-and-agent-configuration/ 、https://www.palantir.com/docs/foundry/chatbot-studio/core-concepts/
30. **预计算变量 + 结构化输出结束**：确定性函数先算好上下文，LLM 只产出固定结构。来源：https://www.palantir.com/docs/foundry/agent-builder/core-concepts/
31. **把确定的任务委托给可解释的工具，而不是全靠 LLM**（可解释性原则）。来源：https://www.palantir.com/docs/foundry/aip/ethics-governance/
32. **评测在本体模拟中跑**：每个用例独立模拟，编辑不落真实本体；看多次运行的方差、比较模型。结合本项目“节约 token”的规则：确定性部分用假模型 + 测试库，真实模型评测先征得用户同意。来源：https://www.palantir.com/docs/foundry/aip-evals/overview/ 、https://www.palantir.com/docs/foundry/aip-evals/ontology-edits/
33. **能访问智能体 ≠ 能看它的每个会话**：会话按其中数据的标记判断可见性。来源：https://www.palantir.com/docs/foundry/agent-manager/overview/

## 三、术语对照（中文写作时统一用左列）

| 本项目用语 | Palantir 术语 |
|---|---|
| 对象类型 / 对象 / 对象集 | Object type / Object / Object set |
| 属性 / 派生属性 / 共享属性 | Property / Derived property / Shared property |
| 值类型 | Value type |
| 关系（链接） | Link type（两个 side） |
| 接口 | Interface |
| 动作 / 提交条件 / 副作用 | Action type / Submission criteria / Side effects |
| 函数 | Function（含 Functions on objects） |
| 安全标记 | Marking（强制控制） |
| 行级范围 | Restricted view / Object security policy（自主控制） |
| 构建包 / 本体版本 | Ontology proposal / Global Branching（相近，不等同） |
| AI 提案审批 | Approvals request + staged action |
| PM Assistant 工具 | Chatbot tools / Ontology MCP tools |
| 对象类型组 | Object type group |
