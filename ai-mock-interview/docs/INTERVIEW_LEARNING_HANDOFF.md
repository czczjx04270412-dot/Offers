# 模拟面试复盘与 Agent 学习交接

模拟面试复盘可以将整场报告交接给 Agent 学习。下方 Git 回滚基线和 2026-11-17 验证记录对应首次交接准备工作。

## Git 回滚基线

| 项目 | 已保存值 |
| --- | --- |
| 仓库 | `D:/knownai/ai-mock-interview`，独立 Git 仓库 |
| 回滚分支 | `codex/backup-before-interview-review-learning-20261117` |
| 基线提交 | `2d40468bb63617e3d7da96b3e0e8e31e1e0db2cc` |
| 基线源码文件数 | 412 |
| 原工作分支 | `main` |
| 本次实现快照分支 | `codex/interview-review-learning-20261117` |

基线通过独立临时 Git 索引保存任务开始时的全部可跟踪源码，包括原有未提交修改和未跟踪源码。原暂存区及工作分支已核对。密钥、会话数据库和 `.deepinterview/` 本地资料由忽略规则管理。源码基线的恢复范围是本独立仓库。

可先在本仓库执行 `git show --stat codex/backup-before-interview-review-learning-20261117` 检查基线，再按下方变更文件清单对照恢复。恢复前另存恢复时产生的新修改。已存在文件可通过 `git restore --source=2d40468bb63617e3d7da96b3e0e8e31e1e0db2cc -- <文件路径>` 单独恢复。新增文件按清单核对后移除。数据库由本地 SQLite 持续保存，源码回滚不涉及数据迁移。

## 当前实现

- 新生成的报告包含逐题评价要点、已体现的能力、带原回答引用的改进项、原因、具体做法、回答结构、参考回答、练习和完成标准。
- 参考回答和逐题诊断在同一次每题模型请求中生成。模型输出中的引用必须能在该题实际回答中找到，无法验证的改进项会被过滤。
- 每批逐题结果额外进行一次独立核对，按原回答过滤评价、优点和参考表达。`QuestionReview.audit_version=1` 标记已完成核对，旧记录默认 0，可通过页面补充。学习任务采用完成核对的逐题结论；核对失败保留原报告并支持重试。
- 参考回答中的百分比、倍数和性能数值会与原回答核对。缺少对应原文依据时提供带真实信息占位的表达框架。教学建议要求用户补充真实事实。
- 旧报告通过“生成详细复盘”补充缺失题目的诊断，已有评分保持其原值。重复请求复用已保存的逐题结果。单题生成失败时保留其余结果，并可重试剩余题目。
- 复盘页可查看学习任务、查看相关原问答并下载 JSON。在 KNOWVIA 官网模式下，页尾的“前往学习”将整场复盘导入学习会话。Agent 教练从用户想练的问题或有依据的优先项开始。
- 学习任务通过持久化面试记录确定性生成。同一份报告产生相同编号。报告或原始问答发生变化时产生新的 `report_revision`。

## 文件导航

| 位置 | 职责 |
| --- | --- |
| `packages/shared/src/score.ts` | `QuestionReview`、`ReviewFinding` 及兼容旧记录的评分契约 |
| `packages/shared/src/registry.ts`、`packages/shared/schema/` | 共享 JSON Schema 注册与生成结果 |
| `apps/agent/src/deepinterview_agent/shared_models.py` | Python 对应模型 |
| `apps/agent/src/deepinterview_agent/post/prompts.py` | 复盘提示与事实约束 |
| `apps/agent/src/deepinterview_agent/post/report.py` | 逐题生成、引用校验及报告组装 |
| `apps/agent/src/deepinterview_agent/api/score.py` | 旧报告补充入口 `/api/review` |
| `apps/web/lib/learning-handoff-schema.ts` | 学习交接契约的 Zod 源定义 |
| `apps/web/lib/learning-handoff.ts` | 来源版本、完整证据和学习任务生成 |
| `apps/web/app/api/session/[id]/learning/route.ts` | 对外导出交接任务 |
| `apps/web/app/api/session/[id]/review/route.ts` | 复盘补充同源代理 |
| `apps/web/components/report/detailed-review.tsx` 及同名 CSS | 逐题复盘、任务预览和导出 |
| `apps/web/app/report/[id]/page.tsx` | 报告组合、显示翻译与任务入口 |
| `apps/web/lib/localize-content.ts`、`apps/web/lib/i18n/messages/` | 显示翻译、稳定标识及原文引用保护、三种语言文案 |

