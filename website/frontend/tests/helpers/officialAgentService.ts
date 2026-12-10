import type { BrowserContext } from '@playwright/test'
import { createRequire } from 'node:module'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import type { createLearningApp as createApp } from '../../../../agent-learning/server/app'

const require = createRequire(import.meta.url)
const { createLearningApp } = require('../../../../agent-learning/server/dist/app')
const { LearningStorage } = require('../../../../agent-learning/server/dist/storage')

export const syntheticOfficialAgentOptions: Omit<Parameters<typeof createApp>[0], 'storage'> = {
  defaultModel: { provider: 'Qwen', apiKey: 'synthetic' },
  invokeApplicationDecision: async (_model, evidence) => evidence.allowed[0],
  invokeApplicationFields: async () => [],
  invokeApplicationRecovery: async () => 'manual',
  invoke: async ({ res, applicationTools }) => {
    const content = '已读取合成岗位的进度。'
    if (!applicationTools) res.end('data: ' + JSON.stringify({ content }) + '\n\ndata: [DONE]\n\n')
    return { fullContent: content, reasoningContent: '' }
  },
}

// Use the real HTTP routes, browser cookies and a fresh database for each context.
export async function useOfficialAgentService(context: BrowserContext, options: Omit<Parameters<typeof createApp>[0], 'storage'> = syntheticOfficialAgentOptions) {
  const db = new LearningStorage(':memory:')
  const server = createLearningApp({ ...options, storage: db }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
  context.once('close', () => { server.closeAllConnections(); server.close(() => db.close()) })
  await context.route('**/api/agent/**', async route => {
    const request = route.request()
    const url = new URL(request.url())
    const headers = await request.allHeaders()
    delete headers.host
    delete headers.connection
    delete headers['content-length']
    const response = await fetch(origin + url.pathname + url.search, {
      method: request.method(), headers, body: request.postDataBuffer() ?? undefined,
    })
    await route.fulfill({ status: response.status, headers: Object.fromEntries(response.headers), body: Buffer.from(await response.arrayBuffer()) })
  })
}
