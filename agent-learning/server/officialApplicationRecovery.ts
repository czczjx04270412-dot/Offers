import { HumanMessage, SystemMessage } from '@langchain/core/messages'
import { z } from 'zod'
import { createChatModel } from './langchain/models/modelFactory'
import { modelProvider, type MainModel } from './modelSettings'
import type { LearningStorage } from './storage'
import { getModelByMode } from './utils/aiProvider'

// These codes describe the observed form failure without any HTML or field values.
export const officialTechnicalBlocker = z.object({
  field: z.string().regex(/^education\.(?:[0-9]|1[0-9])\.(?:school|major|degree|startDate|endDate)$/),
  reason: z.literal('field_readback'),
}).strict()
type Blocker = z.infer<typeof officialTechnicalBlocker>
export const recoveryOutcome = z.enum(['manual', 'unconfigured', 'unavailable', 'still_blocked'])
const advice = z.enum(['retry_form', 'manual'])
type Result = { outcome: z.infer<typeof recoveryOutcome> | 'retry_form' | 'pending'; attempted: boolean }
type StoredOutcome = 'pending' | 'retry_form' | 'manual' | 'unavailable'
type Evidence = Blocker & { system: 'moka' | 'feishu' | 'beisen'; attempted: 'fill_and_read_back' }
export type InvokeApplicationRecovery = (config: MainModel, evidence: Evidence, signal: AbortSignal) => Promise<unknown>
const timeoutMs = 15_000

const askAuxiliary: InvokeApplicationRecovery = async (config, evidence, signal) => {
  const provider = modelProvider(config)
  if (!provider) return 'manual'
  const model = createChatModel({
    provider, apiKey: config.apiKey, modelName: config.model || getModelByMode(provider, 0),
    streaming: false, maxTokens: 1600, maxRetries: 0,
    temperature: provider.canonicalName === 'Moonshot' ? 0.6 : 0.7,
    ...(['Moonshot', 'DeepSeek'].includes(provider.canonicalName) && { modelKwargs: { thinking: { type: 'disabled' } } }),
  })
  const reply = await model.invoke([
    new SystemMessage('你诊断已确认的招聘表单回读错误。只能回复 retry_form 或 manual。retry_form 只允许使用已有简历值重试一次原来的填表和回读，不改变资料、不处理登录、不提交。仅凭当前证据无法判断重试是否适用时回复 manual。'),
    new HumanMessage(JSON.stringify({ objective: '让官网保留已核对的教育字段', ...evidence })),
  ], { signal })
  const content = typeof reply.content === 'string' ? reply.content :
    reply.content.flatMap(part => part.type === 'text' && 'text' in part ? [part.text] : []).join('')
  return content.trim()
}

export function createApplicationRecovery(storage: LearningStorage, resolveAuxiliary: (owner: string) => MainModel | undefined,
  invoke: InvokeApplicationRecovery = askAuxiliary) {
  const db = storage.db
  db.exec(`CREATE TABLE IF NOT EXISTS official_application_recoveries (
    session_id TEXT NOT NULL REFERENCES official_application_sessions(session_id) ON DELETE CASCADE,
    job_id TEXT NOT NULL, field TEXT NOT NULL, deadline INTEGER NOT NULL, outcome TEXT NOT NULL,
    PRIMARY KEY (session_id, job_id, field))`)
  const read = db.prepare('SELECT deadline, outcome FROM official_application_recoveries WHERE session_id=? AND job_id=? AND field=?')
  const claim = db.prepare(`INSERT INTO official_application_recoveries(session_id,job_id,field,deadline,outcome)
    VALUES(?,?,?,?,'pending') ON CONFLICT(session_id,job_id,field) DO NOTHING`)
  const finish = db.prepare(`UPDATE official_application_recoveries SET outcome=?
    WHERE session_id=? AND job_id=? AND field=? AND outcome='pending'`)
  const active = new Map<string, number>()
  return async (owner: string, session: string, jobId: string, evidence: Evidence): Promise<Result> => {
    // A field is the same operation even if the page changes its error wording, URL parameters or DOM.
    const key = [session, jobId, evidence.field] as const
    const savedOutcome = () => {
      const row = read.get(...key) as { deadline: number; outcome: StoredOutcome } | undefined
      if (row?.outcome !== 'pending' || row.deadline > Date.now()) return row?.outcome
      // A restarted process can finish an expired claim, but must never make another call.
      finish.run('unavailable', ...key)
      return (read.get(...key) as { outcome: StoredOutcome } | undefined)?.outcome
    }
    const previous = savedOutcome()
    if (previous) return { outcome: previous, attempted: true }
    let config: MainModel | undefined
    try {
      config = resolveAuxiliary(owner)
      if (!config) return { outcome: 'unconfigured', attempted: false }
      if (!modelProvider(config)) return { outcome: 'unavailable', attempted: false }
    } catch { return { outcome: 'unavailable', attempted: false } }
    const count = active.get(owner) ?? 0
    if (count >= 10) return { outcome: 'pending', attempted: false }
    if (!claim.run(...key, Date.now() + timeoutMs).changes)
      return { outcome: savedOutcome() ?? 'unavailable', attempted: true }

    active.set(owner, count + 1)
    const signal = AbortSignal.timeout(timeoutMs)
    const timedOut = new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
    let outcome: StoredOutcome = 'unavailable'
    try {
      const result = advice.safeParse(await Promise.race([invoke(config, evidence, signal), timedOut]))
      if (result.success) outcome = result.data
    } catch { /* Leave a durable manual disposition when the provider fails or times out. */ }
    finally {
      const remaining = (active.get(owner) ?? 1) - 1
      if (remaining) active.set(owner, remaining)
      else active.delete(owner)
    }
    finish.run(outcome, ...key)
    return { outcome: savedOutcome() ?? 'unavailable', attempted: true }
  }
}
