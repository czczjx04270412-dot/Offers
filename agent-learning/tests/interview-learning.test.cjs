const assert = require('node:assert/strict')
const { once } = require('node:events')
const { createServer } = require('node:http')
const { test } = require('node:test')
const { createLearningApp } = require('../server/dist/app')
const { LearningStorage } = require('../server/dist/storage')
const { GrowthRequestError } = require('../server/dist/growthWorkspace')
const { invokeChatAgent } = require('../server/dist/langchain/agents/chatSearchAgent')
const { resolveProviderConfig } = require('../server/dist/utils/aiProvider')
const example = require('../../ai-mock-interview/docs/contracts/interview-learning-v1.example.json')

const input = { sessionId: 'sess_' + 'a'.repeat(32), revision: example.source.report_revision, taskId: example.tasks[0].id }
function source() {
  const handoff = structuredClone(example)
  handoff.source.session_id = input.sessionId
  handoff.source.report_path = 'https://example.invalid/untrusted-redirect'
  handoff.selected_task_id = input.taskId
  handoff.tasks[0].evidence_ids = [handoff.evidence[0].id]
  handoff.evidence[1].answer = 'Unrelated evidence sentinel'
  handoff.transcript.push({ source_index: 999, role: 'user', text: 'Private transcript sentinel', question_id: '' })
  handoff.context.job_description = 'Raw JD sentinel'
  return handoff
}

async function fixture(t, fetchSource, invoke) {
  const storage = new LearningStorage(':memory:')
  const server = createLearningApp({ storage, interviewSource: fetchSource, invoke, defaultModel: { provider: 'Deepseek', apiKey: 'synthetic' } }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); storage.close() })
  const base = `http://127.0.0.1:${server.address().port}/api/agent`
  async function client(auth = '') {
    const init = await fetch(base + '/session')
    const cookie = init.headers.get('set-cookie').split(';')[0]
    await init.json()
    return (path, data, method = data === undefined ? 'GET' : 'POST', origin = 'http://127.0.0.1:5197') =>
      fetch(base + path, { method, headers: { Origin: origin, Cookie: cookie + (auth ? '; ' + auth : ''), 'Content-Type': 'application/json' },
        body: data === undefined ? undefined : JSON.stringify(data) })
  }
  return { storage, client, base }
}

