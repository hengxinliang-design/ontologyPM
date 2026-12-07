# 十三个能力域总览页 · 学习笔记

> 来源：Palantir 官方文档 Foundry 顶部导航「Capabilities」下 11 个能力域，加上「Getting started」「Architecture center」共 13 个入口。2026-12-03 逐页读完总览页。以下为自己的话概括，不是原文翻译；引用均少于 15 词。
> 架构中心总览页的笔记放在 [02-architecture-center.md](02-architecture-center.md)。

## 一张图看 13 个域的关系

```
           用户/应用层：Use case development（Workshop/Slate/OSDK 应用/Automate）· Analytics（Contour/Quiver/…）· AIP（Logic/Agent/Evals）
                                         ↑ 都只读写「本体」
     本体层：Ontology building（对象/属性/链接 = 语义；动作/函数/动态安全 = 动能）· Developer toolchain（OSDK/API/MCP 把本体开放出去）
                                         ↑ 由数据和模型「映射」上来
    数据/模型层：Data connectivity & integration（连接、转换、管道）· Model connectivity & development（模型与 Modeling Objectives）
横切：Security & governance（强制+自主两类控制）· Observability（监控/调试/追踪）· Management & enablement（Control Panel）· Product delivery（打包发布/Marketplace）
入门：Getting started · 架构：Architecture center
```

核心思路：**数据和模型都汇进本体，所有应用和 AI 只面向本体**；安全、血缘、版本、审计是贯穿所有层的“平台保证”。

---

## 1. AI Platform (AIP)
- 来源：https://www.palantir.com/docs/foundry/aip/overview/
- 定位：把 AI 接到企业数据和业务运营上，目标是“流程自动化”，从开发者到一线用户都用得上。
- 关键概念
  - **构建工具**：AIP Logic（无代码 LLM 函数）、AIP Chatbot Studio（原 Agent Studio，做聊天/智能体）、AIP Evals（评测）。三者都建在本体和开发者工具链之上。
  - **与 Foundry、Apollo 合成“操作系统”**：Foundry 管数据运营，Apollo 管持续交付，AIP 管生成式 AI。
  - **五个卖点**：无缝接入现有数据；沿用平台安全/审计（访问控制、加密、审计、血缘）；多模型管理；可伸缩；**可解释与透明**——审计轨迹、解释和严格评测是生产上线的信任基础。
- 对我们的启发：AI 功能不另建安全体系，直接继承本体的权限和审计；“评测”是上线前提，不是可选项。

## 2. Data connectivity & integration（数据连接与集成）
- 来源：https://www.palantir.com/docs/foundry/data-integration/overview/
- 定位：比 ETL/ELT 更宽的“数据集成骨干”，目标是让集成成本随时间下降。
- 关键概念
  - **连接**：结构化/非结构化/半结构化，批、微批、流都支持；同步配置也能分支，带完整版本血缘和细粒度权限。
  - **转换**：“数据的构建系统”（Build 框架），计算引擎可插拔，但血缘和安全统一。
  - **管道管理**：Pipeline Builder；生产发布流程里有**健康检查**，只有合规数据才能进生产，出问题给出差异诊断。
- 对我们的启发：CRM/工时/财务导入前做“健康检查 + 差异诊断”，不合格不入库——我们已有上传拒收错误列表，可再加“发布前检查”口径。

## 3. Model connectivity & development（模型连接与开发）
- 来源：https://www.palantir.com/docs/foundry/model-integration/overview/
- 关键概念
  - **模型 = 封装 ML 逻辑的制品**，可以平台内训练，也可外部导入（库、制品、容器、API）。
  - **Modeling Objectives**：针对一个问题统一管理候选模型的评测、评审、发布和部署，自带权限层、自动化评测层、CI/CD 层；也覆盖仿真、优化这类非传统 ML 问题。
  - **模型进本体**：部署后的模型可登记到本体，让交互式业务流程直接调用。
  - **反馈闭环**：生产数据、结果、用户动作回流成为改进模型的数据。
- 对我们的启发：我们的 AI 提案也应有“候选 → 评测 → 评审 → 发布”的闭环，用户采纳/驳回记录就是反馈数据。

## 4. Ontology building（本体构建）
- 来源：https://www.palantir.com/docs/foundry/ontology/overview/
- 定位：组织的**运营层**，坐在数据集/虚拟表/模型之上，把它们连到现实对象（工厂、设备、订单、交易）——常被当作组织的数字孪生。
- 关键概念
  - **语义元素**：对象、属性、链接（把数据源映射过来，附带丰富元数据和变更治理）。
  - **动能元素**：动作（action）、函数（function）、动态安全——负责“在合规前提下改变世界”。
  - **接口（interface）**：描述对象类型的“形状和能力”，提供多态。
  - **决策是目的**：本体深度集成在 Object Views、Object Explorer、Quiver、Workshop 等工具中。
- 详见 [03-ontology.md](03-ontology.md)。

## 5. Developer toolchain（开发者工具链）
- 来源：https://www.palantir.com/docs/foundry/dev-toolchain/overview/
- 关键概念
  - **OSDK**：从本体**生成** Python/Java/TypeScript SDK，只包含选定的本体子集；能查对象、执行动作、调用函数和 AIP Logic；OAuth 客户端接入。
  - **平台 API**：数据集、文件系统、管理、编排、连接、SQL、媒体集等。
  - **Palantir MCP vs Ontology MCP**：前者给“本体建设者”（AI IDE 帮你搭平台），后者给“本体消费者”（外部智能体安全地读写生产本体，暴露对象类型、动作类型、查询函数为 MCP 工具）。
  - **Compute Modules**：任意语言的容器跑在平台里；**Custom endpoints**：自定义 URL/请求响应形状，背后由动作和函数支撑。
  - **Global Branching**：端到端的分支开发环境。
