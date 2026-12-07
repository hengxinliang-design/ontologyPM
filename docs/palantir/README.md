# Palantir 官方文档学习（为 TSG PM 本体积累知识）

> 学习日期：2026-12-03 · 来源：Palantir 官方文档 https://www.palantir.com/docs/foundry/ （docs.palantir.com 会 301 跳转到这里）
> 用途：为后续本体工作借鉴经过验证的 Palantir 概念。所有笔记都是自己的话概括，不是原文翻译；引用少于 15 词，每条注明来源 URL。
> 本目录只是学习笔记：**没有改动任何本体元数据或代码**，没有调用 PM Assistant / 豆包。

## 文件

| 文件 | 内容 |
|---|---|
| [page-index.csv](page-index.csv) | 全部页面清单：序号、URL、标题、能力域、导航路径、是否在本次精读（Y） |
| [page-index-outside-domains.csv](page-index-outside-domains.csv) | sitemap 里出现但不在 13 个能力域侧边栏中的 66 个英文页面（入口页、搜索页、Python transforms API 参考等），仅供参考，不计入总数 |
| [01-capability-domains.md](01-capability-domains.md) | 13 个能力域总览页笔记 + 各域关系图 |
| [02-architecture-center.md](02-architecture-center.md) | 架构中心全部 7 篇笔记 |
| [03-ontology.md](03-ontology.md) | 本体主线 34 页核心概念笔记 |
| [04-security.md](04-security.md) | 安全主线 18 页核心概念笔记 |
| [05-aip-agents.md](05-aip-agents.md) | Agent（AIP 智能体）主线 20 页核心概念笔记 |
| [10-mapping-tsg.md](10-mapping-tsg.md) | Palantir 概念 ↔ TSG PM 本体 10.0.0 对照，以及最值得采纳的 10 条 |
| `../../.claude/skills/tsg-ontology/references/palantir.md` | 提炼给本体技能用的可复用经验（已从 SKILL.md 链接） |

## 页面枚举方法与真实数量

1. **robots.txt**：`https://www.palantir.com/robots.txt` 对所有爬虫 `Allow: /`，并声明了 `https://www.palantir.com/docs/sitemap.xml`。抓取全程顺序进行，每页间隔约 1.2 秒，User-Agent 不含任何用户或项目信息。
2. **sitemap 不可用作全集**：docs sitemap 恰好 5,000 条（sitemap 单文件上限），其中日文 2,545 条、中文 2,385 条，英文 Foundry 页面只有 59 条，明显被截断。
3. **改用导航枚举**：文档站是 Next.js，每个内容页内嵌完整的侧边栏导航树。抓取 13 个能力域的总览页（顶部导航「Capabilities」下 11 个 + Getting started + Architecture center），解析侧边栏中的全部页面链接；去掉外部链接和带查询参数的链接（如按能力过滤的 release notes），跨域重复出现的页面只记在第一次出现的能力域下。
4. **结果：3,198 个唯一页面**（用户预期约 3,167；差额原因未核实，可能是文档自那次统计后有增减，或统计口径不同，例如是否计入跨域重复链接）。

| 能力域 | 中文 | 页数 |
|---|---|---|
| AI Platform (AIP) | AI 平台 | 106 |
| Data connectivity & integration | 数据连接与集成 | 1222 |
| Model connectivity & development | 模型连接与开发 | 99 |
| Ontology building | 本体构建 | 404 |
| Developer toolchain | 开发者工具链 | 178 |
| Use case development | 用例开发 | 317 |
| Observability | 可观测性 | 26 |
| Analytics | 分析 | 517 |
| Product delivery | 产品交付 | 24 |
| Security & governance | 安全与治理 | 110 |
| Management & enablement | 管理与赋能 | 163 |
| Getting started | 入门 | 25 |
| Architecture center | 架构中心 | 7 |
| **合计** | | **3198** |

## 本次逐页精读的 91 页

全部 91 页均成功获取（HTTP 200，内容完整），**没有失败或被拦截的页面**。说明两点：
- 「Data protection and governance」（约 2 万字符）和「Audit logs」（约 4.3 万字符，大半是日志字段参考与迁移说明）两页通读了概念部分，字段参考与迁移细节只按小节标题浏览。
- 页面中的代码示例没有读（笔记不涉及代码细节）。

### 能力域总览（13）

