const { test } = require('node:test')
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const path = require('node:path')
const { LearningStorage } = require('../server/dist/storage')

const { assessment, source, nativeCall, streamEvents, followup, sufficient, initialAnalysis, fixture } = require('./career-fixture.cjs')

test('career create validates snapshot, deduplicates owner+resume+JD and uses before assessments', async t => {
  const { create, request, client } = await fixture(t)
  const first = await create(), again = await create()
  assert.equal(first.id, again.id)
  assert.deepEqual(first.currentResume, source().resume)
  assert.equal(first.score.value, 17)
  assert.equal(first.score.unknown, 1)
  assert.equal(first.requirements[0].after.status, 'NOT_SHOWN')
  assert.doesNotMatch(JSON.stringify(first), /fixedPlans|MODEL_FAILURE/)
  assert.equal((await request('/career/tasks')).body.data.length, 1)
  const other = client()
  assert.equal((await other('/career/tasks')).body.data.length, 0)
  assert.equal((await other('/career/tasks/' + first.id)).status, 404)
  assert.equal((await other('/career/tasks/' + first.id + '/turn', 'POST', { revision: 0, requestId: 'foreign', action: 'hint' })).status, 404)
  const tampered = source(); tampered.targets[0].text = '不同正文'
  assert.equal((await request('/career/tasks', 'POST', tampered)).status, 400)
  const fakeEvidence = source(); fakeEvidence.requirements[0].jdEvidence = '不存在'
  assert.equal((await request('/career/tasks', 'POST', fakeEvidence)).status, 400)
})

test('vague answer follows up without creating a draft; private identity is omitted from model context', async t => {
  let observed
  const { create, mutate } = await fixture(t, async ({ context }) => { observed = context; return followup(context) })
  const task = await create()
  const response = await mutate(task, 'turn', { action: 'answer', answer: '我想不起来' })
  assert.equal(response.status, 200)
  assert.equal(response.body.data.drafts.length, 0)
  assert.equal(response.body.data.learning.length, 0)
  assert.equal(response.body.data.question.text, '你当时亲自做了什么？')
  assert.equal(response.body.data.score.value, task.score.value)
  assert.doesNotMatch(JSON.stringify(observed), /private@example|13800000000|private-photo|合成用户|fixedPlans|MODEL_FAILURE/)
})

test('sufficient answer produces sourced draft; confirmation only changes selected BODY and reassesses from new evidence', async t => {
  const { create, mutate } = await fixture(t, async ({ phase, context }) => phase === 'turn' ? sufficient(context) : ({ assessments: context.requirements.map(item => ({ requirementId: item.id, assessment: item.id === 'r1' ? assessment('MATCHED', [{ blockId: 'p1-body', quote: '访谈了5位同学' }]) : item.after })) }))
  const task = await create()
  const answer = '我访谈了5位同学，整理出课程选题需求清单，并和老师确认了范围。'
  let response = await mutate(task, 'turn', { action: 'answer', answer })
  assert.equal(response.status, 200, JSON.stringify(response.body))
  const drafted = response.body.data
  assert.equal(drafted.status, 'draft_ready')
  assert.deepEqual(drafted.currentResume, task.originalResume)
  assert.equal(drafted.facts[0].evidence[0].quote, answer)
  assert.equal(drafted.facts[0].evidence[0].turnId, drafted.messages.find(message => message.role === 'user').id)
  const draft = drafted.drafts[0]
  response = await mutate(drafted, 'confirm', { draftId: draft.id, text: draft.text })
  assert.equal(response.status, 200)
  const confirmed = response.body.data
  const expected = source().resume; expected.projects[0].description = draft.text
  assert.deepEqual(confirmed.currentResume, expected)
  assert.deepEqual(confirmed.originalResume, task.originalResume)
  assert.equal(confirmed.reassessment, 'pending')
  assert.equal(confirmed.score.value, task.score.value)
  assert.equal(confirmed.resumeVersion, 1)
  assert.deepEqual(confirmed.changes[0].evidence, drafted.facts[0].evidence)
  response = await mutate(confirmed, 'reassess')
  assert.equal(response.status, 200, JSON.stringify(response.body))
  assert.equal(response.body.data.score.value, 83)
  assert.equal(response.body.data.reassessment, 'current')
})

