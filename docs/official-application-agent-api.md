# 官网投递 Agent 接入

## 开发步骤和分工

### 已有基础

官网列表已通过草稿进入 Agent 任务页。现有客户端支持开始、读进度、回复岗位卡片、聚焦官网及停止。插件支持 10 个执行名额、逐岗待办和官网回执。当前持久化进度及 `overview` 监督请求的字段见下方「HTTP 与模型接口」。以下开发项描述下一阶段，现行接口继续按下文调用。

### 模型配置与执行分工

| 工作台配置 | 使用方与行为 |
| --- | --- |
| 主模型（必选） | Anthropic、OpenAI、Google、Moonshot、DeepSeek、千问（Qwen）、GLM，共七个供应商入口。简历优化、Agent 学习、网申、模拟面试的文本任务默认共用用户选定的主模型。 |
| 辅助模型（可选） | 用户选择具备所需能力的模型或留空。主模型完成常规任务时调用次数为零。仅在缺少所需能力或执行后官网仍报告技术错误时，针对同一岗位的同一个技术卡点最多调用一次。 |
| 语音识别（独立） | 第一版仅提供千问语音识别。模拟面试语音由千问转写，再交主模型处理文本。选择 OpenAI 或 DeepSeek 为主模型、辅助模型留空时，语音识别仍可单独配置。 |

主模型依据所选简历理解题目、匹配事实或起草答案，也可读取岗位记录解释整批进度。LangGraph 保存每个岗位的步骤、停因与恢复位置。浏览器插件执行实际操作并回读官网。遇到验证码、缺失的个人事实或最终提交，任务页在聊天输入区上方显示对应岗位的卡片，其他岗位继续执行。

### 待接入的数据与权限边界

- **工作台与各业务服务**共用账号下的模型选择及能力描述。页面读取供应商、模型和配置状态。模型凭据由受控服务使用。面试转写读取独立配置。
- **网申后端与 Agent 页**沿用会话、批次、岗位和当前卡片标识。在现有进度协议上设计单岗步骤、停因、已尝试操作、用户下一步及回执状态。先扩展并验证服务端白名单，再交付对应类型和样例。只允许当前所有者读取或响应，写入沿用现有身份与来源校验。
- **网申后端与辅助模型**使用稳定的单岗卡点标识。依据表单步骤、具体控件或操作及技术问题归并重复观察，刷新次数、事件版本或报错文案的轻微变化不另算卡点。调用前原子记录已占用的一次机会，随岗位检查点持久化；调用超时也占用本次机会。只传当前目标、必要的脱敏页面信息、已尝试动作和官网错误，验证码值仅经专用卡片传本机插件。
- **插件与任务页**按同一岗位和卡片响应。插件执行辅助建议后回读官网。若已解决则继续，辅助模型缺失、不具备能力、调用失败或仍有报错时，任务页显示卡在哪里、试过什么、需要用户做什么。等待用户的岗位释放执行名额。提交仍需要用户针对该岗位明确确认。

### 工作台模型设置接口

入口为 `/workspace/models`。Agent 服务用已经建立的 `knowvia_learning` HttpOnly Cookie 确定本地预览归属，写入还需要合法 Origin。后续接入正式账号后，由服务端登录身份确认归属。

| 接口 | 请求与响应 |
| --- | --- |
| `GET /api/agent/model-settings` | 返回七家官方供应商、自定义中转、固定的千问语音模型和 `settings.{main,auxiliary,speech}`。每项包含 `{provider, model, source}` 或为 `null`。中转另含 `baseUrl`，新配置含 `relayFamily`。 |
| `PUT /api/agent/model-settings/main` 或 `/auxiliary` | 官方配置传 `{provider, apiKey}`。中转传 `{provider:'Relay', baseUrl, apiKey, relayFamily}`。保存时服务端读取目录，按厂商筛选对话模型并选一个供未指定模型的调用使用。 |
| `GET /api/agent/model-settings/chat-models` | 返回主模型的 `{provider, model, models, revision}`。传 `refresh=1` 可重读官方或中转目录。旧手填中转沿用已保存的 ID，直到重新保存。 |
| `PUT /api/agent/model-settings/speech` | 传 `{apiKey}`。服务端独立加密存储千问 `paraformer-realtime-v2` 的配置，语音调用接入时核验转写。 |
| `DELETE /api/agent/model-settings/auxiliary` 或 `/speech` | 移除当前归属的对应配置，返回最新设置。 |