| # | 页面 | URL | 状态 |
|---|---|---|---|
| 1 | AI Platform (AIP) > Overview | https://www.palantir.com/docs/foundry/aip/overview/ | 已读 |
| 2 | Data connectivity & integration > Overview | https://www.palantir.com/docs/foundry/data-integration/overview/ | 已读 |
| 3 | Model connectivity & development > Overview | https://www.palantir.com/docs/foundry/model-integration/overview/ | 已读 |
| 4 | Ontology building > Overview | https://www.palantir.com/docs/foundry/ontology/overview/ | 已读 |
| 5 | Developer toolchain > Overview | https://www.palantir.com/docs/foundry/dev-toolchain/overview/ | 已读 |
| 6 | Use case development > Overview | https://www.palantir.com/docs/foundry/app-building/overview/ | 已读 |
| 7 | Observability > Overview | https://www.palantir.com/docs/foundry/observability/overview/ | 已读 |
| 8 | Analytics > Overview | https://www.palantir.com/docs/foundry/analytics/overview/ | 已读 |
| 9 | Product delivery > Overview | https://www.palantir.com/docs/foundry/devops/overview/ | 已读 |
| 10 | Security & governance > Overview | https://www.palantir.com/docs/foundry/security/overview/ | 已读 |
| 11 | Management & enablement > Overview | https://www.palantir.com/docs/foundry/administration/overview/ | 已读 |
| 12 | Getting started > Overview | https://www.palantir.com/docs/foundry/getting-started/overview/ | 已读 |
| 13 | Architecture center > Overview | https://www.palantir.com/docs/foundry/architecture-center/overview/ | 已读 |

### 架构中心其余 6 篇（加上总览共 7 篇）

| # | 页面 | URL | 状态 |
|---|---|---|---|
| 14 | Architecture center > AIP, Foundry, and Apollo | https://www.palantir.com/docs/foundry/architecture-center/platforms/ | 已读 |
| 15 | Architecture center > The Ontology system | https://www.palantir.com/docs/foundry/architecture-center/ontology-system/ | 已读 |
| 16 | Architecture center > The Multimodal Data Plane | https://www.palantir.com/docs/foundry/architecture-center/multimodal-data-plane/ | 已读 |
| 17 | Architecture center > Interoperability | https://www.palantir.com/docs/foundry/architecture-center/interoperability/ | 已读 |
| 18 | Architecture center > The Rubix substrate | https://www.palantir.com/docs/foundry/architecture-center/rubix/ | 已读 |
| 19 | Architecture center > AIP architecture overview | https://www.palantir.com/docs/foundry/architecture-center/aip-architecture/ | 已读 |

### 本体主线（34）