test('hint, skip and no experience never add competence; real gap saves a learning note once', async t => {
  const { create, mutate, request } = await fixture(t, async () => { throw new Error('these actions must not invoke model') })
  const task = await create()
  let result = await mutate(task, 'turn', { action: 'hint' })
  assert.equal(result.status, 200)
  result = await mutate(result.body.data, 'turn', { action: 'no_experience' })
  const learningTask = result.body.data
  assert.equal(learningTask.learning.length, 1)
  assert.equal(learningTask.score.value, task.score.value)
  assert.deepEqual(learningTask.currentResume, task.currentResume)
  result = await mutate(learningTask, 'learning', { learningId: learningTask.learning[0].id, requestId: 'learning-stable' })
  assert.equal(result.status, 200)
  const fileId = result.body.data.learning[0].fileId
  assert.ok(fileId)
  const retry = await mutate(learningTask, 'learning', { learningId: learningTask.learning[0].id, requestId: 'learning-stable' })
  assert.deepEqual(retry.body, result.body)
  const savedFiles = (await request('/growth/workspace')).body.data.files.filter(file => file.type === 'file')
  assert.equal(savedFiles.length, 1)
  assert.ok(savedFiles[0].content.includes(`[返回职业访谈](/agent-learning/chat?careerTask=${encodeURIComponent(task.id)})`))
  assert.doesNotMatch(savedFiles[0].content, /\/agent-learning\/career\//)
  const skipped = await mutate(result.body.data, 'turn', { action: 'skip' })
  assert.equal(skipped.status, 200)
  assert.equal(skipped.body.data.score.value, task.score.value)
})

test('duplicate requests return committed result and stale revision conflicts preserve state', async t => {
  let calls = 0
  const { create, mutate, request } = await fixture(t, async ({ context }) => { calls++; return followup(context) })
  const task = await create()
  const input = { action: 'answer', answer: '负责了一小部分', requestId: 'retry-1' }
  const original = await mutate(task, 'turn', input), repeated = await mutate(task, 'turn', input)
  assert.deepEqual(repeated.body, original.body)
  assert.equal(calls, 1)
  assert.equal((await mutate(task, 'turn', { ...input, answer: '改了内容' })).status, 409)
  assert.equal((await mutate(task, 'turn', { action: 'hint' })).status, 409)
  assert.equal((await request('/career/tasks/' + task.id)).body.data.messages.filter(message => message.role === 'user').length, 1)
})

test('per-task in-flight lock prevents concurrent model turns', async t => {
  let release, entered
  const waiting = new Promise(resolve => { entered = resolve })
  const { create, mutate } = await fixture(t, async ({ context }) => { entered(); await new Promise(resolve => { release = resolve }); return followup(context) })
  const task = await create()
  const first = mutate(task, 'turn', { action: 'answer', answer: '一个真实回答', requestId: 'a' })
  await waiting
  const second = await mutate(task, 'turn', { action: 'answer', answer: '另一个回答', requestId: 'b' })
  assert.equal(second.status, 409)
  release()
  assert.equal((await first).status, 200)
})

test('invalid source quotes, unknown targets and invented metrics are rejected without saving user input or drafts', async t => {
  let variant = 'quote'
  const { create, mutate, request } = await fixture(t, async ({ context }) => {
    const result = sufficient(context)
    if (variant === 'quote') result.facts[0].evidence[0].quote = '并不存在的用户原话'
    if (variant === 'target') result.draft.blockId = 'missing'
    if (variant === 'metric') result.draft.text += '提升95%'
    return result
  })
  const task = await create()
  for (variant of ['quote', 'target', 'metric']) {
    const result = await mutate(task, 'turn', { action: 'answer', answer: '我访谈了同学，整理了需求文档。' })
    assert.equal(result.status, 502, JSON.stringify(result.body))
    assert.deepEqual((await request('/career/tasks/' + task.id)).body.data, task)
  }
})

test('fact and draft numbers require complete tokens instead of numeric substrings', async t => {
  const diagnostics = []
  t.mock.method(console, 'warn', (...args) => diagnostics.push(args.join(' ')))
  let stage, generated
  const { create, mutate, request } = await fixture(t, async ({ context }) => {
    const result = sufficient(context)
    if (stage === 'fact') result.facts[0].text = generated
    else result.draft.text = '参与课程项目。' + generated
    return result
  })
  const task = await create()
  for (stage of ['fact', 'draft']) {
    for (const [answer, replacement] of [['我整理了15份访谈记录。', '我整理了5份访谈记录。'], ['我记录的完成率是95%。', '我记录的完成率是5%。'], ['我记录的完成率是95％。', '我记录的完成率是5％。']]) {
      generated = replacement
      const result = await mutate(task, 'turn', { action: 'answer', answer })
      assert.equal(result.status, 502, `${stage}: ${answer} -> ${replacement}`)
      assert.equal(result.body.code, 'unverified_number')
      assert.match(result.body.message, /AI 加入了你尚未确认的数字.*请重试/)
      assert.doesNotMatch(result.body.message, /回答已保存|回答已保留/)
      assert.match(diagnostics.at(-1), stage === 'fact' ? /新增事实出现未经说明的数字/ : /草稿出现未经确认的数字/)
      assert.deepEqual((await request('/career/tasks/' + task.id)).body.data, task)
    }
  }
})

test('drafts retain cited numeric facts from earlier answers in the same interview topic', async t => {
  const earlier = '项目已有62位试用用户，每次使用约35分钟，通常进行18至24轮问答。'
  const latest = '我增加项目标识隔离上下文，并用同样的问题比较调整前后的回答。'
  const { create, mutate } = await fixture(t, async ({ context }) => {
    const user = context.messages.at(-1)
    const fact = { text: user.content, requirementId: context.question.requirementId, evidence: [{ turnId: user.id, quote: user.content }] }
    if (user.content === earlier) return { ...followup(context), facts: [fact] }
    return { ...sufficient(context), facts: [fact], draft: { blockId: 'p1-body', requirementId: context.question.requirementId, text: `参与课程项目。${earlier}${latest}`, factIndexes: [0] } }
  })
  let task = await create()
  let response = await mutate(task, 'turn', { action: 'answer', answer: earlier })
  assert.equal(response.status, 200)
  task = response.body.data
  const earlierFact = task.facts[0]
  response = await mutate(task, 'turn', { action: 'answer', answer: latest })
  assert.equal(response.status, 200, JSON.stringify(response.body))
  task = response.body.data
  const draft = task.drafts[0]
  assert.ok(draft.factIds.includes(earlierFact.id))
  response = await mutate(task, 'confirm', { draftId: draft.id, text: draft.text })
  assert.equal(response.status, 200)
  assert.ok(response.body.data.currentResume.projects[0].description.includes(earlier))
  assert.ok(response.body.data.changes[0].evidence.some(evidence => evidence.quote === earlier))
})

test('a draft cannot borrow numeric evidence from a different topic or an assistant reply', async t => {
  for (const sourceKind of ['other-topic', 'assistant']) await t.test(sourceKind, async t => {
    const diagnostics = []
    t.mock.method(console, 'warn', (...args) => diagnostics.push(args.join(' ')))
    const { create, mutate, request } = await fixture(t, async ({ context }) => {
      const result = sufficient(context)
      if (context.question.requirementId === 'r2') result.draft = { ...result.draft, blockId: 'skills-body', text: '学习 TypeScript。' + context.messages.at(-1).content }
      result.draft.text += '服务了87位用户。'
      return result
    }, ':memory:', { startModel: ({ context }) => ({ ...initialAnalysis({ context }), reflection: '示例：有人服务了87位用户。' }) })
    let task = await create()
    if (sourceKind === 'other-topic') {
      // The first topic owns the figure; advance to the independent skills topic.
      const first = await mutate(task, 'turn', { action: 'answer', answer: '我服务了87位用户。' })
      assert.equal(first.status, 200)
      const draft = first.body.data.drafts[0]
      const confirmed = await mutate(first.body.data, 'confirm', { draftId: draft.id, text: draft.text })
      task = confirmed.body.data
      // The current target has no number; the earlier topic's facts must not support it.
      assert.equal(task.question.requirementId, 'r2')
    }
    const response = await mutate(task, 'turn', { action: 'answer', answer: '我使用类型检查核对接口字段。' })
    assert.equal(response.status, 502)
    assert.equal(response.body.code, 'unverified_number')
    assert.match(diagnostics.at(-1), /87/)
    assert.doesNotMatch(response.body.message, /87|回答已保存|回答已保留/)
    assert.equal((await request('/career/tasks/' + task.id)).body.data.revision, task.revision)
  })
})

test('identical numbers and equivalent percent or grouping formatting remain supported in facts and drafts', async t => {
  let generated
  const { create, mutate } = await fixture(t, async ({ context }) => {
    const result = sufficient(context)
    result.facts[0].text = generated
    result.draft.text = '参与课程项目。' + generated
    return result
  })
  const examples = [['我整理了15份访谈记录。', '我整理了15份访谈记录。'], ['我记录的完成率是95%。', '我记录的完成率是95％。'], ['我记录的完成率是95％。', '我记录的完成率是95%。'], ['我整理了1,500份记录。', '我整理了1500份记录。'], ['我记录的耗时是15.0分钟。', '我记录的耗时是15分钟。']]
  for (const [index, [answer, replacement]] of examples.entries()) {
    generated = replacement
    const input = source(); input.resume.id = 'number-format-' + index
    const task = await create(input)
    const result = await mutate(task, 'turn', { action: 'answer', answer })
    assert.equal(result.status, 200, JSON.stringify(result.body))
    assert.equal(result.body.data.drafts.length, 1)
  }
})

test('year ranges and dates can change separators while genuine negative values retain their sign', async t => {
  let generated, stage = 'both'
  const { create, mutate, request } = await fixture(t, async ({ context }) => {
    const result = sufficient(context)
    if (stage !== 'draft') result.facts[0].text = generated
    if (stage !== 'fact') result.draft.text = '参与课程项目。' + generated
    return result
  })
  const examples = [
    ['2024-2025年，我整理了15份需求文档。', '2024年至2025年，我整理了15份需求文档。'],
    ['2024-05-01，我整理了15份需求文档。', '2024年5月1日，我整理了15份需求文档。'],
    ['2024-2025年，净变化为-5%。', '2024年至2025年，净变化为-5％。'],
  ]
  for (const [index, [answer, replacement]] of examples.entries()) {
    generated = replacement
    const input = source(); input.resume.id = 'range-format-' + index
    const task = await create(input)
    const response = await mutate(task, 'turn', { action: 'answer', answer })
    assert.equal(response.status, 200, JSON.stringify(response.body))
  }
  for (stage of ['fact', 'draft']) {
    generated = '净变化为5%。'
    const input = source(); input.resume.id = 'negative-preserved-' + stage
    const task = await create(input)
    const response = await mutate(task, 'turn', { action: 'answer', answer: '净变化为-5%。' })
    assert.equal(response.status, 502)
    assert.deepEqual((await request('/career/tasks/' + task.id)).body.data, task)
  }
})

test('uncorrected assessments preserve all previous ratings, return quiet pending receipts and allow the next answer', async t => {
  const attempts = []
  let supported = false
  const f = await fixture(t, async ({ phase, context, onContent }) => {
    if (phase === 'turn') return followup(context)
    onContent?.('private scoring output')
    attempts.push(context.requirements.map(item => item.id))
    return { assessments: context.requirements.map(item => ({ requirementId: item.id,
      assessment: supported ? item.after : item.id === 'r1' ? assessment('MATCHED', [{ blockId: 'p1-body', quote: '参与课程项目。' }]) : assessment() })) }
  })
  const { create, mutate, request } = f
  const input = source()
  input.requirements[0].category = 'HARD'
  input.requirements[0].before = assessment('MISMATCH', [{ blockId: 'p1-body', quote: '参与课程项目。' }])
  for (const data of [source(), input]) {
    data.resume.id += data.requirements[0].category
    const task = await create(data)
    attempts.length = 0
    supported = false
    const operation = { operation: 'reassess', revision: task.revision, requestId: 'unsupported-reassessment' }
    const events = streamEvents(await (await nativeCall(f, task, operation)).text())
    const pending = events.at(-1).task
    assert.ok(pending, JSON.stringify(events.at(-1)))
    assert.deepEqual(attempts, [['r1', 'r2'], ['r1'], ['r1']])
    assert.equal(events.filter(event => event.accepted).length, 1)
    assert.equal(events.some(event => event.error || event.content), false)
    assert.equal(pending.reassessment, 'pending')
    assert.deepEqual(pending.requirements, task.requirements)
    assert.deepEqual(pending.score, task.score)
    assert.deepEqual(pending.messages, task.messages)
    assert.deepEqual(pending.question, task.question)
    assert.equal(pending.pendingOperation, null)
    assert.deepEqual((await request('/career/tasks/' + task.id)).body.data, pending)
    assert.deepEqual(streamEvents(await (await nativeCall(f, task, operation)).text()), [{ task: pending }])
    assert.equal(attempts.length, 3)
    const answered = await mutate(pending, 'turn', { action: 'answer', answer: '我可以再补充一点经历。' })
    assert.equal(answered.status, 200)
    supported = true
    assert.equal((await mutate(answered.body.data, 'reassess')).body.data.reassessment, 'current')
  }
})

test('reassessment repairs missing and invalid rows individually using exact confirmed snippets', async t => {
  const answer = '我访谈了5位同学，整理出课程选题需求清单。'
  const attempts = []
  const invalid = assessment('MATCHED', [{ blockId: 'p1-body', quote: '我访谈了五位同学' }])
  const corrected = assessment('MATCHED', [{ blockId: 'p1-body', quote: answer }])
  const f = await fixture(t, async ({ phase, context }) => {
    if (phase === 'turn') return sufficient(context)
    attempts.push(context)
    if (attempts.length === 1) return { assessments: [{ requirementId: 'r1', assessment: invalid }] }
    if (attempts.length === 2) return { assessments: [{ requirementId: 'r1', assessment: corrected }, { requirementId: 'r2', assessment: { status: 'BROKEN' } }] }
    return { assessments: [{ requirementId: 'r2', assessment: context.requirements[0].after }, { requirementId: 'r1', assessment: invalid }] }
  })
  let task = await f.create()
  task = (await f.mutate(task, 'turn', { action: 'answer', answer })).body.data
  task = (await f.mutate(task, 'confirm', { draftId: task.drafts[0].id, text: task.drafts[0].text })).body.data
  const response = await f.mutate(task, 'reassess')
  assert.equal(response.status, 200, JSON.stringify(response.body))
  assert.equal(response.body.data.reassessment, 'current')
  assert.deepEqual(attempts.map(context => context.requirements.map(requirement => requirement.id)), [['r1', 'r2'], ['r1', 'r2'], ['r2']])
  assert.ok(attempts[1].correction.snippets.some(item => item.blockId === 'p1-body' && item.quote.includes(answer)))
  assert.equal(attempts[1].changes, undefined)
  assert.deepEqual(response.body.data.requirements[0].after, corrected)
  assert.equal(response.body.data.score.value, 83)
})

test('reassessment repairs duplicate rows without discarding unaffected ratings', async t => {
  const attempts = []
  const { create, mutate } = await fixture(t, async ({ context }) => {
    attempts.push(context)
    const rows = context.requirements.map(item => ({ requirementId: item.id, assessment: item.after }))
    return { assessments: attempts.length === 1 ? [...Array(40).fill(rows[0]), rows[1]] : rows }
  })
  const task = await create()
  const response = await mutate(task, 'reassess')
  assert.deepEqual(attempts.map(context => context.requirements.map(item => item.id)), [['r1', 'r2'], ['r1']])
  assert.ok(attempts[1].correction.snippets.some(item => item.blockId === 'p1-body' && item.quote === '参与课程项目。'))
  assert.equal(response.body.data.reassessment, 'current')
  assert.deepEqual(response.body.data.score, task.score)
})

test('edited confirmation retains explicit user statement as evidence and model failures keep pending reassessment', async t => {
  const { create, mutate, request } = await fixture(t, async ({ phase, context }) => { if (phase === 'reassess') throw new Error('synthetic outage'); return sufficient(context) })
  const task = await create()
  const drafted = (await mutate(task, 'turn', { action: 'answer', answer: '我访谈了同学，整理了需求文档。' })).body.data
  const edited = '参与课程项目。我访谈了同学并交付需求清单。'
  const confirmed = (await mutate(drafted, 'confirm', { draftId: drafted.drafts[0].id, text: edited })).body.data
  assert.equal(confirmed.changes[0].evidence.at(-1).quote, edited)
  assert.equal(confirmed.messages.find(message => message.id === confirmed.changes[0].evidence.at(-1).turnId).action, 'confirm')
  const result = await mutate(confirmed, 'reassess')
  assert.equal(result.status, 200)
  assert.equal(result.body.data.reassessment, 'pending')
  assert.deepEqual(result.body.data.score, confirmed.score)
  assert.deepEqual(result.body.data.question, confirmed.question)
  assert.deepEqual((await request('/career/tasks/' + task.id)).body.data, result.body.data)
})

test('scoring deadline returns a quiet pending task before the chat deadline even if the provider stalls', async t => {
  const deadline = new AbortController()
  let budget
  t.mock.method(AbortSignal, 'timeout', ms => { budget = ms; return deadline.signal })
  const f = await fixture(t, async ({ phase, signal }) => {
    if (phase !== 'reassess') throw Error('unexpected phase')
    deadline.abort()
    assert.ok(signal.aborted)
    return new Promise(() => {})
  })
  const task = await f.create()
  const events = streamEvents(await (await nativeCall(f, task, { operation: 'reassess', requestId: 'score-deadline', revision: task.revision })).text())
  assert.ok(budget > 0 && budget < 90000)
  assert.equal(events.at(-1).task.reassessment, 'pending')
  assert.deepEqual(events.at(-1).task.score, task.score)
  assert.deepEqual(events.at(-1).task.question, task.question)
  assert.equal(events.some(event => event.error), false)
})

test('syntactically invalid scoring JSON is corrected twice and then returns pending', async t => {
  let attempts = 0
  const { create, mutate } = await fixture(t, async () => { attempts++; throw new SyntaxError('invalid scoring JSON') })
  const task = await create()
  const result = await mutate(task, 'reassess')
  assert.equal(attempts, 3)
  assert.equal(result.status, 200)
  assert.equal(result.body.data.reassessment, 'pending')
  assert.deepEqual(result.body.data.requirements, task.requirements)
})

test('scoring preserves explicit configuration and storage errors', async t => {
  const f = await fixture(t, undefined, ':memory:', { defaultModel: { provider: 'invalid-provider' } })
  const task = await f.createRaw()
  const config = await f.mutate(task, 'reassess')
  assert.equal(config.status, 409)
  assert.equal(config.body.code, 'configuration')
  assert.deepEqual((await f.request('/career/tasks/' + task.id)).body.data, task)
  t.mock.method(f.storage, 'saveCareerProgress', () => { throw Error('synthetic storage failure') })
  const events = streamEvents(await (await nativeCall(f, task, { operation: 'reassess', requestId: 'storage-error', revision: task.revision })).text())
  assert.equal(events.at(-1).code, 'unavailable')
  assert.deepEqual(events.at(-1).current, task)
})

test('scoring preserves the busy error and client cancellation without committing a result', async t => {
  let enter, cancel
  const entered = new Promise(resolve => { enter = resolve })
  const cancelled = new Promise(resolve => { cancel = resolve })
  const f = await fixture(t, async ({ signal }) => {
    enter()
    await new Promise((resolve, reject) => signal.addEventListener('abort', () => { cancel(); reject(signal.reason) }, { once: true }))
  })
  const task = await f.create()
  const operation = { operation: 'reassess', requestId: 'user-stopped-scoring', revision: task.revision }
  const controller = new AbortController()
  const response = await nativeCall(f, task, operation, controller.signal)
  const consumed = response.text().catch(error => error)
  await entered
  assert.equal((await f.mutate(task, 'reassess')).body.code, 'busy')
  controller.abort()
  await cancelled
  await consumed
  const saved = (await f.request('/career/tasks/' + task.id)).body.data
  assert.equal(saved.revision, task.revision)
  assert.deepEqual(saved.score, task.score)
  assert.equal(saved.pendingOperation.requestId, operation.requestId)
})

test('SQLite restart retains task, ownership and idempotency receipts', async t => {
  const directory = mkdtempSync(path.join(tmpdir(), 'knowvia-career-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const filename = path.join(directory, 'test.sqlite')
  let storage = new LearningStorage(filename)
  storage.addClient('owner-a')
  const { create, mutate } = await fixture(t)
  const closing = await create(fullyMatchedInput())
  const task = (await mutate(closing, 'finish')).body.data
  storage.createCareerTask('owner-a', task)
  const previousRevision = task.revision
  task.revision += 1
  storage.saveCareerTask('owner-a', previousRevision, task, 'stable', 'fingerprint')
  storage.close()
  storage = new LearningStorage(filename)
  assert.deepEqual(storage.careerTask('owner-a', task.id), task)
  assert.deepEqual(storage.careerTask('owner-a', task.id).finalResume, task.currentResume)
  assert.equal(storage.careerTask('owner-a', task.id).finalResumeVersion, task.resumeVersion)
  assert.equal(storage.careerTask('owner-b', task.id), undefined)
  assert.equal(storage.careerTasks('owner-a').length, 1)
  assert.equal(storage.careerReceipt('owner-a', task.id, 'stable').fingerprint, 'fingerprint')
  storage.close()
})

test('skipped questions can be revisited and hard mismatches never become anecdote questions', async t => {
  const { create, mutate } = await fixture(t)
  let task = await create()
  task = (await mutate(task, 'turn', { action: 'skip' })).body.data
  assert.deepEqual(task.skippedRequirementIds, ['r1'])
  assert.equal(task.question.requirementId, 'r2')
  const response = await mutate(task, 'turn', { action: 'revisit', requirementId: 'r1' })
  assert.equal(response.status, 200)
  assert.equal(response.body.data.question.requirementId, 'r1')
  assert.deepEqual(response.body.data.skippedRequirementIds, [])
  const input = source()
  input.resume.id = 'hard-gap'
  input.requirements[0].category = 'HARD'
  input.requirements[0].before = assessment('MISMATCH', [{ blockId: 'p1-body', quote: '参与课程项目。' }])
  task = await create(input)
  assert.equal(task.question.requirementId, 'r2')
  assert.equal(task.score.hardMismatch, 1)
  task = (await mutate(task, 'turn', { action: 'skip' })).body.data
  assert.equal(task.question, null)
  assert.equal(task.learning.length, 0)
  assert.equal((await mutate(task, 'turn', { action: 'revisit', requirementId: 'r1' })).status, 400)
})

test('learning practice can return to its interview and repeated vague replies offer a neutral way forward', async t => {
  const { create, mutate } = await fixture(t)
  let task = await create()
  task = (await mutate(task, 'turn', { action: 'no_experience' })).body.data
  task = (await mutate(task, 'turn', { action: 'revisit', requirementId: 'r1' })).body.data
  assert.equal(task.question.requirementId, 'r1')
  for (let index = 0; index < 2; index++) task = (await mutate(task, 'turn', { action: 'answer', answer: '暂时想不起来' })).body.data
  assert.match(task.messages.at(-1).content, /先跳过.*不会被判断为没有能力/s)
  assert.equal(task.learning.length, 1)
  assert.equal(task.facts.length, 0)
  assert.equal(task.score.value, 17)
})

test('repeated identical facts are deduplicated across different answer IDs', async t => {
  const { create, mutate } = await fixture(t, async ({ context }) => {
    const response = sufficient(context)
    return { ...followup(context), facts: response.facts }
  })
  let task = await create()
  for (let index = 0; index < 3; index++) task = (await mutate(task, 'turn', { action: 'answer', answer: '我整理了课程项目的需求清单。' })).body.data
  assert.equal(task.facts.length, 1)
  assert.match(task.messages.at(-1).content, /先跳过.*不会被判断为没有能力/s)
})

test('model sees disconnect AbortSignal and task remains unchanged after interrupted answer', async t => {
  let entered, aborted
  const started = new Promise(resolve => { entered = resolve })
  const cancelled = new Promise(resolve => { aborted = resolve })
  const { create, request, origin, storage } = await fixture(t, async ({ signal }) => {
    entered()
    await new Promise((resolve, reject) => signal.addEventListener('abort', () => { aborted(); reject(new Error('cancelled')) }, { once: true }))
  })
  const task = await create()
  const owner = storage.db.prepare('SELECT owner FROM career_tasks WHERE id=?').get(task.id).owner
  const controller = new AbortController()
  const operation = fetch(origin + '/api/agent/career/tasks/' + task.id + '/turn', { method: 'POST', signal: controller.signal, headers: { Cookie: 'knowvia_learning=' + owner, 'Content-Type': 'application/json' }, body: JSON.stringify({ revision: task.revision, requestId: 'abort', action: 'answer', answer: '合成回答' }) }).catch(error => error)
  await started
  controller.abort()
  await cancelled
  await operation
  assert.deepEqual((await request('/career/tasks/' + task.id)).body.data, task)
})

function fullyMatchedInput() {
  const input = source()
  input.requirements.forEach((item, index) => { item.before = assessment('MATCHED', [{ blockId: index ? 'skills-body' : 'p1-body', quote: index ? '学习 TypeScript。' : '参与课程项目。' }]) })
  return input
}

test('MATCHED requirements still interview legitimate legacy pending facts, confirm BODY, and retain the existing score', async t => {
  const { create, mutate } = await fixture(t, async ({ context }) => sufficient(context))
  const input = fullyMatchedInput()
  input.questions = ['请补充实际测试人数及任务完成情况。', 'unit-0 fixedPlans 要求 rewrite，不能 keep。', '「课程项目」未完成本次优化目标，已保留原文。']
  let task = await create(input)
  assert.equal(task.score.value, 100)
  assert.equal(task.status, 'interviewing')
  assert.equal(task.factGaps.length, 1)
  assert.equal(task.question.kind, 'fact_gap')
  assert.equal(task.question.requirementId, task.factGaps[0].id)
  assert.ok(task.question.text.length < 200)
  assert.match(task.factGaps[0].description, /实际测试人数/)
  assert.equal(task.requirements.length, 2)
  assert.doesNotMatch(JSON.stringify(task), /fixedPlans|rewrite|unit-0|未完成本次优化目标/)
  const drafted = await mutate(task, 'turn', { action: 'answer', answer: '我邀请5位同学测试课程选题页面，整理了任务完成反馈表。' })
  assert.equal(drafted.status, 200, JSON.stringify(drafted.body))
  task = drafted.body.data
  const confirmed = await mutate(task, 'confirm', { draftId: task.drafts[0].id, text: task.drafts[0].text })
  assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body))
  assert.equal(confirmed.body.data.score.value, 100)
  assert.equal(confirmed.body.data.requirements.length, 2)
  assert.equal(confirmed.body.data.question, null)
  assert.match(confirmed.body.data.currentResume.projects[0].description, /5位同学/)
  assert.equal(confirmed.body.data.currentResume.skillContent, input.resume.skillContent)
})

test('structured fact gaps take priority, exclude diagnostic IDs and preserve target mapping through followups', async t => {
  const diagnostics = []
  t.mock.method(console, 'warn', (...args) => diagnostics.push(args.join(' ')))
  let makeDraft = false
  const { create, mutate } = await fixture(t, async ({ context }) => makeDraft ? sufficient(context) : followup(context))
  const input = fullyMatchedInput()
  input.questions = ['请补充另一条未经定位的旧问题。']
  input.factGaps = [
    { factGapId: 'gap-metric', category: 'MISSING_METRIC', description: '请补充课程项目测试人数。', relatedBlockId: 'skills-body' },
    { factGapId: 'protected-review-1', category: 'OTHER', description: '请重新执行原定优化目标。', relatedBlockId: 'p1-body' },
    { factGapId: 'gap-missing-block', category: 'MISSING_CONTEXT', description: '请补充未知区块的背景。', relatedBlockId: 'does-not-exist' },
  ]
  let task = await create(input)
  assert.equal(task.factGaps.length, 1)
  assert.equal(task.factGaps[0].source, 'factGaps')
  assert.equal(task.question.blockId, 'skills-body')
  assert.doesNotMatch(JSON.stringify(task), /未经定位|protected-review|原定优化目标|未知区块/)
  const response = await mutate(task, 'turn', { action: 'answer', answer: '暂时想不起来' })
  assert.equal(response.status, 200)
  task = response.body.data
  assert.equal(task.question.blockId, 'skills-body')
  assert.equal(task.question.kind, 'fact_gap')
  makeDraft = true
  const wrongTarget = await mutate(task, 'turn', { action: 'answer', answer: '我整理了5份测试记录。' })
  assert.equal(wrongTarget.status, 502)
  assert.equal(wrongTarget.body.code, 'draft_block')
  assert.match(wrongTarget.body.message, /AI 把这次补充放到了另一段经历中.*请重试/)
  assert.match(diagnostics.at(-1), /对应当前待补充项/)
})

test('new pending facts reopen the same completed task and retries do not duplicate or lower matches', async t => {
  const { create, mutate } = await fixture(t)
  const input = fullyMatchedInput()
  let task = await create(input)
  assert.equal(task.status, 'closing')
  task = (await mutate(task, 'finish')).body.data
  assert.equal(task.status, 'completed')
  input.questions = ['请补充你在课程项目中的个人职责。']
  const reopened = await create(input)
  assert.equal(reopened.id, task.id)
  assert.equal(reopened.revision, task.revision + 1)
  assert.equal(reopened.finalResume, undefined)
  assert.equal(reopened.status, 'interviewing')
  assert.deepEqual(reopened.requirements, task.requirements)
  assert.equal(reopened.score.value, 100)
  assert.deepEqual(await create(input), reopened)
  task = (await mutate(reopened, 'turn', { action: 'skip' })).body.data
  assert.equal(task.question, null)
  task = (await mutate(task, 'turn', { action: 'revisit', requirementId: task.factGaps[0].id })).body.data
  assert.equal(task.question.kind, 'fact_gap')
  task = (await mutate(task, 'turn', { action: 'no_experience' })).body.data
  assert.equal(task.learning.length, 1)
  assert.equal(task.score.value, 100)
  assert.deepEqual(task.requirements, reopened.requirements)
})

test('structured gap descriptions need not be written as questions', async t => {
  const { create } = await fixture(t)
  const input = fullyMatchedInput()
  input.factGaps = [{ factGapId: 'metric-context', category: 'MISSING_METRIC', description: '用户访谈样本数量及招募方式', relatedBlockId: 'p1-body' }]
  const task = await create(input)
  assert.equal(task.factGaps.length, 1)
  assert.equal(task.factGaps[0].description, '用户访谈样本数量及招募方式')
  assert.equal(task.status, 'interviewing')
  assert.equal(task.question.blockId, 'p1-body')
  assert.equal(task.score.value, 100)
})

test('structured gaps preserve valid short, long and model-failure experience descriptions', async t => {
  const { create } = await fixture(t)
  const input = fullyMatchedInput()
  const descriptions = ['人数', '参与者招募方式与访谈记录'.repeat(250), '请说明模型失败的排查过程']
  assert.ok(descriptions[1].length > 2000 && descriptions[1].length <= 4000)
  input.factGaps = descriptions.map((description, index) => ({ factGapId: 'gap-content-' + index, category: 'MISSING_CONTEXT', description, relatedBlockId: 'p1-body' }))
  input.factGaps.push({ factGapId: 'protected-review-1', category: 'OTHER', description: '请说明模型失败的排查过程', relatedBlockId: 'skills-body' })
  const task = await create(input)
  assert.deepEqual(task.factGaps.map(gap => gap.description), descriptions)
  assert.equal(task.status, 'interviewing')
  assert.equal(task.score.value, 100)
})

test('same fact gap description on different blocks stays independent at creation and resynchronization', async t => {
  const { create, mutate } = await fixture(t)
  const gaps = ['p1-body', 'skills-body'].map((blockId, index) => ({ factGapId: 'participants-' + index, category: 'MISSING_METRIC', description: '请补充实际参与人数。', relatedBlockId: blockId }))
  for (const mode of ['create', 'sync']) {
    const input = fullyMatchedInput(); input.resume.id = 'same-description-' + mode
    input.factGaps = mode === 'create' ? gaps : gaps.slice(0, 1)
    const first = await create(input)
    input.factGaps = gaps
    const task = mode === 'sync' ? await create(input) : first
    assert.equal(task.id, first.id)
    assert.equal(task.factGaps.length, 2)
    assert.equal(new Set(task.factGaps.map(gap => gap.id)).size, 2)
    assert.deepEqual(task.factGaps.map(gap => gap.relatedBlockId), ['p1-body', 'skills-body'])
    assert.deepEqual(await create(input), task)
    const advanced = await mutate(task, 'turn', { action: 'skip' })
    assert.equal(advanced.status, 200)
    assert.equal(advanced.body.data.question.blockId, 'skills-body')
    assert.equal(advanced.body.data.score.value, 100)
  }
})

test('new task stays empty while real start is pending, then commits the model analysis and one short question', async t => {
  let entered, release, observed
  const waiting = new Promise(resolve => { entered = resolve })
  const { createRaw, mutate, request } = await fixture(t, undefined, ':memory:', { startModel: async args => {
    observed = args
    entered()
    await new Promise(resolve => { release = resolve })
    return { reflection: '材料已有课程项目，我先核实你的个人贡献。', question: { requirementId: args.context.question.requirementId, text: '你亲自整理过哪份交付物？', hints: [] } }
  } })
  const input = fullyMatchedInput()
  input.factGaps = [{ factGapId: 'long-gap', category: 'MISSING_CONTEXT', description: '背景、动作与验证结果待补充。'.repeat(200), relatedBlockId: 'p1-body' }]
  const task = await createRaw(input)
  assert.deepEqual(task.messages, [])
  assert.equal(task.question, null)
  assert.equal(task.startedAt, undefined)
  assert.equal((await mutate(task, 'turn', { action: 'answer', answer: '不能先回答' })).status, 409)
  const pending = mutate(task, 'start', { mode: 1, requestId: 'actual-start' })
  await waiting
  assert.deepEqual((await request('/career/tasks/' + task.id)).body.data, task)
  assert.equal((await mutate(task, 'start')).status, 409)
  assert.equal(observed.phase, 'start')
  assert.equal(observed.context.score.value, 100)
  assert.equal(observed.context.factGaps[0].description, input.factGaps[0].description)
  assert.doesNotMatch(JSON.stringify(observed.context), /private@example|private-photo|13800000000|合成用户/)
  release()
  const response = await pending
  assert.equal(response.status, 200, JSON.stringify(response.body))
  const started = response.body.data
  assert.ok(started.startedAt)
  assert.equal(started.question.text, '你亲自整理过哪份交付物？')
  assert.equal(started.question.blockId, 'p1-body')
  assert.equal(started.messages.length, 1)
  assert.equal(started.messages[0].content, '材料已有课程项目，我先核实你的个人贡献。\n\n你亲自整理过哪份交付物？')
  assert.deepEqual((await request('/career/tasks/' + task.id)).body.data, started)
})

test('start failures retain the original snapshot and same request can retry without repeated introductions', async t => {
  let variant = 'throw', calls = 0
  const { createRaw, mutate, request } = await fixture(t, undefined, ':memory:', { startModel: args => {
    calls++
    if (variant === 'throw') throw new Error('synthetic unavailable')
    const result = initialAnalysis(args)
    if (variant === 'topic') result.question.requirementId = 'invented-topic'
    if (variant === 'long') result.question.text = '长问题'.repeat(200)
    if (variant === 'missing') result.question = null
    return result
  } })
  const task = await createRaw()
  for (variant of ['throw', 'topic', 'long', 'missing']) {
    assert.equal((await mutate(task, 'start', { requestId: 'retry-start' })).status, 502)
    assert.deepEqual((await request('/career/tasks/' + task.id)).body.data, task)
  }
  variant = 'valid'
  const response = await mutate(task, 'start', { requestId: 'retry-start' })
  assert.equal(response.status, 200)
  assert.deepEqual((await mutate(task, 'start', { requestId: 'retry-start' })).body, response.body)
  const repeated = await mutate(response.body.data, 'start')
  assert.equal(repeated.status, 200)
  assert.deepEqual(repeated.body.data.messages, response.body.data.messages)
  assert.equal(repeated.body.data.startedAt, response.body.data.startedAt)
  assert.equal(calls, 11)
})

test('legacy answered tasks retain their history and drafts; untouched static intros get a real start', async t => {
  let starts = 0
  const { create, createRaw, mutate, request, storage } = await fixture(t, async ({ context }) => sufficient(context), ':memory:', { startModel: args => { starts++; return initialAnalysis(args) } })
  let answered = await create()
  answered = (await mutate(answered, 'turn', { action: 'answer', answer: '我整理了课程项目的用户需求清单。' })).body.data
  delete answered.startedAt
  storage.db.prepare('UPDATE career_tasks SET data=? WHERE id=?').run(JSON.stringify(answered), answered.id)
  const restored = (await request('/career/tasks/' + answered.id)).body.data
  assert.ok(restored.startedAt)
  assert.deepEqual(restored.messages, answered.messages)
  assert.deepEqual(restored.drafts, answered.drafts)
  const continued = await mutate(restored, 'start')
  assert.equal(continued.status, 200)
  assert.deepEqual(continued.body.data.messages, answered.messages)
  assert.equal(starts, 1)

  const input = source(); input.resume.id = 'legacy-unanswered'
  const untouched = await createRaw(input)
  untouched.question = { requirementId: 'r1', text: '旧的静态问题', hints: [] }
  untouched.messages = [{ id: 'old-intro', role: 'assistant', content: '旧的静态分析', createdAt: untouched.createdAt }]
  storage.db.prepare('UPDATE career_tasks SET data=? WHERE id=?').run(JSON.stringify(untouched), untouched.id)
  const started = (await mutate(untouched, 'start')).body.data
  assert.ok(started.startedAt)
  assert.equal(started.messages.length, 1)
  assert.doesNotMatch(started.messages[0].content, /旧的静态/)
  assert.equal(starts, 2)
})

test('finishing all topics persists the closing question and only explicit finish saves an immutable version', async t => {
  const { create, mutate, request, storage } = await fixture(t)
  let task = await create()
  assert.equal((await mutate(task, 'finish')).status, 409)
  task = (await mutate(task, 'turn', { action: 'no_experience' })).body.data
  task = (await mutate(task, 'turn', { action: 'skip' })).body.data
  assert.equal(task.status, 'closing')
  assert.equal(task.question, null)
  assert.equal(task.finalResume, undefined)
  assert.match(task.messages.at(-1).content, /还有什么需要补充的吗？/)
  assert.deepEqual((await request('/career/tasks/' + task.id)).body.data, task)
  const owner = storage.db.prepare('SELECT owner FROM career_tasks WHERE id=?').get(task.id).owner
  assert.deepEqual(storage.careerTask(owner, task.id), task)
  const beforeFinish = task
  const response = await mutate(task, 'finish', { requestId: 'final-version' })
  assert.equal(response.status, 200)
  task = response.body.data
  assert.equal(task.status, 'completed')
  assert.deepEqual(task.finalResume, beforeFinish.currentResume)
  assert.equal(task.finalResumeVersion, beforeFinish.resumeVersion)
  assert.ok(task.finalizedAt)
  assert.deepEqual((await mutate(beforeFinish, 'finish', { requestId: 'final-version' })).body, response.body)
  assert.equal((await mutate(beforeFinish, 'finish')).status, 409)
  const repeated = (await mutate(task, 'finish')).body.data
  assert.equal(repeated.finalizedAt, task.finalizedAt)
  assert.deepEqual(repeated.messages, task.messages)
  const revisited = (await mutate(repeated, 'turn', { action: 'revisit', requirementId: 'r2' })).body.data
  assert.equal(revisited.status, 'interviewing')
  assert.equal(revisited.finalResume, undefined)
  assert.equal(revisited.finalizedAt, undefined)
  assert.deepEqual(task.finalResume, beforeFinish.currentResume)
})

test('closing uses model semantics for free-text completion and cannot finish an active ordinary topic', async t => {
  const seen = []
  const { create, mutate, request } = await fixture(t, async args => {
    seen.push(args)
    return { reflection: '好的，按已确认内容整理。', question: null, decision: 'finish', facts: [] }
  })
  const active = await create()
  assert.equal((await mutate(active, 'turn', { action: 'answer', answer: '先按这些内容出一版吧' })).status, 502)
  assert.deepEqual((await request('/career/tasks/' + active.id)).body.data, active)
  const input = fullyMatchedInput(); input.resume.id = 'closing-intent'
  const task = await create(input)
  const result = await mutate(task, 'turn', { action: 'answer', answer: '先按这些内容出一版吧', mode: 1 })
  assert.equal(result.status, 200, JSON.stringify(result.body))
  assert.equal(seen.at(-1).phase, 'closing')
  assert.equal(seen.at(-1).context.question.kind, 'supplement')
  assert.equal(result.body.data.status, 'completed')
  assert.deepEqual(result.body.data.finalResume, task.currentResume)
  assert.equal(result.body.data.finalResumeVersion, 0)
  assert.deepEqual(result.body.data.requirements, task.requirements)
  assert.deepEqual(result.body.data.supplementTopics, [])
  assert.equal(result.body.data.messages.at(-2).content, '先按这些内容出一版吧')
})

test('extra facts after finalization become an unscored topic, preserve all answers and require confirmation before a new final version', async t => {
  const seen = []
  const { create, mutate, request } = await fixture(t, async args => {
    seen.push(args)
    return args.phase === 'closing' ? followup(args.context) : sufficient(args.context)
  })
  let task = await create(fullyMatchedInput())
  task = (await mutate(task, 'finish')).body.data
  const oldFinal = structuredClone(task.finalResume)
  const requirements = structuredClone(task.requirements)
  const firstAnswer = '没有数字，但我还参与了课程项目的访谈。'
  task = (await mutate(task, 'turn', { action: 'answer', answer: firstAnswer })).body.data
  assert.equal(task.status, 'interviewing')
  assert.equal(task.question.kind, 'supplement')
  assert.equal(task.finalResume, undefined)
  assert.equal(task.finalResumeVersion, undefined)
  assert.equal(task.finalizedAt, undefined)
  assert.equal(task.messages.at(-2).content, firstAnswer)
  assert.equal(seen[0].phase, 'closing')
  const id = task.question.requirementId
  task = (await mutate(task, 'turn', { action: 'answer', answer: '我整理出5份同学访谈记录，与老师核实了选题需求。' })).body.data
  assert.equal(task.status, 'draft_ready')
  assert.equal(task.drafts.at(-1).requirementId, id)
  assert.equal(task.facts.at(-1).requirementId, id)
  assert.deepEqual(task.requirements, requirements)
  assert.equal(task.score.value, 100)
  assert.equal((await mutate(task, 'finish')).status, 409)
  assert.equal((await mutate(task, 'turn', { action: 'answer', answer: '没有了' })).status, 409)
  assert.deepEqual((await request('/career/tasks/' + task.id)).body.data, task)
  const pending = task.drafts.at(-1)
  const preConfirm = task
  task = (await mutate(task, 'confirm', { draftId: pending.id, text: pending.text })).body.data
  assert.equal(task.status, 'closing')
  assert.match(task.messages.at(-1).content, /还有什么需要补充的吗？/)
  assert.equal(task.finalResume, undefined)
  assert.equal((await mutate(preConfirm, 'finish')).status, 409)
  task = (await mutate(task, 'finish')).body.data
  assert.equal(task.finalResumeVersion, 1)
  assert.equal(task.finalResume.projects[0].description, pending.text)
  assert.deepEqual(task.finalResume.basic, oldFinal.basic)
  assert.deepEqual(oldFinal, source().resume)
  assert.deepEqual(task.requirements, requirements)
  assert.ok(task.messages.some(message => message.content === firstAnswer))
})

test('sufficient closing additions use existing BODY and invalid model outputs retain the previous final snapshot', async t => {
  let variant = 'target'
  const { create, mutate, request } = await fixture(t, async ({ context }) => {
    const result = sufficient(context)
    if (variant === 'target') result.draft.blockId = 'invented-body'
    if (variant === 'number') result.draft.text += '提升95%'
    if (variant === 'quote') result.facts[0].evidence[0].quote = '并不存在的原话'
    if (variant === 'finish-with-facts') result.decision = 'finish'
    return result
  })
  const closed = await create(fullyMatchedInput())
  const task = (await mutate(closed, 'finish')).body.data
  const answer = '我邀请5位同学参与访谈，整理了课程需求清单。'
  for (variant of ['target', 'number', 'quote', 'finish-with-facts']) {
    assert.equal((await mutate(task, 'turn', { action: 'answer', answer })).status, 502)
    assert.deepEqual((await request('/career/tasks/' + task.id)).body.data, task)
  }
  variant = 'valid'
  const draft = await mutate(task, 'turn', { action: 'answer', answer })
  assert.equal(draft.status, 200)
  assert.equal(draft.body.data.status, 'draft_ready')
  assert.equal(draft.body.data.finalResume, undefined)
  assert.equal(draft.body.data.drafts[0].blockId, 'p1-body')
  assert.deepEqual(draft.body.data.currentResume, task.currentResume)
})

test('model mode is selected by the ordinary chat rule for start, turn, closing and reassessment', async t => {
  const { getModelByMode, resolveProviderConfig } = require('../server/dist/utils/aiProvider')
  const seen = []
  const record = args => { seen.push({ phase: args.phase, mode: args.mode, modelName: args.config.modelName }); return args }
  const { createRaw, mutate } = await fixture(t, async args => {
    record(args)
    return args.phase === 'reassess' ? { assessments: args.context.requirements.map(item => ({ requirementId: item.id, assessment: item.after })) } : followup(args.context)
  }, ':memory:', { defaultModel: { model: 'synthetic-custom-model' }, startModel: args => initialAnalysis(record(args)) })
  let task = await createRaw()
  assert.equal((await mutate(task, 'start', { mode: 2 })).status, 400)
  task = (await mutate(task, 'start', { mode: 0 })).body.data
  task = (await mutate(task, 'turn', { action: 'answer', answer: '我参与了课程项目。', mode: 1 })).body.data
  task = (await mutate(task, 'reassess', { mode: 1 })).body.data
  for (let index = 0; index < 2; index++) task = (await mutate(task, 'turn', { action: 'skip' })).body.data
  task = (await mutate(task, 'turn', { action: 'answer', answer: '还有一段补充', mode: 0 })).body.data
  const expectedReasoning = getModelByMode(resolveProviderConfig('Deepseek'), 1)
  assert.deepEqual(seen, [
    { phase: 'start', mode: 0, modelName: 'synthetic-custom-model' },
    { phase: 'turn', mode: 1, modelName: expectedReasoning },
    { phase: 'reassess', mode: 1, modelName: expectedReasoning },
    { phase: 'closing', mode: 0, modelName: 'synthetic-custom-model' },
  ])
  assert.equal(task.question.kind, 'supplement')
})

test('disconnect cancels both initialization and closing without saving partial topics, answers or final snapshots', async t => {
  for (const route of ['start', 'turn']) {
    let entered, aborted
    const started = new Promise(resolve => { entered = resolve })
    const cancelled = new Promise(resolve => { aborted = resolve })
    const stalled = async ({ signal }) => {
      entered()
      await new Promise((resolve, reject) => signal.addEventListener('abort', () => { aborted(); reject(new Error('cancelled')) }, { once: true }))
    }
    const { create, createRaw, request, origin, storage } = await fixture(t, stalled, ':memory:', route === 'start' ? { startModel: stalled } : {})
    const task = route === 'start' ? await createRaw() : await create(fullyMatchedInput())
    const owner = storage.db.prepare('SELECT owner FROM career_tasks WHERE id=?').get(task.id).owner
    const controller = new AbortController()
    const operation = fetch(origin + '/api/agent/career/tasks/' + task.id + '/' + route, { method: 'POST', signal: controller.signal, headers: { Cookie: 'knowvia_learning=' + owner, 'Content-Type': 'application/json' }, body: JSON.stringify({ revision: task.revision, requestId: 'cancel-' + route, action: 'answer', answer: '还有一段真实经历' }) }).catch(error => error)
    await started
    controller.abort()
    await cancelled
    await operation
    assert.deepEqual((await request('/career/tasks/' + task.id)).body.data, task)
    assert.equal(storage.careerReceipt(owner, task.id, 'cancel-' + route), undefined)
  }
})

test('a legacy finished interview reopens as closing without replaying analysis or losing earlier answers', async t => {
  const { create, mutate, request, storage } = await fixture(t)
  let task = await create()
  for (let index = 0; index < 2; index++) task = (await mutate(task, 'turn', { action: 'skip' })).body.data
  delete task.startedAt
  task.status = 'completed'
  task.messages.at(-1).content = '旧版本访谈已完成。'
  storage.db.prepare('UPDATE career_tasks SET data=? WHERE id=?').run(JSON.stringify(task), task.id)
  const restored = (await request('/career/tasks/' + task.id)).body.data
  assert.equal(restored.status, 'closing')
  assert.ok(restored.startedAt)
  assert.deepEqual(restored.messages.slice(0, -1), task.messages)
  assert.match(restored.messages.at(-1).content, /还有什么需要补充的吗？/)
  const native = (await request('/chat/getMessage?session_uuid=' + task.sessionUuid)).body.data
  assert.equal(native.filter(message => message.career_message_id === 'legacy-closing-' + task.id).length, 1)
  assert.match(native.at(-1).content, /还有什么需要补充的吗？/)
  const persisted = JSON.parse(storage.db.prepare('SELECT data FROM career_tasks WHERE id=?').get(task.id).data)
  assert.equal(persisted.status, 'closing')
  const writes = storage.db.prepare('SELECT total_changes() n').get().n
  assert.deepEqual((await request('/career/tasks/' + task.id)).body.data, restored)
  assert.equal(storage.db.prepare('SELECT total_changes() n').get().n, writes, 'normalized task GET remains read-only')
  const finished = (await mutate(restored, 'finish')).body.data
  assert.equal(finished.status, 'completed')
  assert.deepEqual(finished.messages.slice(0, -2), restored.messages)
  assert.deepEqual(finished.finalResume, task.currentResume)
})

test('pending closing generation blocks finalization and retries do not lose the additional user answer', async t => {
  let entered, release, calls = 0
  const waiting = new Promise(resolve => { entered = resolve })
  const { create, mutate, request } = await fixture(t, async ({ context }) => {
    calls++
    entered()
    await new Promise(resolve => { release = resolve })
    return sufficient(context)
  })
  const task = await create(fullyMatchedInput())
  const input = { action: 'answer', answer: '我整理过5份课程访谈记录，并和老师核实了选题需求。', requestId: 'closing-answer' }
  const pending = mutate(task, 'turn', input)
  await waiting
  assert.equal((await mutate(task, 'finish')).status, 409)
  assert.deepEqual((await request('/career/tasks/' + task.id)).body.data, task)
  release()
  const response = await pending
  assert.equal(response.status, 200)
  assert.deepEqual((await mutate(task, 'turn', input)).body, response.body)
  assert.equal(calls, 1)
  assert.equal(response.body.data.messages.filter(message => message.content === input.answer).length, 1)
  assert.equal(response.body.data.drafts.length, 1)
  assert.equal(response.body.data.finalResume, undefined)
})

test('reassessment advances a just-satisfied requirement after fact-gap confirmation and persists its next question', async t => {
  const answer = '我访谈了5位同学，整理了课程选题需求清单。'
  for (const nextTopic of ['requirement', 'closing', 'fact_gap']) {
    const { create, mutate, request } = await fixture(t, async ({ phase, context }) => phase === 'reassess'
      ? { assessments: context.requirements.map(item => ({ requirementId: item.id, assessment: item.id === 'r1' ? assessment('MATCHED', [{ blockId: 'p1-body', quote: answer }]) : item.after })) }
      : sufficient(context))
    const input = source()
    input.requirements[0].before = assessment('PARTIAL', [{ blockId: 'p1-body', quote: '参与课程项目。' }])
    if (nextTopic === 'closing') input.requirements[1].before = assessment('MATCHED', [{ blockId: 'skills-body', quote: '学习 TypeScript。' }])
    input.factGaps = [{ factGapId: 'interview-evidence', category: 'MISSING_CONTEXT', description: '课程选题调研的个人行动与交付物', relatedBlockId: 'p1-body' }]
    let task = await create(input)
    task = (await mutate(task, 'turn', { action: 'answer', answer })).body.data
    task = (await mutate(task, 'confirm', { draftId: task.drafts[0].id, text: task.drafts[0].text })).body.data
    assert.equal(task.question.requirementId, 'r1')
    if (nextTopic === 'fact_gap') {
      input.factGaps.push({ factGapId: 'later-date', category: 'MISSING_DATE', description: '课程选题调研的具体时间', relatedBlockId: 'p1-body' })
      task = await create(input)
      assert.equal(task.question.requirementId, 'r1')
    }
    const response = await mutate(task, 'reassess')
    assert.equal(response.status, 200, JSON.stringify(response.body))
    task = response.body.data
    assert.equal(task.requirements[0].after.status, 'MATCHED')
    assert.ok(task.completedRequirementIds.includes('r1'))
    assert.equal(task.question?.requirementId || null, nextTopic === 'requirement' ? 'r2' : nextTopic === 'fact_gap' ? task.factGaps[1].id : null)
    assert.equal(task.status, nextTopic === 'closing' ? 'closing' : 'interviewing')
    assert.match(task.messages.at(-1).content, nextTopic === 'requirement' ? /TypeScript/ : nextTopic === 'fact_gap' ? /经历时间/ : /还有什么需要补充的吗？/)
    assert.deepEqual((await request('/career/tasks/' + task.id)).body.data, task)
    assert.deepEqual((await mutate(task, 'reassess')).body.data.messages, task.messages)
  }
})

test('reassessment preserves independent pending fact gaps and pending drafts even when all requirements match', async t => {
  const answer = '我访谈了5位同学，整理了课程选题需求清单。'
  for (const pendingDraft of [false, true]) {
    const { create, mutate } = await fixture(t, async ({ phase, context }) => phase === 'reassess'
      ? { assessments: context.requirements.map(item => ({ requirementId: item.id, assessment: item.id === 'r1' ? assessment('MATCHED', [{ blockId: 'p1-body', quote: answer }]) : item.after })) }
      : sufficient(context))
    const input = source()
    input.requirements[1].before = assessment('MATCHED', [{ blockId: 'skills-body', quote: '学习 TypeScript。' }])
    input.factGaps = [{ factGapId: 'first', category: 'MISSING_CONTEXT', description: '课程选题调研的个人行动', relatedBlockId: 'p1-body' }]
    if (!pendingDraft) input.factGaps.push({ factGapId: 'second', category: 'MISSING_DATE', description: '课程选题调研的具体时间', relatedBlockId: 'p1-body' })
    let task = await create(input)
    task = (await mutate(task, 'turn', { action: 'answer', answer })).body.data
    task = (await mutate(task, 'confirm', { draftId: task.drafts[0].id, text: task.drafts[0].text })).body.data
    if (pendingDraft) task = (await mutate(task, 'turn', { action: 'answer', answer })).body.data
    const question = structuredClone(task.question)
    const messages = structuredClone(task.messages)
    const completed = [...task.completedRequirementIds]
    const response = await mutate(task, 'reassess')
    assert.equal(response.status, 200, JSON.stringify(response.body))
    assert.deepEqual(response.body.data.question, question)
    assert.deepEqual(response.body.data.messages, messages)
    assert.deepEqual(response.body.data.completedRequirementIds, completed)
    assert.equal(response.body.data.status, pendingDraft ? 'draft_ready' : 'interviewing')
    assert.equal(response.body.data.requirements[0].after.status, 'MATCHED')
  }
})

test('static fact-gap advancement asks one category question and only exposes original multi-part gaps in optional hints', async t => {
  const { create, mutate } = await fixture(t)
  const input = fullyMatchedInput()
  const categories = [['MISSING_METRIC', '结果依据'], ['MISSING_CONTEXT', '项目背景'], ['MISSING_DATE', '经历时间'], ['MISSING_RESPONSIBILITY', '个人职责'], ['OTHER', '待确认信息']]
  input.factGaps = [
    { factGapId: 'first', category: 'MISSING_CONTEXT', description: '课程项目的用户背景', relatedBlockId: 'p1-body' },
    ...categories.map(([category], index) => ({ factGapId: 'multiple-' + category, category, description: '访谈了多少人？如何招募参与者？是否形成结论？' + category, relatedBlockId: index === 4 ? null : 'p1-body' })),
  ]
  let task = await create(input)
  for (const [index, [, label]] of categories.entries()) {
    const response = await mutate(task, 'turn', { action: 'skip' })
    assert.equal(response.status, 200)
    task = response.body.data
    const question = task.question
    assert.equal(question.factGapId, task.factGaps[index + 1].id)
    assert.ok(question.text.includes(index === 4 ? '简历' : '课程项目'))
    assert.ok(question.text.includes(label))
    assert.doesNotMatch(question.text, /访谈了多少人|如何招募参与者|是否形成结论/)
    assert.equal((question.text.match(/[?？]/g) || []).length, 1)
    assert.ok(question.text.length < 150)
    assert.ok(question.hints.includes('原分析待核实信息：' + input.factGaps[index + 1].description))
    assert.equal(task.factGaps[index + 1].description, input.factGaps[index + 1].description)
    if (index === 0) {
      const hinted = await mutate(task, 'turn', { action: 'hint' })
      assert.equal(hinted.status, 200)
      task = hinted.body.data
      assert.match(task.messages.at(-1).content, /原分析待核实信息：访谈了多少人？如何招募参与者？是否形成结论？/)
    }
  }
})
const { CareerVisibleStream } = require('../server/dist/careerStream')

test('career streaming lexer holds questions and emits reflection across every JSON escape boundary', () => {
  const data = { reflection: '理解了\\引号"与\n换行和中文', question: { requirementId: 'hidden-key', text: '哪项是你完成的？', hints: ['hidden-hint'] }, facts: [{ text: 'hidden-fact' }], draft: { text: 'hidden-draft' }, reasoning: 'hidden-reasoning' }
  const raw = '```json\n' + JSON.stringify(data).replace('中文', '\\u4e2d\\u6587') + '\n```'
  for (let size = 1; size < 15; size++) {
    let result = ''
    const visible = new CareerVisibleStream(delta => { result += delta })
    for (let i = 0; i < raw.length; i += size) visible.push(raw.slice(i, i + size))
    assert.equal(result, data.reflection)
    assert.doesNotMatch(result, /hidden/)
  }
})

test('native career creation attaches full resume title, owner project and canonical message IDs', async t => {
  const f = await fixture(t)
  const input = source(); input.resume.title = '一份保留完整标题的产品经理简历'.repeat(8) + '.docx'
  const task = await f.create(input)
  const projects = (await f.request('/chat/projects')).body.data
  assert.equal(projects.length, 1)
  assert.equal(projects[0].name, '简历优化')
  assert.equal(task.projectId, projects[0].id)
  const session = (await f.request('/chat/history')).body.data[0]
  assert.equal(session.uuid, task.sessionUuid)
  assert.equal(session.career_task_id, task.id)
  assert.equal(session.scene_type, 'career')
  assert.equal(session.session_title, input.resume.title.replace(/\.docx$/, ''))
  const messages = (await f.request('/chat/getMessage?session_uuid=' + task.sessionUuid)).body.data
  assert.deepEqual(messages.map(message => message.career_message_id), task.messages.map(message => message.id))
  assert.equal((await f.client()('/chat/getMessage?session_uuid=' + task.sessionUuid)).status, 404)
  assert.equal((await f.request('/chat/message/' + messages[0].id, 'DELETE')).status, 409)
  const other = f.client()
  assert.equal((await other('/chat/projects/' + task.projectId, 'DELETE')).status, 404)
  assert.equal((await other('/chat/addSession', 'POST', { project_id: task.projectId })).status, 404)
  const normal = (await f.request('/chat/addSession', 'POST', { project_id: task.projectId, session_title: '同项目普通对话' })).body.data
  const unrelated = (await f.request('/chat/addSession', 'POST', { session_title: '独立对话' })).body.data
  assert.equal((await f.request('/chat/projects/' + task.projectId, 'DELETE')).status, 200)
  assert.equal((await f.request('/career/tasks/' + task.id)).status, 404)
  assert.equal((await f.request('/chat/getMessage?session_uuid=' + normal.session_uuid)).status, 404)
  assert.equal((await f.request('/chat/getMessage?session_uuid=' + unrelated.session_uuid)).status, 200)
  assert.equal(f.storage.db.prepare('SELECT COUNT(*) n FROM career_requests').get().n, 0)
})

test('native stream accepts answer and emits tokens before completion; locks include project deletion', async t => {
  let enter, release
  const entered = new Promise(resolve => { enter = resolve })
  const gate = new Promise(resolve => { release = resolve })
  const f = await fixture(t, async ({ context, onContent }) => {
    onContent('先了解你的具体动作。')
    enter()
    await gate
    onContent('\n\n你当时亲自做了什么？')
    return followup(context)
  })
  const task = await f.create()
  const input = { operation: 'turn', revision: task.revision, requestId: 'stream-first', action: 'answer', answer: '我整理了课程需求' }
  const response = await nativeCall(f, task, input)
  await entered
  const reader = response.body.getReader()
  const first = new TextDecoder().decode((await reader.read()).value)
  assert.match(first, /accepted/)
  assert.match(first, /先了解你的具体动作/)
  const accepted = (await f.request('/career/tasks/' + task.id)).body.data
  assert.equal(accepted.messages.filter(message => message.content === input.answer).length, 1)
  assert.equal(accepted.pendingOperation.requestId, input.requestId)
  assert.equal(accepted.messages.at(-1).partial, true)
  assert.deepEqual(accepted.currentResume, task.currentResume)
  assert.equal((await f.request('/chat/projects/' + task.projectId, 'DELETE')).status, 409)
  assert.equal((await f.request('/chat/delSession/' + task.sessionUuid, 'DELETE')).status, 409)
  const overlap = await nativeCall(f, task, { ...input, requestId: 'overlap' })
  assert.equal(overlap.status, 409)
  release()
  let rest = ''
  for (;;) { const chunk = await reader.read(); if (chunk.done) break; rest += new TextDecoder().decode(chunk.value) }
  const saved = streamEvents(first + rest).find(event => event.task).task
  assert.equal(saved.pendingOperation, null)
  assert.equal(saved.messages.filter(message => message.role === 'user').length, 1)
  assert.equal(saved.messages.at(-1).partial, undefined)
  assert.equal(saved.revision, task.revision + 1)
  const messages = (await f.request('/chat/getMessage?session_uuid=' + task.sessionUuid)).body.data
  assert.equal(messages.length, saved.messages.length)
  assert.ok(messages.every(message => !message.partial))
  const retry = streamEvents(await (await nativeCall(f, task, input)).text()).find(event => event.task).task
  assert.deepEqual(retry, saved)
})

test('native model failure preserves accepted answer and partial; exact retry reuses user evidence ID', async t => {
  let calls = 0
  const f = await fixture(t, async ({ context, onContent }) => {
    calls++
    onContent('已了解你的行动。')
    if (calls === 1) throw new Error('synthetic provider error with private-secret')
    return sufficient(context)
  })
  const task = await f.create()
  const input = { operation: 'turn', revision: task.revision, requestId: 'retry-stable', action: 'answer', answer: '我访谈了5位同学' }
  const failed = streamEvents(await (await nativeCall(f, task, input)).text())
  assert.doesNotMatch(JSON.stringify(failed), /private-secret/)
  assert.ok(failed.some(event => event.error))
  const accepted = (await f.request('/career/tasks/' + task.id)).body.data
  assert.equal(accepted.revision, task.revision)
  assert.equal(accepted.messages.filter(message => message.role === 'user').length, 1)
  assert.equal(accepted.messages.at(-1).partial, true)
  assert.equal(accepted.facts.length, 0)
  assert.equal(accepted.drafts.length, 0)
  const turnId = accepted.messages.find(message => message.role === 'user').id
  assert.equal((await nativeCall(f, task, { ...input, answer: '不同内容' })).status, 409)
  const retried = streamEvents(await (await nativeCall(f, task, accepted.pendingOperation)).text()).find(event => event.task).task
  assert.equal(retried.messages.filter(message => message.role === 'user').length, 1)
  assert.equal(retried.facts[0].evidence[0].turnId, turnId)
  assert.equal(retried.pendingOperation, null)
  assert.deepEqual(retried.currentResume, task.currentResume)
  assert.equal(retried.status, 'draft_ready')
})

test('native disconnect keeps user and public partial; new clarification may supersede failed operation', async t => {
  let entered, cancelled, calls = 0
  const started = new Promise(resolve => { entered = resolve })
  const aborted = new Promise(resolve => { cancelled = resolve })
  const f = await fixture(t, async ({ context, signal, onContent }) => {
    calls++
    if (calls > 1) return followup(context)
    onContent('已经听懂你的重点。')
    entered()
    await new Promise((resolve, reject) => signal.addEventListener('abort', () => { cancelled(); reject(new Error('cancelled')) }, { once: true }))
  })
  const task = await f.create()
  const controller = new AbortController()
  const input = { operation: 'turn', revision: task.revision, requestId: 'cancel-native', action: 'answer', answer: '我整理了需求' }
  const response = await nativeCall(f, task, input, controller.signal)
  const consumed = response.text().catch(error => error)
  await started
  controller.abort()
  await aborted
  await consumed
  const saved = (await f.request('/career/tasks/' + task.id)).body.data
  assert.equal(saved.messages.filter(message => message.content === input.answer).length, 1)
  assert.equal(saved.messages.at(-1).partial, true)
  assert.deepEqual(saved.currentResume, task.currentResume)
  const clarification = { ...input, requestId: 'clarify-native', answer: '补充：需求清单由我亲自编写。' }
  const events = streamEvents(await (await nativeCall(f, task, clarification)).text())
  const clarified = events.find(event => event.task).task
  assert.equal(clarified.messages.filter(message => message.role === 'user').length, 2)
  assert.equal(clarified.messages.filter(message => message.partial).length, 1)
  assert.equal(clarified.pendingOperation, null)
})

test('native invalid draft preserves answer without committing unsupported numeric facts', async t => {
  const f = await fixture(t, async ({ context, onContent }) => {
    onContent?.('收到你的补充。')
    const result = sufficient(context)
    result.draft.text += '效率提高了99%。'
    return result
  })
  const task = await f.create()
  const events = streamEvents(await (await nativeCall(f, task, { operation: 'turn', revision: task.revision, requestId: 'invalid-metric', action: 'answer', answer: '我制作了需求清单' })).text())
  assert.ok(events.some(event => event.code === 'unverified_number' && /尚未确认的数字.*回答已保存/.test(event.error || '')))
  assert.doesNotMatch(events.filter(event => event.content).map(event => event.content).join(''), /99%/)
  const current = (await f.request('/career/tasks/' + task.id)).body.data
  assert.equal(current.facts.length, 0)
  assert.equal(current.drafts.length, 0)
  assert.equal(current.messages.filter(message => message.role === 'user').length, 1)
  assert.deepEqual(current.currentResume, task.currentResume)
})

test('legacy SQLite career tasks migrate once, preserve evidence, and retain ordinary sessions', async t => {
  const { DatabaseSync } = require('node:sqlite')
  const f = await fixture(t, async ({ context }) => sufficient(context))
  let task = await f.create()
  task = (await f.mutate(task, 'turn', { action: 'answer', answer: '我访谈了5位同学' })).body.data
  delete task.sessionUuid; delete task.projectId
  task.originalResume.title = '完整旧简历标题.pdf'
  const dir = mkdtempSync(path.join(tmpdir(), 'career-native-migrate-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'legacy.sqlite')
  const db = new DatabaseSync(file)
  db.exec(`CREATE TABLE sessions (id INTEGER PRIMARY KEY, uuid TEXT UNIQUE NOT NULL, owner TEXT NOT NULL, session_title TEXT NOT NULL, scene_type TEXT NOT NULL DEFAULT 'chat', user_id INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE messages (id INTEGER PRIMARY KEY, session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE, role TEXT NOT NULL, content TEXT NOT NULL, thinking_mode INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
    CREATE TABLE career_tasks (id TEXT PRIMARY KEY, owner TEXT NOT NULL, source_key TEXT NOT NULL, revision INTEGER NOT NULL, updated_at TEXT NOT NULL, data TEXT NOT NULL, UNIQUE(owner,source_key));`)
  db.prepare('INSERT INTO career_tasks VALUES (?,?,?,?,?,?)').run(task.id, 'synthetic-owner', task.sourceKey, task.revision, task.updatedAt, JSON.stringify(task))
  db.prepare('INSERT INTO sessions(uuid,owner,session_title,created_at,updated_at) VALUES (?,?,?,?,?)').run('ordinary', 'synthetic-owner', '保留普通对话', task.createdAt, task.updatedAt)
  db.close()
  let storage = new LearningStorage(file)
  const migrated = storage.careerTask('synthetic-owner', task.id)
  assert.equal(migrated.title, '完整旧简历标题')
  assert.deepEqual(migrated.messages, task.messages)
  assert.deepEqual(migrated.facts, task.facts)
  assert.deepEqual(migrated.drafts, task.drafts)
  assert.equal(storage.sessions('synthetic-owner').length, 2)
  const nativeIds = storage.messages(storage.session('synthetic-owner', migrated.sessionUuid).id).map(message => message.id)
  assert.equal(nativeIds.length, task.messages.length)
  storage.close()
  storage = new LearningStorage(file)
  assert.equal(storage.projects('synthetic-owner').length, 1)
  assert.equal(storage.sessions('synthetic-owner').length, 2)
  assert.equal(storage.careerTask('synthetic-owner', task.id).sessionUuid, migrated.sessionUuid)
  assert.deepEqual(storage.messages(storage.session('synthetic-owner', migrated.sessionUuid).id).map(message => message.id), nativeIds)
  storage.close()
})

test('native partial survives storage reopen without rewriting the resume snapshot on every token', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'career-native-partial-'))
  const file = path.join(dir, 'partial.sqlite')
  const f = await fixture(t, async ({ onContent }) => { onContent('第一段'); onContent('第二段'); throw new Error('synthetic failure') }, file)
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const task = await f.create()
  await (await nativeCall(f, task, { operation: 'turn', revision: task.revision, requestId: 'restart-partial', action: 'answer', answer: '真实回答' })).text()
  const snapshot = JSON.parse(f.storage.db.prepare('SELECT data FROM career_tasks WHERE id=?').get(task.id).data)
  assert.equal(snapshot.messages.some(message => message.partial), false)
  assert.equal(snapshot.messages.at(-1).content, '真实回答')
  const reopened = new LearningStorage(file)
  try {
    const restored = reopened.careerTask(f.storage.db.prepare('SELECT owner FROM career_tasks WHERE id=?').get(task.id).owner, task.id)
    assert.equal(restored.messages.at(-1).content, '第一段第二段')
    assert.equal(restored.messages.at(-1).partial, true)
    assert.equal(restored.pendingOperation.requestId, 'restart-partial')
    assert.deepEqual(restored.currentResume, task.currentResume)
    assert.equal(reopened.messages(reopened.session(f.storage.db.prepare('SELECT owner FROM career_tasks WHERE id=?').get(task.id).owner, task.sessionUuid).id).length, restored.messages.length)
  } finally { reopened.close() }
})

