const { test } = require('node:test')
const assert = require('node:assert/strict')
const { once } = require('node:events')
const { mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { createLearningApp } = require('../server/dist/app')
const { LearningStorage } = require('../server/dist/storage')
const { streamAgentToSse, setSseHeaders } = require('../server/dist/langchain/utils/streamAdapter')

async function fixture(t, generate, invokeModel, file = ':memory:') {
  let server, storage
  const calls = []
  const invoke = params => {
    calls.push(params)
    if (invokeModel) return invokeModel(params)
    setSseHeaders(params.res)
    const executor = { async *streamEvents(_input, { signal }) {
      for await (const content of generate(signal, calls.length)) {
        yield { event: 'on_chat_model_stream', data: { chunk: { content } } }
      }
    } }
    return streamAgentToSse(executor, {}, params.res, params)
  }
  async function start() {
    storage = new LearningStorage(file)
    server = createLearningApp({ storage, defaultModel: { provider: 'Deepseek', apiKey: 'synthetic' }, invoke }).listen(0, '127.0.0.1')
    await once(server, 'listening')
  }
  async function close() { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); storage.close() }
  await start()
  t.after(close)
  let cookie = ''
  const request = async (path, body, signal) => {
    const res = await fetch('http://127.0.0.1:' + server.address().port + '/api/agent/chat/' + path, {
      method: body ? 'POST' : 'GET', body: body && JSON.stringify(body), signal,
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
    })
    if (res.headers.get('set-cookie')) cookie = res.headers.get('set-cookie').split(';')[0]
    return res
  }
  const session_uuid = (await (await request('addSession', {})).json()).data.session_uuid
  const save = (extras = {}) => request('addMessage', { session_uuid, role: 'user', content: '同一个问题', clientRequestId: 'request-1', ...extras })
  const call = (answerId, extras = {}, signal) => request('call', { session_uuid, answerId, userMessage: '同一个问题', ...extras }, signal)
  const stop = (answerId, attemptId) => request('stop', { session_uuid, answerId, attemptId })
  const history = async () => (await request('getMessage?session_uuid=' + session_uuid)).json()
  return { calls, save, call, stop, history, request, session_uuid, get storage() { return storage }, restart: async () => { await close(); await start() } }
}

test('saved chat turns deduplicate by request ID and replay the original reply after a lost acknowledgement', async t => {
  const { calls, save, call, history } = await fixture(t, async function* () { yield '已完成' })
  const attachments = [{ kind: 'document', name: '例子.txt', text: '附件正文' }]
  const id = (await (await save({ attachments })).json()).data.id
  assert.equal((await (await save({ attachments })).json()).data.id, id)
  assert.equal((await save()).status, 409)
  assert.match(await (await call(id)).text(), /已完成/)
  const second = (await (await save({ clientRequestId: 'request-2' })).json()).data.id
  assert.notEqual(id, second)
  assert.match(await (await call(id)).text(), /已完成/)
  assert.deepEqual(calls.map(call => call.userAttachments), [attachments])
  assert.deepEqual((await history()).data.map(row => [row.role, row.reply_to_id]), [['user', null], ['ai', id], ['user', null]])
})

test('a dropped connection checkpoints the reply and allows the original generation to finish exactly once', async t => {
  const resume = Promise.withResolvers()
  const finished = Promise.withResolvers()
  const { calls, save, call, history } = await fixture(t, async function* (signal) {
    yield '首段'
    await resume.promise
    assert.equal(signal.aborted, false)
    yield '末段'
    finished.resolve()
  })
  const id = (await (await save()).json()).data.id
  const disconnected = new AbortController()
  const first = await call(id, {}, disconnected.signal)
  assert.match(new TextDecoder().decode((await first.body.getReader().read()).value), /首段/)
  disconnected.abort()
  try {
    const current = await history()
    assert.equal(current.activeAnswerId, id)
    assert.equal(current.data[1].reply_to_id, id)
    assert.equal(current.data[1].partial, 1)
    assert.equal((await (await save()).json()).data.id, id)
    assert.equal((await (await call(id)).json()).code, 'busy')
  } finally { resume.resolve() }
  await finished.promise
  const replay = await call(id)
  assert.match(await replay.text(), /首段末段/)
  const final = await history()
  assert.equal(final.activeAnswerId, null)
  assert.equal(final.data.length, 2)
  assert.equal(final.data[1].partial, 0)
  assert.equal(calls.length, 1)
})

