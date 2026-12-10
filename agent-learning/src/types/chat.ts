// chat 会话类型
export interface IChatSession {
  id?: number // 会话 id
  uuid: string // uuid
  user_id: number // 用户 id
  session_title: string // 会话标题
  scene_type: string // 场景类型
  project_id?: string | null
  career_task_id?: string | null
  source_id: number // 来源 id
  is_deleted?: number // 是否删除
  created_at?: string // 创建时间
  updated_at?: string // 更新时间
}

export interface IChatProject { id: string; name: string; kind?: string; created_at?: string; updated_at?: string }

export type ChatAttachment =
  | { kind: 'document'; name: string; text: string }
  | { kind: 'image'; name: string; dataUrl: string }

export type ChatAttachmentSummary = Pick<ChatAttachment, 'kind' | 'name'>
export type ChatApplicationCard = { jobId: string; label: string }

export type ApplicationJobState = 'queued' | 'opening' | 'waiting_form' | 'waiting_login' | 'filling' | 'needs_attention' | 'filled' | 'submitted' | 'failed' | 'cancelled'
export type ChatApplicationCommand = { id: string; action: 'retry' | 'refill' | 'skip' | 'continue' | 'prefill_phone'; jobIds: string[];
  expected: { state: ApplicationJobState; attempt: number }[] }
export type ChatApplicationResult = { jobId: string; status: 'observed' | 'unavailable' | 'busy' | 'ineligible' | 'manual_review' | 'not_run' | 'unconfirmed'; monitoringRestored?: true;
  state?: ApplicationJobState; contactStatus?: 'verified' | 'user_edit' | 'country_required' | 'missing' | 'unconfirmed' }

// chat 聊天记录类型
export interface IChatMessage {
  id?: number // 消息 id
  session_id?: number // 会话 id
  role: 'user' | 'ai' // 角色
  content: string // 消息内容
  attachments?: ChatAttachmentSummary[]
  applicationCards?: ChatApplicationCard[]
  content_type?: 'text' | 'voice' // 内容类型
  audio_url?: string | null // 语音地址 （TTS）
  thinking_mode: number // 是否深度思考 0 为否
  career_message_id?: string | null
  partial?: boolean | number
  reply_to_id?: number | null
  client_request_id?: string | null
  generation_request_id?: string | null
  reply_error_code?: string | null
  reply_retryable?: number | boolean | null
  localIssue?: { text: string; model?: boolean; previousGeneration?: string | null }
  unsentAttachments?: ChatAttachment[]
  token_usage?: number // token消耗
  created_at?: string // 创建时间
}
