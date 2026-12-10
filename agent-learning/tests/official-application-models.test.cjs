const { test } = require('node:test')
const assert = require('node:assert/strict')
const { once } = require('node:events')
const { randomUUID } = require('node:crypto')
const { createLearningApp } = require('../server/dist/app')
const { LearningStorage } = require('../server/dist/storage')

process.env.MODEL_CONFIG_SECRET = 'synthetic-official-model-test'
const models = ['gpt-6.2-sol', 'gpt-6.2-astra']
const selection = {
  ownerId: 'local-resume-preview', resumeId: 'synthetic', resumeRevision: 'v1',
  jobs: [{ jobId: 'sample', company: '合成公司', title: '测试岗位', jobUrl: 'https://sample.jobs.feishu.cn/detail/123' }],
}
async function fixture(t) {
  const calls = []
  const storage = new LearningStorage(':memory:')
  const server = createLearningApp({ storage,
    fetchModelCatalog: async () => Response.json({ data: models.map(id => ({ id })) }),
    invokeApplicationDecision: async (config, evidence) => {
      calls.push(['decision', config.provider, config.model])
      return evidence.allowed[0]
    },
    invokeApplicationFields: async config => {
      calls.push(['fields', config.provider, config.model])
      return [{ index: 0, fact: 0 }]
    },
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); storage.close() })
  let cookie = ''
  const api = async (path, method = 'GET', body) => {
    const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/agent' + path, {
      method, headers: { 'Content-Type': 'application/json', Origin: 'http://localhost:5197',
        'X-Knowvia-Account': selection.ownerId, Cookie: cookie }, body: body && JSON.stringify(body),
    })
    cookie = response.headers.get('set-cookie')?.split(';')[0] || cookie
    return { status: response.status, data: await response.json() }
  }
  await api('/session')
  async function configure() {
    assert.equal((await api('/model-settings/main', 'PUT', { provider: 'OpenAI', apiKey: 'synthetic-' + randomUUID() })).status, 200)
    const { data } = await api('/model-settings/chat-models')
    return models.map(model => ({ model, provider: data.provider, revision: data.revision }))
  }
  return { api, configure, calls }
}