test('verified import creates one native chat, scopes tutor context, and preserves the source snapshot', async t => {
  let available = source()
  let seenCookies, tutor
  const f = await fixture(t, async (request, cookies) => {
    seenCookies = cookies
    if (request.revision !== available.source.report_revision) throw new GrowthRequestError(409, '请刷新复盘')
    return available
  }, async ({ res, tutor: supplied }) => {
    tutor = supplied
    res.setHeader('Content-Type', 'text/event-stream')
    res.end('data: {"content":"请试着解释你的取舍。"}\n\ndata: [DONE]\n\n')
    return { fullContent: '请试着解释你的取舍。', reasoningContent: '' }
  })
  const user = await f.client('sb-local-auth-token.0=test-auth; unrelated=never-forward')
  const other = await f.client()
  const imports = await Promise.all([user('/interview/import', input), user('/interview/import', input)])
  assert.deepEqual(imports.map(item => item.status).sort(), [200, 201])
  const paths = await Promise.all(imports.map(item => item.json()))
  const uuid = paths[0].data.sessionUuid
  assert.equal(paths[1].data.sessionUuid, uuid)
  assert.equal(paths[0].data.path, '/agent-learning/chat/' + uuid)
  assert.equal(seenCookies, 'sb-local-auth-token.0=test-auth')
  const projects = (await (await user('/chat/projects')).json()).data
  assert.equal(projects.length, 1)
  assert.equal(projects[0].kind, 'interview')
  const sessions = (await (await user('/chat/history')).json()).data
  assert.equal(sessions[0].scene_type, 'interview-learning')
  assert.equal(sessions[0].project_id, projects[0].id)
  assert.equal((await other('/interview/' + uuid)).status, 404)
  assert.equal((await other('/chat/getMessage?session_uuid=' + uuid)).status, 404)
  const history = (await (await user('/chat/getMessage?session_uuid=' + uuid)).json()).data
  assert.equal(history.length, 1)
  assert.match(history[0].content, /我们先练习/)
  assert.ok(history[0].content.includes(available.tasks[0].observations[0].suggestion))
  assert.ok(!history[0].content.includes(available.tasks[0].diagnostic_questions[0]))
  const saved = (await (await user('/interview/' + uuid)).json()).data
  assert.equal(saved.reportPath, '/mock-interview/report/' + input.sessionId)
  assert.equal(saved.skillId, 'interview-knowledge')
  assert.equal(saved.evidence.length, 1)
  assert.equal(saved.transcript.at(-1).text, 'Private transcript sentinel')
  assert.deepEqual(JSON.parse(f.storage.db.prepare('SELECT snapshot FROM interview_learning').get().snapshot), available)
  const turn = { session_uuid: uuid, content: '我会先核实需求。', role: 'user' }
  assert.equal((await user('/chat/addMessage', turn)).status, 201)
  assert.match(await (await user('/chat/call', { session_uuid: uuid, userMessage: turn.content })).text(), /解释你的取舍/)
  assert.equal(tutor.data.evidence.length, 1)
  assert.equal(tutor.data.evidence[0].answer, available.evidence[0].answer)
  assert.doesNotMatch(JSON.stringify(tutor), /Raw JD sentinel|Private transcript sentinel|Unrelated evidence sentinel|test-auth/)
  const changed = structuredClone(available)
  changed.source.report_revision = 'revision-2'
  changed.transcript.pop()
  available = changed
  assert.equal((await user('/interview/import', input)).status, 409)
  const fresh = await user('/interview/import', { ...input, revision: 'revision-2' })
  assert.equal(fresh.status, 201)
  assert.notEqual((await fresh.json()).data.sessionUuid, uuid)
  assert.equal((await (await user('/interview/' + uuid)).json()).data.transcript.at(-1).text, 'Private transcript sentinel')
  assert.equal((await user('/chat/delSession/' + uuid, undefined, 'DELETE')).status, 200)
  assert.equal((await user('/interview/' + uuid)).status, 404)
  assert.equal(f.storage.db.prepare('SELECT COUNT(*) AS count FROM interview_learning').get().count, 1)
  assert.equal((await user('/chat/projects/' + projects[0].id, undefined, 'DELETE')).status, 200)
  assert.equal(f.storage.db.prepare('SELECT COUNT(*) AS count FROM interview_learning').get().count, 0)
})

test('whole interview reuses the matching project and one chat, with all source materials', async t => {
  const full = source()
  full.selected_task_id = null
  full.source.created_at = '2026-11-13T12:48:00Z'
  full.context.role = 'AI Agent研发工程师'
  full.context.company = '字节跳动'
  let tutor
  const f = await fixture(t, async request => {
    assert.equal(request.taskId, undefined)
    assert.equal(request.revision, full.source.report_revision)
    return full
  }, async ({ res, tutor: context }) => {
    tutor = context
    res.end('data: [DONE]\n\n')
    return { fullContent: '一起回看原问答。' }
  })
  const user = await f.client()
  const secondUser = await f.client()
  const projectResponse = await user('/chat/projects', { name: '模拟面试' })
  assert.equal(projectResponse.status, 201)
  const project = (await projectResponse.json()).data
  const request = { sessionId: input.sessionId, revision: input.revision }
  const results = await Promise.all([user('/interview/import', request), user('/interview/import', request)])
  assert.deepEqual(results.map(result => result.status).sort(), [200, 201])
  const chats = await Promise.all(results.map(result => result.json()))
  const uuid = chats[0].data.sessionUuid
  assert.equal(chats[1].data.sessionUuid, uuid)
  const projects = (await (await user('/chat/projects')).json()).data
  assert.equal(projects.length, 1)
  const [session] = (await (await user('/chat/history')).json()).data
  assert.equal(session.project_id, project.id)
  assert.equal(session.session_title, 'AI Agent研发工程师 · 字节跳动 · 2026/11/13 20:48')
  const data = (await (await user('/interview/' + uuid)).json()).data
  assert.equal(data.skillId, 'interview-review')
  for (const key of ['context', 'report', 'coverage', 'evidence', 'tasks', 'transcript']) {
    assert.deepEqual(data[key], full[key])
  }
  assert.equal((await secondUser('/interview/' + uuid)).status, 404)
  await (await user('/chat/call', { session_uuid: uuid, userMessage: '先看第二题。' })).text()
  assert.equal(tutor.data.evidence.length, full.tasks[0].evidence_ids.length)
  assert.doesNotMatch(JSON.stringify(tutor), /Unrelated evidence sentinel/)
  assert.equal(tutor.data.company, full.context.company)
  assert.doesNotMatch(JSON.stringify(tutor), /Raw JD sentinel|Private transcript sentinel/)

  full.source.report_revision = 'revised-full'
  full.tasks = []
  const updatedRequest = { ...request, revision: 'revised-full' }
  const updated = await user('/interview/import', updatedRequest)
  assert.equal(updated.status, 200)
  assert.equal((await updated.json()).data.sessionUuid, uuid)
  assert.deepEqual((await (await user('/interview/' + uuid)).json()).data.tasks, [])
  assert.equal((await secondUser('/interview/import', updatedRequest)).status, 201)
  const newProjects = (await (await secondUser('/chat/projects')).json()).data
  assert.equal(newProjects.length, 1)
  assert.equal(newProjects[0].name, '模拟面试')
})