test('explicit stop keeps the partial reply; replacement failures retain it and successful regeneration can be replayed', async t => {
  const { calls, save, call, stop, history } = await fixture(t, async function* (signal, attempt) {
    if (attempt === 1) {
      yield '保留的部分'
      if (!signal.aborted) await once(signal, 'abort')
    } else if (attempt === 2 || attempt === 4) {
      yield '中断前的新内容'
      throw new Error('private URL or credential')
    } else { yield '新完整回复' }
  })
  const id = (await (await save()).json()).data.id
  const response = await call(id, { attemptId: 'original' })
  assert.equal((await stop(id, 'original')).status, 200)
  assert.match(await response.text(), /"code":"stopped"/)
  let rows = (await history()).data
  assert.equal(rows[0].reply_error_code, 'stopped')
  assert.equal(rows[1].partial, 1)
  assert.equal((await (await call(id)).json()).code, 'partial')
  assert.equal(calls.length, 1)
  const failedRequest = { regenerate: true, generationRequestId: 'failed-gesture' }
  const failure = await (await call(id, failedRequest)).text()
  assert.match(failure, /"code":"provider"/)
  assert.doesNotMatch(failure, /private URL/)
  assert.equal((await history()).data[1].content, '保留的部分')
  assert.match(await (await call(id, failedRequest)).text(), /"code":"provider"/)
  assert.equal(calls.length, 2)
  const regenerate = { regenerate: true, generationRequestId: 'gesture-1' }
  assert.match(await (await call(id, regenerate)).text(), /新完整回复/)
  const replay = await (await call(id, regenerate)).text()
  assert.match(replay, /新完整回复/)
  assert.equal(calls.length, 3)
  rows = (await history()).data
  assert.equal(rows.length, 2)
  assert.equal(rows[0].reply_error_code, null)
  assert.equal(rows[1].generation_request_id, 'gesture-1')
  assert.equal(rows[1].partial, 0)
  assert.match(await (await call(id, failedRequest)).text(), /"code":"provider"/)
  assert.equal((await history()).data[0].reply_error_code, null)
  assert.match(await (await call(id, { regenerate: true, generationRequestId: 'gesture-2' })).text(), /"code":"provider"/)
  assert.equal((await history()).data[1].content, '新完整回复')
  assert.equal((await history()).data[1].id, rows[1].id)
})

test('empty and transient output are recoverable and distinguishable from rejected model credentials', async t => {
  const { save, call, history } = await fixture(t, async function* (_signal, attempt) {
    if (attempt === 1) return
    if (attempt <= 3) throw Object.assign(new Error('secret detail'), { status: attempt === 2 ? 429 : 401 })
    yield '恢复的回复'
  })
  const id = (await (await save()).json()).data.id
  for (const [code, retryable] of [['empty', true], ['provider', true], ['configuration', false]]) {
    const wire = await (await call(id)).text()
    assert.match(wire, new RegExp('"code":"' + code + '"'))
    assert.doesNotMatch(wire, /secret detail/)
    const { data } = await history()
    assert.equal(data.length, 1)
    assert.equal(data[0].reply_error_code, code)
    assert.equal(data[0].reply_retryable, Number(retryable))
  }
  assert.match(await (await call(id)).text(), /恢复的回复/)
  assert.equal((await history()).data[0].reply_error_code, null)
})