test('catalog binding, background execution, model switch, duplicate gate and stale revision', async t => {
  const { api, configure, calls } = await fixture(t)
  const [first, second] = await configure()
  const created = await api('/official-applications', 'POST', { ...selection, operationId: randomUUID(), modelSelection: second })
  assert.equal(created.status, 201)
  assert.deepEqual(created.data.modelSelection, second)
  const path = '/official-applications/' + created.data.sessionId
  const gate = randomUUID()
  const publish = (version, state, details) => api(path + '/progress', 'PUT', { version, state: 'running', jobs: [{ jobId: 'sample', state, details }] })
  const start = { step: 'queued', agent: { id: gate, evidence: { phase: 'start', live: true } } }
  assert.equal((await publish(1, 'queued', start)).status, 200)
  const decide = decisionId => api(path + '/jobs/sample/decision', 'POST', { decisionId })
  assert.deepEqual((await decide(gate)).data, { action: 'open_job', source: 'main' })
  const switchTo = (previous, modelSelection) => api(path + '/model', 'PUT', { previous, modelSelection })
  assert.equal((await switchTo(second, first)).status, 200)
  assert.equal((await switchTo(second, second)).status, 409)
  assert.deepEqual((await decide(gate)).data, { action: 'open_job', source: 'main' })
  const nextGate = randomUUID()
  assert.equal((await publish(2, 'waiting_form', { step: 'read_form', agent: {
    id: nextGate, evidence: { phase: 'form', live: true, basic: 1, education: 0, supported: true },
  } })).status, 200)
  assert.deepEqual((await decide(nextGate)).data, { action: 'fill', source: 'main' })
  assert.equal((await publish(3, 'needs_attention', { step: 'fill_form', pauseReason: 'missing_info', nextAction: 'supply_info' })).status, 200)
  const input = { promptId: randomUUID(), resumeId: selection.resumeId, resumeRevision: selection.resumeRevision,
    questions: [{ index: 0, label: '毕业学校', options: [], type: 'text' }],
    facts: [{ kind: 'school', value: '合成学校', education: 0 }] }
  const fields = () => api(path + '/jobs/sample/field-matches', 'POST', input)
  const [renewed] = await configure()
  assert.equal((await fields()).status, 409)
  assert.equal((await fields()).status, 409)
  assert.equal((await switchTo(first, renewed)).status, 200)
  assert.deepEqual((await fields()).data.matches, [{ index: 0, value: '合成学校' }])
  assert.deepEqual(calls, [['decision', 'OpenAI', second.model], ['decision', 'OpenAI', first.model], ['fields', 'OpenAI', renewed.model]])
  const stored = (await api(path)).data
  assert.deepEqual(stored.modelCalls.map(({ kind, provider, model, revision, version, status }) => [kind, provider, model, revision, version, status]),
    [['decision', 'OpenAI', second.model, second.revision, 1, 'invoked'],
      ['decision', 'OpenAI', first.model, first.revision, 2, 'invoked'],
      ['fields', 'OpenAI', first.model, first.revision, 3, 'unavailable'],
      ['fields', 'OpenAI', renewed.model, renewed.revision, 3, 'invoked']])
  assert.doesNotMatch(JSON.stringify(stored), /apiKey|合成学校/)
  assert.equal((await switchTo(renewed, { ...renewed, model: 'invented' })).status, 409)
  const other = { ...renewed, model: second.model }
  assert.equal((await switchTo(renewed, other)).status, 200)
  assert.equal((await fields()).status, 200)
  assert.deepEqual(calls.at(-1), ['fields', 'OpenAI', other.model])
  const staleDecision = randomUUID()
  await publish(4, 'queued', { step: 'queued', agent: { ...start.agent, id: staleDecision } })
  await configure()
  assert.equal((await decide(staleDecision)).status, 409)
  assert.equal(calls.length, 4)
})

test('new client requires configured catalog and unbound background requests wait for an explicit binding', async t => {
  const { api, configure, calls } = await fixture(t)
  const create = input => api('/official-applications', 'POST', { ...selection, operationId: randomUUID(), ...input })
  assert.equal((await create({ modelSelection: null })).status, 409)
  const historical = await create({})
  assert.equal(historical.status, 201)
  const path = '/official-applications/' + historical.data.sessionId
  assert.equal((await api(path)).data.modelSelection, null)
  const [first] = await configure()
  const decisionId = randomUUID()
  const progress = (version, state, details) => api(path + '/progress', 'PUT', { version, state: 'running', jobs: [{ jobId: 'sample', state, details }] })
  assert.equal((await progress(1, 'queued', { step: 'queued', agent: { id: decisionId, evidence: { phase: 'start', live: true } } })).status, 200)
  const decision = await api(path + '/jobs/sample/decision', 'POST', { decisionId })
  assert.equal(decision.status, 409)
  assert.match(decision.data.message, /选择.*模型/)
  assert.equal((await progress(2, 'needs_attention', { step: 'fill_form', pauseReason: 'missing_info', nextAction: 'supply_info' })).status, 200)
  const fields = await api(path + '/jobs/sample/field-matches', 'POST', { promptId: randomUUID(), resumeId: selection.resumeId,
    resumeRevision: selection.resumeRevision, questions: [{ index: 0, label: '学校', options: [], type: 'text' }],
    facts: [{ kind: 'school', value: '合成学校', education: 0 }] })
  assert.equal(fields.status, 409)
  assert.deepEqual(calls, [])
  assert.equal((await create({ modelSelection: null })).data.modelSelection.model, first.model)
  assert.equal((await api(path + '/model', 'PUT', { modelSelection: first, previous: null })).status, 200)
  assert.deepEqual((await api(path)).data.modelSelection, first)
})
