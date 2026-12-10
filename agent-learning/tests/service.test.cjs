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

test('chat forwards documents and images to the model and exposes only filenames in session history', async t => {
  const calls = []
  const providerServer = require('node:http').createServer(async (req, res) => {
    let body = ''
    for await (const part of req) body += part
    calls.push(JSON.parse(body))
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.end('data: {"type":"response.output_text.delta","delta":"附件已阅读"}\n\n'
      + 'data: {"type":"response.completed","response":{"output":[]}}\n\n')
  }).listen(0, '127.0.0.1')
  await once(providerServer, 'listening')
  t.after(() => { providerServer.closeAllConnections(); providerServer.close() })
  const { invokeChatAgent } = require('../server/dist/langchain/agents/chatSearchAgent')
  const provider = { ...resolveProviderConfig('OpenAI'), baseUrl: `http://127.0.0.1:${providerServer.address().port}/v1/chat/completions` }
  const { request, client, storage } = await fixture(t, {
    defaultModel: { provider: 'OpenAI', apiKey: 'synthetic-attachment-token', model: 'gpt-6.2-sol' },
    invoke: input => invokeChatAgent({ ...input, provider, modelName: 'gpt-6.2-sol' }),
  })

  const session = (await (await request('/chat/addSession', 'POST', { session_title: '附件测试' })).json()).data.session_uuid
  const input = { session_uuid: session, role: 'user', content: '请阅读这些材料。' }
  const bad = { kind: 'image', name: '错误.jpg', dataUrl: 'http://example.invalid/image.jpg' }
  assert.equal((await request('/chat/addMessage', 'POST', { ...input, attachments: [bad] })).status, 400)
  const dataUrl = 'data:image/jpeg;base64,' + Buffer.from([255, 216, 255, 224, 0, 2, 255, 217]).toString('base64')
  const attachments = [{ kind: 'document', name: '资料.zip', text: '[ZIP 内文件 notes.txt]\n附件中的独立证据' },
    { kind: 'image', name: '流程图.png', dataUrl }]
  const saved = await request('/chat/addMessage', 'POST', { ...input, attachments })
  assert.equal(saved.status, 201)
  const answerId = (await saved.json()).data.id
  const path = '/chat/getMessage?session_uuid=' + session
  const history = await (await request(path)).json()
  assert.deepEqual(history.data[0].attachments, attachments.map(({ kind, name }) => ({ kind, name })))
  assert.doesNotMatch(JSON.stringify(history), /附件中的独立证据|data:image/)
  await (await request('/chat/call', 'POST', { session_uuid: session, userMessage: input.content, answerId })).text()
  const current = calls[0].input.at(-1).content
  assert.ok(current.some(part => part.type === 'input_text' && part.text.includes('附件中的独立证据')))
  assert.deepEqual(current.find(part => part.type === 'input_image'), { type: 'input_image', image_url: dataUrl, detail: 'auto' })
  assert.equal(calls[0].tools, undefined)

  await (await request('/chat/call', 'POST', { session_uuid: session, userMessage: '再解释一下图片。' })).text()
  assert.ok(calls[1].input.some(message => Array.isArray(message.content)
    && message.content.some(part => part.type === 'input_image' && part.image_url === dataUrl)))
  assert.equal(calls[1].tools, undefined)

  const { encryptModelApiKey } = require('../server/dist/utils/modelSecret')
  const owner = storage.db.prepare('SELECT id FROM clients').get().id
  storage.saveModel(owner, 'Deepseek', 'deepseek-v4-pro', encryptModelApiKey('synthetic-text-only-token'), ['deepseek-v4-pro'])
  const textOnly = await request('/chat/call', 'POST', { session_uuid: session, userMessage: '只总结文字。' })
  assert.match(await textOnly.text(), /附件已阅读/)
  assert.doesNotMatch(JSON.stringify(calls[2].input), /data:image/)
  assert.match(JSON.stringify(calls[2].input), /流程图.png/)
  const regenerate = { session_uuid: session, userMessage: input.content, answerId, regenerate: true, generationRequestId: 'check-image-model' }
  const unsupported = await request('/chat/call', 'POST', regenerate)
  assert.equal(unsupported.status, 422)
  assert.match((await unsupported.json()).message, /切换到支持图片输入/)
  assert.equal(calls.length, 3)

  storage.saveModel(owner, 'Qwen', 'qwen-plus-latest', encryptModelApiKey('synthetic-text-only-token'), ['qwen-plus-latest'])
  assert.equal((await request('/chat/call', 'POST', { ...regenerate, generationRequestId: 'check-qwen-image-model' })).status, 422)
  assert.equal(calls.length, 3)

  storage.saveModel(owner, 'Relay', 'custom-image-model', encryptModelApiKey('synthetic-relay-attachment-token'),
    ['custom-image-model'], 'https://relay.example.com/v1')
  const currentUpload = await request('/chat/addMessage', 'POST', { ...input, content: '中转读图片。', attachments })
  const currentUploadId = (await currentUpload.json()).data.id
  await (await request('/chat/call', 'POST', { session_uuid: session, userMessage: '中转读图片。', answerId: currentUploadId })).text()
  await (await request('/chat/call', 'POST', { session_uuid: session, userMessage: '继续看刚才的图片。' })).text()
  assert.ok(calls[4].input.some(message => Array.isArray(message.content)
    && message.content.some(part => part.type === 'input_image' && part.image_url === dataUrl)))
  assert.equal((await client()(path)).status, 404)
})

