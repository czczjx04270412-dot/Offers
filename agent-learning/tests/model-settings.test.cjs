const { test } = require('node:test')
const assert = require('node:assert/strict')
const { once } = require('node:events')
const { createServer } = require('node:http')
const { HumanMessage, ToolMessage } = require('@langchain/core/messages')
const { createLearningApp } = require('../server/dist/app')
const { LearningStorage } = require('../server/dist/storage')
const { decryptModelApiKey, encryptModelApiKey } = require('../server/dist/utils/modelSecret')
const { resolveProviderConfig } = require('../server/dist/utils/aiProvider')
const { createChatModel } = require('../server/dist/langchain/models/modelFactory')
const { invokeChatAgent } = require('../server/dist/langchain/agents/chatSearchAgent')

process.env.MODEL_CONFIG_SECRET = 'synthetic-model-settings-encryption'
const origin = 'http://127.0.0.1:5197'
const mainKey = 'synthetic-text-primary'
const auxiliaryKey = 'synthetic-text-auxiliary'
const speechKey = 'synthetic-voice-asr'
const mainModel = resolveProviderConfig('OpenAI').models.default
const auxiliaryModel = resolveProviderConfig('Deepseek').models.default

async function fixture(t, options = {}) {
  const storage = new LearningStorage(':memory:')
  const catalogCalls = []
  const invokeCalls = []
  const server = createLearningApp({
    storage,
    fetchModelCatalog: async (url, { headers, redirect }) => {
      const host = new URL(url).host
      catalogCalls.push({ host, redirect })
      if (host === 'api.anthropic.com') return Response.json({ data: [{ id: 'claude-haiku-5-5' }] })
      if (host === 'generativelanguage.googleapis.com') return Response.json({ data: [{ id: 'gemini-3.5-flash-lite' }] })
      if (headers.Authorization === 'Bearer synthetic-rejected-key') return new Response(null, { status: 403 })
      if (headers.Authorization === 'Bearer synthetic-catalog-down') throw new Error('catalog unavailable')
      return Response.json({ data: ['text-embedding-3-large', 'gpt-4.1-mini', 'gpt-6.2-sol', mainModel, auxiliaryModel].map(id => ({ id })) })
    },
    invoke: async ({ provider, apiKey, modelName, res }) => {
      invokeCalls.push({ provider: provider.canonicalName, apiKey, modelName })
      res.type('text/event-stream').end('data: {"content":"synthetic model reply"}\n\n')
      return { fullContent: 'synthetic model reply' }
    },
    ...options,
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
    storage.close()
  })

  function client() {
    let cookie = ''
    return async (path, method = 'GET', body, extraHeaders = {}) => {
      const response = await fetch(`http://127.0.0.1:${server.address().port}/api/agent${path}`, {
        method,
        headers: { Cookie: cookie, 'Content-Type': 'application/json', Origin: origin, ...extraHeaders },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      const setCookie = response.headers.get('set-cookie')
      if (setCookie) cookie = setCookie.split(';')[0]
      return response
    }
  }

  return { storage, catalogCalls, invokeCalls, client, request: client() }
}

test('the workbench exposes seven text providers and a main-only configuration powers Agent chat', async t => {
  const { request, catalogCalls, invokeCalls } = await fixture(t)
  assert.equal((await request('/model-settings')).status, 401)
  await request('/session')
  const empty = await (await request('/model-settings')).json()
  assert.deepEqual(empty.providers.map(item => item.provider), ['Anthropic', 'OpenAI', 'Google', 'Moonshot', 'Deepseek', 'Qwen', 'GLM', 'Relay'])
  assert.ok(empty.providers.every(item => item.capabilities.length === 1 && item.capabilities[0] === 'text'))
  assert.deepEqual(empty.speechProvider, { provider: 'Qwen', model: 'paraformer-realtime-v2', capabilities: ['speech-to-text'] })
  assert.deepEqual(empty.settings, { main: null, auxiliary: null, speech: null })

  const saved = await request('/model-settings/main', 'PUT', { provider: 'OpenAI', apiKey: mainKey })
  assert.equal(saved.status, 200)
  const json = await saved.text()
  assert.ok(!json.includes(mainKey))
  assert.deepEqual(JSON.parse(json).settings, { main: { provider: 'OpenAI', model: mainModel, source: 'personal' }, auxiliary: null, speech: null })
  const session = (await (await request('/chat/addSession', 'POST', { session_title: '合成对话' })).json()).data.session_uuid
  const reply = await request('/chat/call', 'POST', { session_uuid: session, userMessage: '你好' })
  assert.equal(reply.status, 200)
  assert.match(await reply.text(), /synthetic model reply/)
  assert.deepEqual(invokeCalls, [{ provider: 'OpenAI', apiKey: mainKey, modelName: mainModel }])
  assert.deepEqual(catalogCalls, [{ host: 'api.openai.com', redirect: 'error' }])
})

test('separate browser sessions own settings and auxiliary and voice keys are stored independently', async t => {
  const { request, client, storage, catalogCalls } = await fixture(t)
  const other = client()
  await request('/session')
  const owner = storage.db.prepare('SELECT id FROM clients').get().id
  await other('/session')
  assert.equal((await request('/model-settings/main', 'PUT', { provider: 'OpenAI', apiKey: mainKey })).status, 200)
  assert.equal((await request('/model-settings/auxiliary', 'PUT', { provider: 'Deepseek', apiKey: auxiliaryKey })).status, 200)
  assert.equal((await request('/model-settings/speech', 'PUT', { apiKey: speechKey })).status, 200)
  const main = storage.model(owner)
  const auxiliary = storage.optionalModel(owner, 'auxiliary')
  const speech = storage.optionalModel(owner, 'speech')
  assert.equal(auxiliary.model, auxiliaryModel)
  assert.equal(speech.provider, 'Qwen')
  for (const [config, key] of [[main, mainKey], [auxiliary, auxiliaryKey], [speech, speechKey]]) {
    assert.ok(!config.secret.includes(key))
    assert.equal(decryptModelApiKey(config.secret), key)
  }
  const response = await (await request('/model-settings')).text()
  for (const key of [mainKey, auxiliaryKey, speechKey]) assert.ok(!response.includes(key))
  assert.equal(catalogCalls.length, 2)
  const otherSettings = await (await other('/model-settings')).json()
  assert.deepEqual(otherSettings.settings, { main: null, auxiliary: null, speech: null })
  assert.equal((await other('/model-settings/auxiliary', 'PUT', { owner, provider: 'Deepseek', apiKey: auxiliaryKey })).status, 400)
  assert.equal((await other('/model-settings/speech', 'DELETE')).status, 200)
  assert.equal((await request('/model-settings/auxiliary', 'DELETE')).status, 200)
  assert.equal(storage.optionalModel(owner, 'auxiliary'), undefined)
  assert.deepEqual(storage.optionalModel(owner, 'speech'), speech)
  assert.deepEqual(storage.model(owner), main)
  assert.equal((await request('/model-settings/main', 'DELETE')).status, 400)
})

test('writes reject invalid origins and retired model fields without overwriting saved settings', async t => {
  const { request, catalogCalls } = await fixture(t)
  await request('/session')
  const data = { provider: 'OpenAI', apiKey: mainKey }
  assert.equal((await request('/model-settings/main', 'PUT', data, { Origin: '' })).status, 403)
  assert.equal((await request('/model-settings/main', 'PUT', data, { Origin: 'https://example.invalid' })).status, 403)
  assert.equal((await request('/model-settings/main', 'PUT', data, { 'Sec-Fetch-Site': 'cross-site' })).status, 403)
  assert.equal((await request('/model-settings/main', 'PUT', { ...data, model: mainModel })).status, 400)
  assert.equal((await request('/model-settings/main', 'PUT', { ...data, provider: 'unsupported' })).status, 400)
  assert.equal((await request('/model-settings/speech', 'PUT', { ...data })).status, 400)
  assert.equal(catalogCalls.length, 0)
  const valid = await (await request('/model-settings/main', 'PUT', data)).json()
  assert.equal((await request('/model-settings/main', 'PUT', { ...data, apiKey: 'synthetic-rejected-key' })).status, 400)
  assert.equal((await request('/model-settings/main', 'PUT', { ...data, apiKey: 'synthetic-catalog-down' })).status, 502)
  const final = await (await request('/model-settings')).json()
  assert.deepEqual(final.settings.main, valid.settings.main)
})

test('retired chat configuration routes return 404 and cannot change Workbench settings', async t => {
  const { request, catalogCalls } = await fixture(t, { defaultModel: { provider: 'Deepseek', apiKey: 'synthetic-service-default' } })
  await request('/session')
  const initial = await (await request('/model-settings')).json()
  assert.deepEqual(initial.settings.main, { provider: 'Deepseek', model: auxiliaryModel, source: 'service' })
  assert.equal((await request('/model-settings/main', 'PUT', { provider: 'OpenAI', apiKey: mainKey })).status, 200)
  assert.equal((await request('/chat/getAiModel')).status, 404)
  assert.equal((await request('/chat/uploadAiModel', 'POST', { name: 'Deepseek', apikey: auxiliaryKey })).status, 404)
  assert.equal(catalogCalls.length, 1)
  const saved = await (await request('/model-settings')).json()
  assert.deepEqual(saved.settings.main, { provider: 'OpenAI', model: mainModel, source: 'personal' })
})

test('Anthropic and Google keys can save using supported models in current provider catalogs', async t => {
  const { request } = await fixture(t)
  await request('/session')
  const main = await request('/model-settings/main', 'PUT', { provider: 'Anthropic', apiKey: mainKey })
  assert.equal(main.status, 200)
  assert.equal((await main.json()).settings.main.model, 'claude-haiku-5-5')
  const auxiliary = await request('/model-settings/auxiliary', 'PUT', { provider: 'Google', apiKey: auxiliaryKey })
  assert.equal(auxiliary.status, 200)
  assert.equal((await auxiliary.json()).settings.auxiliary.model, 'gemini-3.5-flash-lite')
  const provider = resolveProviderConfig('Anthropic')
  const model = createChatModel({ provider, apiKey: mainKey, modelName: 'claude-haiku-5-5', temperature: 0.7 })
  const sent = JSON.parse(JSON.stringify(model.invocationParams()))
  for (const param of ['temperature', 'top_k', 'top_p']) assert.ok(!Object.hasOwn(sent, param))
})

test('Gemini preserves streamed tool signatures when sending tool results back', async t => {
  const requests = []
  const extra = { google: { thought_signature: 'synthetic-thought-signature' } }
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    requests.push(JSON.parse(body))
    const useTool = requests.length === 1
    const response = { id: 'synthetic-completion', object: 'chat.completion.chunk', created: 1, model: 'gemini-3.5-flash-lite',
      choices: [{ index: 0, finish_reason: useTool ? 'tool_calls' : 'stop', delta: useTool
        ? { role: 'assistant', tool_calls: [{ id: 'call_lookup', index: 0, type: 'function', function: { name: 'lookup', arguments: '{}' }, extra_content: extra }] }
        : { role: 'assistant', content: '工具调用完成' } }] }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' }).end(`data: ${JSON.stringify(response)}\n\ndata: [DONE]\n\n`)
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)) })
  const provider = { ...resolveProviderConfig('Google'), baseUrl: `http://127.0.0.1:${server.address().port}/v1/chat/completions` }
  const model = createChatModel({ provider, apiKey: mainKey, modelName: 'gemini-3.5-flash-lite' })
  const question = new HumanMessage('查找合成资料')
  const call = await model.invoke([question])
  assert.equal(call.tool_calls[0].id, 'call_lookup')
  const answer = new ToolMessage({ tool_call_id: 'call_lookup', content: '找到一条资料' })
  const result = await model.invoke([question, call, answer])
  assert.equal(result.content, '工具调用完成')
  assert.deepEqual(requests[1].messages[1].tool_calls[0], {
    id: 'call_lookup', type: 'function', function: { name: 'lookup', arguments: '{}' }, extra_content: extra,
  })
  assert.equal(call.tool_calls[0].id, 'call_lookup')
})

