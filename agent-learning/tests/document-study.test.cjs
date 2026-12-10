const test = require('node:test')
const assert = require('node:assert/strict')
const { once } = require('node:events')
const { createServer } = require('node:http')
const { mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { createLearningApp } = require('../server/dist/app')
const { LearningStorage } = require('../server/dist/storage')

const document = { kind: 'document', name: '试验记录.txt', text: '实验组连续观察了七天，记录新用户的激活情况。完整的私有段落只供模型阅读。' }
const feedback = { quote: '实验组连续观察了七天', feedback: '比较激活率前应明确观察周期。', exercise: '用自己的话定义实验组的激活率。' }

async function fixture(t, invokeDocumentStudy, fetchModelCatalog) {
  const folder = mkdtempSync(join(tmpdir(), 'knowvia-study-'))
  const file = join(folder, 'study.sqlite')
  let cookie = '', server, storage, base
  async function stop() {
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
    storage.close()
  }
  async function start() {
    storage = new LearningStorage(file)
    server = createLearningApp({ storage, defaultModel: { provider: 'OpenAI', model: 'gpt-6.2-sol', apiKey: 'synthetic-test-key' }, fetchModelCatalog, invokeDocumentStudy }).listen(0, '127.0.0.1')
    await once(server, 'listening')
    base = `http://127.0.0.1:${server.address().port}/api/agent`
  }
  await start()
  t.after(async () => { await stop(); rmSync(folder, { recursive: true, force: true }) })
  async function request(path, body, identity = cookie) {
    const res = await fetch(base + path, { method: body === undefined ? 'GET' : 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: identity }, body: body === undefined ? undefined : JSON.stringify(body) })
    if (!cookie) cookie = res.headers.get('set-cookie').split(';')[0]
    return { status: res.status, ...await res.json() }
  }
  const session = (await request('/chat/addSession', { session_title: '合成研读' })).data.session_uuid
  const image = { kind: 'image', name: '示意.jpg', dataUrl: 'data:image/jpeg;base64,' + Buffer.from([255,216,255,224,0,2,255,217]).toString('base64') }
  const attached = await request('/chat/addMessage', { session_uuid: session, role: 'user', content: '补充资料', attachments: [image, document] })
  const id = attached.data.id
  return { request, session, id, path: `/chat/document-study/${session}/${id}`, db: () => storage.db,
    restart: async () => { await stop(); await start() } }
}

test('saved document pauses before model use, resumes after restart, fences concurrent answers and restores feedback passively', async t => {
  const entered = Promise.withResolvers(), finish = Promise.withResolvers()
  let calls = 0
  const f = await fixture(t, async input => {
    calls++
    assert.deepEqual(input.document, document)
    assert.equal(input.goal, '理解用户激活')
    assert.equal(input.config.modelName, 'gpt-6.2-sol')
    entered.resolve()
    await finish.promise
    return feedback
  })
  const { request, path } = f
  assert.deepEqual((await request(path)).data, [])
  assert.equal((await request(path + '/0/start', {})).status, 404)
  assert.equal((await request(path + '/1/start', {})).data.status, 'awaiting_goal')
  assert.equal((await request(path + '/1/start', {})).data.status, 'awaiting_goal')
  await f.restart()
  const restored = await request(path)
  assert.equal(restored.data[0].status, 'awaiting_goal')
  assert.ok(!JSON.stringify(restored).includes(document.text))
  assert.equal((await request(path, undefined, '')).status, 404)
  assert.equal((await request(path + '/1/answer', { goal: '读取' }, '')).status, 404)
  assert.equal(calls, 0)
  const choices = await request('/model-settings/chat-models')
  const selection = { provider: choices.provider, model: choices.model, revision: choices.revision }
  const answer = { goal: '理解用户激活', modelSelection: selection }
  const job = request(path + '/1/answer', answer)
  const outcome = await Promise.race([entered.promise.then(() => 'entered'), job])
  assert.equal(outcome, 'entered', JSON.stringify(outcome))
  try {
    assert.equal((await request(path)).data[0].status, 'generating')
    assert.equal((await request(path + '/1/answer', answer)).data.status, 'generating')
    assert.equal((await request(path + '/1/answer', { goal: '覆盖' })).status, 409)
    assert.equal((await request(path + '/1/retry', {})).data.status, 'generating')
  } finally { finish.resolve() }
  assert.deepEqual((await job).data.feedback, feedback)
  await f.restart()
  assert.equal((await request(path + '/1/answer', answer)).data.status, 'completed')
  assert.deepEqual((await request(path)).data[0].feedback, feedback)
  assert.equal((await request('/chat/getMessage?session_uuid=' + f.session)).data.length, 1)
  assert.equal(calls, 1)
})