async function saveApplicationQuestion(request, sessionId, content, headers, attachments) {
  const res = await request('/chat/addMessage', 'POST', {
    session_uuid: sessionId, role: 'user', content, clientRequestId: require('node:crypto').randomUUID(), attachments,
  }, headers)
  assert.equal(res.status, 201)
  return { session_uuid: sessionId, userMessage: content, answerId: (await res.json()).data.id }
}

test('official application sessions keep drafts idempotent, scope access, replay safe progress and isolate model inputs', async t => {
  const calls = []
  const providerServer = require('node:http').createServer(async (req, res) => {
    let body = ''
    for await (const part of req) body += part
    calls.push(JSON.parse(body))
    const useTool = calls.length % 2 === 1
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    const chunk = (delta, finish_reason) => 'data: ' + JSON.stringify({ id: 'test-chat', object: 'chat.completion.chunk',
      created: 1, model: 'synthetic', choices: [{ index: 0, delta, finish_reason }] }) + '\n\n'
    res.end(chunk(useTool ? { role: 'assistant', tool_calls: [{ index: 0, id: 'test-tool', type: 'function',
      function: { name: 'read_application_progress', arguments: '{}' } }] } : { role: 'assistant', content: '模拟进度' }, null)
      + chunk({}, useTool ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n')
  }).listen(0, '127.0.0.1')
  await once(providerServer, 'listening')
  t.after(() => { providerServer.closeAllConnections(); providerServer.close() })
  const { invokeChatAgent } = require('../server/dist/langchain/agents/chatSearchAgent')
  const provider = { ...resolveProviderConfig('OpenAI'), baseUrl: 'http://127.0.0.1:' + providerServer.address().port + '/v1/chat/completions' }
  const { request, client, storage } = await fixture(t, {
    defaultModel: { provider: 'OpenAI', apiKey: 'synthetic' },
    invoke: input => invokeChatAgent({ ...input, provider, modelName: 'synthetic' }),
  })
  const endpoint = '/official-applications', headers = { 'X-Knowvia-Account': 'local-resume-preview' }
  const selection = { modelSelection: null, operationId: '11111111-1111-4111-8111-111111111111', ownerId: 'local-resume-preview', resumeId: 'synthetic', resumeRevision: 'v1',
    jobs: [{ jobId: 'job-1', company: '合成企业', title: '合成实习', jobUrl: 'https://demo.jobs.feishu.cn/index/position/7700813619571362098/detail' }] }
  const writeHeaders = { ...headers, Origin: 'http://127.0.0.1:5186' }
  const anonymous = await request(endpoint, 'POST', selection, writeHeaders)
  assert.equal(anonymous.status, 401)
  assert.equal(anonymous.headers.get('set-cookie'), null)
  await request('/session')
  assert.equal((await request(endpoint, 'POST', selection, headers)).status, 403)
  assert.equal((await request(endpoint, 'POST', selection, { ...headers, Origin: 'https://example.test' })).status, 403)
  assert.equal((await request(endpoint, 'POST', selection, { ...writeHeaders, 'Sec-Fetch-Site': 'cross-site' })).status, 403)
  const first = await request(endpoint, 'POST', selection, writeHeaders)
  assert.equal(first.status, 201)
  const session = await first.json(), path = endpoint + '/' + session.sessionId
  assert.equal(session.progress, null)
  assert.equal((await (await request(endpoint, 'POST', selection, writeHeaders)).json()).sessionId, session.sessionId)
  assert.equal((await request(endpoint, 'POST', { ...selection, resumeId: 'other' }, writeHeaders)).status, 409)
  assert.equal((await request(endpoint, 'POST', { ...selection, jobs: [{ ...selection.jobs[0], jobUrl: '%' }] }, writeHeaders)).status, 400)
  const otherBrowser = client()
  assert.equal((await otherBrowser(path, 'GET', undefined, headers)).status, 401)
  await otherBrowser('/session')
  assert.equal((await otherBrowser(path, 'GET', undefined, headers)).status, 404)
  assert.equal((await otherBrowser(path + '/progress', 'PUT', {}, writeHeaders)).status, 404)
  assert.equal((await request(path + '/progress', 'PUT', {}, { ...writeHeaders, 'X-Knowvia-Account': 'other' })).status, 404)
  assert.equal((await request(path, 'GET', undefined, { 'X-Knowvia-Account': 'other' })).status, 404)
  const update = { version: 3, state: 'running', jobs: [{ jobId: 'job-1', state: 'waiting_login' }] }
  assert.equal((await request(path + '/progress', 'PUT', { ...update, code: 'synthetic-otp' }, writeHeaders)).status, 400)
  for (const version of [3, 3, 1]) assert.deepEqual((await (await request(path + '/progress', 'PUT', { ...update, version }, writeHeaders)).json()).progress, update)
  assert.equal((await request(path + '/progress', 'PUT', { ...update, state: 'finished' }, writeHeaders)).status, 409)
  assert.equal((await request('/chat/addMessage', 'POST', { session_uuid: session.sessionId, role: 'user', content: '123987' })).status, 409)
  const question = await saveApplicationQuestion(request, session.sessionId, '整批进度怎么样？', writeHeaders)
  const overview = await request('/chat/call', 'POST', question, writeHeaders)
  assert.equal(overview.status, 200)
  const stream = await overview.text()
  assert.match(stream, /reading_application_progress/)
  assert.match(stream, /模拟进度/)
  assert.deepEqual(calls[0].tools.map(tool => tool.function.name), ['read_application_progress', 'request_application_control'])
  assert.deepEqual(JSON.parse(calls[1].messages.find(message => message.role === 'tool').content),
    { state: 'running', jobs: [{ company: '合成企业', title: '合成实习', state: 'waiting_login' }] })
  const supervision = await request('/chat/call', 'POST', question, writeHeaders)
  const answer = await supervision.text()
  assert.match(answer, /applicationCards/)
  assert.match(answer, /模拟进度/)
  assert.match(answer, /\[DONE\]/)
  assert.equal(calls.length, 2)
  assert.equal(storage.db.prepare("SELECT count(*) AS n FROM sessions WHERE scene_type='official-application'").get().n, 1)
  const checkpoint = (version, job) => request(path + '/progress', 'PUT', {
    version, state: 'finished', jobs: [{ jobId: 'job-1', ...job }],
  }, writeHeaders)
  assert.equal((await checkpoint(4, { state: 'failed', details: { step: 'complete' } })).status, 200)
  const submitted = { state: 'submitted', details: { step: 'complete', receipt: 'confirmed', attempt: 1 } }
  assert.equal((await checkpoint(5, submitted)).status, 409)
  submitted.details.receiptSource = 'job_detail'
  const confirmed = await checkpoint(5, submitted)
  assert.equal(confirmed.status, 200)
  assert.equal((await confirmed.json()).activity[0].entries.at(-1).receiptSource, 'job_detail')
})

test('official application questions only send scoped job evidence and return stable card identifiers', async t => {
  const calls = []
  const { request, client } = await fixture(t, {
    defaultModel: { provider: 'Deepseek', apiKey: 'synthetic' },
    invoke: async ({ application, userMessage, userAttachments, mode, res }) => {
      calls.push({ application, userMessage, userAttachments, mode })
      return { fullContent: '模拟官网说明', reasoningContent: '' }
    },
  })
  const fixtureProgress = require('../../docs/fixtures/official-application-progress.json')
  const accountId = 'local-resume-preview'
  const headers = { 'X-Knowvia-Account': accountId, Origin: 'http://127.0.0.1:5186' }
  const jobs = fixtureProgress.jobs.map(({ jobId }, index) => ({ jobId, company: `合成企业${index + 1}`, title: '合成实习',
    jobUrl: 'https://demo.jobs.feishu.cn/index/position/7700813619571362098/detail' }))
  await request('/session')
  const created = await request('/official-applications', 'POST', {
    modelSelection: null, operationId: '11111111-1111-4111-8111-111111111111', ownerId: accountId, resumeId: 'synthetic', resumeRevision: 'v1', jobs,
  }, headers)
  assert.equal(created.status, 201)
  const { sessionId } = await created.json()
  assert.equal((await request('/official-applications/' + sessionId + '/progress', 'PUT', fixtureProgress, headers)).status, 200)
  const question = await saveApplicationQuestion(request, sessionId, '合成企业1需要我处理什么？', headers)
  assert.equal((await request('/chat/call', 'POST', { session_uuid: sessionId, userMessage: question.userMessage }, headers)).status, 400)
  assert.equal((await request('/chat/call', 'POST', { ...question, userMessage: '123987' }, headers)).status, 409)
  const other = client()
  await other('/session')
  assert.equal((await other('/chat/call', 'POST', question, headers)).status, 404)
  assert.equal(calls.length, 0)
  const stream = await (await request('/chat/call', 'POST', question, headers)).text()
  assert.match(stream, /"applicationCards":\[\{"jobId":"demo-verification","label":"合成企业1 · 合成实习 · 需要验证码"\}\]/)
  assert.match(stream, /1 个岗位需要你处理/)
  assert.equal(calls.length, 0)
  const scoped = await saveApplicationQuestion(request, sessionId, question.userMessage, headers,
    [{ kind: 'document', name: '材料.txt', text: '说明这项验证' }])
  assert.match(await (await request('/chat/call', 'POST', scoped, headers)).text(), /模拟官网说明/)
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].application.jobs.map(row => row.company), ['合成企业1'])
  assert.doesNotMatch(JSON.stringify(calls[0]), /123987|demo-verification|synthetic|jobUrl/)
  const receipts = await saveApplicationQuestion(request, sessionId, '合成企业1的回执', headers)
  const empty = await (await request('/chat/call', 'POST', receipts, headers)).text()
  assert.match(empty, /"applicationCards":\[\]/)
  assert.equal(calls.length, 1)
  const attachment = { kind: 'document', name: '说明.txt', text: '合成文档内容' }
  const document = await saveApplicationQuestion(request, sessionId, '帮我总结附件里的内容', headers, [attachment])
  const general = await request('/chat/call', 'POST', { ...document, mode: 1 }, headers)
  assert.match(await general.text(), /模拟官网说明/)
  assert.deepEqual(calls[1], { application: { state: 'running', jobs: jobs.map((job, i) => ({ company: job.company, title: job.title, state: fixtureProgress.jobs[i].state, details: fixtureProgress.jobs[i].details })) }, userMessage: document.userMessage, userAttachments: [attachment], mode: 1 })
  const history = (await (await request('/chat/getMessage?session_uuid=' + sessionId)).json()).data
  assert.deepEqual(history.find(row => row.reply_to_id === question.answerId).applicationCards,
    [{ jobId: 'demo-verification', label: '合成企业1 · 合成实习 · 需要验证码' }])
  assert.equal(history.find(row => row.id === document.answerId).attachments[0].name, attachment.name)
})

