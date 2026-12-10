import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { Response } from 'express'
import { AIMessage, HumanMessage } from '@langchain/core/messages'
import { applicationOverview } from './officialApplications'
import { runSavedChatTurn, type SavedChatTurn } from './chatTurns'
import type { LearningStorage } from './storage'
import { ModelSettingsError, modelProvider, type MainModel } from './modelSettings'
import { getModelByMode } from './utils/aiProvider'
import type { invokeChatAgent } from './langchain/agents/chatSearchAgent'
import { writeSseEvent } from './langchain/utils/streamAdapter'

const action = z.enum(['continue', 'retry', 'refill', 'skip', 'prefill_phone'])
export const applicationIntent = z.object({ action, positions: z.array(z.number().int().min(1).max(50)).min(1).max(50) }).strict()
export type ApplicationIntent = z.infer<typeof applicationIntent>
type Batch = NonNullable<ReturnType<typeof applicationOverview>>
export type ApplicationCommand = { id: string; action: ApplicationIntent['action']; jobIds: string[]; expected: { state: string; attempt: number }[] }
const labels = { continue: '继续', retry: '重试', refill: '重新填写', skip: '跳过', prefill_phone: '预填手机号' }
const states = { queued: '排队中', opening: '正在打开官网', waiting_form: '等候表单', waiting_login: '等待登录或验证',
  filling: '填写中', needs_attention: '需要处理', filled: '等待核对', submitted: '已投递', failed: '失败', cancelled: '已停止' } as const
const contacts = { verified: '手机号已回读核对', user_edit: '已保留官网手动填写的号码', country_required: '需要选择国家或地区',
  missing: '未取得可用的简历联系方式', unconfirmed: '手机号尚未核对' }
const result = z.object({
  jobId: z.string().max(100),
  status: z.enum(['observed', 'busy', 'unavailable', 'ineligible', 'manual_review', 'not_run', 'unconfirmed']),
  state: z.enum(['queued', 'opening', 'waiting_form', 'waiting_login', 'filling', 'needs_attention', 'filled', 'submitted', 'failed', 'cancelled']).optional(),
  monitoringRestored: z.literal(true).optional(),
  contactStatus: z.enum(['verified','user_edit','country_required','missing','unconfirmed']).optional(),
}).strict().refine(row => row.status === 'observed' ? Boolean(row.state) : !row.state && !row.contactStatus && !row.monitoringRestored)
export const commandReceipt = z.object({ id: z.string().uuid(), results: z.array(result).min(1).max(50) }).strict()
const outcomes = { busy: '浏览器正在处理另一项操作，本次未执行', unavailable: '任务标签页未连接，本次未执行',
  ineligible: '岗位步骤已变化，本次未执行', manual_review: '已保留原批次进度，此批次包含其他步骤或提交记录，请在官网核对', not_run: '本次尚未执行', unconfirmed: '未取得浏览器执行回执，请查看岗位卡' }

export function eligibleApplicationAction(name: ApplicationIntent['action'], batch: Batch, job: Batch['jobs'][number]) {
  if (batch.state === 'cancelled' || batch.state === 'preview' || job.details?.receipt ||
    job.details?.attempts?.includes('submit_attempted') || job.state === 'submitted' || job.state === 'cancelled') return false
  if (job.state === 'failed') return name === 'retry' || name === 'refill'
  if (batch.state !== 'running' || name === 'retry') return false
  if (name === 'prefill_phone') return job.state === 'waiting_login'
  return true
}

function postingLink(address: string) {
  if (!URL.canParse(address)) return
  const url = new URL(address)
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return
  if (/^[\w-]+\.jobs\.feishu\.cn$/.test(url.hostname) && !url.search && !url.hash)
    url.pathname = url.pathname.replace(/^(\/[\w-]+)\/resume\/(\d+)\/apply\/?$/, '$1/position/$2/detail')
  return url.href
}