主模型沿用学习助手已有记录和服务默认配置。辅助模型和语音识别分别保存密钥。浏览器只接收元数据。同一归属的同一配置正在保存时，新的保存或移除请求返回 409，其他配置仍可独立操作。服务端供现有 Agent 文本任务读取主模型，四个模块的完整接入按第 3 步推进。

Agent 对话可在 `/api/agent/chat/call` 传 `modelSelection: {provider, model, revision}`。服务端核对归属、连接版本和模型 ID，再用该 ID 发起请求。更换连接后，旧页面的选择返回 409。GPT 目录从第 6 代起筛选，官方 OpenAI 直连使用 Responses API。中转使用公网 HTTPS 的 OpenAI 兼容 `GET /models` 和 `POST /chat/completions`，语音识别仍使用独立的千问配置。

### 实施顺序与验收

| 顺序 | 负责方与交付 | 验收 |
| --- | --- | --- |
| 1 | 工作台与各模块对齐三项配置及权限，复用 Agent 现有供应商定义。 | 七家各一个入口，只配主模型即可处理文本。其他账号无权读取或更改当前配置。 |
| 2 | 网申后端定义步骤、停因、待办和回执事件，为每个岗位接入 LangGraph 检查点和现有插件调度。 | 选 12 岗且明确开始后，最多 10 岗执行。一个等待验证时后续岗位可开始，刷新和重复事件恢复原步骤。 |
| 3 | 四个业务模块接入工作台主模型，面试对接独立的千问转写配置。可与第 2 步并行。 | 更换主模型后四类文本任务使用新选择，辅助模型调用为零。面试使用同一段测试音频转写，再由当前主模型处理文本。 |
| 4 | 网申侧接入主模型匹配以及按岗、按卡点限次的辅助调用，插件回读。 | 同岗同卡点即使刷新或并发重试也至多一次。不同岗位或同岗两个不同卡点分别计数。无辅助、调用超时、回读仍报错均能转人工；缺少个人事实时直接询问用户。 |
| 5 | Agent 页面窗口拿到本页的岗位契约与样例后，即可并行接入进度摘要和卡片。聊天追问随监督接口联调。 | 「哪些岗位需要我？」指向正确公司、岗位和待办。处理一张卡只恢复对应岗位，验证码值仅送本机插件。 |
| 6 | 联调真实的客户端与插件，在 Moka、飞书招聘、北森合成页面验证，随后选一个真实岗位核对至提交前。 | 明确确认后只提交一次。官网成功回执才让岗位变为灰绿色「已投递」并移到列表末尾。提交后断线或结果不明确时显示「待核对」，恢复时先查回执。 |

## 页面调用

从 `@jobs/officialApplicationAgent` 导入下列函数。一次用户操作生成一次 UUID，重试使用原 UUID。页面挂载或刷新只读取进度。

| 函数 | 用途 |
| --- | --- |
| `createApplicationSession(operationId, jobs, resumeId)` | 创建或取回同一批次的聊天会话，保存所选岗位和简历标识。返回的 `sessionId` 用于导航到现有聊天路由。此步骤不打开官网。 |
| `readApplicationSession(sessionId)` | 读取持久化的批次与最近同步的岗位状态。 |
| `startApplicationSession(session)` | 用户确认后启动原浏览器插件，在当前标签页执行。 |
| `refreshApplicationSession(session)` | 读取插件实时进度并同步至服务端，返回可渲染的岗位和卡片。 |
| `respondToApplication(session, jobId, promptId, answer)` | 明确的用户动作，只作用于该岗位当前卡片。验证码使用专用输入框。 |
| `focusApplication(session, jobId)`、`stopApplication(session)` | 手动接管对应官网，或停止该批次。 |