test('official application detail examples round-trip as owner-scoped progress without accepting private fields', async t => {
  const { request, storage } = await fixture(t)
  const progress = require('../../docs/fixtures/official-application-progress.json')
  const headers = { 'X-Knowvia-Account': 'local-resume-preview', Origin: 'http://127.0.0.1:5186' }
  const jobs = progress.jobs.map(({ jobId }) => ({ jobId, company: '合成企业', title: '合成实习',
    jobUrl: 'https://demo.jobs.feishu.cn/index/position/7700813619571362098/detail' }))
  await request('/session')
  const create = await request('/official-applications', 'POST', {
    operationId: '11111111-1111-4111-8111-111111111111', ownerId: 'local-resume-preview',
    resumeId: 'synthetic', resumeRevision: 'v1', jobs,
  }, headers)
  assert.equal(create.status, 201)
  const { sessionId } = await create.json()
  const path = '/official-applications/' + sessionId
  const write = details => request(path + '/progress', 'PUT', details, headers)
  const modifyFirst = details => ({ ...progress, jobs: [{ ...progress.jobs[0], details }, ...progress.jobs.slice(1)] })
  const first = progress.jobs[0].details
  for (const details of [{ ...first, code: '123456' }, { ...first, label: 'private field value' },
    { ...first, attempts: ['123456'] }, { ...first, receipt: 'confirmed' }]) {
    assert.equal((await write(modifyFirst(details))).status, 400)
  }
  assert.equal((await write({ ...progress, jobs: progress.jobs.toReversed() })).status, 400)
  assert.equal((await write(progress)).status, 200)
  assert.deepEqual((await (await write(progress)).json()).progress, progress)
  assert.equal((await write(modifyFirst({ step: 'check_login' }))).status, 409)
  assert.deepEqual((await (await write({ ...progress, version: 5, jobs: jobs.map(({ jobId }) => ({ jobId, state: 'opening' })) })).json()).progress, progress)
  const response = await request(path, 'GET', undefined, headers)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.deepEqual((await response.json()).progress, progress)

  const { applicationOverview } = require('../server/dist/officialApplications')
  const { owner } = storage.db.prepare('SELECT owner FROM official_application_sessions WHERE session_id=?').get(sessionId)
  assert.deepEqual(applicationOverview(storage, owner, sessionId, '整批进度').jobs.map(job => job.details),
    progress.jobs.map(job => job.details))

  const awaitingReceipt = { ...progress, version: 7, jobs: [{
    jobId: 'demo-verification', state: 'filled', details: {
      step: 'verify_receipt', pauseReason: 'receipt_unconfirmed', attempts: ['submit_attempted'],
      nextAction: 'check_receipt', receipt: 'unknown',
    },
  }, ...progress.jobs.slice(1)] }
  const pending = await write(awaitingReceipt)
  assert.equal(pending.status, 200)
  assert.deepEqual((await pending.json()).progress, awaitingReceipt)

  const fillAgain = { jobId: 'demo-verification', state: 'filling', details: { step: 'fill_form' } }
  const retryBeforeReceipt = { ...awaitingReceipt, version: 8, jobs: [fillAgain, ...awaitingReceipt.jobs.slice(1)] }
  assert.equal((await write(retryBeforeReceipt)).status, 409)
  const attemptAgain = { ...fillAgain, details: { ...fillAgain.details, attempt: 1 } }
  assert.equal((await write({ ...retryBeforeReceipt, jobs: [attemptAgain, ...retryBeforeReceipt.jobs.slice(1)] })).status, 409)
  const retryQuestion = await saveApplicationQuestion(request, sessionId, '重新填写', headers)
  const refillStream = await (await request('/chat/call', 'POST', retryQuestion, headers)).text()
  const refill = refillStream.split('\n').find(line => line.startsWith('data: {"applicationCommand"'))
  assert.deepEqual(JSON.parse(refill.slice(6)).applicationCommand.jobIds, ['demo-technical'])
  const confirmed = { ...retryBeforeReceipt, jobs: [{
    jobId: 'demo-verification', state: 'submitted', details: { step: 'complete', receipt: 'confirmed' },
  }, ...retryBeforeReceipt.jobs.slice(1)] }
  const results = await Promise.all([write(confirmed), write(confirmed)])
  for (const result of results) {
    assert.equal(result.status, 200)
    assert.deepEqual((await result.json()).progress, confirmed)
  }
  assert.equal((await write({ ...retryBeforeReceipt, version: 9 })).status, 409)
  assert.equal((await write({ ...confirmed, version: 9, jobs: [attemptAgain, ...confirmed.jobs.slice(1)] })).status, 409)
  const saved = await request(path, 'GET', undefined, headers)
  assert.deepEqual((await saved.json()).progress, confirmed)
})