test('an in-flight save blocks other operations on the same slot, while other slots continue', async t => {
  const started = Promise.withResolvers()
  const finish = Promise.withResolvers()
  const { request } = await fixture(t, { fetchModelCatalog: async () => {
    started.resolve()
    await finish.promise
    return Response.json({ data: [{ id: auxiliaryModel }] })
  } })
  await request('/session')
  const payload = { provider: 'Deepseek', apiKey: auxiliaryKey }
  const save = request('/model-settings/auxiliary', 'PUT', payload)
  try {
    await started.promise
    assert.equal((await request('/model-settings/auxiliary', 'DELETE')).status, 409)
    assert.equal((await request('/model-settings/auxiliary', 'PUT', payload)).status, 409)
    assert.equal((await request('/model-settings/speech', 'PUT', { apiKey: speechKey })).status, 200)
  } finally { finish.resolve() }
  assert.equal((await save).status, 200)
  const removed = await request('/model-settings/auxiliary', 'DELETE')
  assert.equal(removed.status, 200)
  const state = (await removed.json()).settings
  assert.equal(state.auxiliary, null)
  assert.equal(state.speech.provider, 'Qwen')
})

test('Agent chat invokes the selected official model and rejects retired or unlisted models', async t => {
  const { request, invokeCalls } = await fixture(t, {
    fetchModelCatalog: async () => Response.json({ data: ['gpt-6.2-sol', mainModel, 'gpt-5.6-luna', 'gpt-5.5', 'gpt-4.1-mini'].map(id => ({ id })) }),
  })
  await request('/session')
  await request('/model-settings/main', 'PUT', { provider: 'OpenAI', apiKey: mainKey })
  const options = await (await request('/model-settings/chat-models')).json()
  assert.match(options.revision, /^[a-f0-9]{64}$/)
  assert.deepEqual({ ...options, revision: undefined }, { provider: 'OpenAI', model: mainModel, models: ['gpt-6.2-sol', mainModel], revision: undefined })
  const session = (await (await request('/chat/addSession', 'POST', { session_title: '合成测试' })).json()).data.session_uuid
  const submit = model => request('/chat/call', 'POST', { session_uuid: session, userMessage: '你好', mode: 1,
    modelSelection: { provider: 'OpenAI', model, revision: options.revision } })
  assert.equal((await submit('gpt-4.1-mini')).status, 409)
  assert.equal((await submit('gpt-5.5')).status, 409)
  assert.equal((await submit('gpt-5.6-luna')).status, 409)
  assert.equal((await submit('gpt-6.2-astra')).status, 409)
  assert.match(await (await submit('gpt-6.2-sol')).text(), /synthetic model reply/)
  assert.deepEqual(invokeCalls, [{ provider: 'OpenAI', apiKey: mainKey, modelName: 'gpt-6.2-sol' }])
})

