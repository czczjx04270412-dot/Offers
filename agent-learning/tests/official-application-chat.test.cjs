const { test } = require('node:test')
const assert = require('node:assert/strict')
const { once } = require('node:events')
const { randomUUID } = require('node:crypto')
const http = require('node:http')
const { LearningStorage } = require('../server/dist/storage')
const { createLearningApp } = require('../server/dist/app')
const { invokeChatAgent } = require('../server/dist/langchain/agents/chatSearchAgent')

async function fixture(t, invoke) {
  const storage = new LearningStorage(':memory:')
  const server = createLearningApp({ storage, defaultModel: { provider: 'OpenAI', apiKey: 'synthetic', model: 'gpt-6.2-sol' }, fetchModelCatalog: async () => Response.json({ data: [{ id: 'gpt-6.2-sol' }] }), invoke }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => { server.closeAllConnections(); await new Promise(done => server.close(done)); storage.close() })
  let cookie = ''
  async function request(path, body) {
    const res = await fetch('http://127.0.0.1:' + server.address().port + '/api/agent' + path, {
      method: body ? 'POST' : 'GET', headers: { Cookie: cookie, Origin: 'http://127.0.0.1:5186',
        'Content-Type': 'application/json', 'X-Knowvia-Account': 'local-resume-preview' }, body: body && JSON.stringify(body),
    })
    if (res.headers.get('set-cookie')) cookie = res.headers.get('set-cookie').split(';')[0]
    return res
  }
  await request('/session')
  const jobs = ['login', 'blocked', 'failed', 'unknown', 'submitted'].map((jobId, i) => ({
    jobId, company: '测试企业' + (i + 1), title: '实习岗', jobUrl: 'https://demo.jobs.feishu.cn/index/position/1000000000' + i + '/detail',
  }))
  const created = await request('/official-applications', { jobs, ownerId: 'local-resume-preview', resumeId: 'test',
    resumeRevision: '1', modelSelection: null, operationId: randomUUID() })
  assert.equal(created.status, 201)
  const { sessionId } = await created.json()
  const progress = { version: 2, state: 'running', jobs: [
    { jobId: 'login', state: 'waiting_login', details: { step: 'check_login', pauseReason: 'login_required' } },
    { jobId: 'blocked', state: 'needs_attention', details: { step: 'read_form', pauseReason: 'manual_review_required' } },
    { jobId: 'failed', state: 'failed', details: { step: 'complete', attempt: 2 } },
    { jobId: 'unknown', state: 'filled', details: { step: 'verify_receipt', receipt: 'unknown', nextAction: 'check_receipt', pauseReason: 'receipt_unconfirmed' } },
    { jobId: 'submitted', state: 'submitted', details: { step: 'complete', receipt: 'confirmed' } },
  ] }
  function sync() { storage.db.prepare('UPDATE official_application_sessions SET progress=? WHERE session_id=?').run(JSON.stringify(progress), sessionId) }
  sync()
  async function call(question, extra = {}) {
    const res = await request('/chat/call', { ...question, ...extra })
    assert.equal(res.status, 200)
    return (await res.text()).split('\n').filter(line => line.startsWith('data: {')).map(line => JSON.parse(line.slice(6)))
  }
  async function save(content, attachments = []) {
    const res = await request('/chat/addMessage', { session_uuid: sessionId, content, attachments, role: 'user', clientRequestId: randomUUID() })
    assert.equal(res.status, 201)
    return { session_uuid: sessionId, userMessage: content, answerId: (await res.json()).data.id }
  }
  return { request, sessionId, save, call, sync, progress }
}

test('an explicit continue message with a screenshot dispatches only to its named job', async t => {
  const f = await fixture(t, async () => { throw Error('unexpected model call') })
  const image = { kind: 'image', name: '表单.jpg', dataUrl: 'data:image/jpeg;base64,' + Buffer.from([255,216,255,224,0,2,255,217]).toString('base64') }
  const question = await f.save('测试企业2 · 实习岗在这里啊你怎么不继续', [image])
  const events = await f.call(question)
  const command = events.find(event => event.applicationCommand)?.applicationCommand
  assert.equal(command?.action, 'continue')
  assert.deepEqual(command.jobIds, ['blocked'])
  assert.ok((await f.call(question, { regenerate: true, generationRequestId: randomUUID() })).every(event => !event.applicationCommand))
})