test('official application field matching uses the selected main model and pauses for missing facts', async t => {
  const observed = []
  const { request, storage, client } = await fixture(t, {
    defaultModel: { provider: 'OpenAI', apiKey: 'service-key' },
    invokeApplicationFields: async (config, input) => {
      observed.push({ provider: config.provider, model: config.model, input })
      return [{ index: 0, fact: 0 }, { index: 1, fact: 0 }, { index: 2, fact: 0, draft: '我在合成大学学习。' }]
    },
  })
  const headers = { 'X-Knowvia-Account': 'local-resume-preview', Origin: 'http://127.0.0.1:5186' }
  await request('/session')
  const endpoint = '/official-applications'
  const job = { jobId: 'synthetic-job', company: '合成企业', title: '合成实习',
    jobUrl: 'https://demo.jobs.feishu.cn/index/position/7700813619571362098/detail' }
  const resume = { resumeId: 'chosen', resumeRevision: 'v1' }
  const { sessionId } = await (await request(endpoint, 'POST', { ...resume,
    operationId: '11111111-1111-4111-8111-111111111111', ownerId: headers['X-Knowvia-Account'], jobs: [job],
  }, headers)).json()
  const { encryptModelApiKey } = require('../server/dist/utils/modelSecret')
  const owner = storage.db.prepare('SELECT owner FROM official_application_sessions WHERE session_id=?').get(sessionId).owner
  storage.saveModel(owner, 'Qwen', 'qwen-plus', encryptModelApiKey('synthetic-qwen-key'), ['qwen-plus'])
  const path = endpoint + '/' + sessionId
  assert.equal((await request(path + '/model', 'PUT', { modelSelection: null, previous: null }, headers)).status, 200)
  const match = path + '/jobs/' + job.jobId + '/field-matches'
  const input = { ...resume, promptId: '66666666-6666-4666-8666-666666666666', questions: [
    { index: 0, type: 'select', label: '毕业院校', options: ['合成大学', '其他'] },
    { index: 1, type: 'text', label: '成绩排名', options: [] },
    { index: 2, type: 'textarea', label: '自我介绍', options: [] },
  ], facts: [{ value: '合成大学', kind: 'school', education: 0 }] }
  assert.equal((await request(match, 'POST', input, headers)).status, 409)
  const progress = { version: 1, state: 'running', jobs: [{
    jobId: job.jobId, state: 'needs_attention', details: { step: 'review_form', pauseReason: 'missing_info', nextAction: 'supply_info' },
  }] }
  assert.equal((await request(path + '/progress', 'PUT', progress, headers)).status, 200)
  const other = client()
  await other('/session')
  assert.equal((await other(match, 'POST', input, headers)).status, 404)
  assert.equal((await request(match, 'POST', { ...input, resumeRevision: 'changed' }, headers)).status, 400)
  assert.equal((await request(match, 'POST', { ...input, facts: [{ ...input.facts[0], value: 'secret@example.test' }] }, headers)).status, 400)
  const results = await Promise.all([request(match, 'POST', input, headers), request(match, 'POST', input, headers)])
  for (const result of results) {
    assert.equal(result.status, 200)
    assert.deepEqual(await result.json(), { matches: [{ index: 0, value: '合成大学' }], drafts: [{ index: 2, value: '我在合成大学学习。' }] })
  }
  assert.equal(observed.length, 1)
  assert.deepEqual(observed[0], { provider: 'Qwen', model: 'qwen-plus',
    input: { questions: [input.questions[0], input.questions[2]], facts: input.facts } })
  assert.equal((await request(match, 'POST', { ...input, questions: input.questions.slice(1) }, headers)).status, 409)
  assert.equal((await request(path + '/progress', 'PUT', { ...progress, version: 2, state: 'cancelled' }, headers)).status, 200)
  assert.equal((await request(match, 'POST', input, headers)).status, 409)
  assert.doesNotMatch((await (await request(path, 'GET', undefined, headers)).text()), /合成大学|成绩排名|自我介绍/)
})

