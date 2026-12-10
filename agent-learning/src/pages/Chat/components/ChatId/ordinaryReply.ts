import { ChatStreamError } from '@learning/api/chat-stream'
import type { IChatMessage } from '@learning/types/chat'
import { waitForChatRead } from '../../runtime'

type ReplyIssue = NonNullable<IChatMessage['localIssue']>
export type ReplyHistory = { data: IChatMessage[]; activeAnswerId?: number | null; activeAttemptId?: string | null }

const legacyFailure = (row: IChatMessage) => row.role === 'ai' && !row.reply_to_id && /^AI调用失败\s*[:：]/.test(row.content)

export function repliesByQuestion(messages: IChatMessage[]) {
  const replies = new Map<number, IChatMessage>()
  messages.forEach((row, index) => {
    if (row.role !== 'ai' || legacyFailure(row)) return
    const previous = messages[index - 1]
    if (row.reply_to_id) replies.set(row.reply_to_id, row)
    // Old sessions have no explicit links. Only the immediately following reply is identifiable.
    else if (previous?.role === 'user' && previous.id && !previous.client_request_id && !replies.has(previous.id)) replies.set(previous.id, row)
  })
  return replies
}

export function mergeOrdinaryMessages(server: IChatMessage[], local: IChatMessage[]) {
  const replies = repliesByQuestion(server)
  const localIssues = new Map(local.filter(item => item.localIssue).map(item => [item.id, item.localIssue]))
  const questions = new Set(server.filter(item => item.role === 'user').map(item => item.id))
  const accepted = new Set(server.filter(item => item.client_request_id).map(item => item.client_request_id))
  const messages = server.filter(message => !legacyFailure(message)).map(message => {
    if (message.role !== 'user') return message
    const issue = localIssues.get(message.id)
    if (!issue) return message
    const reply = message.id && replies.get(message.id)
    return !reply || (issue.previousGeneration !== undefined && issue.previousGeneration === (reply.generation_request_id ?? null))
      ? { ...message, localIssue: issue } : message
  })
  for (const message of local) {
    if (message.role === 'user' && (message.id ?? 0) < 0 && !accepted.has(message.client_request_id) && !questions.has(message.id)) {
      messages.push(message)
    } else if (message.role === 'ai' && message.reply_to_id && (message.id ?? 0) < 0
      && questions.has(message.reply_to_id) && !replies.has(message.reply_to_id)) {
      messages.push(message)
    }
  }
  // Regenerating an older turn can place its reply at the end of a chronological API response.
  const byQuestion = new Map(messages.filter(item => item.role === 'ai' && item.reply_to_id).map(item => [item.reply_to_id, item]))
  return messages.flatMap(item => {
    if (item.role === 'ai' && item.reply_to_id && questions.has(item.reply_to_id)) return []
    const reply = item.role === 'user' && item.id ? byQuestion.get(item.id) : undefined
    return reply ? [item, reply] : [item]
  })
}

export function issueForCode(code: string | null | undefined): ReplyIssue {
  switch (code) {
    case 'configuration': return { text: '模型配置需要更新，请检查模型设置或重新选择聊天模型。', model: true }
    case 'stopped': return { text: '已停止生成。' }
    case 'empty': return { text: '模型没有返回正文，可以重试这条回复。' }
    case 'busy': return { text: '这段对话仍在处理上一条请求，可以稍后再试。' }
    case 'invalid_request': return { text: '这次请求无法完成，请检查问题、附件或所选模型。' }
    default: return { text: '暂时没有收到完整回复，可以重试。' }
  }
}

function problem(error: unknown): ReplyIssue {
  if (!(error instanceof ChatStreamError)) return { text: '暂时无法连接学习服务，请检查网络后重试。' }
  const model = error.code === 'configuration' || /模型.{0,20}(配置|选择|列表|密钥|支持图片)|密钥/.test(error.message)
  return { text: error.message, model }
}

function canRetry(error: unknown) {
  if (error instanceof ChatStreamError) {
    if (error.retryable !== undefined) return error.retryable
    if (['configuration', 'partial', 'stopped', 'invalid_request'].includes(error.code ?? '')) return false
    return [0, 408, 429, 500, 502, 503, 504].includes(error.status) || error.code === 'busy'
  }
  return error instanceof TypeError || (error instanceof Error && /network|failed to fetch|无法连接|timeout/i.test(error.message))
}

type RecoveryOptions = {
  answerId: number
  signal: AbortSignal
  generationRequestId?: string
  checkFirst?: boolean
  send: () => Promise<string>
  received: () => string
  read: () => Promise<ReplyHistory>
  reconnecting: (value: boolean) => void
}
type Outcome = { content?: string; partial?: boolean; issue?: ReplyIssue; history?: IChatMessage[] }

export async function recoverOrdinaryReply(options: RecoveryOptions): Promise<Outcome> {
  const { answerId, signal, generationRequestId } = options
  const stopped = (): Outcome => ({ content: options.received(), partial: true, issue: issueForCode('stopped') })
  const reconcile = async () => {
    options.reconnecting(true)
    const deadline = Date.now() + 10_000
    let snapshot = await options.read()
    while (snapshot.activeAnswerId === answerId && !signal.aborted && Date.now() < deadline) {
      await waitForChatRead(650, signal)
      signal.throwIfAborted()
      snapshot = await options.read()
    }
    const question = snapshot.data.find(message => message.role === 'user' && message.id === answerId)
    const reply = repliesByQuestion(snapshot.data).get(answerId)
    return { question, reply, busy: Boolean(snapshot.activeAnswerId), history: snapshot.data }
  }
  if (options.checkFirst) {
    try {
      const check = await reconcile()
      if (check.busy) return { issue: issueForCode('busy'), history: check.history }
      if (!check.question) return { issue: { text: '原问题已变更，请重新读取对话。' } }
      if (check.reply?.content.trim() && !generationRequestId) return { history: check.history }
    } catch { return signal.aborted ? stopped() : { issue: { text: '暂时无法核对这条回复，请联网后重试。' } } }
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    if (signal.aborted) return stopped()
    options.reconnecting(false)
    try {
      const content = await options.send()
      return signal.aborted ? stopped() : { content }
    } catch (error) {
      if (signal.aborted) return stopped()
      const content = options.received()
      let issue = problem(error)
      try {
        const { reply, question, busy, history } = await reconcile()
        if (signal.aborted) return stopped()
        if (reply?.content.trim() && (!generationRequestId || reply.generation_request_id === generationRequestId)) return { history }
        if (reply && generationRequestId) issue = { ...issue, previousGeneration: reply.generation_request_id ?? null }
        // A partial answer, an unknown outcome or another in-flight request always needs a user decision.
        if (attempt === 0 && question && !busy && !content.trim() && !reply?.content.trim()
          && question.reply_retryable !== false && question.reply_retryable !== 0 && canRetry(error) && !generationRequestId) {
          await waitForChatRead(350, signal)
          continue
        }
      } catch { /* Keep received text and the original error when the service cannot be reached. */ }
      return signal.aborted ? stopped() : { content, partial: true, issue }
    }
  }
  return { issue: issueForCode('provider') }
}