test('legacy adjacent replies replay, failed placeholder can be replaced and session-scoped IDs stay independent', async t => {
  const { save, call, request, history, session_uuid, calls } = await fixture(t, async function* () { yield '历史重试成功' })
  const existing = (await (await save({ clientRequestId: undefined })).json()).data.id
  await request('addMessage', { session_uuid, role: 'ai', content: '原来的内容' })
  assert.match(await (await call(existing)).text(), /原来的内容/)
  assert.equal(calls.length, 0)
  const failed = (await (await save({ clientRequestId: undefined })).json()).data.id
  await request('addMessage', { session_uuid, role: 'ai', content: 'AI调用失败: 模型断线' })
  assert.match(await (await call(failed)).text(), /历史重试成功/)
  const { data } = await history()
  assert.equal(data.length, 4)
  assert.equal(data.at(-1).reply_to_id, failed)
  assert.doesNotMatch(JSON.stringify(data), /AI调用失败/)
  const named = (await (await save()).json()).data.id
  const other = (await (await request('addSession', {})).json()).data.session_uuid
  const otherId = (await (await save({ session_uuid: other })).json()).data.id
  assert.notEqual(named, otherId)
  assert.equal((await call(otherId)).status, 409)
})

test('retrying an older unanswered turn orders it with its question and uses only its historical attachments', async t => {
  const { save, call, history, calls } = await fixture(t, async function* (_signal, attempt) { yield '第' + attempt + '次' })
  const document = text => [{ kind: 'document', name: text + '.txt', text }]
  const first = (await (await save({ attachments: document('第一份') })).json()).data.id
  const second = (await (await save({ clientRequestId: 'second', attachments: document('第二份') })).json()).data.id
  await (await call(second)).text()
  await (await call(first)).text()
  assert.deepEqual(calls.map(params => params.userAttachments[0].text), ['第二份', '第一份'])
  assert.equal(calls[1].chatHistory.length, 0)
  const rows = (await history()).data
  assert.deepEqual(rows.map(row => row.reply_to_id ?? row.id), [first, first, second, second])
  assert.deepEqual(rows.map(row => row.role), ['user', 'ai', 'user', 'ai'])
})

test('retry of a legacy failure checkpoints new partial text into the original placeholder row', async t => {
  const { save, call, request, history, session_uuid } = await fixture(t, async function* () {
    yield '中断前有效正文'
    throw new Error('interrupted')
  })
  const id = (await (await save({ clientRequestId: undefined })).json()).data.id
  const placeholder = (await (await request('addMessage', { session_uuid, role: 'ai', content: 'AI调用失败: 旧错误' })).json()).data.id
  assert.match(await (await call(id)).text(), /"code":"provider"/)
  const { data } = await history()
  assert.equal(data.length, 2)
  assert.equal(data[1].id, placeholder)
  assert.equal(data[1].reply_to_id, id)
  assert.equal(data[1].partial, 1)
  assert.equal(data[1].content, '中断前有效正文')
})

test('delayed stops target one attempt and stopped regeneration receipts survive service restart', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'chat-receipt-'))
  const finish = Promise.withResolvers()
  const { calls, call, save, stop, history, restart } = await fixture(t, async function* (signal, attempt) {
    if (attempt === 1) { yield '之前的回复'; return }
    yield '开始重新生成'
    if (attempt === 2 && !signal.aborted) await once(signal, 'abort')
    if (attempt === 3) { await finish.promise; yield '新正文' }
  }, null, join(dir, 'test.sqlite'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const id = (await (await save()).json()).data.id
  await (await call(id, { attemptId: 'original' })).text()
  const stopped = { regenerate: true, generationRequestId: 'gesture-A', attemptId: 'attempt-A' }
  const run = await call(id, stopped)
  const active = await history()
  await stop(id, 'attempt-A')
  assert.match(await run.text(), /"code":"stopped"/)
  assert.equal(active.activeAttemptId, 'attempt-A')
  await restart()
  assert.match(await (await call(id, stopped)).text(), /"code":"stopped"/)
  assert.equal(calls.length, 2)
  const next = await call(id, { regenerate: true, generationRequestId: 'gesture-B', attemptId: 'attempt-B' })
  try {
    assert.equal((await (await stop(id, 'attempt-A')).json()).stopped, false)
    assert.equal((await (await stop(id, 'original')).json()).stopped, false)
    assert.equal((await stop(id)).status, 400)
    assert.equal(calls.at(-1).turnStream.signal.aborted, false)
  } finally { finish.resolve() }
  assert.match(await next.text(), /新正文/)
  assert.match(await (await call(id, stopped)).text(), /"code":"stopped"/)
  assert.equal((await history()).data[0].reply_error_code, null)
  assert.equal((await history()).data[1].generation_request_id, 'gesture-B')
})