test('official application auxiliary recovery is claimed once per job and field', { timeout: 15_000 }, async t => {
  const calls = []
  let release
  const held = new Promise(resolve => { release = resolve })
  let modelStarted
  const started = new Promise(resolve => { modelStarted = resolve })
  const { request, storage, client } = await fixture(t, {
    defaultModel: { provider: 'OpenAI', apiKey: 'synthetic-main' },
    invokeApplicationRecovery: async (model, evidence) => {
      calls.push({ provider: model.provider, evidence })
      if (calls.length === 1) { modelStarted(); return held }
      return 'submit'
    },
  })
  const headers = { 'X-Knowvia-Account': 'local-resume-preview', Origin: 'http://127.0.0.1:5186' }
  await request('/session')
  const endpoint = '/official-applications'
  const jobs = ['job-one', 'job-two'].map(jobId => ({ jobId, company: '合成企业', title: '合成实习',
    jobUrl: 'https://demo.jobs.feishu.cn/index/position/7700813619571362098/detail' }))
  const { sessionId } = await (await request(endpoint, 'POST', {
    operationId: '11111111-1111-4111-8111-111111111111', ownerId: headers['X-Knowvia-Account'],
    resumeId: 'synthetic', resumeRevision: 'v1', jobs,
  }, headers)).json()
  const base = endpoint + '/' + sessionId
  const block = (kind = 'school') => ({ field: 'education.0.' + kind, reason: 'field_readback' })
  const recover = (job = jobs[0], blocker = block()) => request(base + '/jobs/' + job.jobId + '/technical-recovery', 'POST', blocker, headers)
  const publish = (version, first = block(), second = block()) => request(base + '/progress', 'PUT', {
    version, state: 'running', jobs: [first, second].map((blocker, index) => ({ jobId: jobs[index].jobId,
      state: blocker ? 'needs_attention' : 'filling', ...(blocker && { details: {
        step: 'review_form', pauseReason: 'technical_blocker', nextAction: 'open_website', blocker,
      } }),
    })),
  }, headers)
  assert.equal((await recover()).status, 409)
  assert.equal((await publish(1, null)).status, 200)
  assert.equal((await recover()).status, 409)
  assert.equal((await publish(2)).status, 200)
  assert.deepEqual(await (await recover()).json(), { outcome: 'unconfigured', attempted: false })
  assert.equal(calls.length, 0)
  const owner = storage.db.prepare('SELECT owner FROM official_application_sessions WHERE session_id=?').get(sessionId).owner
  const { encryptModelApiKey } = require('../server/dist/utils/modelSecret')
  storage.saveOptionalModel(owner, 'auxiliary', { provider: 'Qwen', model: 'qwen-plus', secret: encryptModelApiKey('synthetic-aux') })
  const other = client()
  await other('/session')
  assert.equal((await other(base + '/jobs/job-one/technical-recovery', 'POST', block(), headers)).status, 404)
  assert.equal((await recover(jobs[0], { ...block(), page: 'private@example.test' })).status, 400)
  const first = recover()
  await started
  assert.deepEqual(await (await recover()).json(), { outcome: 'pending', attempted: true })
  release('retry_form')
  assert.deepEqual(await (await first).json(), { outcome: 'retry_form', attempted: true })
  assert.deepEqual(await (await recover()).json(), { outcome: 'retry_form', attempted: true })
  assert.deepEqual(calls, [{ provider: 'Qwen', evidence: { ...block(), system: 'feishu', attempted: 'fill_and_read_back' } }])
  assert.equal((await publish(3, block('major'))).status, 200)
  assert.deepEqual(await (await recover(jobs[0], block('major'))).json(), { outcome: 'unavailable', attempted: true })
  assert.deepEqual(await (await recover(jobs[1])).json(), { outcome: 'unavailable', attempted: true })
  storage.db.prepare('UPDATE official_application_recoveries SET outcome=?, deadline=? WHERE session_id=? AND job_id=?')
    .run('pending', 0, sessionId, jobs[1].jobId)
  assert.deepEqual(await (await recover(jobs[1])).json(), { outcome: 'unavailable', attempted: true })
  assert.equal(calls.length, 3)
})