网申侧维护上述接口、HTTP 服务和插件。Agent 页面侧维护会话路由分发、消息流、卡片、开始和最终确认按钮。BOSS 保留招呼预览。官网表单进度由聊天路由内的 `@jobs/OfficialApplicationTask` 展示。两者沿用岗位选择和已投递标记。

任务页的「投递进度问答」支持待处理、待核对回执、已投递、失败和整批进度，也可按所选公司或岗位查询。点击结果可定位到对应的岗位卡片。结果以查询时最近一次同步的记录为准，卡片呈现当前插件状态。

## 调用时序

```ts
// 在用户选好岗位和简历后创建一次草稿，operationId 在一次操作的所有重试中复用。
const draft = await createApplicationSession(operationId, formJobs, resumeId)
navigate('/agent-learning/chat/' + draft.sessionId)

// 会话页根据历史条目的 scene_type === 'official-application' 进入投递场景。
const session = await readApplicationSession(sessionId)
// 仅由用户的开始按钮调用。返回 session 用于下一轮同步，status 用于实时渲染。
const started = await startApplicationSession(session)
const current = await refreshApplicationSession(started.session)
const job = current.status.jobs.find(item => item.prompt?.kind === 'verification')
if (job?.prompt) {
  // 以下调用绑定验证码卡的提交按钮。不要将 value 作为聊天消息、埋点或日志。
  await respondToApplication(current.session, job.jobId, job.prompt.id, { action: 'verify', value })
}
```

- 公开 TypeScript 定义在 `ai-job-application/consumer/src/officialApplicationAgent.ts` 与 `autofillTypes.ts`。草稿和历史读取返回 `ApplicationSession`，开始、同步、卡片回复、停止均返回 `{ session, status }`。聚焦官网返回 `void`。
- `sessionId` 标识 Agent 聊天，`operationId` 同时是插件批次号，`jobId` 使用岗位列表的原标识。`prompt.id` 由插件产生并绑定官网文档、URL、当前问题和选项。页面刷新后从插件重新获取当前卡片。
- 建议单飞轮询，上一轮结束再安排下一轮，正常每 1–2 秒。界面使用最新的 `session`。当批次为 `running` 或 `watchingSubmission` 为真时继续读。用户点卡片时暂停这一轮 UI 轮询，回包后用最新状态渲染。切换会话时丢弃旧回包。
- 页面刷新时使用 `currentAutofillTaskId()`（`@jobs/autofillClient`）核对是否为当前标签页发起的批次。即使草稿的首次进度尚未来得及写入 SQLite，也可以在原标签页直接 `refreshApplicationSession`。其他标签从 HTTP 读历史，可提示回原标签继续操作。连接超时先读状态；提交结果不明请用户核对官网。
- 插件需支持 PING 的 `official_agent_session`（本地版 0.13.38）。允许 Moka、飞书招聘、北森已适配的官网表单。复用 `resolveApplicationRoute(jobUrl)` 获取表单岗位；邮箱和手动通道沿用 `requestJobAction` 的相应分支。纯表单直接进入任务页。混选时列表显示官网任务链接、邮件确认和人工入口。邮件仅由「确认发送邮件」触发。

### 列表与插件的执行边界

