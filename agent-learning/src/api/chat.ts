import httpInstance from "@learning/utils/http"
import { ChatStreamError, streamChat } from "./chat-stream"
import type { ChatModelSelection } from './model-settings'
import type { ChatApplicationCard, ChatApplicationCommand, ChatAttachment } from '@learning/types/chat'

type ChatSessionKey = string | number

const buildSessionPayload = (session: ChatSessionKey | null) => {
  if (session === null) return { session_id: null }
  return typeof session === 'string'
    ? { session_uuid: session }
    : { session_id: session }
}

function progressiveReply(onMessage: (content: string) => void, signal?: AbortSignal) {
  const segmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : undefined
  let content = ''
  let visibleLength = 0
  let lastGraphemeStart = 0
  let segmentedThrough = 0
  let segments: Iterator<string> | undefined
  let frame: number | undefined
  let drained: (() => void) | undefined
  let stopStep = 0

  function* graphemes(text: string) {
    if (!segmenter) { yield* text; return }
    for (const part of segmenter.segment(text)) yield part.segment
  }

  function segmentPending() {
    segmentedThrough = content.length
    return graphemes(content.slice(visibleLength))
  }

  function schedule() {
    if (frame !== undefined) return
    if (document.hidden) showNext()
    else frame = requestAnimationFrame(showNext)
  }

  function showNext() {
    frame = undefined
    if (visibleLength === content.length) {
      drained?.()
      return
    }
    if (document.hidden) {
      visibleLength = content.length
      lastGraphemeStart = segmenter?.segment(content).containing(visibleLength - 1)?.index ?? visibleLength
    } else {
      const backlog = content.length - visibleLength
      const step = Math.max(stopStep, visibleLength === 0 ? 1 : Math.min(6, Math.ceil(backlog / 48)))
      for (let count = 0; count < step && visibleLength < content.length; count++) {
        if (!segments || visibleLength >= segmentedThrough) segments = segmentPending()
        let next = segments.next()
        // A new delta can extend the last grapheme in the queued text.
        if (!next.done && segmentedThrough < content.length && visibleLength + next.value.length === segmentedThrough) {
          segments = segmentPending()
          next = segments.next()
        }
        if (next.done) break
        lastGraphemeStart = visibleLength
        visibleLength += next.value.length
      }
    }
    onMessage(content.slice(0, visibleLength))
    // Resolve after the final visible frame, even when [DONE] arrived with a large delta.
    if (document.hidden) drained?.()
    else schedule()
  }

  function onVisibilityChange() {
    if (!document.hidden || frame === undefined) return
    cancelAnimationFrame(frame)
    showNext()
  }

  document.addEventListener('visibilitychange', onVisibilityChange)
  return {
    get pending() { return visibleLength < content.length },
    append(delta: string, replace: boolean) {
      if (signal?.aborted) return
      if (replace) {
        content = delta
        visibleLength = 0
        lastGraphemeStart = 0
        segmentedThrough = 0
        segments = undefined
        onMessage('')
      } else {
        const previousLength = content.length
        content += delta
        // Later bytes can extend a grapheme that was already painted in an earlier frame.
        if (segmenter && visibleLength === previousLength && lastGraphemeStart < visibleLength) {
          const joined = segmenter.segment(content.slice(lastGraphemeStart)).containing(0)
          if (joined && lastGraphemeStart + joined.segment.length > visibleLength) {
            visibleLength = lastGraphemeStart
            segments = undefined
          }
        }
      }
      schedule()
    },
    async finish() {
      const remaining = content.length - visibleLength
      if (remaining > 0) {
        // Keep the normal cadence for short replies and bound a large post-stop backlog.
        if (signal?.aborted && remaining > 2_048) stopStep = Math.ceil(remaining / 100)
        await new Promise<void>(resolve => { drained = resolve })
      }
      return content
    },
    dispose() {
      if (frame !== undefined) cancelAnimationFrame(frame)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    },
  }
}

// // 调用 AI 大模型（非流式，兼容旧接口）
// export const callChatAPI = (mode: number, userMessage: string) => {
//   return httpInstance({
//     url: '/chat/call',
//     method: 'post',
//     data: {
//       mode,
//       userMessage
//     }
//   })
// }