| # | 页面 | URL | 状态 |
|---|---|---|---|
| 20 | Ontology building > Why create an Ontology? | https://www.palantir.com/docs/foundry/ontology/why-ontology/ | 已读 |
| 21 | Ontology building > Models in the Ontology | https://www.palantir.com/docs/foundry/ontology/models/ | 已读 |
| 22 | Ontology building > Core concepts | https://www.palantir.com/docs/foundry/ontology/core-concepts/ | 已读 |
| 23 | Ontology building > Ontology-aware applications | https://www.palantir.com/docs/foundry/ontology/applications/ | 已读 |
| 24 | Ontologies > Overview | https://www.palantir.com/docs/foundry/ontologies/ontologies-overview/ | 已读 |
| 25 | Branching the ontology > Overview | https://www.palantir.com/docs/foundry/ontologies/branching-ontology/ | 已读 |
| 26 | Branching the ontology > Review ontology proposals | https://www.palantir.com/docs/foundry/ontologies/review-ontology-proposals/ | 已读 |
| 27 | Object and link types > Types reference | https://www.palantir.com/docs/foundry/object-link-types/type-reference/ | 已读 |
| 28 | Object types > Overview | https://www.palantir.com/docs/foundry/object-link-types/object-types-overview/ | 已读 |
| 29 | Properties > Overview | https://www.palantir.com/docs/foundry/object-link-types/properties-overview/ | 已读 |
| 30 | Properties > Derived properties | https://www.palantir.com/docs/foundry/object-link-types/derived-properties/ | 已读 |
| 31 | Shared properties > Overview | https://www.palantir.com/docs/foundry/object-link-types/shared-property-overview/ | 已读 |
| 32 | Link types > Overview | https://www.palantir.com/docs/foundry/object-link-types/link-types-overview/ | 已读 |
| 33 | Value types > Overview | https://www.palantir.com/docs/foundry/object-link-types/value-types-overview/ | 已读 |
| 34 | Structs > Overview | https://www.palantir.com/docs/foundry/object-link-types/structs-overview/ | 已读 |
| 35 | Interfaces > Overview | https://www.palantir.com/docs/foundry/interfaces/interface-overview/ | 已读 |
| 36 | Action types > Overview | https://www.palantir.com/docs/foundry/action-types/overview/ | 已读 |
| 37 | Action types > Rules | https://www.palantir.com/docs/foundry/action-types/rules/ | 已读 |
| 38 | Action types > Submission criteria | https://www.palantir.com/docs/foundry/action-types/submission-criteria/ | 已读 |
| 39 | Action types > Permissions | https://www.palantir.com/docs/foundry/action-types/permissions/ | 已读 |
| 40 | Side effects > Overview | https://www.palantir.com/docs/foundry/action-types/side-effects-overview/ | 已读 |
| 41 | Function-backed actions > Overview | https://www.palantir.com/docs/foundry/action-types/function-actions-overview/ | 已读 |
| 42 | Functions > Overview | https://www.palantir.com/docs/foundry/functions/overview/ | 已读 |
| 43 | Functions on objects > Overview | https://www.palantir.com/docs/foundry/functions/functions-on-objects/ | 已读 |
| 44 | Function management > Function versioning | https://www.palantir.com/docs/foundry/functions/functions-versioning/ | 已读 |
| 45 | Ontology building > Overview | https://www.palantir.com/docs/foundry/ontology/overview-ontology-scenario/ | 已读 |
| 46 | Overview and getting started > Overview | https://www.palantir.com/docs/foundry/object-backend/overview/ | 已读 |
| 47 | Object permissioning > Overview | https://www.palantir.com/docs/foundry/object-permissioning/overview/ | 已读 |
| 48 | Object permissioning > Ontology permissions | https://www.palantir.com/docs/foundry/object-permissioning/ontology-permissions/ | 已读 |
| 49 | Object permissioning > Object security policies | https://www.palantir.com/docs/foundry/object-permissioning/object-security-policies/ | 已读 |
| 50 | Object edits and materializations > Overview | https://www.palantir.com/docs/foundry/object-edits/overview/ | 已读 |
| 51 | Indexing > Overview | https://www.palantir.com/docs/foundry/object-indexing/overview/ | 已读 |
| 52 | Ontology SDK > Overview | https://www.palantir.com/docs/foundry/ontology-sdk/overview/ | 已读 |
| 53 | Automate > Overview | https://www.palantir.com/docs/foundry/automate/overview/ | 已读 |

### 安全主线（18）

| # | 页面 | URL | 状态 |
|---|---|---|---|
| 54 | Security & governance > Shared security responsibility model | https://www.palantir.com/docs/foundry/security/shared-security-responsibility-model/ | 已读 |
| 55 | Security & governance > Security glossary | https://www.palantir.com/docs/foundry/security/security-glossary/ | 已读 |
| 56 | Concepts > Organizations and spaces | https://www.palantir.com/docs/foundry/security/orgs-and-spaces/ | 已读 |
| 57 | Concepts > Projects and roles | https://www.palantir.com/docs/foundry/security/projects-and-roles/ | 已读 |
| 58 | Concepts > Users and groups | https://www.palantir.com/docs/foundry/security/users-and-groups/ | 已读 |
| 59 | Concepts > Markings | https://www.palantir.com/docs/foundry/security/markings/ | 已读 |
| 60 | Concepts > Classification-based Access Controls | https://www.palantir.com/docs/foundry/security/classification-based-access-controls/ | 已读 |
| 61 | Concepts > Restricted views | https://www.palantir.com/docs/foundry/security/restricted-views/ | 已读 |
| 62 | Concepts > Property security markings | https://www.palantir.com/docs/foundry/security/property-security-markings/ | 已读 |
| 63 | Concepts > Access control propagation | https://www.palantir.com/docs/foundry/security/access-control-propagation/ | 已读 |
| 64 | Concepts > Project constraints | https://www.palantir.com/docs/foundry/security/project-constraints/ | 已读 |
| 65 | Getting started > Checking permissions | https://www.palantir.com/docs/foundry/security/checking-permissions/ | 已读 |
| 66 | Getting started > Requesting justification for sensitive actions | https://www.palantir.com/docs/foundry/security/requesting-justification-for-sensitive-actions/ | 已读 |
| 67 | Security & governance > Data protection and governance | https://www.palantir.com/docs/foundry/security/data-protection-and-governance/ | 已读 |
| 68 | Approvals > Overview | https://www.palantir.com/docs/foundry/approvals/overview/ | 已读 |
| 69 | Checkpoints > Overview | https://www.palantir.com/docs/foundry/checkpoints/overview/ | 已读 |
| 70 | Checkpoints > Core concepts | https://www.palantir.com/docs/foundry/checkpoints/core-concepts/ | 已读 |
| 71 | Security auditing > Audit logs | https://www.palantir.com/docs/foundry/security/audit-logs-overview/ | 已读 |