- `requestJobAction({action: 'apply', ...})` 对表单返回 `form_draft` 和 `session`。列表只准备草稿。Agent 页点击「开始填写」后才发送插件启动命令。
- 插件在当前工作台标签页的隔离环境内重读服务端草稿，逐项匹配会话、操作、账号、简历版本和岗位。草稿校验通过后才打开官网。验证码、补字段和最终提交同样需要绑定会话与当前卡片。
- 任务页刷新只读。已有进度但插件执行记录已丢失时请核对官网。同一批次的历史记录不能重新启动投递。

## 岗位进度契约与联调样例

页面侧从 `@jobs/officialApplicationAgent` 导入 `ApplicationProgressDetails`。读取现有会话接口的 `progress.jobs[].details`，用 `jobId` 关联 `session.jobs` 的公司和岗位。预览时 `progress` 为 `null`，旧扩展和旧记录的岗位可能只有 `state`，页面沿用现有状态文案。扩展返回 `progressDetails: true` 后，开始、同步和停止使用同一个进度协议。卡片类型或回执等待状态变化时，扩展即使没有改变岗位 `state` 也会推进版本。

| 字段 | 值与用途 |
| --- | --- |
| `step` | `queued` 排队，`open_website` 打开官网，`check_login` 检查登录，`read_form` 等待表单，`fill_form` 填写，`review_form` 回读或待确认，`verify_receipt` 核对回执，`complete` 处理结束。 |
| `pauseReason` | `login_required` 需官网登录，`verification_required` 等验证码，`missing_info` 需补资料，`confirmation_required` 待确认提交，`manual_review_required` 需手动核对页面，`technical_blocker` 技术卡点，`receipt_unconfirmed` 提交结果待核对。 |
| `attempts` | `submit_attempted` 表示已尝试提交。`auxiliary_attempted` 表示本岗位有辅助模型调用记录。 |
| `nextAction` | `verify`、`supply_info`、`confirm_submit` 对应验证码、补资料、确认卡。按钮启用和输入内容使用当前扩展返回的 `status.jobs[].prompt`。 `open_website`、`check_receipt` 通过 `focusApplication` 打开原官网核对。 |
| `receipt` | `confirmed` 与 `state: submitted` 一起表示官网已确认。 `unknown` 表示待核对，即使基础状态仍为 `filled`，也应隐藏再次提交的入口。 |
| `receiptSource` | `job_detail` 表示重读申请表前，浏览器助手从同一岗位的飞书招聘详情核对到既有投递记录。 |
| `blocker` | 可选技术卡点。包含已识别的字段代码、`reason: field_readback` 和可选的人工接管结果 `outcome`。 |

[三岗 JSON 样例](./fixtures/official-application-progress.json) 可直接作为模拟会话的 `progress`。三个岗位依次覆盖待验证码、辅助处理后需人工接管、收到官网回执。此快照用于恢复显示和解释进度。页面通过原标签页的实时卡片取得 `prompt.id` 后调用 `respondToApplication`。列表的投递标记继续由插件核实的官网回执写入。

进度接口只收受控代码。验证码、简历字段的值、题目、选项、官网原文和实时卡片 ID 均通过原插件接口按需处理。Agent 的只读进度工具可以看到代码，历史快照不能提交申请。

### 单岗检查点与执行名额

- 服务端通过现有进度接口把已验证的岗位观察交给 LangGraph。工作流按岗位选择推进、等待用户、核对回执或结束。上次保存在 SQLite 的进度是本次调用的检查点。只有整批检查通过且数据库版本未被抢先修改，才会一起保存。HTTP 重放相同版本和内容直接返回已保存结果。
- 等回执的岗位可以继续等待或由官网成功回执结束。已结束的岗位不能退回填写，已取消的批次不能重新启动。客户端遇到 `progress_conflict` 时重读会话，提交结果仍不明时留在「待核对」。
- 浏览器扩展持有原标签与实时卡片，负责申请表的执行名额。最多 10 个岗位同时打开或填写。等用户的岗位释放名额，登录成功或补答后的岗位须重新取得名额。等名额时插件返回 `waitingForSlot: true`，会话进度显示 `details.step: queued`，可以用这个字段优先于历史 `state` 渲染。
- 页面重新打开时先读 SQLite 进度，再从绑定的原标签补回实时状态。有效的浏览器会话保留执行上下文。关闭浏览器或原标签后，历史进度仍可查看，按官网状态核对未确认的回执。LangGraph 的网申依赖采用独立 npm 工作区，浏览器动作和验证码仍在现有插件流程执行。

