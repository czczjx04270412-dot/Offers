const assert = require('node:assert/strict')
const test = require('node:test')
const { source, fixture } = require('./career-fixture.cjs')

test('the selected direction governs a project, vague answers are bounded and unsupported claims stay out', async t => {
  const { resume, document, targets } = source()
  const body = '为报名功能整理社群成员反馈。'
  resume.projects.push({ id: 'p2', name: '社群活动', description: body })
  targets.push({ blockId: 'p2-body', section: 'projects', itemId: 'p2', text: body })
  document.sections[0].blocks.push({ blockId: 'p2-body', title: '社群活动', subtitle: null, dateRange: null, body })
  let generatedFollowups = 0
  const { create, mutate } = await fixture(t, async ({ phase, context }) => {
    if (phase === 'recommend_direction') {
      return { suggestions: [{ directionId: 'consumer', blockId: 'p1-body', quote: '参与课程项目。' },
        { directionId: 'content', blockId: 'p2-body', quote: '未出现在简历中的依据' }] }
    }
    assert.equal(context.direction.id, 'community')
    assert.ok(context.roleRules.every(rule => rule.id.startsWith('OPS-')))
    if (phase === 'plan_direction') {
      return { reviews: [{ blockId: 'p2-body', objective: '明确反馈整理的交付物', question: '整理社群成员反馈后，你留下了哪份记录？', hint: '想想有没有一张共享表。' },
        { blockId: 'p1-body', objective: '梳理社群项目结果', rewrite: '通过社群推广，新增用户 3000 人。', evidence: [{ blockId: 'p1-body', quote: '参与课程项目。' }] }] }
    }
    assert.equal(phase, 'turn')
    assert.deepEqual(context.blocks.map(block => block.blockId), ['p2-body'])
    generatedFollowups++
    return { reflection: '可以先想一项真实产物。', decision: 'followup', facts: [],
      question: { requirementId: context.question.requirementId, text: generatedFollowups === 1 ? '你把反馈放在哪里？' : '你后来把材料交给谁了？', hints: [] } }
  }, ':memory:', { loadCareerGuidance: async ({ role, references }) => {
    assert.equal(role, 'operations')
    assert.deepEqual(references, ['用户与社群运营'])
    return { guidance: ['回顾社群触达与反馈处理'], ruleCards: [{ id: 'OPS-07', title: '实际产物', content: '写清个人交付。' }] }
  } })
  let task = await create({ mode: 'general', resume, document, targets })
  assert.deepEqual(task.general.suggestions.map(item => item.directionId), ['consumer'])
  assert.equal(task.question, null)
  assert.equal((await mutate(task, 'turn', { action: 'answer', answer: '还没有选择。' })).status, 409)
  const select = await mutate(task, 'direction', { directionId: 'community' })
  assert.equal(select.status, 200, JSON.stringify(select.body))
  task = select.body.data
  assert.equal(task.question.blockId, 'p2-body')
  assert.match(task.question.text, /留下了哪份记录/)
  const first = await mutate(task, 'turn', { action: 'answer', answer: '我只记得有整理过。' })
  assert.equal(first.status, 200, JSON.stringify(first.body))
  assert.equal(first.body.data.question.text, '你把反馈放在哪里？')
  const second = await mutate(first.body.data, 'turn', { action: 'answer', answer: '现在记不清。' })
  assert.equal(second.status, 200, JSON.stringify(second.body))
  task = second.body.data
  assert.equal(task.question, null)
  assert.equal(task.messages.filter(message => message.action === 'answer').length, 2)
  assert.equal(task.drafts.length, 0)
  assert.equal(task.currentResume.projects[1].description, body)
  assert.deepEqual(task.requirements, [])
  assert.equal(task.reassessment, 'current')
  assert.equal((await mutate(task, 'reassess')).status, 409)
  const final = await mutate(task, 'finish')
  assert.equal(final.status, 200, JSON.stringify(final.body))
  assert.ok(final.body.data.finalResume)
  assert.equal(final.body.data.finalResume.basic.title, '求职方向 · 用户与社群运营')
  assert.equal(final.body.data.finalAssessment, undefined)
})
