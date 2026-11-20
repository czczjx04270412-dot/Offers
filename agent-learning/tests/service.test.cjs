const { test } = require('node:test')
const assert = require('node:assert/strict')
const { mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const path = require('node:path')
const { once } = require('node:events')
const { createLearningApp } = require('../server/dist/app')
const { LearningStorage, WorkspaceConflict } = require('../server/dist/storage')
const { isPublicAddress, fetchPublicPage } = require('../server/dist/langchain/tools/publicPage')
const { createChatModel } = require('../server/dist/langchain/models/modelFactory')
const { resolveProviderConfig } = require('../server/dist/utils/aiProvider')

process.env.MODEL_CONFIG_SECRET = 'synthetic-learning-test-secret'
const workspace = () => ({ files: [{ id: 'note-1', type: 'file', name: 'Agent', parentId: null, order: 0, content: '# Agent\n\n学习记录' }], openTabs: ['note-1'], activeTabId: 'note-1', expandedFolderIds: [] })

async function fixture(t, options = {}) {
  const storage = new LearningStorage(':memory:')
  const server = createLearningApp({ storage, ...options }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = `http://127.0.0.1:${server.address().port}`
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); storage.close() })
  const client = () => {
    let cookie = ''
    return async (url, method = 'GET', body, extraHeaders = {}) => {
      const response = await fetch(origin + '/api/agent' + url, {
        method, headers: { 'Content-Type': 'application/json', Cookie: cookie, ...extraHeaders },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      const setCookie = response.headers.get('set-cookie')
      if (setCookie) cookie = setCookie.split(';')[0]
      return response
    }
  }
  return { storage, origin, client, request: client() }
}

test('health identifies the independent learning service', async t => {
  const { request } = await fixture(t)
  assert.equal((await (await request('/health')).json()).service, 'knowvia-agent-learning')
})
test('workspace persists exact content with revision and stale writes conflict', async t => {
  const { request } = await fixture(t)
  assert.deepEqual(await (await request('/growth/workspace')).json(), { data: null, revision: 0 })
  const data = workspace()
  assert.equal((await (await request('/growth/workspace', 'PUT', { data, revision: 0 })).json()).revision, 1)
  assert.deepEqual((await (await request('/growth/workspace')).json()).data, data)
  const conflict = await request('/growth/workspace', 'PUT', { data, revision: 0 })
  assert.equal(conflict.status, 409)
  assert.equal((await conflict.json()).current.revision, 1)
})
test('simultaneous workspace saves accept one revision', async t => {
  const { request } = await fixture(t)
  await request('/growth/workspace')
  const results = await Promise.all([1, 2].map(() => request('/growth/workspace', 'PUT', { data: workspace(), revision: 0 })))
  assert.deepEqual(results.map(result => result.status).sort(), [200, 409])
})
test('invalid workspaces are rejected without altering saved state', async t => {
  const { request } = await fixture(t)
  const data = workspace()
  data.files.push(data.files[0])
  assert.equal((await request('/growth/workspace', 'PUT', { data, revision: 0 })).status, 400)
  assert.equal((await (await request('/growth/workspace')).json()).revision, 0)
})
test('separate browser sessions isolate workspaces and conversations', async t => {
  const { request, client } = await fixture(t)
  await request('/growth/workspace', 'PUT', { data: workspace(), revision: 0 })
  const session = (await (await request('/chat/addSession', 'POST', { session_title: 'Agent学习' })).json()).data.session_uuid
  const other = client()
  assert.equal((await (await other('/growth/workspace')).json()).data, null)
  assert.equal((await other('/chat/getMessage?session_uuid=' + session)).status, 404)
  assert.equal((await other('/chat/delSession/' + session, 'DELETE')).status, 404)
})
test('session history, rename, message delete and session delete work together', async t => {
  const { request } = await fixture(t)
  const session = (await (await request('/chat/addSession', 'POST', { session_title: '知识工作区' })).json()).data.session_uuid
  const added = await (await request('/chat/addMessage', 'POST', { session_uuid: session, role: 'user', content: '你好' })).json()
  assert.equal((await (await request('/chat/getMessage?session_uuid=' + session)).json()).data[0].content, '你好')
  await request('/chat/renameTitle', 'POST', { session_uuid: session, title: '学习 Agent' })
  assert.equal((await (await request('/chat/history')).json()).data[0].session_title, '学习 Agent')
  assert.equal((await request('/chat/message/' + added.data.id, 'DELETE')).status, 200)
  assert.deepEqual((await (await request('/chat/getMessage?session_uuid=' + session)).json()).data, [])
  assert.equal((await request('/chat/delSession/' + session, 'DELETE')).status, 200)
  assert.deepEqual((await (await request('/chat/history')).json()).data, [])
})
test('chat streaming saves one final AI reply and excludes duplicate current input', async t => {
  let observed
  const { request } = await fixture(t, {
    defaultModel: { provider: 'Deepseek', apiKey: 'synthetic-model-key' },
    invoke: async params => {
      observed = params
      params.res.setHeader('Content-Type', 'text/event-stream')
      params.res.write('data: {"content":"合成回答"}\n\n')
      params.res.end('data: [DONE]\n\n')
      return { fullContent: '合成回答', reasoningContent: '' }
    },
  })
  const session = (await (await request('/chat/addSession', 'POST', { session_title: '学习' })).json()).data.session_uuid
  await request('/chat/addMessage', 'POST', { session_uuid: session, role: 'user', content: '什么是 Agent' })
  const response = await request('/chat/call', 'POST', { session_uuid: session, userMessage: '什么是 Agent', mode: 0 })
  assert.match(await response.text(), /合成回答/)
  assert.equal(observed.chatHistory.length, 0)
  const messages = (await (await request('/chat/getMessage?session_uuid=' + session)).json()).data
  assert.deepEqual(messages.map(message => message.role), ['user', 'ai'])
})
test('missing model configuration produces an actionable response', async t => {
  const { request } = await fixture(t)
  const session = (await (await request('/chat/addSession', 'POST', {})).json()).data.session_uuid
  const response = await request('/chat/call', 'POST', { session_uuid: session, userMessage: 'hello' })
  assert.equal(response.status, 409)
  assert.match((await response.json()).message, /配置模型/)
})
test('verified chat citations preserve source and deduplicate', async t => {
  const { request } = await fixture(t)
  const session = (await (await request('/chat/addSession', 'POST', { session_title: 'Agent说明' })).json()).data.session_uuid
  const message = (await (await request('/chat/addMessage', 'POST', { session_uuid: session, role: 'ai', content: '真实保存的合成回答' })).json()).data
  const payload = { sourceType: 'chat', sourceId: session, messageId: message.id, text: '真实保存的合成回答' }
  const first = await (await request('/growth/cite', 'POST', payload)).json()
  const second = await (await request('/growth/cite', 'POST', payload)).json()
  assert.equal(first.data.fileId, second.data.fileId)
  assert.equal(second.data.duplicate, true)
  assert.equal((await request('/growth/cite', 'POST', { ...payload, text: '伪造内容' })).status, 400)
  const saved = await (await request('/growth/workspace')).json()
  const citation = saved.data.files.find(file => file.id === first.data.fileId)
  assert.match(citation.content, /\/agent-learning\/chat\//)
  citation.metadata.sourceId = 'forged'
  assert.equal((await request('/growth/workspace', 'PUT', { data: saved.data, revision: saved.revision })).status, 400)
})
test('foreign origins cannot create or read personal records', async t => {
  const { request } = await fixture(t)
  assert.equal((await request('/growth/workspace', 'GET', undefined, { Origin: 'https://untrusted.example' })).status, 403)
  assert.equal((await request('/chat/addSession', 'POST', {}, { Origin: 'https://untrusted.example' })).status, 403)
})
test('model metadata omits API credentials', async t => {
  const { request } = await fixture(t, { defaultModel: { provider: 'Deepseek', apiKey: 'synthetic-private-value' } })
  const response = await (await request('/chat/getAiModel')).text()
  assert.match(response, /Deepseek/)
  assert.doesNotMatch(response, /synthetic-private-value/)
})
test('disk storage survives close and reopen', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'knowvia-learning-'))
  const file = path.join(directory, 'learning.sqlite')
  try {
    let storage = new LearningStorage(file)
    storage.mutateWorkspace('synthetic-owner', 0, () => workspace())
    const session = storage.addSession('synthetic-owner', '持久记录')
    storage.addMessage(session, 'user', '保存这条记录')
    storage.close()
    storage = new LearningStorage(file)
    assert.equal(storage.workspace('synthetic-owner').revision, 1)
    assert.equal(storage.messages(session.id)[0].content, '保存这条记录')
    assert.throws(() => storage.mutateWorkspace('synthetic-owner', 0, () => workspace()), WorkspaceConflict)
    storage.close()
  } finally {
    assert.equal(path.dirname(path.resolve(directory)), path.resolve(tmpdir()))
    assert.ok(path.basename(directory).startsWith('knowvia-learning-'))
    rmSync(directory, { recursive: true, force: true })
  }
})
test('URL reader rejects loopback, private, metadata and non-web links', async () => {
  for (const address of ['127.0.0.1', '10.0.0.1', '169.254.169.254', '192.168.1.1', '::1', '::ffff:127.0.0.1']) assert.equal(isPublicAddress(address), false)
  for (const address of ['1.1.1.1', '2606:4700:4700::1111']) assert.equal(isPublicAddress(address), true)
  for (const url of ['http://127.0.0.1/', 'http://[::1]/', 'file:///etc/passwd', 'http://10.0.0.1/']) await assert.rejects(fetchPublicPage(url))
})
test('migrated model factory constructs the original provider adapters', () => {
  for (const name of ['Deepseek', 'OpenAI', 'Anthropic', 'Qwen', 'Google', 'Moonshot', 'GLM']) {
    const provider = resolveProviderConfig(name)
    assert.ok(createChatModel({ provider, apiKey: 'synthetic-model-test', modelName: provider.models.default }))
  }
})