### Agent 主线（20）

| # | 页面 | URL | 状态 |
|---|---|---|---|
| 72 | AI Platform (AIP) > Overview | https://www.palantir.com/docs/foundry/aip/agent-stack/ | 已读 |
| 73 | AI Platform (AIP) > AIP features | https://www.palantir.com/docs/foundry/aip/aip-features/ | 已读 |
| 74 | AI Platform (AIP) > AIP security and privacy | https://www.palantir.com/docs/foundry/aip/aip-security/ | 已读 |
| 75 | AI Platform (AIP) > AI ethics and governance | https://www.palantir.com/docs/foundry/aip/ethics-governance/ | 已读 |
| 76 | Administration > Control LLM data access with Markings | https://www.palantir.com/docs/foundry/aip/control-llm-data-access-with-markings/ | 已读 |
| 77 | AI Platform (AIP) > Best practices for LLM prompt engineering | https://www.palantir.com/docs/foundry/aip/best-practices-prompt-engineering/ | 已读 |
| 78 | Agent Builder > Overview | https://www.palantir.com/docs/foundry/agent-builder/overview/ | 已读 |
| 79 | Agent Builder > Core concepts | https://www.palantir.com/docs/foundry/agent-builder/core-concepts/ | 已读 |
| 80 | Agent Manager > Overview | https://www.palantir.com/docs/foundry/agent-manager/overview/ | 已读 |
| 81 | Agent SDK > Overview | https://www.palantir.com/docs/foundry/agent-sdk/overview/ | 已读 |
| 82 | AIP Chatbot Studio > Overview | https://www.palantir.com/docs/foundry/chatbot-studio/overview/ | 已读 |
| 83 | AIP Chatbot Studio > Core concepts | https://www.palantir.com/docs/foundry/chatbot-studio/core-concepts/ | 已读 |
| 84 | Tools > Overview | https://www.palantir.com/docs/foundry/chatbot-studio/tools/ | 已读 |
| 85 | Retrieval context > Context types | https://www.palantir.com/docs/foundry/chatbot-studio/retrieval-context/ | 已读 |
| 86 | AIP Logic > Overview | https://www.palantir.com/docs/foundry/logic/overview/ | 已读 |
| 87 | AIP Logic > Core concepts | https://www.palantir.com/docs/foundry/logic/core-concepts/ | 已读 |
| 88 | AIP Logic > Staged writes | https://www.palantir.com/docs/foundry/logic/staged-writes/ | 已读 |
| 89 | AIP Evals > Overview | https://www.palantir.com/docs/foundry/aip-evals/overview/ | 已读 |
| 90 | AIP Evals > Evaluate Ontology edits | https://www.palantir.com/docs/foundry/aip-evals/ontology-edits/ | 已读 |
| 91 | Ontology MCP > MCP tools and agent configuration | https://www.palantir.com/docs/foundry/ontology-mcp/mcp-tools-and-agent-configuration/ | 已读 |

## 一句话结论

Palantir 把本体定义为企业**决策**的模型：数据（名词）+ 逻辑 + 动作（动词）+ 安全，四者合一，人和 AI 智能体共用一套权限和变更流程。TSG PM 的元数据结构（对象、链接、动作 + 提交条件、函数、标记、版本、AI 提案审批）已与其高度同构；差距主要在**标记随派生传播**、**模型数据边界**、**声明式提交条件与失败提示**、**函数级版本检查**、**智能体会话化**和**约束型值类型**。详见 [10-mapping-tsg.md](10-mapping-tsg.md)。