test('legacy completed and learning snapshots migrate closing prompt into native history exactly once', async t => {
  for (const status of ['completed', 'learning']) await t.test(status, async t => {
    const dir = mkdtempSync(path.join(tmpdir(), 'career-native-closing-'))
    const file = path.join(dir, 'legacy.sqlite')
    const f = await fixture(t, async ({ context }) => sufficient(context), file)
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    let task = await f.create()
    task = (await f.mutate(task, 'turn', { action: 'answer', answer: '我访谈了5位同学' })).body.data
    const draft = task.drafts[0]
    task = (await f.mutate(task, 'confirm', { draftId: draft.id, text: draft.text })).body.data
    task = (await f.mutate(task, 'turn', { action: 'skip' })).body.data
    task.status = status
    delete task.startedAt
    task.messages.at(-1).content = '旧版本访谈已完成。'
    const original = structuredClone(task)
    f.storage.db.prepare('UPDATE career_tasks SET data=? WHERE id=?').run(JSON.stringify(task), task.id)
    // Startup migration must project the closing question before any detail GET.
    let reopened = new LearningStorage(file)
    reopened.close()
    const history = (await f.request('/chat/getMessage?session_uuid=' + task.sessionUuid)).body.data
    assert.equal(history.filter(message => message.career_message_id === 'legacy-closing-' + task.id).length, 1)
    assert.match(history.at(-1).content, /还有什么需要补充的吗？/)
    const restored = (await f.request('/career/tasks/' + task.id)).body.data
    assert.equal(restored.status, 'closing')
    assert.ok(restored.startedAt)
    assert.equal(restored.finalResume, undefined)
    assert.equal(restored.revision, original.revision)
    for (const field of ['facts', 'drafts', 'changes', 'originalResume', 'currentResume']) assert.deepEqual(restored[field], original[field])
    assert.deepEqual(restored.messages.slice(0, -1), original.messages)
    assert.deepEqual((await f.request('/career/tasks/' + task.id)).body.data, restored)
    reopened = new LearningStorage(file)
    reopened.close()
    assert.deepEqual((await f.request('/chat/getMessage?session_uuid=' + task.sessionUuid)).body.data, history)
    assert.deepEqual((await f.request('/career/tasks/' + task.id)).body.data, restored)
  })
})