新增的导出接口、补充复盘代理、详细复盘组件、学习契约、任务组装器、导出脚本及本文在基线中不存在。其余列出的源码可与基线对照。实现快照以回滚基线为父提交，查看两分支之间的差异可得到本次任务的变更清单。原工作分支和暂存区继续保留原有状态。

## 交接接口

官网同源入口为 `GET /mock-interview/api/session/{session_id}/learning`。独立 Next 模式使用 `/api/session/{session_id}/learning`。

可选查询参数如下。

| 参数 | 行为 |
| --- | --- |
| `revision` | 检查来源版本。与当前报告不符返回 409，提示刷新后重新准备 |
| `task` | 设置 `selected_task_id`。响应同时保留完整任务与原问答，接收方以选中任务开始学习 |
| `verified=1` | Agent 学习服务使用的校验模式，必须提供 `revision`，由面试服务验证会话归属。整场导入省略 `task` |

成功响应为 UTF-8 JSON，携带 `Cache-Control: private, no-store`。下载模式继续返回附件。校验模式下，401 表示需要登录，403 表示当前环境未开放接入。404 表示源记录或任务不可访问，409 表示报告尚未完成或版本已变化，502 表示源契约异常，503 表示暂时无法读取来源。

JSON Schema 位于 [contracts/interview-learning-v1.schema.json](contracts/interview-learning-v1.schema.json)，由 Zod 源定义生成。接收方按 `schema_version` 校验输入。

合成数据示例位于 [contracts/interview-learning-v1.example.json](contracts/interview-learning-v1.example.json)。在 `apps/web/` 执行 `npm run export:learning-contract` 可重新生成契约与示例。示例来源为 `apps/web/test/fixtures/interview-review.json`，字段同步由前端测试检查。示例回看地址会随 `NEXT_PUBLIC_INTERVIEW_BASE_PATH` 配置生成。

| 字段 | 接收含义 |
| --- | --- |
| `schema_version` | 当前值 `1.0` |
| `integration_status` | 当前值 `prepared`，表示面试侧已准备好任务 |
| `id` | 该报告交接包的稳定编号 |
| `selected_task_id` | 用户选中的学习任务，可为 null |
| `source` | 来源模块、面试编号、报告版本、面试创建时间和报告回看地址 |
| `context` | 岗位、公司、职责、原 JD、必须条件及与教学相关的候选人背景 |
| `coverage` | 计划题目数、获得回答的题目数、未获得有效回答的题目编号及原始对话可用性 |
| `transcript` | 已提交的完整对话，包含追问和未归因到计划题目的对话 |
| `evidence` | 有回答的计划题目及关联原问答、评价要点、完整回答和原对话位置 |
| `tasks` | 按能力主题与问题类型聚合的学习任务 |
| `report` | 保存的评分报告、逐题诊断、参考回答和计划题目 |

每项任务具有 `topic`、`category`、`priority`、`confidence`、`basis`、`evidence_ids`、`observations`、`learning_goals`、`prerequisites`、`diagnostic_questions`、`exercises` 和 `success_criteria`。来源中的 `skill_id` 为 null，由接收端按任务类别绑定教学 Skill。

`category` 支持 `knowledge`、`application`、`expression`、`needs_diagnosis`。`basis=legacy_score` 和低置信度表示先确认学习起点。引用真实回答只能证明该表述出现过，知识缺口与原因仍应由诊断练习确认。

`context.assessment_limits` 传递评估条件。语音转写可能产生术语误识别，接收方应先确认含混表述。新复盘提示明确限制依据文字错字判断知识错误、发音、口音或职业可信度，并将回答遗漏与实际能力区分处理。

独立核对会增加一次模型调用。报告摘要与逐题生成并行执行，逐题生成继续沿用最多 4 个并发请求。核对后的新反馈以 medium 或 low 表示待确认程度。无法核对的参考表达使用原回答与评价要点组成带真实信息占位的框架。

`recorded_question` 是实际记录到的提问。缺少原始提问时该字段为 null，`planned_question` 仅提供旧题目关联。`answer_source=saved_answer` 表示回答来自保存记录。`turn_indices` 及 `transcript[].source_index` 均指向原始对话数组的位置。原始问答与引用不经过显示翻译；报告页的显示翻译与导出接口分开处理。

未获得有效回答的计划题目进入 `coverage.unassessed_question_ids`。这些题目不会产生能力不足结论。未归因的原对话保存在 `transcript`，接收方可在诊断时回查。

## Agent 学习接入