test('stored relay and direct catalogs hide GPT versions below 6 and choose an available GPT 6', async t => {
  const { request, storage, catalogCalls } = await fixture(t)
  await request('/session')
  const owner = storage.db.prepare('SELECT id FROM clients').get().id
  const secret = encryptModelApiKey(mainKey)
  storage.saveModel(owner, 'OpenAI', 'gpt-5.6-luna', secret, ['gpt-5.6-luna', 'gpt-6-luna'])
  const official = await (await request('/model-settings/chat-models')).json()
  assert.deepEqual(official.models, ['gpt-6-luna'])
  assert.equal(official.model, 'gpt-6-luna')

  storage.saveModel(owner, 'Relay', 'openai/gpt-5.6-luna', secret, ['openai/gpt-5.6-luna', 'openai/gpt-6-luna'], 'https://relay.example.com/v1', 'OpenAI')
  const relay = await (await request('/model-settings/chat-models')).json()
  assert.deepEqual(relay.models, ['openai/gpt-6-luna'])
  assert.equal(relay.model, 'openai/gpt-6-luna')
  assert.deepEqual(catalogCalls, [])
})

test('DeepSeek live and persisted catalogs expose only canonical IDs and existing tabs still call the right model', async t => {
  const flash = 'deepseek-flash'
  const pro = 'deepseek-v4-pro'
  const rows = [{ id: flash, name: 'DeepSeek-V4.1-Flash' }, { id: pro, name: 'DeepSeek-V4-Pro' }]
  const { request, storage, invokeCalls } = await fixture(t, { fetchModelCatalog: async () => Response.json({ data: rows }) })
  await request('/session')
  const owner = storage.db.prepare('SELECT id FROM clients').get().id
  storage.saveModel(owner, 'Deepseek', 'deepseek-v4-flash', encryptModelApiKey(mainKey), rows.flatMap(row => [row.id, row.name]))

  const cached = await (await request('/model-settings/chat-models')).json()
  assert.deepEqual(cached.models, [pro, flash])
  assert.equal(cached.model, flash)
  assert.equal((await request('/model-settings/catalog', 'POST', { slot: 'main', provider: 'Deepseek' })).status, 404)
  const fresh = await (await request('/model-settings/chat-models?refresh=1')).json()
  assert.deepEqual(fresh, cached)

  const session = (await (await request('/chat/addSession', 'POST', { session_title: '合成 DeepSeek 会话' })).json()).data.session_uuid
  for (const model of [pro, 'DeepSeek-V4.1-Flash']) {
    const response = await request('/chat/call', 'POST', { session_uuid: session, userMessage: '你好', mode: 1,
      modelSelection: { provider: 'Deepseek', model, revision: cached.revision } })
    assert.equal(response.status, 200)
    assert.match(await response.text(), /synthetic model reply/)
  }
  assert.deepEqual(invokeCalls.map(call => call.modelName), [pro, flash])
})