test('failed or cancelled supplemental answer retires old final snapshot until retry, confirmation and explicit finish', async t => {
  for (const failure of ['error', 'cancel']) await t.test(failure, async t => {
    let calls = 0, entered, stopped
    const started = new Promise(resolve => { entered = resolve })
    const aborted = new Promise(resolve => { stopped = resolve })
    const f = await fixture(t, async ({ context, onContent, signal }) => {
      calls++
      if (calls > 1) return sufficient(context)
      onContent('正在核对你补充的经历。')
      entered()
      if (failure === 'error') throw new Error('synthetic failure')
      await new Promise((resolve, reject) => signal.addEventListener('abort', () => { stopped(); reject(new Error('synthetic stop')) }, { once: true }))
    })
    let task = await f.create(fullyMatchedInput())
    task = (await f.mutate(task, 'finish')).body.data
    assert.ok(task.finalizedAt)
    assert.deepEqual(task.finalResume, task.currentResume)
    const original = structuredClone(task)
    const input = { operation: 'turn', revision: task.revision, requestId: 'post-final-' + failure, action: 'answer', answer: '还有一段经历：我访谈了5位同学，形成了需求清单。' }
    const controller = new AbortController()
    const response = await nativeCall(f, task, input, controller.signal)
    const consumed = response.text().catch(error => error)
    await started
    if (failure === 'cancel') { controller.abort(); await aborted }
    await consumed
    const saved = (await f.request('/career/tasks/' + task.id)).body.data
    assert.equal(saved.status, 'closing')
    assert.equal(saved.finalResume, undefined)
    assert.equal(saved.finalResumeVersion, undefined)
    assert.equal(saved.finalizedAt, undefined)
    assert.equal(saved.revision, original.revision)
    assert.deepEqual(saved.currentResume, original.currentResume)
    assert.deepEqual(saved.facts, original.facts)
    assert.equal(saved.messages.filter(message => message.content === input.answer).length, 1)
    assert.equal(saved.pendingOperation.requestId, input.requestId)
    const userId = saved.messages.find(message => message.content === input.answer).id
    task = streamEvents(await (await nativeCall(f, task, saved.pendingOperation)).text()).find(event => event.task).task
    assert.equal(task.status, 'draft_ready')
    assert.equal(task.finalResume, undefined)
    assert.equal(task.messages.filter(message => message.content === input.answer).length, 1)
    assert.equal(task.facts[0].evidence[0].turnId, userId)
    const draft = task.drafts.find(draft => draft.status === 'pending')
    task = streamEvents(await (await nativeCall(f, task, { operation: 'confirm', revision: task.revision, requestId: 'confirm-new-' + failure, draftId: draft.id, text: draft.text })).text()).find(event => event.task).task
    assert.equal(task.status, 'closing')
    assert.equal(task.finalResume, undefined)
    task = streamEvents(await (await nativeCall(f, task, { operation: 'finish', revision: task.revision, requestId: 'finish-new-' + failure })).text()).find(event => event.task).task
    assert.equal(task.status, 'completed')
    assert.equal(task.finalResumeVersion, original.resumeVersion + 1)
    assert.deepEqual(task.finalResume, task.currentResume)
    assert.match(task.finalResume.projects[0].description, /访谈了5位同学/)
  })
})