“前往学习”向同源 `POST /api/agent/interview/import` 发送 `{ sessionId, revision }`。接收端经固定的面试服务入口校验来源，保存完整快照，并返回 `/agent-learning/chat/{sessionUuid}`。重复导入同一场面试时复用会话，复盘更新后可重新导入更新资料。学习端优先复用已有的模拟面试项目，首次导入时按需创建“模拟面试”。会话标题使用岗位、公司和记录中的面试创建时间（北京时间）。官网嵌入模式下会话在顶层页面打开。

接口仍接受 `taskId` 供旧版发起单任务导入。已建立的单任务学习会话可继续使用。整场资料保存在会话中，模型每轮使用有大小限制的摘要和证据。

面试前端通过 `X-History-Secret` 访问后端内部的 `GET /api/session/{session_id}/learning-source`。两端共用已有的 `INTERVIEW_HISTORY_SECRET`。配置 Supabase 时，只接受 `getUser()` 确认的账号，并以该账号读取其面试记录。未配置 Supabase 时，需显式设置 `LOCAL_INTERVIEW_HISTORY=true`，仅允许回环地址请求访问没有账号归属的本地记录。独立面试模式提供 JSON 下载，下载沿用报告的会话编号读取方式。

本地 API 缺少专用来源路由时，先通过已受保护的本地面试历史查找此记录，再读取整场复盘。这个兼容路径也沿用历史中的面试创建时间。

报告版本根据保存的上下文、问答和评分计算。校验请求携带旧版本时返回 409。学习会话保存导入时的快照，供后续回看。

## 验证与当前状态

验证日期为 2026-11-17。后端全量 `python -m pytest -q` 通过 279 项、跳过 3 项，现有 Starlette/httpx 组合产生一条弃用提示。前端 `npm run test` 通过 45 项，共享契约 `npm run test` 通过 6 项，前端 `npm run build -- --webpack` 完成编译、TypeScript 检查和生产构建。修改涉及的 Python 文件通过 Ruff 检查。

自动测试覆盖旧报告兼容、原评分保留、未核对记录升级、追问合并、未答题排除、引用校验、独立核对失败、虚构数值处理、稳定任务编号、来源版本变化、单题失败重试、同源代理和契约示例同步。

官网浏览器验证使用独立无头 Edge 会话，通过现有官网端口访问报告页面，完成逐题展开、任务弹窗、JSON 下载、刷新后编号核对及 390×844 手机宽度检查。浏览器脚本同时检查页面异常与控制台错误，记录零错误、零学习模块 API 调用和零移动端横向溢出。导出文件通过当前 Zod 契约校验。另一次旧报告页面验证通过真实补充复盘请求触发生成，数值评分保留原值。

快速展开服务端渲染的原生折叠标签曾触发 `open` 属性的 hydration 提示。逐题和关联证据的展开交互已改为由 React 管理的按钮与 `aria-expanded`，按钮在客户端就绪后启用，并通过相同快速点击场景重新检查。

本地新增一条明确标注的合成测试面试，编号 `sess_d7a9c70762b147a2a4080a96a9306ad2`，公司名为“合成测试公司”，候选人为“合成测试候选人”。该记录包含 7 段原对话、2 道已回答题目和 1 道未提问计划题，生成 2 份逐题复盘及 3 项学习任务，原总分保持 2.5。可以从官网路径 `/mock-interview/report/sess_d7a9c70762b147a2a4080a96a9306ad2` 查看。另一个原有语音联调合成记录仅更新了复盘字段，原分数保留。用户的历史面试未用于这些写入验证。

已使用本地配置模型验证逐题输出与独立核对。包含转写误识别的测试回答曾被草稿直接定性为能力问题，现有事实边界提示与独立核对流程会剔除此类反馈。核对后的建议仍应由学习模块通过诊断练习确认，模型判断需要结合用户后续回答调整。

实施前对 `D:/knownai/agent-learning/` 的 122 个文件建立只读哈希清单。最终核对时发现该目录另有并行修改，14 个既有文件的内容变化，另有 6 个新文件，涉及职业教练、话题进度和测试。本任务的写入范围始终为 `ai-mock-interview/`。并行差异的路径与哈希保存在本地验证记录，后续接入应重新读取学习模块当时的接口。

本地验证资料位于忽略目录 `.deepinterview/review-learning-20261117/`，包含基线信息、源码差异、测试日志、浏览器结果、桌面与手机截图、下载样本及学习目录哈希差异。对外提供的契约示例使用合成数据。