- 对我们的启发：PM Assistant 的工具清单 = 我们的“Ontology MCP”，应只暴露对象/动作/函数三类，并且由元数据**生成**而不是手写。

## 6. Use case development（用例开发）
- 来源：https://www.palantir.com/docs/foundry/app-building/overview/
- 关键概念
  - **应用构建**：Workshop（无代码、面向对象，最快把对象+链接+动作变成交互流程）、OSDK React 应用（完全自定义前端，Pilot 可从自然语言生成）、Custom widgets、Slate、Code Workspaces 应用。
  - **流程构建**：Workflow Lineage（看应用背后的对象/动作/函数/LLM 的来龙去脉，含控件和变量级溯源）、**Automate**（条件 + 效果，条件持续检查、满足即执行）、Carbon（给特定用户群的精选工作台）、Solution Designer（方案架构图）、Use Cases（按负责范围组织工作）。
  - 核心理念：每个工具都在“持续丰富同一套本体资产”，知识随流程推广而**复利累积**。
- 对我们的启发：我们的首页工作台 ≈ Carbon 工作台；“条件 + 效果”的 Automate 模型可以用来统一我们的提醒/预警规则。

## 7. Observability（可观测性）
- 来源：https://www.palantir.com/docs/foundry/observability/overview/
- 关键概念
  - **四件事**：Monitor（Data Health 规则与阈值、告警到 PagerDuty/Slack/webhook）、Debug（Workflow Lineage 看 7 天执行历史、跨执行搜日志）、Trace（函数→动作→LLM 调用的全链路追踪）、Analyze（日志/指标/追踪导出成流数据集）。
  - **函数、动作、AIP Logic 的指标**：近实时成功/失败数与 P95 时长（30 天），可嵌进业务应用。
  - **Source executor**：调用链中第一个可执行资源（函数、动作、自动化、Logic、智能体、模型部署），日志按它聚合。
- 对我们的启发：动作/函数/助手调用应记录成功率与 P95，按“源执行者”聚合；这能补上我们只有“审计日志”没有“运行指标”的空白。

## 8. Analytics（分析）
- 来源：https://www.palantir.com/docs/foundry/analytics/overview/
- 关键概念
  - Contour（表格自上而下分析）、Quiver（对象/时序分析与仪表盘）、Code Workbook、Notepad、Fusion（电子表格+本体）。
  - **不只是只读**：分析结果可以**写回本体**，并沿用统一安全、血缘和治理。
  - 外部 BI 连接：Power BI、Tableau、REST、ODBC/JDBC、Python/R SDK。
- 对我们的启发：分析页上的结论（如“该项目需干预”）应能一键写回为对象/动作，而不是停在报表。

## 9. Product delivery（产品交付）
- 来源：https://www.palantir.com/docs/foundry/devops/overview/
- 关键概念
  - **Foundry DevOps**：把任意资源组合打包成“产品”，自动管理版本与依赖，用**发布通道**控制哪些安装能收到新版本，管理一批安装实例。
  - **Marketplace**：引导式安装、推荐补齐输入、自动升级（含维护窗口和发布通道）。
- 对我们的启发：本体版本（10.0.0）+ 产品版本（v1.59.1）的双版本已在做；可借鉴“发布通道/维护窗口”给测试库与正式库分开升级节奏。

## 10. Security & governance（安全与治理）
- 来源：https://www.palantir.com/docs/foundry/security/overview/
- 关键概念
  - **四原则**：严格执行、细粒度、透明（谁能看什么、为什么）、可用。
  - **强制控制 vs 自主控制**：强制（标记 markings、分级访问控制 CBAC、组织）**随数据派生一路传播**；自主（资源角色 Owner/Editor/Viewer/Discoverer、受限视图上的细粒度策略、对象/属性安全策略）只过滤“读”，**不传播到下游输出或导出**。
  - **组织**是硬隔离；**标记**用于 PII、财务敏感等，需额外授权才能发现或访问。
  - 不把核心安全（审计、SSO、MFA）当付费功能。
- 详见 [04-security.md](04-security.md)。

## 11. Management & enablement（管理与赋能）
- 来源：https://www.palantir.com/docs/foundry/administration/overview/
- 关键概念
  - **Control Panel**：所有管理工作的统一入口。
  - 注册（enrollment）由一个或多个“组织”组成；管理职能可映射到既有治理（如 AD 组 → 平台角色）。
  - SAML 身份提供方；资源用量按项目/资源可见，可设配额。
  - 可配置工作台（按用户类型精选应用）、平台公告（指示器/横幅/弹窗）。
- 对我们的启发：我们的“系统设置三标签 + 角色默认菜单表”就是迷你 Control Panel；“工作台按角色精选”已有，可加“公告”能力。

## 12. Getting started（入门）
- 来源：https://www.palantir.com/docs/foundry/getting-started/overview/
- 关键概念：入门路径为“概念（本体、数据层与对象层的区别）→ 认证 → 导航 → 交付用例 → 应用参考 → 按角色的下一步”。
  - 特别有一页 **“写给 LLM 的平台摘要”**：专门给 AI 智能体读的平台术语与架构概述。
  - 推荐 Examples 示例库、Learning 课程、AIP Assist（平台内助手）、Solution Designer。
- 对我们的启发：给 PM Assistant 准备一份“写给 LLM 的 TSG PM 本体摘要”（由元数据生成），比在提示词里零散描述更稳。

## 13. Architecture center（架构中心）
- 来源：https://www.palantir.com/docs/foundry/architecture-center/overview/
- 七篇的笔记见 [02-architecture-center.md](02-architecture-center.md)。