test('REST and SSE expose friendly typed guidance while preserving validation and acceptance semantics', async t => {
  const variants = [
    { name: 'wrong block', code: 'draft_block', message: /AI 把这次补充放到了另一段经历中/, change: value => value },
    { name: 'unsupported number', code: 'unverified_number', message: /AI 加入了你尚未确认的数字/, change: value => { value.draft.text += '提升了97%'; return value } },
    { name: 'unsupported claim', code: 'unverified_claim', message: /AI 对经历或岗位匹配的表述超出了已确认的依据/, change: value => { value.facts[0].evidence[0].quote = '并不存在的用户原话'; return value } },
    { name: 'incomplete output', code: 'invalid_output', message: /AI 这次没有整理出完整、可用的回复/, change: () => ({}) },
    { name: 'unparseable output', code: 'invalid_output', message: /AI 这次没有整理出完整、可用的回复/, change: () => { throw new SyntaxError('private invalid JSON body') } },
    { name: 'provider failure', code: 'provider', message: /AI 服务暂时没有完成回复/, change: () => { throw new Error('private provider details') } },
  ]
  for (const variant of variants) for (const stream of [false, true]) await t.test(`${variant.name}: ${stream ? 'SSE' : 'REST'}`, async t => {
    const f = await fixture(t, async ({ context }) => variant.change(sufficient(context)))
    const input = source()
    if (variant.code === 'draft_block') input.factGaps = [{ factGapId: 'skills-detail', category: 'OTHER', description: '请补充技能的使用场景。', relatedBlockId: 'skills-body' }]
    const task = await f.create(input)
    const request = { action: 'answer', answer: '我整理了需求清单。', requestId: 'boundary-failure' }
    let failure
    if (stream) {
      const response = await nativeCall(f, task, { operation: 'turn', revision: task.revision, ...request })
      const events = streamEvents(await response.text())
      assert.ok(events.some(event => event.accepted))
      failure = events.find(event => event.error)
      assert.match(failure.error, /你的回答已保存/)
    } else {
      const response = await f.mutate(task, 'turn', request)
      assert.equal(response.status, 502)
      failure = { ...response.body, error: response.body.message }
      assert.doesNotMatch(failure.error, /回答已保存|回答已保留/)
    }
    assert.equal(failure.code, variant.code)
    assert.match(failure.error, variant.message)
    assert.match(failure.error, /重试/)
    assert.doesNotMatch(failure.error, /草稿必须对应|区块|factIndexes|private|97%/)
    const current = (await f.request('/career/tasks/' + task.id)).body.data
    assert.deepEqual(current.currentResume, task.currentResume)
    assert.deepEqual(current.facts, task.facts)
    assert.deepEqual(current.drafts, task.drafts)
    assert.equal(current.revision, task.revision)
    assert.equal(current.messages.filter(message => message.content === request.answer).length, stream ? 1 : 0)
  })
})

