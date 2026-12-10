import http from '@learning/utils/http'
import { getStore, setStore } from '@learning/utils/store'

export type ModelSlot = 'main' | 'auxiliary' | 'speech'
export type ChatModelSelection = { provider: string; model: string; revision: string }
export type ChatModelChoices = ChatModelSelection & { models: string[] }
const chatPreferenceKey = 'preferred-chat-model'

export function readPreferredChatModel(): ChatModelSelection | undefined {
  try {
    const raw = getStore(chatPreferenceKey)
    if (!raw) return undefined
    const { provider, model, revision } = JSON.parse(raw)
    if (typeof provider === 'string' && typeof model === 'string' && typeof revision === 'string'
      && provider && model && revision) return { provider, model, revision }
  } catch { /* A missing or unreadable preference leaves the catalog default in effect. */ }
}

export function savePreferredChatModel(selection: ChatModelSelection) {
  try { setStore(chatPreferenceKey, JSON.stringify(selection)) }
  catch { /* Keep the current page selection when browser storage is unavailable. */ }
}

export function selectedChatModel(choices: ChatModelChoices | null, preferred?: ChatModelSelection): ChatModelSelection | undefined {
  // The API also verifies the revision and model for a send made before the first catalog read finishes.
  if (!choices) return preferred
  if (preferred && preferred.provider === choices.provider && preferred.revision === choices.revision
    && choices.models.includes(preferred.model)) return preferred
  const model = choices.models.includes(choices.model) ? choices.model : choices.models[0]
  if (choices.provider && model) return { provider: choices.provider, model, revision: choices.revision }
}

export type ModelSelection = Omit<ChatModelSelection, 'revision'> & { source: 'personal' | 'service'; baseUrl?: string; relayFamily?: string }
export type ModelSettings = {
  providers: { provider: string; models: string[]; capabilities: ['text'] }[]
  speechProvider: { provider: 'Qwen'; model: string; capabilities: ['speech-to-text'] }
  settings: Record<ModelSlot, ModelSelection | null>
}

export function readModelSettings(signal?: AbortSignal) {
  return http<ModelSettings>({ url: '/model-settings', method: 'GET', fetchOptions: { signal } })
}

export function saveModelSetting(slot: ModelSlot, input: { apiKey: string; provider?: string; baseUrl?: string; relayFamily?: string }) {
  return http<ModelSettings>({ url: `/model-settings/${slot}`, method: 'PUT', data: input })
}

export function readChatModels(refresh = false) {
  return http<ChatModelChoices>({ url: '/model-settings/chat-models', method: 'GET', params: refresh ? { refresh: '1' } : undefined })
}

export function removeModelSetting(slot: Exclude<ModelSlot, 'main'>) {
  return http<ModelSettings>({ url: `/model-settings/${slot}`, method: 'DELETE' })
}