test('guided learning persists one confirmed step at a time and excludes interrupted replies', async t => {
  const full = source()
  full.selected_task_id = null
  full.tasks.unshift({ ...full.tasks[0], id: 'later', topic: '稍后练习', priority: 'medium' })
  let interrupted = true
  let tutor, chatHistory
  const f = await fixture(t, async () => full, async params => {
    tutor = params.tutor; chatHistory = params.chatHistory
    params.res.end('data: [DONE]\n\n')
    return { fullContent: interrupted ? '部分反馈' : '这一句说明了统计对象，可以补上周期。', incomplete: interrupted }
  })
  const user = await f.client()
  const { sessionUuid: uuid } = (await (await user('/interview/import', { sessionId: input.sessionId, revision: input.revision })).json()).data
  const read = async () => (await user('/chat/getMessage?session_uuid=' + uuid)).json()
  const advance = async progress => user('/interview/' + uuid + '/advance', { stepId: progress.steps[progress.index]?.id, startId: progress.startId, feedbackId: progress.feedbackId })
  const answer = async text => {
    await user('/chat/addMessage', { session_uuid: uuid, role: 'user', content: text })
    await (await user('/chat/call', { session_uuid: uuid, userMessage: text })).text()
  }
  let { data, study } = await read()
  assert.equal(study.steps.length, 4)
  assert.match(study.steps[0].label, /产品指标设计.*拆解/)
  assert.match(study.hint, /我主要看日活.*定义一次有效活跃/)
  assert.equal((await read()).study.feedbackId, null)
  assert.doesNotMatch(data[0].content, /想先|选一道|稍后练习/)
  assert.match(data[0].content, /补充活跃事件[\s\S]*示范说法[\s\S]*改写一句/)
  await answer('请从零开始')
  assert.equal((await read()).study.feedbackId, null)
  assert.equal((await advance(study)).status, 409)
  interrupted = false
  await answer('我会统计每天完成一次练习的用户。')
  study = (await read()).study
  assert.equal(study.index, 0)
  assert.ok(study.feedbackId)
  const attempts = await Promise.all([advance(study), advance(study)])
  assert.deepEqual(attempts.map(res => res.status).sort(), [200, 409])
  const next = await read()
  assert.equal(next.study.index, 1)
  assert.equal(next.study.feedbackId, null)
  assert.match(next.study.hint, /统计对象、事件、去重方式与时间周期/)
  assert.notEqual(next.study.hint, study.hint)
  assert.match(next.data.at(-1).content, /小练习/)
  await answer('我会固定统计周期再比较。')
  assert.match(tutor.data.step, /产品指标设计.*练习/)
  assert.ok(!chatHistory.some(message => String(message.content).includes('请从零开始')))
  for (let i = 1; i < 4; i++) {
    if (i > 1) await answer('我准备好了。')
    assert.equal((await advance((await read()).study)).status, 200)
  }
  const end = await read()
  assert.equal(end.study.index, end.study.steps.length)
  assert.equal(end.study.hint, undefined)
  assert.match(end.data.at(-1).content, /已全部完成/)
})