### 主模型匹配与集中补资料

- 主模型接收各岗位已核验的页面状态，选择受控的下一步。接入官网跳转和读表异常、申请表结构、登录验证、技术回读和提交前核对，通过原对话显示决策与执行结果。
- 浏览器助手只在原岗位当前页执行受支持的动作。验证码和最终确认使用用户卡片，回执由官网回读确认。主模型建议交由辅助模型处理时，沿用同岗同卡点一次的持久化限制。
- 浏览器助手同步 `details.agent`。官网返回同岗位详情却未确认回执、停在同站跳转页或无法读取表单时，同步 `navigation` 决策。主模型可以请求只读重试，最多三次，之后转人工核对。已核实的官网凭证可直接更新投递记录。执行记录显示重试原因、回执读取结果和浏览器助手版本。
- `POST /api/agent/official-applications/:sessionId/jobs/:jobId/decision` 接收 `{decisionId}`，只使用当前岗位保存的结构化证据。SQLite 复用该次结果。请使用浏览器助手 0.13.43 或更新版本启动和重试。
- 浏览器助手 0.13.45 在识别到验证码表单后立即展示验证卡。主模型读取验证渠道、区号控件和隐私声明状态，按需准备手机号和对应区号。用户在官网确认声明后，可以用任务卡触发发送和登录。手机号与验证码通过原浏览器标签处理。
- 主模型无法响应时，适配器继续处理已核验的表单和用户确认卡。读表异常按剩余次数重读，次数用完后转人工。技术卡点交给用户核对。决策节点读取结构化网页信息。

- 插件先按现有规则填写明确字段，再读取最多 8 个可唯一定位的空白必填项。新字段卡提供 `prompt.questions[]`，包含 `label`、`type` 和 `options`。原 `label`、`options` 和单字段 `answer` 接口仍可使用。
- 本轮主模型只读取所选模板中核对过的结构化教育资料。服务端使用工作台当前主模型，核验返回值是否对应简历事实及原表单选项。多条资料冲突、成绩排名、到岗日期等需要用户提供的信息留在同一张补资料卡。开放题草稿要经用户选用和核对。
- Agent 页面可用 `suggestApplicationFields(session, jobId, prompt, signal)` 获取 `{ matches, drafts }`。匹配结果可提交给原卡片，草稿作为显示建议。集中填写沿用 `respondToApplication(session, jobId, promptId, { action: 'answer_fields', answers })`，其中 `answers` 为 `{ index, value }[]`，序号取该卡的题目顺序。插件绑定原标签、文档、岗位和卡片，并逐项重新定位。页面变化或部分填写时，下一次回读生成剩余待办。
- 表单匹配接口只发送允许的题目和教育字段。联系方式、验证码和用户补填的答案通过现有本机插件流程处理。SQLite 仍只同步进度代码。重复的同岗同卡片匹配请求会短暂复用结果。主模型不可用时，补资料卡仍可继续手动填写。

### 技术卡点的限次协助

