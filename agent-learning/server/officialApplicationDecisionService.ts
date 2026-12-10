import { HumanMessage, SystemMessage } from '@langchain/core/messages'
import { createChatModel } from './langchain/models/modelFactory'
import { modelProvider, type MainModel } from './modelSettings'
import { applicationDecisionResult, type ApplicationAction, type ApplicationDecisionEvidence,
  type ApplicationDecisionResult } from './officialApplicationDecisionContract'
import { planOfficialApplication } from './officialApplicationWorkflow'
import type { ApplicationHistoryStep } from './officialApplicationProgress'
import type { officialTechnicalBlocker } from './officialApplicationRecovery'
import type { LearningStorage } from './storage'
import type { ResolveApplicationCall } from './officialApplicationModels'
import { getModelByMode } from './utils/aiProvider'
import type { z } from 'zod'

type ModelInput = ApplicationDecisionEvidence & {
  system: 'moka' | 'feishu' | 'beisen'
  blocker?: z.infer<typeof officialTechnicalBlocker>
  history?: ApplicationHistoryStep[]
}
export type InvokeApplicationDecision = (config: MainModel, input: ModelInput & { allowed: ApplicationAction[] },
  signal: AbortSignal) => Promise<unknown>
const timeoutMs = 10_000
const firstRetryMs = 2_000
const maxRetryMs = 60_000

const askMain: InvokeApplicationDecision = async (config, input, signal) => {
  const provider = modelProvider(config)
  if (!provider) return
  const model = createChatModel({
    provider, apiKey: config.apiKey, modelName: config.model || getModelByMode(provider, 0),
    streaming: false, maxTokens: 1600, maxRetries: 0,
    temperature: provider.canonicalName === 'Moonshot' ? 0.6 : 0.7,
    ...(['Moonshot', 'DeepSeek'].includes(provider.canonicalName) && { modelKwargs: { thinking: { type: 'disabled' } } }),
  })
  const reply = await model.invoke([
    new SystemMessage([
      '你负责用户已选岗位的官网填表。根据当前 phase 和浏览器观察选择下一步，只回复 allowed 内的一个动作标识。',
      'history 按时间顺序列出同一岗位最近的历史观察和决策。用户可能已手动更改页面，以当前观察及 allowed 为准。有过决策并不表示操作成功。',
      'form.section 表示用户刚操作的表单分区或步骤。结合当前可见字段重新判断下一步，保留用户已经填写的内容。',
      'form.resumeSections 是官网已展开且所选简历有资料的分区。form.supported 为真时，首次进入、用户继续填写或切换分区时优先选 fill，填写并回读当前表单。历史人工核对记录不足以判定本轮也要暂停。资料缺项由本轮填写结果标出。',
      'start 表示用户已开始本批任务，可用 open_job 打开所选岗位。页面情况不明时 inspect_page 获取当前页的入口、登录和表单观察。',
      '同一岗位详情的 page.hasApplicationEntry 为真、回执可核对且未显示已投递时，enter_form 打开申请表。retry_read 仅重新读取。读取次数用完请选 manual。',
      '遇到尚未识别的申请表且已观察到可编辑字段时，read_fields 读取页面必填题目，供用户核对。',
      'fill 只填写已核实资料。ready 阶段可用 prepare_verification 预填已确定的联系方式及区号，由用户确认官网声明和发码。',
      '出现 challenge、challenge_closed、sms_sent 或 code_error 时，await_user 等用户在对应官网或卡片操作。',
      'use_auxiliary 仅诊断已观察到的技术错误。prepare_confirmation 展示由用户本人确认的提交卡。manual 停下让用户核对。',
    ].join('\n')),
    new HumanMessage(JSON.stringify(input)),
  ], { signal })
  const content = typeof reply.content === 'string' ? reply.content :
    reply.content.flatMap(part => part.type === 'text' && 'text' in part ? [part.text] : []).join('')
  return content.trim()
}