test('rejected overlapping requests cannot release another stream lock', async t => {
  let finish
  const { request } = await fixture(t, {
    defaultModel: { provider: 'Deepseek', apiKey: 'synthetic-model-key' },
    invoke: async ({ res }) => {
      res.setHeader('Content-Type', 'text/event-stream')
      res.write('data: {"content":"第一部分"}\n\n')
      await new Promise(resolve => { finish = resolve; res.on('close', resolve) })
      if (!res.writableEnded) res.end('data: [DONE]\n\n')
      return { fullContent: '第一部分', reasoningContent: '' }
    },
  })
  const session = (await (await request('/chat/addSession', 'POST', {})).json()).data.session_uuid
  const body = { session_uuid: session, userMessage: '并发测试' }
  const first = await request('/chat/call', 'POST', body)
  assert.equal((await request('/chat/call', 'POST', body)).status, 409)
  assert.equal((await request('/chat/call', 'POST', body)).status, 409)
  finish()
  await first.text()
  assert.equal((await (await request('/chat/getMessage?session_uuid=' + session)).json()).data.length, 1)
})

test('original SSE adapter delivers token chunks, tool status and sources', async () => {
  const { EventEmitter } = require('node:events')
  const { streamAgentToSse } = require('../server/dist/langchain/utils/streamAdapter')
  const res = new EventEmitter()
  let wire = ''
  res.write = value => { wire += value }
  res.end = () => { res.writableEnded = true }
  const executor = { async *streamEvents() {
    yield { event: 'on_tool_start', name: 'web_search', data: { input: { query: '合成检索' } } }
    yield { event: 'on_tool_end', name: 'web_search', data: { output: '[1] 合成来源\n链接: https://example.com/\n摘要: 测试' } }
    yield { event: 'on_chat_model_stream', data: { chunk: { content: '第一段' } } }
    yield { event: 'on_chat_model_stream', data: { chunk: { content: '第二段' } } }
  } }
  const result = await streamAgentToSse(executor, {}, res)
  assert.equal(result.fullContent, '第一段第二段')
  assert.match(wire, /searching/)
  assert.match(wire, /sources/)
  assert.match(wire, /\[DONE\]/)
})

test('original SSE adapter aborts on disconnect and preserves partial content', async () => {
  const { EventEmitter } = require('node:events')
  const { streamAgentToSse } = require('../server/dist/langchain/utils/streamAdapter')
  const res = new EventEmitter()
  let saved
  res.write = () => {}
  res.end = () => { res.writableEnded = true }
  const executor = { async *streamEvents(_input, options) {
    yield { event: 'on_chat_model_stream', data: { chunk: { content: '已生成部分' } } }
    res.emit('close')
    assert.equal(options.signal.aborted, true)
  } }
  const result = await streamAgentToSse(executor, {}, res, { onClientDisconnect: value => { saved = value.fullContent } })
  assert.equal(saved, '已生成部分')
  assert.equal(result.fullContent, saved)
})