// 流式调用 AI 大模型（SSE）
export const callChatStreamAPI = async (
  mode: number,
  userMessage: string,
  session: ChatSessionKey | null,
  onMessage: (content: string) => void,
  onSearching?: (query: string) => void, // 搜索状态
  onSources?: (sources: Array<{ title: string, url: string }>) => void, // 搜索来源
  onError?: (error: string) => void,
  _retried: boolean = false, // 默认第一次是 false
  signal?: AbortSignal,
  studyAction?: 'diagnose',
  onStudyStatus?: (status: 'diagnosing' | 'practicing') => void,
  answerId?: number,
  modelSelection?: ChatModelSelection,
  onFinishing?: () => void,
  ordinary?: { attemptId: string; generationRequestId?: string },
  onApplicationCards?: (cards: ChatApplicationCard[]) => void,
  onApplicationCommand?: (command: ChatApplicationCommand) => void,
): Promise<string> => {
  const output = progressiveReply(onMessage, signal)
  const finish = () => {
    if (output.pending) onFinishing?.()
    return output.finish()
  }
  try {
    await streamChat({ mode, userMessage, ...buildSessionPayload(session), studyAction, answerId, modelSelection, attemptId: ordinary?.attemptId,
      ...(ordinary?.generationRequestId && { regenerate: true, generationRequestId: ordinary.generationRequestId }) }, event => {
      if (typeof event.content === 'string') output.append(event.content, Boolean(event.replace))
      if (event.status === 'diagnosing' || event.status === 'practicing') onStudyStatus?.(event.status)
      if (event.status === 'searching') onSearching?.(event.query || '')
      if (event.status === 'reading') onSearching?.('正在读取网页...')
      if (event.sources) onSources?.(event.sources)
      if (Array.isArray(event.applicationCards)) onApplicationCards?.(event.applicationCards)
      if (event.applicationCommand) onApplicationCommand?.(event.applicationCommand)
    }, signal)
    const result = await finish()
    if (ordinary && !result.trim() && !signal?.aborted) throw new ChatStreamError('模型没有返回正文。', 502, undefined, 'empty', true)
    return result
  } catch (error) {
    if (signal?.aborted) return await finish()
    // Paint every byte received before an error, including text still queued for the next frame.
    if (output.pending) await finish()
    onError?.(error instanceof Error ? error.message : '回复失败，请重试')
    throw error
  } finally {
    output.dispose()
  }
}

// 根据 会话id 查找对应的聊天记录
export const getChatMessageAPI = (session: ChatSessionKey, signal?: AbortSignal) => {
  return httpInstance({
    url: '/chat/getMessage',
    method: 'get',
    params: buildSessionPayload(session),
    fetchOptions: { signal },
  })
}

// 删除单条 AI 聊天消息
export const deleteChatMessageAPI = (messageId: number) => {
  return httpInstance({
    url: `/chat/message/${messageId}`,
    method: 'delete'
  })
}

// 根据 文章id 查找对应的聊天记录
export const getSummaryMessageAPI = (article_id: number) => {
  return httpInstance({
    url: '/chat/getSummaryMessage',
    method: 'get',
    params: {
      article_id
    }
  })
}

// 根据场景类型获取历史会话记录
export const getHistorySessionAPI = (scene_type?: string) => {
  return httpInstance({
    url: '/chat/history',
    method: 'get',
    params: {
      scene_type
    }
  })
}

// 创建聊天记录
export const addChatMessageAPI = (data: { session_uuid?: string, session_id?: number, role: string, content: string, attachments?: ChatAttachment[], clientRequestId?: string }, signal?: AbortSignal) => {
  return httpInstance({
    url: '/chat/addMessage',
    method: 'post',
    data,
    fetchOptions: { signal },
  })
}

export const stopChatReplyAPI = (session_uuid: string, answerId: number, attemptId: string) =>
  httpInstance({ url: '/chat/stop', method: 'post', data: { session_uuid, answerId, attemptId }, fetchOptions: { signal: AbortSignal.timeout(8000) } })

// 创建聊天会话
export const addChatSessionAPI = (data: { user_id: number, session_title: string, scene_type?: string, source_id?: number, project_id?: string }) => {
  return httpInstance({
    url: '/chat/addSession',
    method: 'post',
    data
  })
}

// 删除聊天会话
export const delChatSessionAPI = (session: ChatSessionKey) => {
  return httpInstance({
    url: '/chat/delSession/' + session,
    method: 'delete',
  })
}

// 重命名聊天会话标题
export const renameChatSessionTitleAPI = (session: ChatSessionKey, title: string) => {
  return httpInstance({
    url: '/chat/renameTitle',
    method: 'post',
    data: {
      ...buildSessionPayload(session),
      title
    }
  })
}

interface PolishContentResponse {
  message: string
  data?: string | {
    content?: string
  }
}

// 简历字段润色：普通 JSON 请求，响应由 httpInstance 统一解包。
export const polishContentAPI = (content: string, fieldType: string): Promise<PolishContentResponse> => {
  return httpInstance({
    url: '/chat/polish',
    method: 'post',
    data: { content, fieldType }
  }) as unknown as Promise<PolishContentResponse>
}
