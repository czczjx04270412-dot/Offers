---
schema_version: 1
created: 2026-11-16T07:13:09Z
mode: compact
storage: project
working_directory: "D:/knownai"
focus: "KNOWVIA AgentLearning 模块接手与后续维护"
branch: "codex/knowvia-modules"
commit: "6b14602eead665ba1c7f35e6884c3b21a65927be"
---

# KNOWVIA AgentLearning 交接文档

更新日期为 2026-11-16，按 Asia/Shanghai 记录。

## Goal

将智图的学习规划工作区和学习助手聊天页接入 KNOWVIA 官网，业务源码统一放在独立目录 `D:/knownai/agent-learning`。本次代码迁移已交付，本文供后续开发者核对现状、定位实现和继续维护。

原始来源为 `respect-778/zhitu`，固定提交为 `261f31dada303c9b0f9734ffc7b00b301fd832b7`，MIT 许可证保存在模块的 `LICENSE`。来源页面及提交可直接核对。[智图源码](https://github.com/respect-778/zhitu/tree/261f31dada303c9b0f9734ffc7b00b301fd832b7)

## Hard Constraints

- 用户确认同时迁移学习规划和学习助手，独立目录使用 `agent-learning`。
- 新页面延续 KNOWVIA 的 Logo、蓝色主题、顶部导航和既有模块入口。
- 官网集成沿用根目录 npm Workspaces、Vite 别名和模块路由组合方式。
- 用户已撤销向其他聊天窗口发送消息的授权，跨会话交接使用本文。
- 环境配置、模型密钥、SQLite、浏览器身份和真实学习内容保存在本地私有位置。测试使用合成记录和模型响应。
- 后续遇到报错时，按项目 AGENTS 的 `aegis:systematic-debugging` 工作流复现、定位、修复和验证。

## Current State

### 功能与实际边界

| 功能 | 当前实现 |
| --- | --- |
| 学习规划 | 文件与文件夹管理、文档标签、Markdown 编辑与阅读、导入、搜索、Wiki 双链和知识图谱 |
| 工作区保存 | 浏览器草稿、1.5 秒延迟保存队列、SQLite 持久化、版本号校验、冲突恢复入口 |
| 学习助手 | 新建、重命名、删除会话，历史消息、多轮流式回复、暂停、重试和引用到笔记 |
| 模型配置 | 提供商选择、密钥校验与服务端加密保存，普通及深度思考模式 |
| 聊天 Agent | 原 LangChain 工具调用流程，工具集合为 `web_search` 和 `read_url` |
| Agent 权限 | 文件和目录权限 UI、继承关系与工作区持久化已迁入，Wiki 读写工具和相应的服务端权限执行尚未接入 |
| 导师 | 展示原导师信息，提供“去对话”跳转，“更换导师”按钮尚无处理函数 |
| 会话分享 | 原入口显示“功能还在开发中”，分享服务尚未实现 |
| 原项目数据 | 原 MySQL 用户、聊天和工作区历史尚未导入 |
| 真实服务验证 | 迁移验收使用合成模型响应，真实模型请求、各提供商密钥有效性和博查检索结果尚待账号验证 |

`activePlan`、计划和周目标类型等结构继续保留，自动生成并执行学习计划的业务尚未接通。接手时以实际页面事件、工具注册表和服务端路由核对功能。

### 页面和运行入口

| 项目 | 地址或命令 |
| --- | --- |
| 学习规划 | `http://127.0.0.1:5186/agent-learning` |
| 学习助手 | `http://127.0.0.1:5186/agent-learning/chat` |
| 单个会话 | `/agent-learning/chat/:id`，`id` 使用会话 UUID |
| 官网同源健康接口 | `http://127.0.0.1:5186/api/agent/health` |
| 独立 API | `http://127.0.0.1:5191/api/agent/health` |
| 完整本地启动 | `D:/knownai/website/启动本地官网.cmd` |
| 前端开发 | 在 `D:/knownai` 执行 `npm run dev` |
| 检查并启动学习服务 | 在根目录执行 `npm run agent:ensure` |
| 单独前台运行 API | 在根目录执行 `npm run agent:build` 后执行 `npm run agent:api` |

首次准备完整官网依赖可执行 `npm run setup`，会安装根 Workspaces 和独立简历服务依赖。根目录声明 Node >= 24、npm >= 11.18.0，依赖锁为 `D:/knownai/package-lock.json`。交接核对时本机实际版本为 Node 24.12.0、npm 11.6.2，安装时出现过 npm engine 提示，迁移构建及测试已通过。

`npm run dev` 的 `predev` 同时检查简历和学习服务。完整启动脚本另外检查邮箱、岗位库、模拟面试等既有服务。

`start-local.cjs` 会复用健康的现有学习进程。修改服务源码或环境文件后，需要重建并重启对应学习进程才能加载新代码。定位进程时核对命令行中的 `agent-learning/server/dist/server.js`。

### 源码导航

| 文件 | 接手用途 |
| --- | --- |
| [src/routes.tsx](D:/knownai/agent-learning/src/routes.tsx) | 两块页面的路由、模块布局、独立 Redux Provider |
| [src/layout.module.less](D:/knownai/agent-learning/src/layout.module.less) | KNOWVIA 页头、学习导航和页面高度 |
| [src/pages/Path/index.tsx](D:/knownai/agent-learning/src/pages/Path/index.tsx) | 工作区页面事件及组件组合 |
| [src/pages/Path/components/EditorArea/index.tsx](D:/knownai/agent-learning/src/pages/Path/components/EditorArea/index.tsx) | Vditor 编辑、阅读、Wiki 链接及图谱切换 |
| [src/pages/Path/components/KnowledgeGraph/model.ts](D:/knownai/agent-learning/src/pages/Path/components/KnowledgeGraph/model.ts) | 图谱拓扑和视觉计算 |
| [src/pages/Path/utils/wikiPermissions.ts](D:/knownai/agent-learning/src/pages/Path/utils/wikiPermissions.ts) | 文件及祖先目录的有效权限计算 |
| [src/store/modules/pathStore.ts](D:/knownai/agent-learning/src/store/modules/pathStore.ts) | 默认 Wiki、文件操作、草稿、工作区加载和冲突恢复 |
| [src/utils/workspaceSaveQueue.ts](D:/knownai/agent-learning/src/utils/workspaceSaveQueue.ts) | 保存串行化、延迟、重试及冲突状态 |
| [src/pages/Chat/index.tsx](D:/knownai/agent-learning/src/pages/Chat/index.tsx) | 会话侧栏、新会话和模型配置 |
| [src/pages/Chat/components/ChatId/index.tsx](D:/knownai/agent-learning/src/pages/Chat/components/ChatId/index.tsx) | 消息、流式状态、取消、重试及引用 |
| [src/utils/http.ts](D:/knownai/agent-learning/src/utils/http.ts) | 浏览器身份初始化和普通 API 请求 |
| [src/api/chat.ts](D:/knownai/agent-learning/src/api/chat.ts) | 聊天 API 与 SSE 客户端解析 |
| [server/app.ts](D:/knownai/agent-learning/server/app.ts) | 当前实际开放的 HTTP 路由、浏览器身份、会话所有权与流式互斥 |
| [server/storage.ts](D:/knownai/agent-learning/server/storage.ts) | SQLite 表、工作区事务、消息和模型配置存储 |
| [server/growthWorkspace.ts](D:/knownai/agent-learning/server/growthWorkspace.ts) | 工作区校验、引用来源保护和引用去重 |
| [server/server.ts](D:/knownai/agent-learning/server/server.ts) | 服务配置、密钥文件、数据库和 loopback 监听 |
| [server/langchain/agents/chatSearchAgent.ts](D:/knownai/agent-learning/server/langchain/agents/chatSearchAgent.ts) | 原聊天 Agent 编排与工具预算 |
| [server/langchain/utils/streamAdapter.ts](D:/knownai/agent-learning/server/langchain/utils/streamAdapter.ts) | token、搜索状态、来源和断连处理 |
| [server/langchain/tools/publicPage.ts](D:/knownai/agent-learning/server/langchain/tools/publicPage.ts) | 公共网页地址校验、DNS 固定、重定向和体积限制 |
| [server/utils/aiProvider.ts](D:/knownai/agent-learning/server/utils/aiProvider.ts) | 提供商地址、默认模型及模型选择 |
| [vditor-assets.ts](D:/knownai/agent-learning/vditor-assets.ts) | 模块图片、编辑器运行资源的开发服务与构建输出 |

### 官网组合点

- 路由在 [website/frontend/src/app/routes.tsx](D:/knownai/website/frontend/src/app/routes.tsx) 注册 `agentLearningRoutes`。
- `@learning`、`/api/agent/*` 代理、服务端目录下载保护和编辑器资源插件在 [vite.config.ts](D:/knownai/website/frontend/vite.config.ts) 组合，类型别名同时写入 [tsconfig.app.json](D:/knownai/website/frontend/tsconfig.app.json)。
- 顶部“Agent学习”入口已接入首页、简历布局、网申页头、模拟面试入口、工作台和辅助面试占位页。
- 模块采用独立 store，根简历 store 和工作台业务继续由各自模块持有。
- 官网公共配色来自 [theme.less](D:/knownai/website/frontend/src/shared/styles/theme.less)。原文中的 `[[Wiki 链接]]`、编辑器工具和图谱交互由学习模块管理。

### API 契约

以下路径统一加前缀 `/api/agent`。实际路由以 `server/app.ts` 为准。

| 方法 | 路径 | 请求和响应要点 |
| --- | --- | --- |
| GET | `/health` | 返回服务标识 `knowvia-agent-learning` 和版本号 `1` |
| GET | `/session` | 初始化 HttpOnly 浏览器会话，返回 `{ready:true}` |
| GET | `/growth/workspace` | 返回 `{data,revision}`，新工作区为 `{data:null,revision:0}` |
| PUT | `/growth/workspace` | 请求 `{data,revision}`，保存后返回新快照，旧版本返回 409 与 `current` |
| POST | `/growth/cite` | `sourceType` 为 `chat`，校验消息来源与正文一致性，返回引用文件编号及 `duplicate` |
| GET | `/chat/history` | 返回当前浏览器身份的会话列表，按更新时间降序 |
| POST | `/chat/addSession` | 接收 `session_title`，返回 `data.session_uuid` |
| GET | `/chat/getMessage` | 使用查询参数 `session_uuid`，返回消息数组 |
| POST | `/chat/addMessage` | 接收 `session_uuid`、`role`、`content`，返回消息编号 |
| POST | `/chat/renameTitle` | 接收 `session_uuid`、`title` |
| DELETE | `/chat/delSession/:uuid` | 删除所属会话及其消息 |
| DELETE | `/chat/message/:id` | 删除当前身份所属的指定消息 |
| GET | `/chat/getAiModel` | 返回提供商与模型展示名 |
| POST | `/chat/uploadAiModel` | 接收 `name`、`apikey`，校验通过后加密保存 |
| POST | `/chat/call` | 接收 `session_uuid`、`userMessage`、`mode`，响应 SSE |

请求使用 JSON。409 可能表示工作区版本冲突、当前会话正在生成或模型尚未配置，需要结合响应的 `message` 和 `current` 处理。

`src/api/chat.ts` 沿用了原文件中的 `getSummaryMessageAPI` 和 `polishContentAPI` 导出，当前学习服务尚无对应路由，现有学习页面没有调用这两个入口。

### 保存、身份与聊天链路

1. 前端先通过 `ensureLearningSession()` 完成浏览器身份初始化，再并行加载记录和模型配置。
2. Cookie 名称为 `knowvia_learning`，使用 HttpOnly、SameSite=Strict 和 `/api/agent` 路径。数据库中的 `owner` 由服务端随机生成。
3. `LEARNING_USER_ID` 固定为 `knowvia-local-learning`，供前端 store 和草稿键使用。服务端记录归属取自 Cookie 对应的 `owner`。
4. 工作区使用平铺 `files`、`openTabs`、`activeTabId`、展开目录、`linkBindings` 等数据，保存携带 `revision`。SQLite 在事务中校验版本再更新。
5. 原保存键继续保留 `zhitu_path_knowvia-local-learning`、`zhitu_path_draft_<userId>_<clientId>`、`zhitu_path_recovery_<userId>_<时间>`，标签页 `clientId` 使用 sessionStorage 的 `zhitu_path_client`。模型展示名使用 `knowvia-agent-learning:` 前缀。
6. 聊天先保存用户消息，再调用 SSE，服务端在组织历史时去掉本轮重复输入，最多带入最近 40 条消息。
7. 服务端按会话锁定生成过程，断连时保留已生成的 AI 内容。引用按钮在消息取得服务端正数编号后启用。
8. 引用接口回查保存的 AI 原文，记录来源路径并去重，随后触发 `zhitu-workspace-updated` 事件供工作区重新同步。

### 本地数据和模型配置

| 位置 | 用途 |
| --- | --- |
| `D:/knownai/agent-learning/server/.local/learning.sqlite` | `clients`、`workspaces`、`sessions`、`messages`、`model_configs` 表 |
| `D:/knownai/agent-learning/server/.local/model-secret` | 本地生成的模型配置加密密钥 |
| `D:/knownai/agent-learning/server/.env.agent-local` | 可选独立配置，按同目录示例创建 |
| `D:/knownai/.local-preview/agent-learning/service.log` | 服务标准输出 |
| `D:/knownai/.local-preview/agent-learning/service.stderr.log` | 服务错误日志 |

数据库启用 WAL。备份时先正常停止对应服务，或使用 SQLite 一致性备份方式，同时保留加密密钥和所用浏览器身份。清除 Cookie 或更换域名、浏览器配置后，会重新分配身份，原记录需要身份恢复或数据导入流程才能重新访问。

模型配置按当前浏览器已保存的提供商配置优先。缺少该配置时使用服务默认配置，默认提供商为 `Deepseek`，默认密钥可复用本地简历服务配置文件中的 `DEEPSEEK_API_KEY`。服务器启动时读入配置，前端仅获取模型展示信息。

独立配置示例见 [server/.env.agent-local.example](D:/knownai/agent-learning/server/.env.agent-local.example)。`AGENT_AI_MODEL` 控制默认配置的普通模式模型，深度思考模式继续使用提供商的 reasoning 映射。映射中的环境变量在模块加载时读取，后续调整配置加载顺序时需要覆盖这一时机。

联网搜索使用 `BOCHA_API_KEY`，网页读取限制为公共 HTTP/HTTPS 地址。模型适配保留 Anthropic、OpenAI、Google、Moonshot、Deepseek、Qwen 和 GLM。

当前端口协同使用 5191。`AGENT_PORT`、`start-local.cjs` 的健康检查地址及 Vite 的代理目标需要保持一致。

### 验证证据

迁移验收于 2026-11-16 完成。以下结果来自保存的执行日志，本次交接文档任务核对了源码及日志。

| 验证 | 已有结果 | 证据 |
| --- | --- | --- |
| 学习服务测试 | 17 项通过，涵盖版本冲突、隔离、消息生命周期、引用、持久化、SSE、暂停和并发锁 | `D:/knownai/.local-preview/agent-migration-20261116/service-test.log` |
| 官网构建 | 通过，存在大体积分包提示 | 同目录 `frontend-build.log` |
| 首组页面回归 | 42 项通过，含简历、模拟面试、工作台及初版学习页面 | 同目录 `browser-regression.log` |
| 最终串行页面回归 | 52 项通过，含最终 7 项学习测试与 45 项岗位检索回归 | 同目录 `serial-final-browser.log` |
| 去重后的页面用例 | 共 88 项 | 结合以上两组测试清单核对 |
| 源码和构建产物扫描 | 当时扫描无密钥发现，核对 99 个模块文件及 14 个既有组合文件 | 同目录 `review.json` |
| 实际本地页面 | 两块页面及同源 API 已打开核对，学习后端源码下载返回 403 | 迁移阶段浏览器与 HTTP 检查 |

重跑命令在 `D:/knownai` 执行。

```powershell
npm run agent:test
npm run build
npm run test:e2e -- agent-learning.spec.ts
```

浏览器测试位于 [agent-learning.spec.ts](D:/knownai/website/frontend/tests/agent-learning.spec.ts)，使用隔离的内存数据库、合成模型输出及实际 API 实现。测试端口为 5197，输出目录为 `D:/knownai/website/.local-preview/e2e-results`，多组页面回归按串行方式执行。

### Git 与源码恢复

迁移前基线分支为 `codex/backup-before-agent-migration-20261116`，提交为 `c46c335e174777893e66f3288d218f80667910e9`，保存当时 1,105 个源码及配置示例文件。

交接核对时工作分支仍为 `codex/knowvia-modules`，HEAD 为 `6b14602eead665ba1c7f35e6884c3b21a65927be`。迁移成果在当前磁盘源码中，基线通过独立索引写入 Git 对象和备份分支。

当前主仓库 `.git/index` 缺失，`git status` 显示迁移前已存在的 521 个暂存删除。后续提交或上传需要先逐文件核对实际源码和暂存区，本文的 HEAD 字段用于定位仓库状态。源码恢复时从备份分支提取到独立目录后对照核验，用户记录和模型配置使用上述本地数据备份恢复。

## References

- [模块 README](D:/knownai/agent-learning/README.md) 提供日常入口与命令。
- [迁移计划](D:/knownai/agent-learning/tasks/plan.md) 记录迁移范围、回滚基线和验收结果。
- [根目录 AGENTS](D:/knownai/AGENTS.md) 记录现有模块和本地启动约定。
- `D:/knownai/.local-preview/agent-migration-20261116/baseline.json` 记录快照的提交、文件数和索引状态。
- `D:/knownai/.local-preview/agent-migration-20261116/source-map.json` 记录原始来源和迁入文件清单。
- `D:/knownai/.local-preview/agent-migration-20261116/review.json` 记录迁移审查结果，文件数以该次审查时点为准。

## Failed Approaches

- 聊天配置和历史在首次打开时并行建立身份，曾产生两个 owner，现由单次 `/session` 初始化解决。
- AI 内容刚显示时曾允许点击引用，临时消息编号尚未持久化，现由正数消息编号和生成状态共同控制按钮。
- 被拒绝的重复聊天请求曾可能释放另一请求的生成锁，现通过当前请求的 `acquired` 状态限制释放。
- 两组 Playwright 共用 5197 及输出目录时出现过端口占用和 trace 文件冲突，最终采用串行重跑并通过。

## Settled Decisions

- 两块业务集中放在独立 `agent-learning`，官网负责公共集成。
- 本地持久化采用 SQLite，浏览器保留草稿和冲突恢复逻辑。
- 模块拥有独立 Redux Provider，沿用原文件和 Wiki 数据结构。
- 编辑器运行资源与模块图片同源提供，构建时生成对应静态文件。
- Git 回滚基线保存迁移前源码，用户数据按本地数据库及密钥的实际存储位置恢复。

## Explicit Next Step

本次迁移和交接文档任务已完成。用户尚未指定后续新增功能，接手者先阅读本文及模块 README，再根据用户的新需求开展优化。涉及真实模型或联网能力时，结合对应账号补充端到端验证。

## Suggested Skills

- `aegis:systematic-debugging` 适用于当前项目后续报错的复现、根因定位和验证。
- `api-and-interface-design` 适用于后续真正接入 Wiki 工具或调整模块接口时的契约设计。

## Resume Prompt

请先阅读 `D:/knownai/agent-learning/README.md` 和本交接文档，核对当前源码、Git 状态及用户最新需求。AgentLearning 已接入学习规划与学习助手，核心代码、服务和资源集中在独立模块。沿用 KNOWVIA 风格及既有模块接口，结合已记录的预留功能和真实账号验证边界推进用户指定的下一项工作。