test('official application main decisions authorize auxiliary recovery for only the current job and gate', async t => {
  const { randomUUID } = require('node:crypto')
  const calls = []
  let auxiliary = 0
  const { request, storage } = await fixture(t, {
    defaultModel: { provider: 'OpenAI', apiKey: 'synthetic-main' },
    invokeApplicationDecision: async (model, evidence) => {
      assert.equal(model.provider, 'OpenAI')
      calls.push(evidence)
      return evidence.blocker?.field.endsWith('.school') ? 'use_auxiliary' : 'submit'
    },
    invokeApplicationRecovery: async () => { auxiliary++; return 'retry_form' },
  })
  const headers = { 'X-Knowvia-Account': 'local-resume-preview', Origin: 'http://127.0.0.1:5186' }
  await request('/session')
  const jobs = ['first', 'second'].map(jobId => ({ jobId, company: '合成企业', title: '合成实习',
    jobUrl: 'https://demo.jobs.feishu.cn/index/position/7700813619571362098/detail' }))
  const { sessionId } = await (await request('/official-applications', 'POST', {
    modelSelection: null, operationId: randomUUID(), ownerId: headers['X-Knowvia-Account'], resumeId: 'synthetic', resumeRevision: 'v1', jobs,
  }, headers)).json()
  const owner = storage.db.prepare('SELECT owner FROM official_application_sessions WHERE session_id=?').get(sessionId).owner
  const { encryptModelApiKey } = require('../server/dist/utils/modelSecret')
  storage.saveOptionalModel(owner, 'auxiliary', { provider: 'Qwen', model: 'qwen-plus', secret: encryptModelApiKey('synthetic-aux') })
  const base = '/official-applications/' + sessionId
  const observed = jobs.map(({ jobId }, i) => ({ jobId, state: 'needs_attention', details: {
    step: 'review_form', pauseReason: 'technical_blocker',
    blocker: { field: i ? 'education.0.major' : 'education.0.school', reason: 'field_readback' },
    agent: { id: randomUUID(), evidence: { phase: 'technical' } },
  } }))
  const publish = version => request(base + '/progress', 'PUT', { version, state: 'running', jobs: observed }, headers)
  const decide = ({ jobId, details }, decisionId = details.agent.id) =>
    request(base + '/jobs/' + jobId + '/decision', 'POST', { decisionId }, headers)
  const recover = ({ jobId, details }) =>
    request(base + '/jobs/' + jobId + '/technical-recovery', 'POST', details.blocker, headers)
  assert.equal((await publish(1)).status, 200)
  assert.equal((await recover(observed[0])).status, 409)
  assert.equal((await decide(observed[0], observed[1].details.agent.id)).status, 409)
  observed[0].details.agent.result = { action: 'use_auxiliary', source: 'main' }
  assert.equal((await publish(2)).status, 409)
  const allowed = await (await decide(observed[0])).json()
  assert.deepEqual(allowed, observed[0].details.agent.result)
  assert.deepEqual(await (await decide(observed[0])).json(), allowed)
  const second = await (await decide(observed[1])).json()
  assert.equal(second.reconnecting, true)
  assert.equal((await publish(2)).status, 200)
  assert.equal((await recover(observed[1])).status, 409)
  assert.deepEqual(await (await recover(observed[0])).json(), { outcome: 'retry_form', attempted: true })
  assert.deepEqual(await (await recover(observed[0])).json(), { outcome: 'retry_form', attempted: true })
  assert.equal(auxiliary, 1)
  assert.deepEqual(calls, observed.map(({ details }) => ({ phase: 'technical', system: 'feishu',
    blocker: details.blocker, allowed: ['use_auxiliary', 'manual'] })))
})

