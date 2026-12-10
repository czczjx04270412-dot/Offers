import type { ChatApplicationCard, ChatGenerationFailure, ChatMessage, LearningStorage } from './storage'
import type { Response } from 'express'
import type { invokeChatAgent } from './langchain/agents/chatSearchAgent'
import { endSse, setSseHeaders, writeSseEvent, modelTurnFailure, turnFailures, type TurnFailure, type TurnStream } from './langchain/utils/streamAdapter'

export const supportsSavedChat = (scene: string) => scene === 'chat' || scene === 'official-application'

export function savedTurnReply(messages: ChatMessage[], answer: ChatMessage) {
  const linked = messages.find(row => row.reply_to_id === answer.id)
  if (linked || answer.client_request_id) return linked
  // Older clients persisted user/AI rows sequentially without an explicit reply link.
  const next = messages[messages.findIndex(row => row.id === answer.id) + 1]
  return next?.role === 'ai' && !next.reply_to_id ? next : undefined
}

export const legacyChatFailure = (row: ChatMessage) => !row.reply_to_id && /^AI调用失败\s*[:：]/.test(row.content)
export const validChatRequestId = (id: unknown): id is string => typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id)

export type SavedChatTurn = { answer: ChatMessage; previous?: ChatMessage; generationId?: string; stop: AbortController }

export function sendChatFailure(res: Response, failure: ChatGenerationFailure) {
  if (failure.status && !res.headersSent) {
    res.status(failure.status).json({ code: failure.code, message: failure.message, retryable: failure.retryable })
    return
  }
  if (!res.headersSent && !res.destroyed) setSseHeaders(res)
  writeSseEvent(res, { error: failure.message, code: failure.code, retryable: failure.retryable })
  endSse(res)
}

export async function runSavedChatTurn(storage: LearningStorage, turn: SavedChatTurn, { res, mode, applicationCards, afterSave }: {
  res: Response; mode: number; applicationCards?: ChatApplicationCard[]; afterSave?: () => void
}, invoke: (stream: TurnStream) => ReturnType<typeof invokeChatAgent>) {
  const { answer, previous, generationId, stop } = turn
  const deadline = AbortSignal.timeout(180_000)
  const signal = AbortSignal.any([stop.signal, deadline])
  let replyId = previous?.id
  let checkpointAt = 0
  let savedLength = 0
  const preservePrevious = previous && !legacyChatFailure(previous)
  const save = (content: string, partial: boolean) => {
    replyId = storage.saveChatReply(answer.session_id, answer.id, replyId, content, mode, partial, generationId, applicationCards)
  }
  // Keep the previous reply visible throughout a replacement. For a new reply,
  // checkpoint the first token, disconnect, and at most once per second between them.
  const checkpoint = (content: string, force = false) => {
    if (preservePrevious || content.length === savedLength || (!force && Date.now() - checkpointAt < 1000) || !content.trim()) return
    save(content, true)
    checkpointAt = Date.now()
    savedLength = content.length
  }
  let failure: TurnFailure | undefined
  try {
    signal.throwIfAborted()
    if (applicationCards) {
      setSseHeaders(res)
      writeSseEvent(res, { applicationCards })
    }
    const result = await invoke({ signal, checkpoint })
    if (stop.signal.aborted) failure = turnFailures.stopped
    else if (signal.aborted || result.incomplete) failure = result.failure ?? turnFailures.provider
    else if (!result.fullContent.trim()) failure = turnFailures.empty
    if (failure) checkpoint(result.fullContent, true)
    else { save(result.fullContent, false); afterSave?.() }
  } catch (error) {
    failure = stop.signal.aborted ? turnFailures.stopped : modelTurnFailure(error)
  }
  if (failure) {
    storage.recordChatFailure(answer.id, failure, generationId)
    sendChatFailure(res, failure)
    return false
  }
  if (!res.headersSent && !res.destroyed) setSseHeaders(res)
  endSse(res)
  return true
}
