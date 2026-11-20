import { ensureLearningSession } from '@learning/utils/http'
import { ChatStreamError, streamChat } from './chat-stream'
import type { CareerTask, CareerCreateRequest, CareerSnapshotInput } from '../../server/career-types'

export type { CareerTask, CareerTaskSummary, CareerDraft, CareerStatus } from '../../server/career-types'

export class CareerRequestError extends Error {
  status: number
  current?: CareerTask
  code?: string
  constructor(message: string, status: number, current?: CareerTask, code?: string) {
    super(message)
    this.status = status
    this.current = current
    this.code = code
  }
}

async function request<T>(path: string, data?: unknown, signal?: AbortSignal): Promise<T> {
  try {
    await ensureLearningSession()
    signal?.throwIfAborted()
    const response = await fetch('/api/agent/career/tasks' + path, {
      method: data === undefined ? 'GET' : 'POST', credentials: 'same-origin', signal,
      headers: { 'Content-Type': 'application/json' },
      body: data === undefined ? undefined : JSON.stringify(data),
    })
    const value = await response.json().catch(() => null)
    if (!response.ok) throw new CareerRequestError(value?.message || '岗位适配任务暂时无法连接，请重试。', response.status, value?.current, value?.code)
    if (!value || !('data' in value)) throw new Error('任务数据不完整，请重新加载。')
    return value.data as T
  } catch (error) {
    if (!signal?.aborted && error instanceof Error && /failed to fetch|network\s?error|load failed|network request failed/i.test(error.message)) {
      throw new CareerRequestError('暂时连接不上学习助手。请检查网络后重新加载，或稍后重试。', 0)
    }
    throw error
  }
}

export const getCareerTask = (id: string, signal?: AbortSignal) => request<CareerTask>(`/${encodeURIComponent(id)}`, undefined, signal)
export const createCareerTask = (data: CareerCreateRequest | (CareerSnapshotInput & { mode: 'general' }), signal?: AbortSignal) => request<CareerTask>('', data, signal)

export type CareerOperation = 'start' | 'direction' | 'turn' | 'confirm' | 'reassess' | 'finish' | 'learning'
export type CareerStreamRequest = Record<string, unknown> & { operation: CareerOperation; revision: number; requestId: string }

export async function streamCareerOperation(sessionUuid: string, data: CareerStreamRequest, callbacks: {
  onContent: (content: string) => void
  onTask: (task: CareerTask) => void
  onCheckingReply?: () => void
}, signal?: AbortSignal): Promise<CareerTask> {
  let result: CareerTask | undefined
  let content = ''
  await streamChat({ session_uuid: sessionUuid, mode: data.mode || 0, career: data }, event => {
    if (event.accepted) callbacks.onTask(event.accepted as CareerTask)
    if (event.status === 'checking_reply') { content = ''; callbacks.onCheckingReply?.() }
    if (event.content) { content += event.content; callbacks.onContent(content) }
    if (event.current) callbacks.onTask(event.current as CareerTask)
    if (event.task) { result = event.task as CareerTask; callbacks.onTask(result) }
  }, signal)
  if (!result) throw new ChatStreamError('回复传输未完成', 0)
  return result
}
