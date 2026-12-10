import { createSlice, type PayloadAction } from '@reduxjs/toolkit'
import type { ChatAttachment } from '@learning/types/chat'

export type ChatDraft = {
  text: string
  attachments: ChatAttachment[]
  readingId?: string
  error: string
}

type Drafts = Record<string, ChatDraft>
export const emptyChatDraft: ChatDraft = { text: '', attachments: [], error: '' }
export const sessionDraftScope = (uuid: string) => `session:${uuid}`
export const newDraftScope = (projectId: string) => projectId ? `project:${projectId}` : 'new'
const textDraftKey = 'knowvia-agent-learning:chat-draft-text'

function restoreTextDrafts(): Drafts {
  try {
    const saved: unknown = JSON.parse(sessionStorage.getItem(textDraftKey) ?? '{}')
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return {}
    const drafts: Drafts = {}
    for (const [scope, text] of Object.entries(saved)) {
      if (typeof text === 'string' && text && /^(new$|session:|project:)/.test(scope)) {
        drafts[scope] = { ...emptyChatDraft, text }
      }
    }
    return drafts
  } catch { return {} }
}

// Only unsent text is written to tab storage. Uploaded files stay in browser memory.
export function saveDraftText(drafts: Drafts) {
  try {
    const texts = Object.entries(drafts).filter(([, draft]) => draft.text).map(([scope, draft]) => [scope, draft.text])
    if (texts.length) sessionStorage.setItem(textDraftKey, JSON.stringify(Object.fromEntries(texts)))
    else sessionStorage.removeItem(textDraftKey)
  } catch { /* In-app navigation still keeps drafts when browser storage is unavailable. */ }
}

const chatDrafts = createSlice({
  name: 'chatDrafts',
  initialState: restoreTextDrafts(),
  reducers: {
    patchDraft(state, { payload }: PayloadAction<{ scope: string; patch: Partial<ChatDraft> }>) {
      const { scope, patch } = payload
      const next = { ...(state[scope] ?? emptyChatDraft), ...patch }
      if (next.text || next.attachments.length || next.readingId || next.error) state[scope] = next
      else delete state[scope]
    },
    dropDrafts(state, { payload }: PayloadAction<string[]>) {
      for (const scope of payload) delete state[scope]
    },
  },
})

export const { patchDraft, dropDrafts } = chatDrafts.actions
export default chatDrafts.reducer