function directApplicationControl(text: string, batch: Batch, hasAttachment: boolean) {
  const compact = (value: string) => value.replace(/[\s·，,。！!？?]/g, '').toLowerCase()
  const words = text.trim().split(/\s+/)
  const links = words.filter(word => /^https?:\/\//i.test(word))
  const message = compact(links.length ? words.filter(word => !links.includes(word)).join(' ') : text)
  const resumePhrase = /^(?:(?:就在|在)这里[啊呀]?)?(?:请|帮我|你怎么不|怎么还不)?继续(?:填写|填表|投递|跑)?[啊呀吧]?$/
  const url = links.length === 1 && postingLink(links[0])
  if (links.length && !resumePhrase.test(message)) return
  const named = links.length ? batch.cards.flatMap((card, i) =>
    url && postingLink(batch.jobLinks.get(card.jobId) ?? '') === url ? [i + 1] : []) :
    batch.jobs.flatMap((job, i) => [job.company + job.title, job.company, job.title].some(name => {
    const prefix = compact(name)
    return prefix && message.startsWith(prefix) && resumePhrase.test(message.slice(prefix.length))
  }) ? [i + 1] : [])
  const resume = resumePhrase.test(message) || named.length > 0
  if (links.length && !named.length) return { positions: [], content: '未能将链接对应到本批岗位，请核对岗位链接或告诉我公司和岗位名称。' }
  const match = /^(重试|重新填写)(本次失败的岗位)?[。！!\s]*$/.exec(text.trim())
  if (!resume && (!match || hasAttachment)) return
  const action = resume ? 'continue' : match?.[1] === '重试' || match?.[2] ? 'retry' : 'refill'
  const positions = batch.jobs.flatMap((job, i) => (!named.length || named.includes(i + 1)) && eligibleApplicationAction(action, batch, job) ? [i + 1] : [])
  if (!positions.length) return { positions, content: '当前没有可' + labels[action] + '的岗位，请查看最近同步的岗位进度。' }
  if (positions.length > 1 && !match?.[2]) {
    const choices = positions.map(i => `第 ${i} 个 · ${batch.jobs[i - 1].company} · ${batch.jobs[i - 1].title}`)
    return { positions, content: '这批有多个岗位可以' + labels[action] + '。请告诉我公司、岗位名称或序号。\n\n' + choices.join('\n') }
  }
  const intent: ApplicationIntent = { action: positions.every(i => batch.jobs[i - 1].state === 'failed') ? 'retry' : action, positions }
  return { positions, intent }
}

export function createApplicationChat(storage: LearningStorage) {
  const db = storage.db
  db.exec(`CREATE TABLE IF NOT EXISTS official_chat_commands (
    answer_id INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
    command_id TEXT NOT NULL UNIQUE, job_ids TEXT NOT NULL, settled INTEGER NOT NULL DEFAULT 0)`)
  function settle(sessionId: number, receipt: z.infer<typeof commandReceipt>) {
    const row = db.prepare(`SELECT c.* FROM official_chat_commands c JOIN messages m ON m.id=c.answer_id
      WHERE m.session_id=? AND c.command_id=?`).get(sessionId, receipt.id) as { answer_id: number; job_ids: string; settled: number } | undefined
    if (!row || JSON.stringify(receipt.results.map(r => r.jobId)) !== row.job_ids) return false
    if (row.settled) return true
    const reply = db.prepare("SELECT id,application_cards FROM messages WHERE reply_to_id=? AND session_id=? AND role='ai'").get(row.answer_id, sessionId)
    if (!reply) return false
    const cards = JSON.parse(String(reply.application_cards || '[]')) as Batch['cards']
    const lines = receipt.results.map(item => {
      const card = cards.find(card => card.jobId === item.jobId)
      const job = card?.label.split(' · ').slice(0, -1).join(' · ') || item.jobId
      if (card && item.status === 'observed') card.label = job + ' · ' + states[item.state!]
      const outcome = item.status === 'observed' ? (item.monitoringRestored ? '已恢复原批次监听，' : '') + states[item.state!] + (item.contactStatus ? '，' + contacts[item.contactStatus] : '') : outcomes[item.status]
      return job + '：' + outcome
    })
    db.exec('BEGIN IMMEDIATE')
    try {
      if (db.prepare('UPDATE official_chat_commands SET settled=1 WHERE command_id=? AND settled=0').run(receipt.id).changes)
        db.prepare("UPDATE messages SET content=replace(content, '，等待浏览器执行回执。', '。') || ?, application_cards=? WHERE id=?")
          .run('\n\n浏览器执行结果\n' + lines.join('\n'), JSON.stringify(cards), reply.id)
      db.exec('COMMIT')
    } catch (error) { db.exec('ROLLBACK'); throw error }
    return true
  }

  async function answer(owner: string, uuid: string, turn: SavedChatTurn, mode: number, res: Response,
    resolveModel: () => Promise<MainModel | undefined>, invoke: typeof invokeChatAgent) {
    const { answer: question } = turn
    const batch = applicationOverview(storage, owner, uuid, question.content)
    if (!batch) throw new Error('投递会话不存在。')
    const cards = [...batch.cards]
    let issued: ApplicationCommand | undefined
    await runSavedChatTurn(storage, turn, { res, mode, applicationCards: cards, afterSave: () => {
      if (issued) writeSseEvent(res, { applicationCommand: issued })
    } }, async stream => {
      // Retain the original action receipt when regenerating text, including after
      // an interrupted delivery. One saved user turn can issue only one command.
      if (db.prepare('SELECT 1 FROM official_chat_commands WHERE answer_id=?').get(question.id)) {
        const previous = turn.previous
        const content = previous?.content ?? '这条指令已经记录，执行结果请核对岗位卡。'
        if (previous?.application_cards) cards.splice(0, cards.length, ...JSON.parse(previous.application_cards))
        writeSseEvent(res, { applicationCards: cards, content })
        return { fullContent: content, reasoningContent: '' }
      }
      let intent: ApplicationIntent | undefined
      let content = ''
      const attachments = storage.recentChatAttachments(question.session_id, question.id).get(question.id)?.attachments
      const direct = directApplicationControl(question.content, batch, Boolean(attachments?.length))
      if (direct) {
        intent = direct.intent
        content = direct.content ?? ''
        if (direct.positions.length) cards.splice(0, cards.length, ...direct.positions.map(i => batch.cards[i - 1]))
      } else if (!batch.cards.length) content = '当前没有符合这次查询的岗位。'
      else if (batch.scope && !attachments?.length) {
        content = batch.scope === 'attention' ? `有 ${cards.length} 个岗位需要你处理。` : `已查到 ${cards.length} 个岗位的进度。`
        content += '\n' + cards.map(card => '· ' + card.label).join('\n')
      }
      else {
        try {
          const config = await resolveModel()
          const provider = config && modelProvider(config)
          if (!config || !provider) throw new Error('configuration')
          const history = storage.messages(question.session_id).filter(m => m.id < question.id).slice(-8)
            .map(m => m.role === 'user' ? new HumanMessage(m.content) : new AIMessage(m.content))
          const result = await invoke({ provider, apiKey: config.apiKey, modelName: config.model || getModelByMode(provider, mode),
            turnStream: { signal: AbortSignal.any([stream.signal, AbortSignal.timeout(30_000)]), checkpoint: () => {} },
            mode, res, userMessage: question.content, userAttachments: attachments, chatHistory: history,
            application: { state: batch.state, jobs: batch.jobs }, applicationTools: {
              select(positions) {
                if (positions.every(i => batch.cards[i - 1])) cards.splice(0, cards.length, ...[...new Set(positions)].map(i => batch.cards[i - 1]))
              },
              ...(!attachments?.length && !turn.generationId && { propose(input: ApplicationIntent) {
                const parsed = applicationIntent.safeParse(input)
                if (!parsed.success || intent || !parsed.data.positions.every(i => batch.cards[i - 1])) return false
                intent = parsed.data
                return true
              } }),
            } })
          if (result.incomplete || !result.fullContent.trim()) throw new Error('incomplete')
          content = result.fullContent
        } catch (error) {
          intent = undefined
          cards.splice(0, cards.length, ...batch.cards)
          const explanation = error instanceof ModelSettingsError ? error.message : '主模型暂时无法处理这条消息。'
          content = explanation + '最近同步的岗位进度如下。'
        }
      }
      stream.signal.throwIfAborted()
      if (intent) {
        const { action, positions } = intent
        const targets = [...new Set(positions)].map(i => batch.cards[i - 1])
        cards.splice(0, cards.length, ...targets)
        const latest = applicationOverview(storage, owner, uuid, '')
        const expected = [...new Set(positions)].map(i => ({ state: batch.jobs[i - 1].state, attempt: batch.jobs[i - 1].details?.attempt ?? 0 }))
        const valid = latest && targets.length && targets.every((card, i) => {
          const index = latest.cards.findIndex(row => row.jobId === card.jobId)
          return index >= 0 && latest.jobs[index].state === expected[i].state && (latest.jobs[index].details?.attempt ?? 0) === expected[i].attempt && eligibleApplicationAction(action, latest, latest.jobs[index])
        })
        if (turn.generationId) content = '已重新读取岗位状态。重新生成回复不会再次执行操作。'
        else if (!valid) content = '当前岗位步骤不支持这项操作，请查看对应岗位卡。'
        else {
          const command = { id: randomUUID(), action, jobIds: targets.map(card => card.jobId), expected }
          if (db.prepare('INSERT OR IGNORE INTO official_chat_commands(answer_id,command_id,job_ids) VALUES(?,?,?)')
            .run(question.id, command.id, JSON.stringify(command.jobIds)).changes) issued = command
          content = issued ? '已收到' + labels[action] + '指令，等待浏览器执行回执。' : '这条指令已经处理，请查看岗位卡。'
        }
      }
      writeSseEvent(res, { applicationCards: cards, content, replace: true })
      return { fullContent: content, reasoningContent: '' }
    })
  }
  return { answer, settle }
}