test('existing interview chats acquire a guided opening once and keep historical exchanges', async t => {
  const f = await fixture(t, async () => source())
  const user = await f.client()
  const uuid = (await (await user('/interview/import', input)).json()).data.sessionUuid
  f.storage.db.exec("UPDATE interview_learning SET step_start=NULL; UPDATE messages SET content='旧开场'")
  const read = async () => (await user('/chat/getMessage?session_uuid=' + uuid)).json()
  assert.match((await read()).data[0].content, /改写一句/)
  await user('/chat/addMessage', { session_uuid: uuid, role: 'user', content: '旧的学习记录' })
  f.storage.db.exec('UPDATE interview_learning SET step_start=NULL')
  const migrated = await read()
  assert.equal(migrated.data.length, 3)
  assert.equal(migrated.data[1].content, '旧的学习记录')
  assert.equal(migrated.study.startId, migrated.data[2].id)
  assert.deepEqual((await read()).data, migrated.data)
})

test('unverified, stale and malformed handoffs cannot create a session or inject a snapshot', async t => {
  let behavior = 'denied'
  let calls = 0
  const f = await fixture(t, async () => {
    calls++
    if (behavior === 'denied') throw new GrowthRequestError(404, '找不到可访问的面试记录')
    const handoff = source()
    if (behavior === 'schema') handoff.schema_version = '9.0'
    if (behavior === 'revision') handoff.source.report_revision = 'different-revision'
    if (behavior === 'evidence') handoff.tasks[0].evidence_ids = ['missing']
    return handoff
  })
  const firstUse = await fetch(f.base + '/interview/import', {
    method: 'POST', headers: { Origin: 'http://127.0.0.1:5197', 'Content-Type': 'application/json' }, body: JSON.stringify(input),
  })
  assert.equal(firstUse.status, 428)
  assert.equal(firstUse.headers.get('set-cookie'), null)
  const user = await f.client()
  assert.equal((await user('/interview/import', { ...input, snapshot: source() })).status, 400)
  assert.equal((await user('/interview/import', input, 'POST', 'https://evil.example')).status, 403)
  assert.equal(calls, 0)
  assert.equal((await user('/interview/import', input)).status, 404)
  for (const [kind, status] of [['schema', 502], ['revision', 409], ['evidence', 502]]) {
    behavior = kind
    assert.equal((await user('/interview/import', input)).status, status)
  }
  assert.deepEqual((await (await user('/chat/history')).json()).data, [])
  assert.deepEqual((await (await user('/chat/projects')).json()).data, [])
})

test('the tutor uses the native live SSE adapter with a tool-free model request', async t => {
  let requestBody, finish
  const gate = new Promise(resolve => { finish = resolve })
  const upstream = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    requestBody = JSON.parse(body)
    res.setHeader('Content-Type', 'text/event-stream')
    const send = (delta, reason = null) => res.write('data: ' + JSON.stringify({
      id: 'synthetic-chunk', object: 'chat.completion.chunk', created: 0, model: 'synthetic',
      choices: [{ index: 0, delta, finish_reason: reason }],
    }) + '\n\n')
    send({ role: 'assistant', content: '先确认理解。', reasoning_content: 'hidden reasoning' })
    await gate
    send({ content: '再试一个小练习。' })
    send({}, 'stop')
    res.end('data: [DONE]\n\n')
  }).listen(0, '127.0.0.1')
  await once(upstream, 'listening')
  t.after(async () => { finish(); upstream.closeAllConnections(); await new Promise(resolve => upstream.close(resolve)) })
  const provider = { ...resolveProviderConfig('OpenAI'), baseUrl: `http://127.0.0.1:${upstream.address().port}/v1/chat/completions` }
  const f = await fixture(t, async () => source(), params => invokeChatAgent({ ...params, provider, modelName: 'synthetic' }))
  const user = await f.client()
  const imported = await user('/interview/import', input)
  assert.equal(imported.status, 201)
  const { sessionUuid } = (await imported.json()).data
  const response = await user('/chat/call', { session_uuid: sessionUuid, userMessage: '我想先解释这个概念。' })
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let stream = ''
  try {
    while (!stream.includes('先确认理解。')) {
      const chunk = await reader.read()
      assert.equal(chunk.done, false)
      stream += decoder.decode(chunk.value, { stream: true })
    }
    assert.doesNotMatch(stream, /再试一个小练习/)
    assert.equal(requestBody.tools, undefined)
    assert.equal(requestBody.messages[0].role, 'system')
    finish()
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) break
      stream += decoder.decode(chunk.value, { stream: true })
    }
  } finally {
    finish()
    await reader.cancel().catch(() => undefined)
  }
  assert.match(stream, /再试一个小练习/)
  assert.match(stream, /\[DONE\]/)
  assert.doesNotMatch(stream, /hidden reasoning/)
})