- 首版支持学校、专业、学历、入学和毕业时间的回读失败。插件已尝试写入、但官网没有保留或通过校验时才生成卡点。模型收到招聘系统、字段代码、回读错误代码和已尝试动作。验证码、缺失个人事实、页面原文、简历值和最终确认仍由原流程处理。
- `requestApplicationRecovery` 只处理当前会话和岗位检查点上的同一个卡点。支持主模型决策的批次需要先保存 `use_auxiliary` 决策。SQLite 以会话、岗位、标准字段为唯一键，在调用前原子占用一次。重新加载、并发请求、字段显示名称变化和进程恢复都复用该次结果。模型超时也占用该次，过期记录返回 `unavailable`。
- 辅助模型可给出 `retry_form` 或 `manual`。前者由原标签页的插件按原简历重新走一次填表和回读，继续使用执行名额及岗位校验。成功回到正常流程，失败进入 `still_blocked`。手动建议、未配置及调用失败分别用 `manual`、`unconfigured`、`unavailable` 表示，并提供查看官网入口。原生填表、验证码、资料补答和最终提交继续用同一任务页。

## 卡片与岗位状态

| 页面收到 | 用户动作与插件结果 |
| --- | --- |
| `prompt.kind === 'verification'` | 显示公司和 `prompt.origin`。按 `canRequestCode`、`canVerify` 渲染「获取验证码」和「提交验证码」，分别提交 `{action:'request_code'}` 与 `{action:'verify',value}`。登录成功以官网进入申请表为准。 |
| `prompt.kind === 'field'` | 新卡展示 `questions`，可一次提交已回答项。旧卡展示 `label` 和 `options`，提交 `{action:'answer',value}`。表单选项使用原文。插件回读后重新核对剩余字段。 |
| `prompt.kind === 'confirm_submit'` | 用户核对公司、岗位和所用简历后，按钮提交 `{action:'submit'}`，重复点击同一卡片不会重复提交。 |
| `waiting_login` 或 `needs_attention` 但没有可答的卡片 | 显示「前往官网处理」，调用 `focusApplication`。适用于扫码、滑块、同域未能绑定到该公司账号页、控件有歧义或网站的自定义表单。 |
| `filled` 或 `pendingSubmission` | `filled` 表示已填写。`pendingSubmission` 表示已尝试提交，显示「待核对」并隐藏确认卡。 |
| `submitted` | 官网成功回执已被插件核对。岗位列表复用已有 applied 记录和后移逻辑。历史进度 API 只作展示，不能更新岗位库的投递标记。 |

交互模式沿用原插件的 10 个并发执行名额，等用户处理的岗位保留官网标签。原发起标签同源刷新可继续，关闭该标签、退出当前浏览器会话、切换账号或简历版本后应显示历史和重新选择入口。交互模式保留最长 24 小时；旧批次沿用原有时限。最终提交和验证码都由用户的专用按钮触发。普通聊天消息不承接验证码。

官网临时无法读取时，浏览器助手在首次尝试后重读最多三次。任务的读取与状态同步也对短暂连接失败重试。任务卡「重新填写」和同一对话的「重新填写」「重试」都能恢复填写失败且尚未提交的岗位。当前批次的主模型可按岗位请求继续、重试、重新填写、跳过或预填简历手机号。服务端保存原始回复后，通过 SSE 发出一次 `applicationCommand`，载荷含指令编号、动作、岗位编号和对应的预期状态及尝试次数。浏览器核对岗位后执行，通过 `POST /api/agent/chat/application-command-result` 写回观察到的状态。历史回放和重新生成仅展示保存的结果。检查点记录 `details.attempt` 和 `details.readRetries`，待核对或已确认回执的岗位保持原状态。

助手更新丢失浏览器任务后，原会话可以点「恢复监听」。在同一会话要求继续、重新填写或预填手机号也能触发恢复。客户端重新读取原批次，核对账号和简历版本，再向具备 `official_chat_control` 能力的助手发送 `AUTOFILL_START` 并设置 `resumeMonitoring: true`。助手核对服务器进度，要求所有未完成岗位都在等待登录、至少有一个这样的岗位、没有待核对回执或提交尝试。已结束岗位保留结果，其他标签页仍在运行的任务由原标签页管理。恢复后按浏览器返回的状态展示排队、等待登录或后续步骤。

### 确认提交与回执联调