export function createApplicationDecisionService(storage: LearningStorage, resolveMain: ResolveApplicationCall,
  invoke: InvokeApplicationDecision = askMain) {
  const db = storage.db
  db.exec(`CREATE TABLE IF NOT EXISTS official_application_decisions (
    session_id TEXT NOT NULL REFERENCES official_application_sessions(session_id) ON DELETE CASCADE,
    job_id TEXT NOT NULL, decision_id TEXT NOT NULL, deadline INTEGER NOT NULL, result TEXT, failures INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (session_id, job_id, decision_id))`)
  if (!db.prepare('PRAGMA table_info(official_application_decisions)').all().some(column => column.name === 'failures'))
    db.exec('ALTER TABLE official_application_decisions ADD COLUMN failures INTEGER NOT NULL DEFAULT 0')
  const keyFilter = 'session_id=? AND job_id=? AND decision_id=?'
  const read = db.prepare('SELECT deadline, result, failures FROM official_application_decisions WHERE ' + keyFilter)
  const claim = db.prepare('INSERT OR IGNORE INTO official_application_decisions(session_id,job_id,decision_id,deadline) VALUES(?,?,?,?)')
  const openClaim = keyFilter + ' AND result IS NULL AND deadline=?'
  const reclaim = db.prepare('UPDATE official_application_decisions SET deadline=? WHERE ' + openClaim)
  const finish = db.prepare('UPDATE official_application_decisions SET result=? WHERE ' + openClaim)
  const defer = db.prepare('UPDATE official_application_decisions SET failures=failures+1, deadline=? WHERE ' + openClaim)
  const active = new Map<string, number>()
  type Key = [session: string, job: string, decision: string]
  function lookup(key: Key) {
    const row = read.get(...key) as { deadline: number; result: string | null } | undefined
    return row?.result ? applicationDecisionResult.parse(JSON.parse(row.result)) : undefined
  }
  type Pending = { pending: true; reconnecting?: true; retryAfterMs?: number }
  async function decide(owner: string, key: Key, evidence: ModelInput, version: number): Promise<ApplicationDecisionResult | Pending> {
    const saved = read.get(...key) as { deadline: number; result: string | null; failures: number } | undefined
    if (saved?.result) return applicationDecisionResult.parse(JSON.parse(saved.result))
    const now = Date.now()
    if (saved && saved.deadline > now) return saved.failures
      ? { pending: true, reconnecting: true, retryAfterMs: saved.deadline - now } : { pending: true }
    const count = active.get(owner) ?? 0
    if (count >= 10) return { pending: true }
    const deadline = now + timeoutMs
    const acquired = saved ? reclaim.run(deadline, ...key, saved.deadline) : claim.run(...key, deadline)
    if (!acquired.changes) return { pending: true }
    const signal = AbortSignal.timeout(timeoutMs)
    active.set(owner, count + 1)
    try {
      const actual = await resolveMain(owner, key[0], { kind: 'decision', jobId: key[1], requestId: key[2], version })
      const result = await planOfficialApplication({ evidence, invoke: async allowed => {
        signal.throwIfAborted()
        actual.recordInvocation()
        const timedOut = new Promise<never>((_, reject) =>
          signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
        return Promise.race([invoke(actual.config, { ...evidence, allowed }, signal), timedOut])
      } })
      if (!result) {
        const retryAfterMs = Math.min(maxRetryMs, firstRetryMs * 2 ** Math.min(saved?.failures ?? 0, 5))
        if (defer.run(Date.now() + retryAfterMs, ...key, deadline).changes)
          return { pending: true, reconnecting: true, retryAfterMs }
      } else if (finish.run(JSON.stringify(result), ...key, deadline).changes) return result
      return lookup(key) ?? { pending: true }
    } catch (error) {
      reclaim.run(0, ...key, deadline)
      throw error
    } finally {
      const remaining = (active.get(owner) ?? 1) - 1
      if (remaining) active.set(owner, remaining)
      else active.delete(owner)
    }
  }
  return { decide, lookup }
}