test('the attention shortcut returns the saved job cards even when the model is offline', async t => {
  let calls = 0
  const f = await fixture(t, async () => { calls++; throw Error('synthetic offline') })
  const events = await f.call(await f.save('哪些岗位需要我？'))
  const reply = events.find(event => event.applicationCards && event.content)
  assert.equal(calls, 0)
  assert.deepEqual(reply.applicationCards.map(card => card.jobId), ['login', 'blocked', 'unknown'])
  assert.match(reply.content, /3 个岗位/)
  assert.ok(!events.some(event => event.applicationCommand))
})

test('screenshot and application URL resume precisely the selected posting', async t => {
  const f = await fixture(t, async () => { throw Error('unexpected model call') })
  const image = { kind: 'image', name: '表单.jpg', dataUrl: 'data:image/jpeg;base64,' + Buffer.from([255,216,255,224,0,2,255,217]).toString('base64') }
  const eventsFor = async url => f.call(await f.save(url + '\n继续', [image]))
  const url = 'https://demo.jobs.feishu.cn/index/resume/10000000001/apply'
  const events = await eventsFor(url)
  assert.deepEqual(events.find(event => event.applicationCommand)?.applicationCommand.jobIds, ['blocked'])
  for (const other of [url.replace('demo.', 'other.'), url.replace('0001/', '0004/'), url.replace('0001/', '0007/')]) {
    assert.ok((await eventsFor(other)).every(event => !event.applicationCommand))
  }
})

test('official chat grounds free text and followups, persists offline cards and validates every command against the latest attempt', async t => {
  const actions = new Map([
    ['第二个别弄了', ['skip', 2, 'blocked']], ['第一家手机号带过去', ['prefill_phone', 1, 'login']],
    ['之前填失败那家帮我重来一遍', ['retry', 3, 'failed']], ['第二家接着往下做', ['continue', 2, 'blocked']],
    ['刚才那张表从头填一下', ['refill', 2, 'blocked']], ['还有回执的这个再来一次', ['refill', 4]],
    ['确认投过了也跳过它', ['skip', 5]], ['第二家也补下联系电话', ['prefill_phone', 2]],
  ])
  let simulateRace = false
  const f = await fixture(t, async ({ application, applicationTools, userMessage, chatHistory }) => {
    assert.equal(application.jobs.length, 5)
    if (userMessage === '这批还在跑吗') return { fullContent: '当前有 5 个岗位，第一个等待登录。', reasoningContent: '' }
    if (userMessage === '模型离线') throw Error('synthetic provider offline')
    assert.ok(chatHistory.length)
    const [action, position] = actions.get(userMessage)
    assert.ok(applicationTools.propose({ action, positions: [position] }))
    if (simulateRace) { f.progress.jobs[2].details.attempt++; f.sync() }
    return { fullContent: '虚构的执行结果', reasoningContent: '' }
  })
  const first = await f.call(await f.save('这批还在跑吗'))
  assert.match(first.at(-1).content, /等待登录/)
  for (const [text, [action, , id]] of actions) {
    const question = await f.save(text)
    const events = await f.call(question)
    const command = events.find(e => e.applicationCommand)?.applicationCommand
    assert.doesNotMatch(JSON.stringify(events), /虚构的执行结果/)
    if (!id) { assert.equal(command, undefined); continue }
    assert.equal(command.action, action)
    assert.deepEqual(command.jobIds, [id])
    assert.deepEqual(command.expected.map(x => x.attempt), [id === 'failed' ? 2 : 0])
    const result = { session_uuid: f.sessionId, receipt: { id: command.id, results: [{ jobId: id, status: 'observed',
      state: action === 'skip' ? 'cancelled' : 'waiting_login', ...(action === 'prefill_phone' && { contactStatus: 'verified' }) }] } }
    assert.equal((await f.request('/chat/application-command-result', { ...result, receipt: { ...result.receipt, results: [] } })).status, 409)
    for (let i = 0; i < 2; i++) assert.equal((await f.request('/chat/application-command-result', result)).status, 200)
    for (const extra of [{}, { regenerate: true, generationRequestId: randomUUID() }]) {
      const replay = await f.call(question, extra)
      assert.ok(replay.every(e => !e.applicationCommand))
      assert.equal(replay.find(e => e.content).content.match(/浏览器执行结果/g).length, 1)
      if (action === 'prefill_phone') assert.match(replay.find(e => e.content).content, /手机号已回读核对/)
      if (action === 'skip') assert.match(replay.filter(e => e.applicationCards).at(-1).applicationCards[0].label, /已停止/)
    }
  }
  simulateRace = true
  assert.ok((await f.call(await f.save('之前填失败那家帮我重来一遍'))).every(e => !e.applicationCommand))
  const offline = await f.save('模型离线')
  for (let i = 0; i < 2; i++) {
    const events = await f.call(offline)
    assert.match(events.find(e => e.content).content, /最近同步/)
    assert.equal(events.find(e => e.applicationCards).applicationCards.length, 5)
  }
})

