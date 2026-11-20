import type { Dispatch, MutableRefObject, SetStateAction } from 'react'
import type { IChatMessage } from '@learning/types/chat'
import type { CareerTask } from '@learning/api/career'

export type ChatStreamState = {
  isStreaming: boolean
  content: string
  isSearching?: boolean
  searchQuery?: string
  sources?: Array<{ title: string; url: string }>
  error?: string
  careerFeedback?: string
  checkingReply?: boolean
  resyncing?: boolean
  operation?: string
  careerTask?: CareerTask
  submission?: string
  submissionMessageId?: string
  retryRequest?: Record<string, unknown> & { operation: string }
}
export type ChatSessionRuntime = {
  streamBySession: Record<string, ChatStreamState>
  setStreamBySession: Dispatch<SetStateAction<Record<string, ChatStreamState>>>
  messagesBySession: Record<string, IChatMessage[]>
  setMessagesBySession: Dispatch<SetStateAction<Record<string, IChatMessage[]>>>
  abortControllerMapRef: MutableRefObject<Record<string, AbortController | undefined>>
  latestCareerTasksRef: MutableRefObject<Record<string, CareerTask>>
}

export function waitForChatRead(delay: number, signal?: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    const finish = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', finish)
      resolve()
    }
    const timer = setTimeout(finish, delay)
    if (signal?.aborted) finish()
    else signal?.addEventListener('abort', finish, { once: true })
  })
}

/** Startup can recover a single lost GET independently for the session list, task or messages. */
export async function retryChatRead<T>(read: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  try { return await read() } catch (error) {
    if (!(error instanceof Error)) throw error
    const { status, response } = error as Error & { status?: number; response?: { status?: number } }
    const httpStatus = status ?? response?.status
    const transient = httpStatus === undefined
      ? /failed to fetch|network[ ]?error|load failed|network request failed|学习服务暂时无法连接/i.test(error.message)
      : [0, 408, 429, 500, 502, 503, 504].includes(httpStatus)
    if (!transient || signal?.aborted) throw error
    await waitForChatRead(350, signal)
    signal?.throwIfAborted()
    return read()
  }
}