test('existing success receipts migrate and abandoned claims replay as a failure after restart', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'chat-receipt-migrate-'))
  const app = await fixture(t, async function* (_signal, attempt) { yield '回复' + attempt }, null, join(dir, 'test.sqlite'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const id = (await (await app.save()).json()).data.id
  const regenerate = generationRequestId => app.call(id, { regenerate: true, generationRequestId })
  assert.match(await (await regenerate('legacy-completed')).text(), /回复1/)
  // Recreate the schema deployed before failed and pending outcomes had receipts.
  app.storage.db.exec(`ALTER TABLE chat_regenerations RENAME TO old_receipts;
    CREATE TABLE chat_regenerations (answer_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
      request_id TEXT NOT NULL, PRIMARY KEY(answer_id, request_id));
    INSERT INTO chat_regenerations SELECT answer_id,request_id FROM old_receipts;
    DROP TABLE old_receipts;`)
  await app.restart()
  assert.match(await (await regenerate('legacy-completed')).text(), /回复1/)
  assert.equal(app.calls.length, 1)
  assert.equal(app.storage.claimChatRegeneration(id, 'interrupted'), undefined)
  await app.restart()
  assert.match(await (await regenerate('interrupted')).text(), /"code":"provider"/)
  assert.equal((await app.history()).data[1].content, '回复1')
  assert.equal(app.calls.length, 1)
  assert.match(await (await regenerate('new')).text(), /回复2/)
  assert.equal((await regenerate('legacy-completed')).status, 409)
  assert.match(await (await regenerate('interrupted')).text(), /"code":"provider"/)
  assert.equal(app.calls.length, 2)
  assert.equal((await app.history()).data[0].reply_error_code, null)
})

test('the provider adapter preserves a real HTTP 401 as a configuration error and an interrupted Responses stream as partial', async t => {
  const { invokeChatAgent } = require('../server/dist/langchain/agents/chatSearchAgent')
  const { resolveProviderConfig } = require('../server/dist/utils/aiProvider')
  let upstreamCalls = 0
  const upstream = require('node:http').createServer((req, res) => {
    req.resume()
    if (++upstreamCalls === 1) {
      res.writeHead(401, { 'Content-Type': 'application/json' })
      res.end('{"error":{"message":"sensitive synthetic diagnostic"}}')
    } else {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.end('data: {"type":"response.output_text.delta","delta":"已生成片段"}\n\n')
    }
  }).listen(0, '127.0.0.1')
  await once(upstream, 'listening')
  t.after(() => { upstream.closeAllConnections(); upstream.close() })
  const provider = { ...resolveProviderConfig('OpenAI'), baseUrl: 'http://127.0.0.1:' + upstream.address().port + '/v1/chat/completions' }
  const { save, call, history } = await fixture(t, null, params => invokeChatAgent({ ...params, provider, modelName: 'gpt-6.2-sol' }))
  const attachments = [{ kind: 'document', name: '模拟.txt', text: '合成资料' }]
  const id = (await (await save({ attachments })).json()).data.id
  const rejected = await (await call(id)).text()
  assert.match(rejected, /"code":"configuration"/)
  assert.doesNotMatch(rejected, /sensitive synthetic diagnostic/)
  const interrupted = await (await call(id)).text()
  assert.match(interrupted, /"code":"provider"/)
  const rows = (await history()).data
  assert.equal(rows[1].partial, 1)
  assert.equal(rows[1].content, '已生成片段')
  assert.equal(upstreamCalls, 2)
})
