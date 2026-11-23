import httpInstance from "@learning/utils/http"
import { streamChat } from "./chat-stream"

type ChatSessionKey = string | number

const buildSessionPayload = (session: ChatSessionKey | null) => {
  if (session === null) return { session_id: null }
  return typeof session === 'string'
    ? { session_uuid: session }
    : { session_id: session }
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
): Promise<string> => {
  let fullContent = ''
  try {
    await streamChat({ mode, userMessage, ...buildSessionPayload(session), studyAction, answerId }, event => {
      if (typeof event.content === 'string') { fullContent = event.replace ? event.content : fullContent + event.content; onMessage(fullContent) }
      if (event.status === 'diagnosing' || event.status === 'practicing') onStudyStatus?.(event.status)
      if (event.status === 'searching') onSearching?.(event.query || '')
      if (event.status === 'reading') onSearching?.('正在读取网页...')
      if (event.sources) onSources?.(event.sources)
    }, signal)
  } catch (error) {
    if (signal?.aborted) return fullContent
    onError?.(error instanceof Error ? error.message : '回复失败，请重试')
    throw error
  }
  return fullContent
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
export const addChatMessageAPI = (data: { session_uuid?: string, session_id?: number, role: string, content: string }, signal?: AbortSignal) => {
  return httpInstance({
    url: '/chat/addMessage',
    method: 'post',
    data,
    fetchOptions: { signal },
  })
}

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

// 上传 ai name 和 apikey
export const uploadAiModelAPI = (name: string, apikey: string) => {
  return httpInstance({
    url: '/chat/uploadAiModel',
    method: 'post',
    data: {
      name,
      apikey
    }
  })
}

// 获取当前用户正在使用的 ai 厂商
export const getAiModelAPI = () => {
  return httpInstance({
    url: '/chat/getAiModel',
    method: 'get'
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