test('SSE rejection before acceptance and initial analysis failure never claim an answer was saved', async t => {
  const f = await fixture(t)
  const task = await f.create()
  const events = streamEvents(await (await nativeCall(f, task, { operation: 'turn', revision: task.revision, requestId: 'empty-answer', action: 'answer', answer: '' })).text())
  assert.equal(events.some(event => event.accepted), false)
  assert.match(events.find(event => event.error).error, /请先写下你的回答/)
  assert.doesNotMatch(events.find(event => event.error).error, /回答已保存|回答已保留/)
  assert.deepEqual((await f.request('/career/tasks/' + task.id)).body.data, task)
  for (const configured of [false, true]) await t.test(configured ? 'provider error on start' : 'missing model on start', async t => {
    const f = await fixture(t, undefined, ':memory:', { defaultModel: configured ? {} : { provider: 'invalid-provider' }, startModel: () => { throw new Error('synthetic start failure') } })
    const task = await f.createRaw()
    const events = streamEvents(await (await nativeCall(f, task, { operation: 'start', revision: task.revision, requestId: 'failed-start' })).text())
    const failure = events.find(event => event.error)
    assert.equal(failure.code, configured ? 'provider' : 'configuration')
    assert.doesNotMatch(failure.error, /回答已保存|回答已保留/)
    assert.equal(failure.current.messages.some(message => message.role === 'user'), false)
  })
})

