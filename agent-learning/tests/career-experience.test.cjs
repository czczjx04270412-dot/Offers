const { test } = require('node:test')
const assert = require('node:assert/strict')
const { source, fixture } = require('./career-fixture.cjs')
const { careerExperienceIssue } = require('../server/dist/careerExperience')

const answer = '我没有用完整 RAG 做知识检索。我按当前项目过滤历史消息，把筛选结果拼进 Prompt 交给 DeepSeek，回答不再串项目。'
const supported = '按当前项目过滤历史消息，把筛选结果拼进 Prompt 交给 DeepSeek，回答不再串项目。'

function proposal(context, fact, draft, quote) {
  const user = context.messages.at(-1)
  const requirementId = context.question.requirementId
  return { decision: 'sufficient', question: null, reflection: '已整理项目经历。',
    facts: [{ requirementId, text: fact, evidence: [{ turnId: user.id, quote: quote || user.content }] }],
    draft: { requirementId, blockId: 'p1-body', text: draft, factIndexes: [0] } }
}

for (const [label, fact, draft] of [
  ['absence in resume prose', supported, supported + '方案借用 RAG 思路，未使用完整 RAG 做知识检索。'],
  ['standalone absence with no design claim', supported, supported + '未使用完整 RAG 做知识检索。'],
  ['unsupported RAG reference', supported, supported + '参考 RAG 思路设计方案。'],
  ['invented implementation in a fact', '搭建完整 RAG 知识检索流程。', supported],
  ['invented implementation in a draft', supported, supported + '实现 RAG 知识检索。'],
]) test(label + ' triggers repair from the full answer even with a selectively quoted citation', async t => {
  let calls = 0
  const f = await fixture(t, async ({ context }) => {
    calls++
    return calls === 1 ? proposal(context, fact, draft, '按当前项目过滤历史消息') : proposal(context, supported, supported)
  })
  const input = source()
  const task = await f.create(input)
  const response = await f.mutate(task, 'turn', { action: 'answer', answer })
  assert.equal(response.status, 200, JSON.stringify(response.body))
  assert.equal(calls, 2)
  const saved = response.body.data
  assert.equal(saved.drafts[0].text, supported)
  assert.deepEqual(saved.facts.map(item => item.text), [supported])
  assert.ok(saved.messages.some(item => item.content === answer))
})

test('skill limitations are excluded while project constraints and outcomes are retained', () => {
  for (const generated of ['**• 检索方案：未使用向量数据库。**', '筛选项目资料并未使用向量数据库。']) {
    assert.ok(careerExperienceIssue(generated, '', ['我按项目筛选过资料。']))
  }
  for (const denial of ['我不熟悉 RAG', '我还不会用 RAG', '完整 RAG 我没做过', '我在这个项目中没有使用 RAG']) {
    const answers = [denial + '，我按项目过滤了消息。']
    assert.ok(careerExperienceIssue(denial + '。', '', answers))
    assert.ok(careerExperienceIssue('落地了 RAG 检索流程。', '', answers))
    assert.equal(careerExperienceIssue('按项目过滤消息，系统不会串项目，复测未再发生串线。', '', answers), undefined)
  }
  assert.equal(careerExperienceIssue('采用 Django 构建。', '', ['我没用过 Go，我使用了 Django。']), undefined)
  const original = '未使用统一标识时容易串项目。'
  assert.equal(careerExperienceIssue(original + '按项目过滤消息。', original, [answer]), undefined)
  assert.equal(careerExperienceIssue('不熟悉流程的用户容易误操作。', '', [answer]), undefined)
})

test('a mixed answer is not discarded when the first model labels it no_experience', async t => {
  let calls = 0
  const f = await fixture(t, async ({ context }) => ++calls === 1
    ? { decision: 'no_experience', reflection: '暂时没有。', facts: [], question: null }
    : proposal(context, supported, supported))
  const task = await f.create()
  const response = await f.mutate(task, 'turn', { action: 'answer', answer })
  assert.equal(response.status, 200, JSON.stringify(response.body))
  assert.equal(calls, 2)
  assert.equal(response.body.data.drafts[0].text, supported)
})

test('a denial alone cannot supply a positive claim even with unrelated wording', async t => {
  let calls = 0
  const f = await fixture(t, async ({ context }) => {
    calls++
    return calls === 1 ? proposal(context, '独立交付需求文档。', '独立交付需求文档。')
      : { decision: 'no_experience', reflection: '明白。', facts: [], question: null }
  })
  const task = await f.create()
  const response = await f.mutate(task, 'turn', { action: 'answer', answer: '我没有参与过这项工作。' })
  assert.equal(response.status, 200, JSON.stringify(response.body))
  assert.equal(calls, 2)
  assert.deepEqual(response.body.data.facts, [])
  assert.deepEqual(response.body.data.drafts, [])
  assert.deepEqual(response.body.data.currentResume, task.currentResume)
  assert.ok(response.body.data.completedRequirementIds.includes(task.question.requirementId))
})

test('an explicit project problem and a supported design reference can coexist with a denied implementation', async t => {
  const body = '旧系统未使用项目编号过滤历史记录。'
  const action = '参考 RAG 的分块思路，按当前项目过滤历史消息，回答不再串项目。'
  const f = await fixture(t, async ({ context }) => proposal(context, action, body + action))
  const input = source()
  input.targets[0].text = input.resume.projects[0].description = input.document.sections[0].blocks[0].body = body
  const task = await f.create(input)
  const response = await f.mutate(task, 'turn', { action: 'answer', answer: '我没搭建完整的 RAG。' + action })
  assert.equal(response.status, 200, JSON.stringify(response.body))
  assert.equal(response.body.data.drafts[0].text, body + action)
})