test('relay discovers the selected family and sends exact IDs to the saved endpoint', async t => {
  const observed = []
  const catalogRequests = []
  const gptModels = ['openai/gpt-6.2-sol', 'gpt-6-luna']
  const claudeModel = 'anthropic/claude-sonnet-5-5'
  let available = [...gptModels, claudeModel, 'google/gemini-3.8-flash', 'openai/gpt-5.6-luna', 'openai/gpt-4o-audio-preview', 'openai/text-embedding-3-large']
  const { request, client, storage } = await fixture(t, {
    fetchModelCatalog: async (url, { headers, redirect }) => {
      catalogRequests.push({ url, headers, redirect })
      return Response.json({ data: available.map(id => ({ id })) })
    },
    invoke: async ({ provider, apiKey, modelName, res }) => {
      observed.push({ url: provider.baseUrl, key: apiKey, modelName })
      res.type('text/event-stream').end('data: {"content":"relay reply"}\n\n')
      return { fullContent: 'relay reply' }
    },
  })
  await request('/session')
  const relay = { provider: 'Relay', apiKey: mainKey, baseUrl: 'https://relay.example.com/v1/', relayFamily: 'OpenAI' }
  assert.equal((await request('/model-settings/main', 'PUT', { ...relay, baseUrl: 'http://relay.example.com/v1' })).status, 400)
  assert.equal((await request('/model-settings/main', 'PUT', { ...relay, baseUrl: 'https://127.0.0.1/v1' })).status, 400)
  assert.equal((await request('/model-settings/main', 'PUT', { ...relay, relayFamily: 'Relay' })).status, 400)
  assert.equal((await request('/model-settings/main', 'PUT', { ...relay, models: gptModels })).status, 400)
  assert.deepEqual(catalogRequests, [])
  const saved = await request('/model-settings/main', 'PUT', relay)
  assert.equal(saved.status, 200)
  const mainBody = await saved.text()
  assert.ok(!mainBody.includes(mainKey))
  assert.equal(JSON.parse(mainBody).settings.main.relayFamily, 'OpenAI')
  assert.notEqual(storage.db.prepare('SELECT secret FROM model_configs').get().secret, mainKey)
  assert.deepEqual(catalogRequests, [{ url: 'https://relay.example.com/v1/models', headers: { Authorization: `Bearer ${mainKey}` }, redirect: 'error' }])
  const auxiliary = await request('/model-settings/auxiliary', 'PUT', { ...relay, apiKey: auxiliaryKey, relayFamily: 'Anthropic' })
  assert.equal(auxiliary.status, 200)
  assert.deepEqual((await auxiliary.json()).settings.auxiliary, {
    provider: 'Relay', model: claudeModel, relayFamily: 'Anthropic', source: 'personal', baseUrl: 'https://relay.example.com/v1',
  })
  assert.deepEqual(catalogRequests[1].headers, { Authorization: `Bearer ${auxiliaryKey}` })
  const other = client()
  await other('/session')
  assert.deepEqual((await (await other('/model-settings/chat-models')).json()).models, [])
  const options = await (await request('/model-settings/chat-models')).json()
  assert.deepEqual(new Set(options.models), new Set(gptModels))
  const session = (await (await request('/chat/addSession', 'POST', { session_title: '合成中转' })).json()).data.session_uuid
  const submit = model => request('/chat/call', 'POST', { session_uuid: session, userMessage: '你好',
    modelSelection: { provider: 'Relay', model, revision: options.revision } })
  assert.equal((await submit(claudeModel)).status, 409)
  assert.equal((await submit('openai/gpt-5.6-luna')).status, 409)
  assert.match(await (await submit(gptModels[0])).text(), /relay reply/)
  assert.deepEqual(observed, [{ url: 'https://relay.example.com/v1/chat/completions', key: mainKey, modelName: gptModels[0] }])
  assert.equal((await request('/model-settings/main', 'PUT', { ...relay, relayFamily: 'Moonshot' })).status, 400)
  assert.deepEqual((await (await request('/model-settings/chat-models')).json()).models, options.models)
  available = ['gpt-6.2-astra', claudeModel]
  const refreshed = await (await request('/model-settings/chat-models?refresh=1')).json()
  assert.deepEqual(refreshed.models, ['gpt-6.2-astra'])
  assert.equal((await submit(gptModels[0])).status, 409)
  assert.equal((await request('/model-settings/main', 'PUT', { ...relay, baseUrl: 'https://different.example.com/v1' })).status, 200)
  assert.equal((await submit('gpt-6.2-astra')).status, 409)
  assert.equal(observed.length, 1)
})