test('live application decisions reconnect at the same gate, deduplicate retries and isolate jobs', { timeout: 30000 }, async t => {
  const { randomUUID } = require('node:crypto')
  const calls = []
  let retryStarted, releaseRetry
  const started = new Promise(resolve => { retryStarted = resolve })
  const held = new Promise(resolve => { releaseRetry = resolve })
  const { request, storage } = await fixture(t, {
    defaultModel: { provider: 'OpenAI', apiKey: 'synthetic' },
    invokeApplicationDecision: async (_model, evidence, signal) => {
      calls.push(evidence)
      if (evidence.phase === 'start') return 'open_job'
      if (calls.length === 1) return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
      if (calls.length === 3) return 'prepare_verification' // Cannot restart verification from a challenge.
      retryStarted()
      return held
    },
  })
  const headers = { 'X-Knowvia-Account': 'local-resume-preview', Origin: 'http://127.0.0.1:5186' }
  await request('/session')
  const jobs = ['one', 'two'].map(jobId => ({ jobId, title: '合成实习', company: '合成企业',
    jobUrl: 'https://demo.jobs.feishu.cn/index/position/7700813619571362098/detail' }))
  const { sessionId } = await (await request('/official-applications', 'POST', {
    modelSelection: null, operationId: randomUUID(), ownerId: headers['X-Knowvia-Account'], resumeId: 'synthetic', resumeRevision: 'v1', jobs,
  }, headers)).json()
  const base = '/official-applications/' + sessionId
  const id = randomUUID()
  const checkpoint = { version: 1, state: 'running', jobs: [
    { jobId: 'one', state: 'waiting_login', details: { step: 'check_login', agent:
      { id, evidence: { phase: 'verification', live: true, stage: 'challenge', channel: 'phone' } } } },
    { jobId: 'two', state: 'queued', details: { step: 'queued', agent: { id, evidence: { phase: 'start', live: true } } } },
  ] }
  const progress = await request(base + '/progress', 'PUT', checkpoint, headers)
  assert.equal(progress.status, 200)
  const { activity } = await progress.json()
  assert.equal(activity[0].entries[0].agent.verificationStage, 'challenge')
  const decide = async jobId => (await request(base + '/jobs/' + jobId + '/decision', 'POST', { decisionId: id }, headers)).json()
  const expire = () => storage.db.prepare('UPDATE official_application_decisions SET deadline=0 WHERE session_id=? AND job_id=? AND decision_id=?')
    .run(sessionId, 'one', id)
  const unavailable = await decide('one')
  assert.deepEqual(unavailable, { pending: true, reconnecting: true, retryAfterMs: 2000 })
  assert.equal((await decide('one')).reconnecting, true)
  assert.deepEqual(await decide('two'), { source: 'main', action: 'open_job' })
  assert.deepEqual(calls.map(call => call.phase), ['verification', 'start'])
  expire()
  assert.deepEqual(await decide('one'), { pending: true, reconnecting: true, retryAfterMs: 4000 })
  expire()
  const retry = decide('one')
  await started
  assert.equal((await decide('one')).pending, true)
  releaseRetry('await_user')
  assert.deepEqual(await retry, { source: 'main', action: 'await_user' })
  assert.deepEqual(await decide('one'), { source: 'main', action: 'await_user' })
  assert.equal(calls.length, 4)
  assert.deepEqual(calls[3].allowed, ['await_user', 'manual'])
  assert.equal(calls[3].stage, 'challenge')
})

