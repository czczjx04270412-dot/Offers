import { Router } from 'express'
import { createHash, createHmac, randomBytes } from 'node:crypto'
import { z } from 'zod'
import type { LearningStorage } from './storage'
import {
  canonicalOfficialModelId, extractModelIdsFromResponse, getModelByMode, getProviderModelsEndpoint, getTextModelCatalog,
  isCurrentGptModel, isOlderGptModel, officialTextModels, relayTextModels, resolveProviderConfig, type ProviderConfig,
} from './utils/aiProvider'
import { decryptModelApiKey, encryptModelApiKey } from './utils/modelSecret'
import { fetchRelayCatalog, relayBaseUrl } from './langchain/models/relayTransport'

export type MainModel = { provider: string; apiKey: string; model?: string; baseUrl?: string }
export function modelProvider(config: MainModel): ProviderConfig | null {
  if (config.provider !== 'Relay') return resolveProviderConfig(config.provider)
  const baseUrl = config.baseUrl && relayBaseUrl(config.baseUrl)
  return baseUrl && config.model ? { canonicalName: 'Relay', apiStyle: 'openai', baseUrl: `${baseUrl}/chat/completions`,
    models: { default: config.model, reasoning: config.model } } : null
}

export class ModelSettingsError extends Error {
  constructor(readonly status: number, message: string) { super(message) }
}

const speech = { provider: 'Qwen', model: 'paraformer-realtime-v2', capabilities: ['speech-to-text'] as const }
const slotSchema = z.enum(['main', 'auxiliary', 'speech'])
type ModelSlot = z.infer<typeof slotSchema>
const optionalSlotSchema = z.enum(['auxiliary', 'speech'])
const apiKey = z.string().trim().min(12).max(500).regex(/^[\x21-\x7E]+$/)
const providerName = z.string().trim().min(1).max(50)
const modelId = z.string().trim().min(1).max(200).regex(/^[\w./:+@-]+$/)
const textInput = z.object({ provider: providerName, apiKey }).strict()
const relayInput = textInput.extend({ provider: z.literal('Relay'), baseUrl: z.string().trim().max(1000), relayFamily: providerName })
export const chatModelSelection = z.object({ provider: providerName, model: modelId, revision: z.string().regex(/^[a-f0-9]{64}$/) }).strict()
const speechInput = z.object({ apiKey }).strict()

function publicConfig(config: { provider: string; model?: string; models?: string; baseUrl?: string | null; relayFamily?: string | null } | undefined, source: 'personal' | 'service') {
  if (config?.provider === 'Relay' && config.model && config.baseUrl) {
    const family = resolveProviderConfig(config.relayFamily ?? '')
    let model = config.model
    if (family?.canonicalName === 'OpenAI' && !isCurrentGptModel(model)) {
      model = relayTextModels(family, JSON.parse(config.models || '[]'))[0] ?? ''
    } else if (isOlderGptModel(model)) {
      model = (JSON.parse(config.models || '[]') as string[]).find(id => !isOlderGptModel(id)) ?? ''
    }
    return { provider: 'Relay', model, source, baseUrl: config.baseUrl, ...(config.relayFamily && { relayFamily: config.relayFamily }) }
  }
  const provider = config && resolveProviderConfig(config.provider)
  if (!provider) return null
  let model = config?.model ? canonicalOfficialModelId(provider, config.model) : getModelByMode(provider, 0)
  if (provider.canonicalName === 'OpenAI' && !isCurrentGptModel(model)) {
    model = officialTextModels(provider, JSON.parse(config?.models || '[]'))[0] ?? getModelByMode(provider, 0)
  }
  return { provider: provider.canonicalName, model, source }
}