test('the configured main model can request a scoped operation using the provider tool protocol', async t => {
  const provider = http.createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const body = JSON.parse(raw)
    const tool = body.messages.find(m => m.role === 'tool')
    const delta = tool ? { role: 'assistant', content: '等待浏览器回执。' } : { role: 'assistant', tool_calls: [
      { index: 0, id: 'synthetic', type: 'function', function: { name: 'request_application_control', arguments: JSON.stringify({ action: 'skip', positions: [2] }) } },
    ] }
    const chunk = (delta, finish_reason) => 'data: ' + JSON.stringify({ id: 'test', model: 'synthetic', choices: [{ index: 0, delta, finish_reason }] }) + '\n\n'
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.end(chunk(delta, null) + chunk({}, tool ? 'stop' : 'tool_calls') + 'data: [DONE]\n\n')
  }).listen(0, '127.0.0.1')
  await once(provider, 'listening')
  t.after(() => { provider.closeAllConnections(); provider.close() })
  const f = await fixture(t, input => invokeChatAgent({ ...input, provider: { ...input.provider,
    baseUrl: 'http://127.0.0.1:' + provider.address().port + '/v1/chat/completions' }, modelName: 'synthetic' }))
  const events = await f.call(await f.save('第二个不用管，先把它略过去'))
  assert.deepEqual(events.find(e => e.applicationCommand)?.applicationCommand.jobIds, ['blocked'])
})

test('exact 重新填写 resolves a single active login, disambiguates a batch and protects existing receipts', async t => {
  const f = await fixture(t, async () => { throw new Error('direct control should use current progress') })
  const initial = await f.call(await f.save('重新填写'))
  assert.ok(initial.every(e => !e.applicationCommand))
  assert.match(initial.find(e => e.content).content, /多个岗位/)
  const directed = await f.call(await f.save('重试本次失败的岗位'))
  assert.deepEqual(directed.find(e => e.applicationCommand).applicationCommand.jobIds, ['failed'])
  for (const i of [1, 2]) f.progress.jobs[i] = { jobId: f.progress.jobs[i].jobId, state: 'cancelled' }
  f.sync()
  const active = await f.call(await f.save('重新填写'))
  assert.deepEqual(active.find(e => e.applicationCommand).applicationCommand.expected, [{ state: 'waiting_login', attempt: 0 }])
  assert.deepEqual(active.find(e => e.applicationCommand).applicationCommand.jobIds, ['login'])
  assert.equal(active.find(e => e.applicationCommand).applicationCommand.action, 'refill')
  f.progress.jobs[0] = { jobId: 'login', state: 'cancelled' }
  f.sync()
  const terminal = await f.call(await f.save('重新填写'))
  assert.ok(terminal.every(e => !e.applicationCommand))
  assert.match(terminal.find(e => e.content).content, /没有可重新填写的岗位/)
})
