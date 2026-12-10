import type { Dispatch, MutableRefObject, SetStateAction } from 'react'
import type { ChatApplicationCard, ChatAttachment, IChatMessage } from '@learning/types/chat'
import type { CareerTask } from '@learning/api/career'
import type { ChatModelSelection } from '@learning/api/model-settings'

export type QueuedChatMessage = {
  requestId: string
  content: string
  mode: number
  modelSelection?: ChatModelSelection
  attachments: ChatAttachment[]
  failure?: string
  waitedForTurn?: boolean
}

export type ChatStreamState = {
  isStreaming: boolean
  content: string
  finishing?: boolean
  hasPrivateAttachments?: boolean
  studyStatus?: 'diagnosing' | 'practicing'
  isSearching?: boolean
  searchQuery?: string
  sources?: Array<{ title: string; url: string }>
  applicationCards?: ChatApplicationCard[]
  error?: string
  careerFeedback?: string
  checkingReply?: boolean
  answerId?: number
  ordinary?: boolean
  generationRequestId?: string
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
export async function retryChatRead<T>(read: () => Promise<T>, signal?: AbortSignal, retries = 1): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    signal?.throwIfAborted()
    try { return await read() } catch (error) {
      if (!(error instanceof Error) || attempt >= retries || signal?.aborted) throw error
      const { status, response } = error as Error & { status?: number; response?: { status?: number } }
      const httpStatus = status ?? response?.status
      const transient = httpStatus === undefined
        ? /failed to fetch|network[ ]?error|load failed|network request failed|学习服务暂时无法连接|官网填写助手连接超时/i.test(error.message)
        : [0, 408, 429, 500, 502, 503, 504].includes(httpStatus)
      if (!transient) throw error
      await waitForChatRead(350 * (attempt + 1), signal)
    }
  }
}
