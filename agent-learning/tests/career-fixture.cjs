const assert = require('node:assert/strict')
const { once } = require('node:events')
const { randomUUID } = require('node:crypto')
const { createLearningApp } = require('../server/dist/app')
const { LearningStorage } = require('../server/dist/storage')

const assessment = (status = 'NOT_SHOWN', evidence = []) => ({ status, reason: '合成岗位证据判断', evidence })
function source() {
  const resume = { id: 'synthetic', basic: { name: '合成用户', email: 'private@example.test', phone: '13800000000', photo: 'private-photo' }, menuSections: [{ id: 'projects', order: 1, title: '项目经历' }, { id: 'skills', order: 2, title: '技能' }], education: [], experience: [], projects: [{ id: 'p1', name: '课程项目', role: '参与者', date: '2026', description: '参与课程项目。' }], skillContent: '学习 TypeScript。', selfEvaluationContent: '', customData: {} }
  const targets = [{ blockId: 'p1-body', section: 'projects', itemId: 'p1', text: '参与课程项目。' }, { blockId: 'skills-body', section: 'skills', text: '学习 TypeScript。' }]
  const document = { schemaVersion: 'resume-document-v1', identity: { fullName: '合成用户', contacts: [{ value: resume.basic.email }] }, sections: [{ sectionId: 's1', title: '项目', sectionType: 'PROJECT', blocks: targets.map(target => ({ blockId: target.blockId, title: target.section === 'projects' ? '课程项目' : null, subtitle: null, dateRange: null, body: target.text, bullets: [] })) }] }
  return { resume, document, targets, jobDescription: '产品实习生\n需要用户调研；优先 TypeScript。', requirements: [{ id: 'r1', label: '用户调研', category: 'EXPERIENCE', priority: 'REQUIRED', jdEvidence: '需要用户调研', before: assessment(), after: assessment('MATCHED', [{ blockId: 'p1-body', quote: '参与课程项目。' }]) }, { id: 'r2', label: 'TypeScript', category: 'SKILL', priority: 'PREFERRED', jdEvidence: '优先 TypeScript', before: assessment('PARTIAL', [{ blockId: 'skills-body', quote: '学习 TypeScript。' }]), after: assessment() }], questions: [{ question: 'fixedPlans 内部诊断，绝不展示', raw: 'MODEL_FAILURE' }] }
}
function nativeCall(fixture, task, career, signal) {
  const owner = fixture.storage.db.prepare('SELECT owner FROM career_tasks WHERE id=?').get(task.id).owner
  return fetch(fixture.origin + '/api/agent/chat/call', { method: 'POST', signal, headers: { Cookie: 'knowvia_learning=' + owner, 'Content-Type': 'application/json' }, body: JSON.stringify({ session_uuid: task.sessionUuid, career }) })
}
const streamEvents = text => text.split('\n\n').filter(part => part.startsWith('data: ') && part !== 'data: [DONE]').map(part => JSON.parse(part.slice(6)))
const followup = context => ({ reflection: '可以从一个小动作说起。', question: { requirementId: context.question.requirementId, text: '你当时亲自做了什么？', hints: ['想想做出的文档、代码或活动。'] }, decision: 'followup', facts: [] })
const sufficient = context => {
  const message = context.messages.at(-1)
  return { reflection: '你已经说明了亲自完成的调研和交付物。', question: null, decision: 'sufficient', facts: [{ text: message.content, requirementId: context.question.requirementId, evidence: [{ turnId: message.id, quote: message.content }] }], draft: { blockId: 'p1-body', requirementId: context.question.requirementId, text: '参与课程项目。' + message.content, factIndexes: [0] } }
}
const initialAnalysis = ({ context }) => ({ reflection: '已有材料显示你参与过课程项目，我先了解一个具体动作。', question: context.question && { ...context.question, text: '在这段经历里，你亲自完成的一个动作是什么？' } })
async function fixture(t, invokeCareer = async ({ context }) => followup(context), filename = ':memory:', options = {}) {
  const storage = new LearningStorage(filename)
  const server = createLearningApp({ storage, loadCareerRoleRules: options.loadCareerRoleRules, loadCareerGuidance: options.loadCareerGuidance, defaultModel: { provider: 'Deepseek', apiKey: 'synthetic-career-key', ...options.defaultModel }, invokeCareer: args => {
    if (args.phase === 'start') return (options.startModel || initialAnalysis)(args)
    if (args.phase === 'validate') return options.reviewModel?.(args) ?? { verdicts: args.context.checks.map(check => ({ id: check.id, accepted: true, reason: '通过合成用例设定的审核' })) }
    return invokeCareer(args)
  } }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); storage.close() })
  const origin = `http://127.0.0.1:${server.address().port}`
  const client = () => {
    let cookie = ''
    const call = async (url, method = 'GET', body) => {
      const response = await fetch(origin + '/api/agent' + url, { method, headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
      if (response.headers.has('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0]
      return { status: response.status, body: await response.json() }
    }
    return call
  }
  const request = client()
  const mutate = (task, route, input = {}) => request(`/career/tasks/${task.id}/${route}`, 'POST', { revision: task.revision, requestId: randomUUID(), ...input })
  const createRaw = async (input = source()) => { const response = await request('/career/tasks', 'POST', input); assert.equal(response.status, 201, JSON.stringify(response.body)); return response.body.data }
  const create = async (input = source()) => {
    const task = await createRaw(input)
    if (options.autoStart === false || task.startedAt) return task
    const response = await mutate(task, 'start')
    assert.equal(response.status, 200, JSON.stringify(response.body))
    return response.body.data
  }
  return { storage, request, client, create, createRaw, mutate, origin }
}

module.exports = { assessment, source, nativeCall, streamEvents, followup, sufficient, initialAnalysis, fixture }