test('live model history follows the selected job through user verification and never crosses job boundaries', async t => {
  const { randomUUID } = require('node:crypto')
  const inputs = []
  const { request } = await fixture(t, {
    defaultModel: { provider: 'Qwen', apiKey: 'synthetic' },
    invokeApplicationDecision: async (_model, input) => {
      inputs.push(JSON.parse(JSON.stringify(input)))
      return input.allowed[0]
    },
  })
  await request('/session')
  const ownerId = 'local-resume-preview'
  const headers = { 'X-Knowvia-Account': ownerId, Origin: 'http://127.0.0.1:5186' }
  const jobs = ['one', 'two'].map(jobId => ({ jobId, title: '保密岗位名', company: '合成公司',
    jobUrl: 'https://demo.jobs.feishu.cn/index/position/7700813619571362098/detail' }))
  const { sessionId } = await (await request('/official-applications', 'POST', {
    modelSelection: null, operationId: randomUUID(), ownerId, resumeId: 'synthetic', resumeRevision: 'v1', jobs,
  }, headers)).json()
  const base = '/official-applications/' + sessionId
  const observe = (jobId, state, step, evidence) => ({ jobId, state, details: { step, agent: { id: randomUUID(), evidence } } })
  const rows = [observe('one', 'queued', 'queued', { phase: 'start', live: true }),
    observe('two', 'waiting_login', 'check_login', { phase: 'verification', live: true, stage: 'code_error' })]
  let version = 0
  const publish = async () => assert.equal((await request(base + '/progress', 'PUT',
    { version: ++version, state: 'running', jobs: rows }, headers)).status, 200)
  const decide = async row => {
    const response = await request(base + '/jobs/' + row.jobId + '/decision', 'POST', { decisionId: row.details.agent.id }, headers)
    assert.equal(response.status, 200)
    row.details.agent.result = await response.json()
    return inputs.at(-1)
  }
  await publish()
  assert.equal((await decide(rows[0])).history, undefined)
  assert.equal((await decide(rows[1])).history, undefined)
  await publish()
  rows[0] = observe('one', 'waiting_login', 'check_login', { phase: 'verification', live: true, stage: 'sms_sent' })
  await publish()
  assert.deepEqual((await decide(rows[0])).history, [{ state: 'queued', step: 'queued', phase: 'start', action: 'open_job' }])
  await publish()
  // The user finished signing in on the ATS. Only its subsequent observed form is current.
  rows[0] = observe('one', 'waiting_form', 'read_form', { phase: 'form', live: true, supported: true, basic: 1, education: 0 })
  rows[1] = observe('two', 'waiting_login', 'check_login', { phase: 'verification', live: true, stage: 'ready' })
  await publish()
  const first = await decide(rows[0])
  assert.equal(first.phase, 'form')
  assert.deepEqual(first.history, [
    { state: 'queued', step: 'queued', phase: 'start', action: 'open_job' },
    { state: 'waiting_login', step: 'check_login', phase: 'verification', action: 'await_user', verificationStage: 'sms_sent' },
  ])
  assert.deepEqual((await decide(rows[1])).history, [
    { state: 'waiting_login', step: 'check_login', phase: 'verification', action: 'await_user', verificationStage: 'code_error' },
  ])
  assert.doesNotMatch(JSON.stringify(inputs), /demo.jobs|保密岗位名|合成公司|sessionId|jobId/)
  rows[1] = observe('two', 'filled', 'review_form', { phase: 'review', verified: 2 })
  await publish()
  assert.equal((await decide(rows[1])).history, undefined)
})

test('application history keeps the latest six distinct coded steps, omitting untrusted and current observations', () => {
  const { recentApplicationHistory } = require('../server/dist/officialApplicationProgress')
  const rows = ['queued', 'opening', 'waiting_login', 'waiting_form', 'filling', 'needs_attention', 'filled'].map(state => ({
    state, label: 'raw@synthetic.test', agent: undefined,
  }))
  const activity = [{ jobId: 'one', entries: [...rows, rows[4], { state: 'raw@synthetic.test' }, { state: 'submitted' }] }]
  const steps = recentApplicationHistory(activity, 'one')
  assert.deepEqual(steps.map(step => step.state), ['opening', 'waiting_login', 'waiting_form', 'needs_attention', 'filled', 'filling'])
  assert.doesNotMatch(JSON.stringify(steps), /raw@|submitted/)
})

test('live navigation actions require a fresh page observation and remaining read budget', () => {
  const { allowedApplicationActions } = require('../server/dist/officialApplicationDecisionContract')
  const evidence = { phase: 'navigation', live: true, reason: 'job_detail', readRetries: 0, receiptRead: 'not_visible' }
  const page = { hasApplicationEntry: true, hasDialog: false, hasLogin: false, editableFields: 0 }
  assert.deepEqual(allowedApplicationActions(evidence), ['inspect_page', 'retry_read', 'manual'])
  assert.deepEqual(allowedApplicationActions({ ...evidence, page }), ['enter_form', 'retry_read', 'manual'])
  assert.deepEqual(allowedApplicationActions({ ...evidence, page, receiptRead: 'unavailable' }), ['retry_read', 'manual'])
  assert.deepEqual(allowedApplicationActions({ ...evidence, page, reason: 'intermediate_redirect' }), ['retry_read', 'manual'])
  assert.deepEqual(allowedApplicationActions({ ...evidence, page: { ...page, hasApplicationEntry: false } }), ['retry_read', 'manual'])
  for (const mixed of [{ hasDialog: true }, { hasLogin: true }, { editableFields: 1 }])
    assert.deepEqual(allowedApplicationActions({ ...evidence, page: { ...page, ...mixed } }), ['retry_read', 'manual'])
  assert.deepEqual(allowedApplicationActions({ ...evidence, readRetries: 3, page }), ['manual'])
  assert.deepEqual(allowedApplicationActions({ ...evidence, live: undefined }), ['retry_read', 'manual'])
  const unknownForm = { phase: 'navigation', live: true, reason: 'form_unrecognized', readRetries: 1,
    page: { hasApplicationEntry: false, hasDialog: false, hasLogin: false, editableFields: 2 } }
  assert.deepEqual(allowedApplicationActions(unknownForm), ['read_fields', 'retry_read', 'manual'])
  for (const blocked of [
    { ...unknownForm, page: undefined }, { ...unknownForm, live: undefined }, { ...unknownForm, readRetries: 3 },
    { ...unknownForm, reason: 'read_error' }, { ...unknownForm, page: { ...unknownForm.page, editableFields: 0 } },
    { ...unknownForm, page: { ...unknownForm.page, hasLogin: true } }, { ...unknownForm, page: { ...unknownForm.page, hasDialog: true } },
  ]) assert.equal(allowedApplicationActions(blocked).includes('read_fields'), false)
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
  await request('/session')
  const settings = await request('/model-settings/chat-models')
  assert.equal(settings.status, 200)
  const response = await settings.text()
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
