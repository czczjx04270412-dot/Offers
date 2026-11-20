import { ensureLearningSession } from '@learning/utils/http'

export type ChatStreamEvent = {
  content?: string
  error?: string
  status?: string
  query?: string
  sources?: Array<{ title: string; url: string }>
  [key: string]: unknown
}

export class ChatStreamError extends Error {
  status: number
  current?: unknown
  code?: string
  constructor(message: string, status: number, current?: unknown, code?: string) {
    super(message)
    this.status = status
    this.current = current
    this.code = code
  }
}

/** One transport for every Agent Learning chat scene. Content callbacks receive accumulated text. */
export async function streamChat(
  payload: Record<string, unknown>,
  onEvent: (event: ChatStreamEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  await ensureLearningSession()
  signal?.throwIfAborted()
  const response = await fetch('/api/agent/chat/call', {
    method: 'POST', credentials: 'same-origin', signal,
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    body: JSON.stringify(payload),
  })
  if (!response.ok) {
    const value = await response.json().catch(() => null)
    throw new ChatStreamError(value?.message || '请求失败，请重试', response.status, value?.current, value?.code)
  }
  if (!response.body) throw new ChatStreamError('无法获取响应流', 0)
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  const consume = (block: string): boolean => {
    const data = block.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n')
    if (!data) return false
    if (data.trim() === '[DONE]') return true
    let event: ChatStreamEvent
    try { event = JSON.parse(data) } catch { throw new Error('回复数据不完整，请重试') }
    onEvent(event)
    if (event.error) throw new ChatStreamError(event.error, 502, event.current, typeof event.code === 'string' ? event.code : undefined)
    return false
  }
  try {
    while (true) {
      const { done, value } = await reader.read()
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true })
      // Normalize only complete delimiters, including CR/LF split between network chunks.
      let delimiter: RegExpExecArray | null
      while ((delimiter = /\r?\n\r?\n/.exec(buffer))) {
        const block = buffer.slice(0, delimiter.index)
        buffer = buffer.slice(delimiter.index + delimiter[0].length)
        if (consume(block)) return
      }
      if (done) {
        if (buffer.trim() && consume(buffer)) return
        throw new ChatStreamError('连接已中断，可以重试这条回复', 0)
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}