test('stale revisions and missing tasks have the same actionable guidance at both boundaries', async t => {
  const f = await fixture(t)
  const task = await f.create()
  const next = (await f.mutate(task, 'turn', { action: 'hint' })).body.data
  const staleRest = await f.mutate(task, 'turn', { action: 'answer', answer: '尚未被接受的回答' })
  const staleEvents = streamEvents(await (await nativeCall(f, task, { operation: 'turn', revision: task.revision, requestId: 'stale-answer', action: 'answer', answer: '尚未被接受的回答' })).text())
  const staleSse = staleEvents.find(event => event.error)
  assert.equal(staleRest.status, 409)
  assert.equal(staleRest.body.code, 'stale_task')
  assert.equal(staleSse.error, staleRest.body.message)
  assert.match(staleSse.error, /已有更新.*重新加载/)
  assert.doesNotMatch(staleSse.error, /回答已保存|回答已保留/)
  assert.deepEqual(staleSse.current, next)
  assert.equal(staleEvents.some(event => event.accepted), false)
  const missingRest = await f.request('/career/tasks/deleted-task')
  const missingSse = await nativeCall(f, { ...task, sessionUuid: 'deleted-session' }, { operation: 'turn', revision: task.revision, requestId: 'missing-task', action: 'answer', answer: '未接受的回答' })
  assert.equal(missingRest.status, 404)
  assert.equal(missingSse.status, 404)
  assert.equal(missingRest.body.code, 'missing_task')
  assert.deepEqual(await missingSse.json(), missingRest.body)
  assert.match(missingRest.body.message, /已不存在.*项目列表/)
  assert.doesNotMatch(missingRest.body.message, /回答已保存|回答已保留/)
})