- 只在当前岗位有 `confirm_submit` 卡片并且用户明确确认时调用 `respondToApplication(..., {action:'submit'})`。扩展先持久化操作记录，再触发官网点击。响应丢失时客户端读取原岗位状态，待核对期间按原路径继续查回执。
- Agent 页面可复用 `applicationJobReceipt(savedJob, liveJob)`。它将实时 `pendingSubmission` 或历史 `details.receipt: unknown` 解析为待核对，优先显示于基础 `filled` 状态。此时隐藏确认卡，原标签可通过 `focusApplication` 核对官网申请记录。`submitted` 表示已确认。
- 停止后续处理后，插件仍会只读核对已经尝试提交且结果待核对的岗位。需要补资料、验证或待确认的岗位不会继续填写或提交。原招聘页面关闭时，待核对快照保留供用户在官网检查。
- 官网明确成功后，浏览器将对应岗位写入现有投递结果。任务页同步回执时通知同源列表重新读取扩展结果，刷新或回到列表也会读取。列表据此更新灰绿色「已投递」和排序。草稿保存、失败提示或连接错误不会触发写回。

## HTTP 与模型接口

服务沿用 Express、SQLite 和现有 Agent 所有者 Cookie。页面客户端先通过 `ensureLearningSession()` 建立同源会话。投递资源接口均带 `X-Knowvia-Account`，填写工作台简历提供方的当前 ownerId。当前工作台使用本机预览账号 `local-resume-preview`。服务端只认可这个账号，并校验已建立的 HttpOnly、SameSite=Strict Cookie。其他浏览器即使知道会话 ID 也读不到数据。写入和监督请求必须携带已获准的 Origin。公网多账号部署需要接入服务端登录身份。开发服务监听 5191，网页使用现有同源代理。

| 方法与路径 | 请求、回包及重试 |
| --- | --- |
| `POST /api/agent/official-applications` | JSON 含 `operationId, ownerId, resumeId, resumeRevision, jobs`。每个岗位含 `jobId,title,company,jobUrl`，每批 1–50 个。首次 201，同一操作相同数据重试 200，内容不同 409。返回会话及 `progress: null`。 |
| `GET /api/agent/official-applications/:sessionId` | 返回原选择、最近同步进度、当前会话的 `modelSelection` 和按岗位记录的 `modelCalls`。其他所有者或工作台账号返回 404。 |
| `PUT /api/agent/official-applications/:sessionId/model` | 学习页切换模型时发送 `{previous, modelSelection}`。后台下一次步骤判断和字段匹配使用新选择。旧连接或并发修改导致选择过期时返回 409，客户端重新读取会话。 |
| `PUT /api/agent/official-applications/:sessionId/progress` | 由客户端从插件同步 `{version,state,jobs:[{jobId,state,details?}]}`。岗位顺序与创建时一致。返回更新后的会话，旧版本返回服务器已有版本，相同版本内容冲突返回 409。字段白名单见「岗位进度契约与联调样例」。 |
| `POST /api/agent/official-applications/:sessionId/jobs/:jobId/field-matches` | 等待补资料时接收 `{promptId,resumeId,resumeRevision,questions,facts}`，回包为 `{matches,drafts}`。服务端校验会话归属、批次岗位和简历版本。岗位已离开补资料步骤或同卡片内容冲突时返回 409。 |
| `POST /api/agent/official-applications/:sessionId/jobs/:jobId/technical-recovery` | 接收 `{field,reason}`，返回 `{outcome,attempted}`。`pending` 允许下次读取；其他结果可交给原标签页回读或显示为人工待办。检查点已离开该卡点时返回 409。 |
| `POST /api/agent/chat/call` | 任务对话通过 `/chat/addMessage` 保存问题，随后与学习聊天共用 `session_uuid, userMessage, answerId, mode, modelSelection?, attemptId?`。服务端识别投递进度问题，可通过 SSE 返回 `{applicationCards: [{jobId,label}]}`，卡片与回复一起保存和回放。主模型可通过 `read_application_progress` 解释结构化进度。 |