export function createModelSettings(storage: LearningStorage, defaultModel?: MainModel, fetchCatalog?: typeof fetch) {
  const router = Router()
  const mainMetadata = (owner: string) => publicConfig(storage.model(owner), 'personal') ?? publicConfig(defaultModel, 'service')
  const providers = [...getTextModelCatalog(), { provider: 'Relay', models: [], capabilities: ['text'] as const }]
  const updating = new Set<string>()
  // Bind service selections across restarts while keeping the credential fingerprint private.
  const revisionKey = process.env.MODEL_CONFIG_SECRET || process.env.JWT_SECRET || randomBytes(32)
  const serviceRevision = createHmac('sha256', revisionKey).update(JSON.stringify(defaultModel ?? null)).digest('hex')
  const revisionOf = (owner: string, secret?: string) => createHash('sha256').update(owner).update(secret ?? serviceRevision).digest('hex')

  async function updateSlot<T>(owner: string, slot: ModelSlot, update: () => T | Promise<T>): Promise<T> {
    const identity = `${owner}:${slot}`
    if (updating.has(identity)) throw new ModelSettingsError(409, '这项模型设置正在保存，请等待完成后重试。')
    updating.add(identity)
    try { return await update() } finally { updating.delete(identity) }
  }

  async function providerModels(provider: ProviderConfig, key: string, relayUrl?: string) {
    const endpoint = relayUrl ? `${relayUrl}/models` : getProviderModelsEndpoint(provider) || 'https://generativelanguage.googleapis.com/v1beta/openai/models'
    const headers: Record<string, string> = !relayUrl && provider.apiStyle === 'anthropic'
      ? { 'x-api-key': key, 'anthropic-version': '2023-06-01' }
      : { Authorization: `Bearer ${key}` }
    try {
      const readCatalog = fetchCatalog ?? (relayUrl ? fetchRelayCatalog : fetch)
      const response = await readCatalog(endpoint, { headers, redirect: 'error', signal: AbortSignal.timeout(20_000) })
      if (response.status === 401 || response.status === 403) throw new ModelSettingsError(400, '模型提供商未接受该密钥，请检查账号权限。')
      if (!response.ok) throw new Error('Provider model catalog unavailable')
      const ids = extractModelIdsFromResponse(await response.json())
      if (relayUrl) return relayTextModels(provider, ids)
      return officialTextModels(provider, ids.map(id => provider.canonicalName === 'Google' ? id.replace(/^models\//, '') : id))
    } catch (error) {
      if (error instanceof ModelSettingsError) throw error
      throw new ModelSettingsError(502, relayUrl
        ? '无法读取中转模型列表，请检查地址是否支持 OpenAI 兼容的模型列表接口。'
        : '暂时无法读取模型提供商的目录，请稍后重试。')
    }
  }

  function configOf(owner: string): MainModel | undefined {
    const saved = storage.model(owner)
    if (!saved) {
      const metadata = mainMetadata(owner)
      return defaultModel && { ...defaultModel, provider: metadata?.provider ?? defaultModel.provider, model: metadata?.model ?? defaultModel.model }
    }
    return { provider: saved.provider, model: mainMetadata(owner)?.model, apiKey: decryptModelApiKey(saved.secret), baseUrl: saved.baseUrl ?? undefined }
  }

  const catalogs = new Map<string, { secret: string; models: string[]; timestamp: number }>()
  async function chatModels(owner: string, refresh = false) {
    const saved = storage.model(owner)
    const configured = mainMetadata(owner)
    const revision = revisionOf(owner, saved?.secret)
    if (!configured) return { provider: '', model: '', models: [] as string[], revision }
    const relay = configured.provider === 'Relay'
    const savedModels = saved ? JSON.parse(saved.models || '[]') as string[] : [configured.model]
    const provider = resolveProviderConfig(relay ? saved?.relayFamily ?? '' : configured.provider)
    const relayUrl = relay && saved?.baseUrl ? relayBaseUrl(saved.baseUrl) : undefined
    // Keep old relay IDs whose model family is unknown, subject to the GPT version limit.
    if (!provider || (relay && !relayUrl)) {
      return { provider: configured.provider, model: configured.model, models: savedModels.filter(id => !isOlderGptModel(id)), revision }
    }
    const credential = saved?.secret ?? 'service'
    const filterModels = relay ? relayTextModels : officialTextModels
    let models = saved || provider.canonicalName === 'OpenAI' ? filterModels(provider, savedModels) : savedModels
    const cached = catalogs.get(owner)
    if (cached?.secret === credential) models = cached.models
    if ((refresh || !models.length) && !(cached?.secret === credential && Date.now() - cached.timestamp < 30_000)) {
      try {
        const key = saved ? decryptModelApiKey(saved.secret) : defaultModel!.apiKey
        models = await providerModels(provider, key, relayUrl)
        catalogs.set(owner, { secret: credential, models, timestamp: Date.now() })
      } catch (error) { if (!models.length || refresh) throw error }
    }
    return { provider: configured.provider, model: models.includes(configured.model) ? configured.model : models[0] ?? '', models, revision }
  }

  async function saveTextModel(owner: string, slot: 'main' | 'auxiliary', provider: ProviderConfig, key: string, baseUrl?: string) {
    const models = await providerModels(provider, key, baseUrl)
    const preferred = getModelByMode(provider, 0)
    const chosen = models.includes(preferred) ? preferred : models[0]
    if (!chosen) throw new ModelSettingsError(400, baseUrl
      ? '这个中转没有所选厂商的可用对话模型，请检查模型厂商和账号权限。'
      : '此密钥的模型目录中没有可用的文本模型。')
    const secret = encryptModelApiKey(key)
    const name = baseUrl ? 'Relay' : provider.canonicalName
    const relayFamily = baseUrl ? provider.canonicalName : undefined
    if (slot === 'main') {
      storage.saveModel(owner, name, chosen, secret, models, baseUrl, relayFamily)
      catalogs.delete(owner)
    } else storage.saveOptionalModel(owner, slot, { provider: name, model: chosen, secret, models: JSON.stringify(models), baseUrl, relayFamily })
  }

  function snapshot(owner: string) {
    return {
      providers,
      speechProvider: speech,
      settings: {
        main: mainMetadata(owner),
        auxiliary: publicConfig(storage.optionalModel(owner, 'auxiliary'), 'personal'),
        speech: publicConfig(storage.optionalModel(owner, 'speech'), 'personal'),
      },
    }
  }

  router.use((req, res, next) => {
    if (req.get('sec-fetch-site') === 'cross-site' || (!['GET', 'HEAD'].includes(req.method) && !req.get('origin'))) {
      next(new ModelSettingsError(403, '请在 Knowvia 工作台操作。'))
      return
    }
    next()
  })
  router.get('/', (_req, res) => res.json(snapshot(res.locals.owner)))
  router.get('/chat-models', async (req, res, next) => {
    try { res.json(await chatModels(res.locals.owner, req.query.refresh === '1')) } catch (error) { next(error) }
  })
  router.put('/:slot', async (req, res, next) => {
    try {
      const parsedSlot = slotSchema.safeParse(req.params.slot)
      if (!parsedSlot.success) throw new ModelSettingsError(400, '模型配置项无效。')
      const slot = parsedSlot.data
      const owner = res.locals.owner as string
      await updateSlot(owner, slot, async () => {
        if (slot === 'speech') {
          const input = speechInput.safeParse(req.body)
          if (!input.success) throw new ModelSettingsError(400, '请输入有效的千问语音识别密钥。')
          storage.saveOptionalModel(owner, slot, { ...speech, secret: encryptModelApiKey(input.data.apiKey) })
          return
        }
        if (req.body?.provider === 'Relay') {
          const input = relayInput.safeParse(req.body)
          const baseUrl = input.success && relayBaseUrl(input.data.baseUrl)
          const provider = input.success && resolveProviderConfig(input.data.relayFamily)
          if (!input.success || !baseUrl || !provider) throw new ModelSettingsError(400, '请选择模型厂商，并填写公网 HTTPS 中转地址和密钥。')
          await saveTextModel(owner, slot, provider, input.data.apiKey, baseUrl)
          return
        }
        const input = textInput.safeParse(req.body)
        if (!input.success) throw new ModelSettingsError(400, '请检查供应商和密钥。')
        const provider = resolveProviderConfig(input.data.provider)
        if (!provider) throw new ModelSettingsError(400, '请选择支持的模型供应商。')
        await saveTextModel(owner, slot, provider, input.data.apiKey)
      })
      res.json(snapshot(owner))
    } catch (error) { next(error) }
  })
  router.delete('/:slot', async (req, res, next) => {
    try {
      const slot = optionalSlotSchema.safeParse(req.params.slot)
      if (!slot.success) throw new ModelSettingsError(400, '只能移除辅助模型或语音识别配置。')
      const owner = res.locals.owner as string
      await updateSlot(owner, slot.data, () => storage.deleteOptionalModel(owner, slot.data))
      res.json(snapshot(owner))
    } catch (error) { next(error) }
  })

  return {
    router,
    chatModels,
    resolveMain: configOf,
    resolveAuxiliary(owner: string): MainModel | undefined {
      const saved = storage.optionalModel(owner, 'auxiliary')
      if (!saved) return undefined
      return { provider: saved.provider, model: publicConfig(saved, 'personal')?.model, baseUrl: saved.baseUrl ?? undefined, apiKey: decryptModelApiKey(saved.secret) }
    },
    async resolveChatSelection(owner: string, selection: unknown) {
      const requested = chatModelSelection.safeParse(selection)
      const credential = storage.model(owner)?.secret
      const current = configOf(owner)
      if (!requested.success || !current || requested.data.provider !== current.provider || requested.data.revision !== revisionOf(owner, credential))
        throw new ModelSettingsError(409, '模型配置已变化，请重新选择。')
      const available = await chatModels(owner)
      if (available.revision !== requested.data.revision || storage.model(owner)?.secret !== credential)
        throw new ModelSettingsError(409, '模型配置已变化，请重新选择。')
      const provider = resolveProviderConfig(current.provider)
      const model = provider ? canonicalOfficialModelId(provider, requested.data.model) : requested.data.model
      if (!available.models.includes(model)) throw new ModelSettingsError(409, '所选模型不可用，请刷新模型列表。')
      return { ...current, model }
    },
  }
}