for (const legacy of [false, true]) test(`accepted ${legacy ? 'legacy pending' : 'current'} answer identity survives superseding clarification and rejects old retries at any revision`, async t => {
  let calls = 0
  const f = await fixture(t, async ({ context }) => {
    if (++calls === 1) throw new Error('synthetic first failure')
    return sufficient(context)
  })
  const task = await f.create()
  const originalRequest = { operation: 'turn', revision: task.revision, requestId: 'accepted-before-clarification', action: 'answer', answer: '我整理了需求清单。' }
  const first = streamEvents(await (await nativeCall(f, task, originalRequest)).text())
  const accepted = first.find(event => event.accepted).accepted
  assert.equal(accepted.messages.find(message => message.content === originalRequest.answer).requestId, originalRequest.requestId)
  if (legacy) {
    const previous = structuredClone(accepted)
    for (const message of previous.messages) delete message.requestId
    f.storage.db.prepare('UPDATE career_tasks SET data=? WHERE id=?').run(JSON.stringify(previous), task.id)
  }
  const next = streamEvents(await (await nativeCall(f, task, { operation: 'turn', revision: task.revision, requestId: 'clarification', action: 'answer', answer: '我还组织了同学试用。' })).text()).find(event => event.task).task
  assert.equal(next.pendingOperation, null)
  for (const revision of [task.revision, next.revision]) {
    const failure = streamEvents(await (await nativeCall(f, next, { ...originalRequest, revision })).text()).find(event => event.error)
    assert.equal(failure.code, 'superseded_request')
    assert.deepEqual(failure.current, next)
    assert.match(failure.error, /这条回答已保存在对话中.*后续对话也已有更新/)
  }
  const rest = await f.mutate(next, 'turn', { ...originalRequest, revision: next.revision })
  assert.equal(rest.status, 409)
  assert.equal(rest.body.code, 'superseded_request')
  const changedPayload = await f.mutate(next, 'turn', { ...originalRequest, answer: '不同内容', revision: next.revision })
  assert.equal(changedPayload.body.code, 'invalid_request')
  assert.equal(calls, 2)
  const saved = (await f.request('/career/tasks/' + task.id)).body.data
  assert.equal(saved.messages.filter(message => message.content === originalRequest.answer).length, 1)
  assert.equal(saved.messages.find(message => message.content === originalRequest.answer).requestId, originalRequest.requestId)
})