资源接口失败返回 HTTP 状态和 `{code,message}`，业务码包括 `session_required`、`invalid_origin`、`invalid_account`、`invalid_selection`、`operation_conflict`、`not_found`、`invalid_progress` 和 `progress_conflict`。前置同源和 JSON 校验沿用 Agent 应用原错误格式。插件动作失败后重新读取状态和卡片，以最新页面结果决定是否再次请求。

投递进度问答由服务端根据已保存问题筛选本批次岗位，模型接收筛选后的公司、岗位名及结构化进度。附件和其他问题沿用学习聊天。验证码在岗位卡中填写，任务卡的填写、确认及回执由浏览器助手处理。

## 验收与 Git 基线

- 网页窗口先用同一批次的两个合成岗位开发。一个岗位显示验证码，另一个显示选项题。刷新后两个岗位继续独立显示，旧卡片不能回答另一个岗位。提交回执出现后才显示「已投递」。
- 服务端测试在 `agent-learning/tests/service.test.cjs`。浏览器测试在 `website/frontend/tests/autofill-extension.spec.ts` 和 `autofill-multiats-extension.spec.ts`，新增用例标题含 `Agent`。
- 根仓库 `D:/knownai` 开发前提交 `c8f9def9`，网申子仓库 `D:/knownai/ai-job-application` 开发前提交 `deee7879`。两个仓库本地基线引用均为 `codex/official-agent-api-baseline-20261128`。基线特意收录原先未跟踪的相关源码。按具体文件对比或恢复，以保留其他窗口正在开发的文件。
- 弹窗切换前的接口快照为 `codex/official-agent-api-20261128`，本次切换对应两个仓库的 `codex/official-agent-task-page-20261128`。在对应仓库用 `git diff codex/official-agent-api-baseline-20261128..codex/official-agent-api-20261128 --name-status` 查看本次范围。两组引用均为本地开发快照，当前工作区可直接联调。
- 2026-11-28 验证：Agent 服务端测试 188 项通过，官网填表与扩展 Playwright 测试 72 项通过，前端生产构建通过。合成模型真实经过 LangChain 的工具调用循环，SSE 发出 `reading_application_progress` 和进度回复。5186 通过现有同源代理和公开 TypeScript 客户端实际创建并重读合成草稿，核对历史会话类型后清理。真实企业网站的短信、邮箱和最终投递仍需在用户授权的试点岗位验收。

本次入口切换验收通过前端生产构建、188 项服务端测试和 72 项浏览器回归。真实加载的 Edge 扩展在合成 Moka、飞书和北森页面上完成了任务页联调。旧列表直接启动、篡改草稿岗位、删除会话后继续回答均被拒绝；重复确认同一卡片只触发一次提交。另用本机 5186 代理确认直接匿名请求返回 401。历史手机截图在首次回归中被旧测试刷新，后续截图写入 Playwright 独立输出目录。

### 2026-11-30 任务页和回执联调

- 第 5 步在同一任务页查询待办和岗位状态。合成测试核对了按公司过滤、按状态查询、点击结果定位岗位、验证码与最终确认仅作用于当前岗位，以及不同浏览器无法读取该会话。
- 第 6 步使用实际加载的 Edge 扩展联调 Moka、飞书招聘和北森合成页面。用户确认后只点击一次。拒绝提示和断线期间保留「待核对」，刷新后继续查回执。收到明确成功回执后才写入「已投递」并把这条岗位移到列表末尾。
- 前端生产构建和 226 项服务端测试通过。扩展回归 24 项均通过验证，其中旧北森入口的测试开页时序经修正后与飞书入口一同单独复验。
- 真实官网试点待选定岗位和简历，验收到确认提交前。