test('legacy relay configurations retain custom IDs and hide old GPT aliases', async t => {
  const { request, storage, catalogCalls } = await fixture(t)
  await request('/session')
  const owner = storage.db.prepare('SELECT id FROM clients').get().id
  storage.saveModel(owner, 'Relay', 'openai/gpt-4o', encryptModelApiKey(mainKey),
    ['custom-name', 'openai/gpt-4o', 'gpt-4o-mini', 'openai/gpt-5.6-luna'], 'https://relay.example.com/v1')
  const response = await (await request('/model-settings/chat-models?refresh=1')).json()
  assert.deepEqual(response.models, ['custom-name'])
  assert.equal(response.model, 'custom-name')
  const session = (await (await request('/chat/addSession', 'POST', { session_title: '验证旧中转模型 ID' })).json()).data.session_uuid
  const oldModel = await request('/chat/call', 'POST', { session_uuid: session, userMessage: '测试',
    modelSelection: { provider: 'Relay', model: 'openai/gpt-4o', revision: response.revision } })
  assert.equal(oldModel.status, 409)
  assert.deepEqual(catalogCalls, [])
})

test('GPT-6.2 forwards a Responses delta before the upstream tool round trip ends', async t => {
  const requests = []
  const completion = Promise.withResolvers()
  const tool = { type: 'function_call', id: 'fc_synthetic', call_id: 'call_synthetic', name: 'lookup', arguments: '{}' }
  const reasoning = { type: 'reasoning', id: 'rs_synthetic', summary: [], encrypted_content: 'synthetic-encrypted' }
  const providerServer = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    requests.push({ path: req.url, data: JSON.parse(body) })
    const needsTool = requests.length % 2 === 1
    const output = needsTool ? [reasoning, { ...tool, name: requests.at(-1).data.tools[0].name }] : []
    const events = [
      ...(needsTool ? [] : [{ type: 'response.output_text.delta', delta: '完成' }]),
      { type: 'response.completed', response: { output } },
    ]
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    if (requests.length === 4) {
      res.write('data: {"type":"response.output_text.delta","delta":"先到的文字"}\n\n')
      await completion.promise
    }
    res.end(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(''))
  }).listen(0, '127.0.0.1')
  await once(providerServer, 'listening')
  t.after(async () => { providerServer.closeAllConnections(); await new Promise(resolve => providerServer.close(resolve)) })
  const provider = { ...resolveProviderConfig('OpenAI'), baseUrl: `http://127.0.0.1:${providerServer.address().port}/v1/chat/completions` }
  const model = createChatModel({ provider, apiKey: mainKey, modelName: 'gpt-6.2-sol', maxTokens: 2048, reasoningEffort: 'high' })
    .bindTools([{ type: 'function', function: { name: 'lookup', parameters: { type: 'object', properties: {} } } }])
  const question = new HumanMessage('查找合成信息')
  const response = await model.invoke([question])
  assert.equal(response.tool_calls[0].id, tool.call_id)
  const result = await model.invoke([question, response, new ToolMessage({ tool_call_id: tool.call_id, content: '测试结果' })])
  assert.equal(result.content, '完成')
  for (const { path, data } of requests) {
    assert.equal(path, '/v1/responses')
    assert.equal(data.model, 'gpt-6.2-sol')
    assert.deepEqual(data.reasoning, { effort: 'high' })
    assert.equal(data.max_output_tokens, 2048)
    assert.equal(data.store, false)
    assert.equal(data.tools[0].name, 'lookup')
    for (const param of ['temperature', 'top_p', 'reasoning_effort', 'max_tokens']) assert.ok(!Object.hasOwn(data, param))
  }
  assert.deepEqual(requests[1].data.input.slice(1), [reasoning, tool, { type: 'function_call_output', call_id: tool.call_id, output: '测试结果' }])
  const { request } = await fixture(t, {
    defaultModel: { provider: 'OpenAI', apiKey: mainKey, model: 'gpt-6.2-sol' },
    invoke: input => invokeChatAgent({ ...input, provider, application: { state: 'running', jobs: [] } }),
  })
  const session = (await (await request('/chat/addSession', 'POST', { session_title: '合成模型工具链' })).json()).data.session_uuid
  const decoder = new TextDecoder()
  let reader
  let streamed = ''
  let deadline
  try {
    const beforeCompletion = async () => {
      const responseStream = await request('/chat/call', 'POST', { session_uuid: session, userMessage: '测试工具调用' })
      assert.equal(responseStream.headers.get('x-accel-buffering'), 'no')
      reader = responseStream.body.getReader()
      while (!streamed.includes('先到的文字')) {
        const event = await reader.read()
        assert.equal(event.done, false)
        streamed += decoder.decode(event.value, { stream: true })
      }
    }
    await Promise.race([beforeCompletion(), new Promise((_, reject) => {
      deadline = setTimeout(() => reject(new Error('First delta was buffered until upstream completion')), 4000)
    })])
    assert.doesNotMatch(streamed, /\[DONE\]/)
  } finally {
    clearTimeout(deadline)
    completion.resolve()
  }
  for (let event = await reader.read(); !event.done; event = await reader.read()) {
    streamed += decoder.decode(event.value, { stream: true })
  }
  streamed += decoder.decode()
  assert.match(streamed, /reading_application_progress/)
  assert.match(streamed, /"content":"完成"/)
  assert.match(streamed, /\[DONE\]/)
  assert.equal(requests[3].data.input.at(-1).type, 'function_call_output')
})
