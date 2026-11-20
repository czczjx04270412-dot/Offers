import { GrowthRequestError } from './growthWorkspace'

const guidance = {
  draft_block: ['AI 把这次补充放到了另一段经历中，这份草稿已拦截，尚未写入简历。', '请重试这条回复；也可以补充说明这段经历属于哪里。'],
  unverified_number: ['AI 加入了你尚未确认的数字，这份内容已拦截，尚未写入简历。', '请重试这条回复；如果数字属实，也可以补充说明它的来源。'],
  unverified_claim: ['AI 对经历或岗位匹配的表述超出了已确认的依据，本次结果未采用。', '请重试这条回复；也可以补充你实际做过的事和可确认的结果。'],
  invalid_output: ['AI 这次没有整理出完整、可用的回复，本次结果未采用。', '请重试这条回复。'],
  topic_mismatch: ['AI 的追问偏离了当前待补充项，自动纠正后仍未对齐，本次追问未采用。', '请重试这条回复，系统会继续当前待补充项。'],
  provider: ['AI 服务暂时没有完成回复。', '请稍后重试；如果持续失败，请检查学习助手中的模型设置。'],
  configuration: ['还没有可用的 AI 模型。', '请在学习助手的模型设置中完成配置，再重试。'],
  stopped: ['本次生成已停止。', '可以重试这条回复。'],
  stale_task: ['这段对话已有更新，本次操作未执行。', '请重新加载后继续；如果刚提交了回答，请先核对对话中是否已有这条回答。'],
  superseded_request: ['这条回答已保存在对话中，后续对话也已有更新。', '请查看最新回复，再继续补充。'],
  missing_task: ['这段访谈已不存在，可能已被删除。', '请从项目列表重新打开其他对话，或从简历分析重新开始。'],
  busy: ['这段对话正在生成回复。', '请等待完成，或先暂停生成后再操作。'],
  invalid_request: ['本次操作没有完成。', '请在对话中核对刚才的内容后重试。'],
  invalid_resume: ['当前简历或岗位分析的信息不完整，暂时无法开始访谈。', '请回到简历页面重新分析后再进入。'],
  missing_draft: ['这份待确认草稿已不再可用。', '请重新加载对话，核对最新草稿后再确认。'],
  unavailable: ['访谈服务暂时无法完成这次操作。', '请稍后重试。'],
}

export type CareerErrorCode = keyof typeof guidance | 'user_action'

/** Keep validator diagnostics separate from public guidance; never infer codes from prose. */
export class CareerError extends GrowthRequestError {
  constructor(status: number, message: string, public code: CareerErrorCode, public cause?: unknown) {
    super(status, message)
  }
}

export function presentCareerError(error: unknown, { answerAccepted = false, aborted = false } = {}) {
  const code: CareerErrorCode = aborted ? 'stopped' : error instanceof CareerError ? error.code : 'unavailable'
  const status = error instanceof GrowthRequestError ? error.status : 500
  const [explanation, next] = code === 'user_action'
    ? [(error as CareerError).message, ''] : guidance[code]
  // REST failures are atomic. SSE answers are durable only after acceptance;
  // start/reassess failures and validation rejected before acceptance are not answers.
  const message = explanation + (/[。！？]$/.test(explanation) ? '' : '。') + (answerAccepted ? '你的回答已保存，无需重新填写。' : '') + next
  return { status, code, message }
}

export function logCareerError(error: unknown) {
  // The diagnostic is deliberately server-only. Do not log provider causes,
  // which can contain request payloads or credentials.
  if (error instanceof CareerError) console.warn('[career]', error.code, error.message)
  else console.warn('[career] unexpected operation failure')
}