test('invalid selection, failed grounding and expired workers preserve the goal and allow an explicit retry', async t => {
  let calls = 0
  const f = await fixture(t, async ({ goal }) => {
    assert.equal(goal, '准备数据岗位')
    return ++calls === 1 ? { ...feedback, quote: '文档没有给出的数字' } : feedback
  })
  const { request, path } = f
  await request(path + '/1/start', {})
  const stale = await request(path + '/1/answer', { goal: '准备数据岗位', modelSelection: { provider: 'OpenAI', model: 'gpt-6.2-sol', revision: '0'.repeat(64) } })
  assert.equal(stale.data.status, 'failed')
  assert.match(stale.data.error, /模型配置/)
  assert.equal(calls, 0)
  const invalid = await request(path + '/1/retry', {})
  assert.equal(invalid.data.status, 'failed')
  assert.equal(invalid.data.feedback, null)
  assert.equal((await request(path + '/1/answer', { goal: '准备数据岗位' })).data.status, 'failed')
  assert.equal(calls, 1)
  f.db().prepare("UPDATE document_studies SET status='generating',attempt='interrupted',lease=0").run()
  await f.restart()
  assert.match((await request(path)).data[0].error, /中断/)
  assert.equal((await request(path)).data[0].goal, '准备数据岗位')
  assert.equal(calls, 1)
  assert.deepEqual((await request(path + '/1/retry', {})).data.feedback, feedback)
  assert.equal((await request(path + '/1/retry', {})).data.status, 'completed')
  assert.equal(calls, 2)
  f.db().prepare('DELETE FROM messages WHERE id=?').run(f.id)
  assert.equal(f.db().prepare('SELECT count(*) AS count FROM document_studies').get().count, 0)
  assert.equal((await request(path)).status, 404)
})

test('late model response cannot replace the newer retry receipt', async t => {
  const entered = Promise.withResolvers(), finish = Promise.withResolvers()
  let calls = 0
  const f = await fixture(t, async () => {
    if (++calls === 1) {
      entered.resolve()
      await finish.promise
      return { ...feedback, exercise: '迟到的反馈' }
    }
    return feedback
  })
  await f.request(f.path + '/1/start', {})
  const pending = f.request(f.path + '/1/answer', { goal: '复盘实验' })
  assert.equal(await Promise.race([entered.promise.then(() => 'entered'), pending]), 'entered')
  try {
    f.db().prepare("UPDATE document_studies SET lease=0 WHERE status='generating'").run()
    assert.deepEqual((await f.request(f.path + '/1/retry', {})).data.feedback, feedback)
  } finally { finish.resolve() }
  assert.deepEqual((await pending).data.feedback, feedback)
  assert.deepEqual((await f.request(f.path)).data.map(study => study.feedback), [feedback])
})

test('production adapter passes only the selected document and uses the explicitly selected model', async t => {
  const calls = []
  const providerServer = createServer(async (req, res) => {
    if (req.url !== '/v1/responses') { res.writeHead(404).end(); return }
    let body = ''
    for await (const chunk of req) body += chunk
    calls.push(JSON.parse(body))
    const delta = JSON.stringify({ type: 'response.output_text.delta', delta: JSON.stringify(feedback) })
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.end('data: ' + delta + '\n\ndata: {"type":"response.completed","response":{"output":[]}}\n\n')
  }).listen(0, '127.0.0.1')
  await once(providerServer, 'listening')
  t.after(() => { providerServer.closeAllConnections(); providerServer.close() })
  const settings = require('../server/dist/modelSettings')
  const modelProvider = settings.modelProvider
  t.mock.method(settings, 'modelProvider', selected => ({
    ...modelProvider(selected), baseUrl: `http://127.0.0.1:${providerServer.address().port}/v1/chat/completions`,
  }))
  const f = await fixture(t, undefined, async () => Response.json({ data: [{ id: 'gpt-6.2-sol' }, { id: 'gpt-6-luna' }] }))
  await f.request(f.path + '/1/start', {})
  assert.equal(calls.length, 0)
  const { revision, provider, models } = await f.request('/model-settings/chat-models?refresh=1')
  assert.ok(models.includes('gpt-6-luna'))
  const result = await f.request(f.path + '/1/answer', { goal: '复盘实验', modelSelection: { provider, revision, model: 'gpt-6-luna' } })
  assert.deepEqual(result.data.feedback, feedback)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].model, 'gpt-6-luna')
  assert.deepEqual(JSON.parse(calls[0].input.find(item => item.role === 'user').content), { goal: '复盘实验', document })
  assert.doesNotMatch(JSON.stringify(calls[0]), /data:image|示意.jpg|synthetic-test-key/)
})
