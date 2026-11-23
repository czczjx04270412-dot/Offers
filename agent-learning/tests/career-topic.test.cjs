const { test } = require('node:test')
const assert = require('node:assert/strict')
const { CareerVisibleStream } = require('../server/dist/careerStream')
const { normalizeCareerTask } = require('../server/dist/careerCompatibility')
const { nextQuestion } = require('../server/dist/careerTopic')
const { source, nativeCall, streamEvents, followup, sufficient, fixture } = require('./career-fixture.cjs')

test('uses topic-specific hints and replaces the old generic hint for existing questions', async t => {
  const input = source()
  input.jobFocused = true
  input.requirements[0].label = '通过数据驱动产品决策'
  input.requirements[1].label = '输出 PRD 文档'
  const f = await fixture(t)
  const task = await f.createRaw(input)
  const metrics = nextQuestion(task, 'r1')
  const prd = nextQuestion(task, 'r2')
  assert.match(metrics.hints[0], /后台统计.*优先改了哪个功能/)
  assert.match(prd.hints[0], /需求说明.*验收标准/)
  task.question = { ...metrics, hints: ['回想实际交付给谁的一份产物、一次决策或一次验证。只补充与这项岗位要求相关的事实。'] }
  assert.equal(normalizeCareerTask(task), true)
  assert.deepEqual(task.question.hints, metrics.hints)
})

test('recovers each historical confirmation and its citation from legacy project summaries', () => {
  const task = { startedAt: '2026-11-18', status: 'interviewing', messages: [], drafts: [], facts: [], changes: [] }
  for (let index = 0; index < 9; index++) {
    const blockId = index < 5 ? 'a' : 'b'
    const evidence = [{ turnId: 'turn-' + index, quote: 'answer-' + index }]
    task.facts.push({ id: 'fact-' + index, evidence })
    task.drafts.push({ id: 'draft-' + index, blockId, status: 'confirmed', confirmedText: 'draft text ' + index, factIds: ['fact-' + index] })
    task.changes = [...task.changes.filter(change => change.blockId !== blockId),
      { blockId, before: 'original', after: 'draft text ' + index, draftId: 'draft-' + index, evidence }]
  }
  assert.equal(normalizeCareerTask(task), true)
  assert.equal(task.changes.length, 9)
  assert.equal(task.changes[1].before, task.changes[0].after)
  assert.equal(task.changes[1].evidence[0].turnId, 'turn-1')
  assert.equal(normalizeCareerTask(task), false)
})

test('keeps distinct facts for one JD clause and treats remaining requirements as optional', async t => {
  const input = source()
  input.originalResume = structuredClone(input.resume)
  input.originalDocument = structuredClone(input.document)
  input.guidedAgenda = input.jobFocused = true
  const researched = '完成访谈并调整方案。'
  input.resume.projects[0].description = input.targets[0].text = input.document.sections[0].blocks[0].body = researched
  input.requirements[0].after.evidence[0].quote = researched
  input.factGaps = ['调研了哪些用户？', '哪项发现影响了取舍？'].map((question, index) => ({
    factGapId: 'research-' + index, description: question, category: 'OTHER', relatedBlockId: 'p1-body',
    jobFocus: { jdQuote: '需要用户调研', question, ruleIds: ['PM-02'] },
  }))
  input.factGaps.push(structuredClone(input.factGaps[0]))
  const f = await fixture(t)
  let task = await f.create(input)
  assert.equal(task.factGaps.length, 2)
  assert.notEqual(task.originalScore.value, task.score.value)
  assert.notEqual(task.originalResume.projects[0].description, task.currentResume.projects[0].description)
  for (let index = 0; index < 2; index++) {
    assert.equal(task.question.kind, 'fact_gap')
    task = (await f.mutate(task, 'turn', { action: 'skip' })).body.data
  }
  assert.equal(task.status, 'closing')
  assert.equal(task.question, null)
  const opt = await f.mutate(task, 'turn', { action: 'revisit', requirementId: 'r2' })
  assert.equal(opt.body.data.question.requirementId, 'r2')
})

test('focuses the interview on actual PRD contribution in the bound project and replaces technical prose', async t => {
  const input = source()
  const jdQuote = '负责撰写 PRD，说明业务规则。'
  input.jobDescription = '产品实习生\n' + jdQuote
  input.jobFocused = true
  input.requirements = [{ ...input.requirements[0], label: '撰写 PRD', jdEvidence: jdQuote }]
  const old = '用 TypeScript 编写接口并配置 HTTP 缓存。'
  input.resume.projects[0].description = old
  input.document.sections[0].blocks[0].body = old
  input.targets[0].text = old
  input.factGaps = [
    { factGapId: 'technical', description: '补充 HTTP 缓存命中率。', category: 'MISSING_METRIC', relatedBlockId: 'p1-body' },
    { factGapId: 'prd', description: '核实项目中的 PRD 撰写。', category: 'MISSING_RESPONSIBILITY', relatedBlockId: 'p1-body',
      jobFocus: { jdQuote, ruleIds: ['PM-04'], question: '交付过什么需要讨论的需求文档？' } },
    { factGapId: 'fake', description: '补充三年经验。', category: 'OTHER', relatedBlockId: 'p1-body',
      jobFocus: { jdQuote: '三年经验', ruleIds: [], question: '做了多少年？' } },
  ]
  const prd = '我修改了报名 PRD，写清满员后的候补规则，并交给研发评审。'
  const techOnly = '没有写过 PRD，我只写了接口方案。'
  const edited = '修改报名 PRD，明确满员后的候补规则，并交给研发评审。'
  let calls = 0
  const f = await fixture(t, async ({ context, phase }) => {
    if (phase === 'reassess') return { assessments: [{ requirementId: 'r1', assessment: { status: 'MATCHED', reason: '已确认修改 PRD。', evidence: [{ blockId: 'p1-body', quote: edited }] } }] }
    assert.equal(context.activeTopic.jdQuote, jdQuote)
    assert.match(context.activeTopic.rewritePolicy, /删掉与目标职责无关/)
    assert.deepEqual(context.roleRules.map(rule => rule.id), ['PM-05'])
    assert.deepEqual(context.factGaps[0].jobFocus.ruleIds, ['PM-05'])
    assert.deepEqual(context.blocks.map(block => block.blockId), ['p1-body'])
    const message = context.messages.at(-1)
    const result = sufficient(context)
    result.draft.text = calls++ === 0 ? '独立编写 PRD。' : edited
    assert.equal(result.facts[0].evidence[0].quote, message.content)
    return result
  }, ':memory:', { loadCareerRoleRules: async (jd, quotes) => {
    assert.equal(jd, input.jobDescription)
    assert.deepEqual(quotes, [jdQuote])
    return { revision: 'fixture-wiki', jobScopes: [{ quote: jdQuote, ruleIds: ['PM-05'] }],
      ruleCards: [{ id: 'PM-05', title: '产物用途', content: '写清产物用于什么。' }, { id: 'PM-04', title: '流程和规则', content: '解释规则。' }] }
  } })
  let task = await f.create(input)
  assert.equal(task.factGaps.length, 1)
  assert.match(task.question.text, /负责撰写 PRD.*课程项目.*亲手写过或改过/u)
  const update = async (route, data) => {
    const response = await f.mutate(task, route, data)
    assert.equal(response.status, 200, JSON.stringify(response.body))
    task = response.body.data
  }
  await update('turn', { action: 'answer', answer: techOnly })
  assert.equal(task.drafts.length, 0)
  assert.match(task.question.text, /实际|亲手/)
  await update('turn', { action: 'answer', answer: prd })
  assert.equal(task.currentResume.projects[0].description, old)
  assert.equal(task.drafts[0].text, edited)
  await update('confirm', { draftId: task.drafts[0].id, text: edited })
  assert.equal(task.currentResume.projects[0].description, edited)
  await update('reassess')
  assert.equal(task.score.value, 100)
  await update('finish')
  assert.equal(task.finalResume.projects[0].description, edited)
  assert.equal(task.originalResume.projects[0].description, old)
})

function gapSource() {
  const input = source()
  input.factGaps = [
    { factGapId: 'language', category: 'OTHER', description: '补充项目实际使用的开发语言及本人使用情况。', relatedBlockId: 'p1-body' },
    { factGapId: 'api', category: 'MISSING_RESPONSIBILITY', description: '补充接口开发中本人负责的具体工作。', relatedBlockId: 'p1-body' },
  ]
  return input
}

test('explains a metric term and defers a repeated question without dropping the answers', async t => {
  const input = source()
  input.jobFocused = true
  const question = '这个播放量按什么口径统计？'
  const f = await fixture(t, async ({ context }) => ({
    ...followup(context), question: { requirementId: context.question.requirementId, text: question, hints: [] },
  }), ':memory:', { startModel: async ({ context }) => ({ reflection: '先核对统计对象。', question: { ...context.question, text: question } }) })
  let task = await f.create(input)
  const ask = async answer => {
    task = (await f.mutate(task, 'turn', { action: 'answer', answer })).body.data
    return task.messages.at(-1).content
  }
  assert.match(await ask('口径是什么意思'), /就是这个数字具体算什么/)
  assert.equal(task.question.text, question)
  assert.match(await ask('单条视频'), /已经保留/)
  assert.equal(task.messages.find(message => message.content === '单条视频').action, 'answer')
  assert.ok(task.skippedRequirementIds.includes('r1'))
  assert.match(await ask('口径是什么意思'), /单条视频.*整个账号/)
  assert.match(await ask('“专业优先”是不是硬性要求？'), /表示加分/)
})

test('keeps the capability open when the user only denies work in the named project', async t => {
  const input = source()
  input.jobFocused = true
  input.requirements[0].before = { status: 'PARTIAL', reason: '项目行动待补充', evidence: [{ blockId: 'p1-body', quote: '参与课程项目。' }] }
  const f = await fixture(t)
  const task = await f.create(input)
  assert.equal(task.question.blockId, 'p1-body')
  const next = (await f.mutate(task, 'turn', { action: 'no_experience' })).body.data
  assert.equal(next.question.requirementId, 'r1')
  assert.match(next.question.text, /其他项目/)
  assert.equal(next.learning.length, 0)
})

test('revises a pending draft through conversation while leaving the saved resume untouched', async t => {
  const f = await fixture(t, async ({ context }) => {
    const output = sufficient(context)
    if (context.messages.at(-1).content === '我只负责验收报名流程。') {
      assert.match(context.pendingDraft.text, /设计报名/)
      output.draft.text = '我只负责验收报名流程。'
    }
    return output
  })
  let task = await f.create()
  const draft = (await f.mutate(task, 'turn', { action: 'answer', answer: '我设计报名流程。' })).body.data
  assert.equal(draft.drafts.length, 1)
  task = (await f.mutate(draft, 'turn', { action: 'answer', answer: '我只负责验收报名流程。' })).body.data
  assert.equal(task.drafts.length, 1)
  assert.equal(task.drafts[0].text, '我只负责验收报名流程。')
  assert.equal(task.currentResume.projects[0].description, '参与课程项目。')
})

test('semantic review repairs exaggerated drafts and blocks unrelated score evidence', async t => {
  const answer = '我整理了访谈记录。'
  let repairCount = 0
  const f = await fixture(t, async ({ context, phase }) => {
    if (phase === 'reassess') return { assessments: context.requirements.map(row => ({
      requirementId: row.id,
      assessment: row.id === 'r2' && !context.correction
        ? { status: 'MATCHED', reason: '不相关的依据', evidence: [{ blockId: 'p1-body', quote: answer }] }
        : row.after,
    })) }
    const result = sufficient(context)
    if (!context.correction) result.draft.text = '独立主导定价并推动上线。'
    else repairCount++
    return result
  }, ':memory:', { reviewModel: ({ context }) => ({ verdicts: context.checks.map(check => ({
    id: check.id,
    accepted: !check.text.includes('独立主导') && !(check.kind === 'match' && check.goal.includes('TypeScript') && check.evidence.includes(answer)),
    reason: '原话没有支撑该主张',
  })) }) })
  let task = await f.create()
  task = (await f.mutate(task, 'turn', { action: 'answer', answer })).body.data
  assert.equal(repairCount, 1)
  assert.match(task.drafts[0].text, /整理了访谈/)
  task = (await f.mutate(task, 'confirm', { draftId: task.drafts[0].id, text: task.drafts[0].text })).body.data
  task = (await f.mutate(task, 'reassess')).body.data
  assert.equal(task.requirements.find(row => row.id === 'r2').after.status, 'PARTIAL')
  assert.equal(task.reassessment, 'current')
})

test('exhausted review safely defers a guided item and stores the user reply once', async t => {
  const input = source()
  input.jobFocused = true
  const f = await fixture(t, async ({ context }) => ({
    ...followup(context), question: { requirementId: context.question.requirementId, text: '现在的月薪多少？', hints: [] },
  }), ':memory:', { reviewModel: ({ context }) => ({
    verdicts: context.checks.map(({ id }) => ({ id, accepted: false, reason: '没有岗位依据' })),
  }) })
  const task = await f.create(input)
  const request = { operation: 'turn', action: 'answer', answer: '我整理了真实访谈记录。', requestId: 'exhausted-review', revision: task.revision }
  const events = streamEvents(await (await nativeCall(f, task, request)).text())
  const next = events.at(-1).task
  assert.ok(next.skippedRequirementIds.includes('r1'))
  assert.equal(next.messages.filter(m => m.content === request.answer).length, 1)
  assert.ok(!events.some(event => event.error))
  assert.equal(next.drafts.length, 0)
})

function emitModelJSON(value, onContent) {
  const visible = new CareerVisibleStream(delta => onContent?.(delta))
  const raw = JSON.stringify(value)
  for (let offset = 0; offset < raw.length; offset += 3) visible.push(raw.slice(offset, offset + 3))
}

const ownerOf = (f, task) => f.storage.db.prepare('SELECT owner FROM career_tasks WHERE id=?').get(task.id).owner

test('whitespace-padded current topic IDs normalize without correction across start, turns and exact replay', async t => {
  let starts = 0, turns = 0
  const f = await fixture(t, async ({ context }) => {
    turns++
    assert.equal(context.correction, undefined)
    const result = followup(context)
    result.question.requirementId = '\t ' + context.question.requirementId + ' \n'
    return result
  }, ':memory:', { startModel: ({ context }) => {
    starts++
    assert.equal(context.correction, undefined)
    return { reflection: '先补充当前岗位要求。', question: { ...context.question, requirementId: ' ' + context.question.requirementId + ' ' } }
  } })
  let task = await f.create()
  assert.equal(starts, 1)
  assert.equal(task.question.requirementId, 'r1')
  for (const requestId of ['padded-topic-first', 'padded-topic-second']) {
    const input = { operation: 'turn', revision: task.revision, requestId, action: 'answer', answer: '我参与了课程用户调研。' }
    const events = streamEvents(await (await nativeCall(f, task, input)).text())
    assert.equal(events.filter(event => event.accepted).length, 1)
    assert.equal(events.filter(event => event.error).length, 0)
    const saved = events.find(event => event.task).task
    assert.equal(saved.question.requirementId, 'r1')
    assert.equal(saved.messages.filter(message => message.requestId === requestId).length, 1)
    const acceptedUser = events.find(event => event.accepted).accepted.messages.find(message => message.requestId === requestId)
    assert.equal(saved.messages.find(message => message.requestId === requestId).id, acceptedUser.id)
    const replay = streamEvents(await (await nativeCall(f, task, input)).text()).find(event => event.task).task
    assert.deepEqual(replay, saved)
    task = saved
  }
  assert.equal(turns, 2)
  assert.equal(task.messages.filter(message => message.role === 'user').length, 2)
})

test('a wrong next-topic question is held, corrected once using the same answer, and advances only after confirmation', async t => {
  const calls = []
  let nextId
  const f = await fixture(t, async args => {
    calls.push(args)
    const result = args.context.correction ? sufficient(args.context) : {
      ...followup(args.context), reflection: '已收到你提供的开发信息。',
      question: { requirementId: nextId, text: 'HTTP API 的鉴权接口如何实现？', hints: [] },
    }
    emitModelJSON(result, args.onContent)
    return result
  })
  const task = await f.create(gapSource())
  nextId = task.factGaps[1].id
  const input = { operation: 'turn', revision: task.revision, requestId: 'topic-correction', action: 'answer', answer: '项目使用 TypeScript，我用它完成了页面逻辑。' }
  const events = streamEvents(await (await nativeCall(f, task, input)).text())
  assert.equal(calls.length, 2)
  assert.equal(events.filter(event => event.accepted).length, 1)
  assert.equal(events.filter(event => event.status === 'generating').length, 1)
  assert.equal(events.filter(event => event.error).length, 0)
  assert.doesNotMatch(events.filter(event => event.content).map(event => event.content).join(''), /HTTP API|鉴权接口/)
  assert.deepEqual(calls[0].context.messages, calls[1].context.messages)
  assert.equal(calls[1].context.correction.code, 'topic_mismatch')
  assert.equal(calls[1].context.correction.expectedTopicId, task.question.requirementId)
  const drafted = events.find(event => event.task).task
  assert.equal(drafted.messages.filter(message => message.role === 'user').length, 1)
  assert.equal(drafted.facts[0].evidence[0].turnId, drafted.messages.find(message => message.role === 'user').id)
  assert.equal(drafted.status, 'draft_ready')
  assert.equal(drafted.question.requirementId, task.factGaps[0].id)
  assert.deepEqual(drafted.completedRequirementIds, [])
  assert.deepEqual(drafted.currentResume, task.currentResume)
  const replay = streamEvents(await (await nativeCall(f, task, input)).text()).find(event => event.task).task
  assert.deepEqual(replay, drafted)
  assert.equal(calls.length, 2)
  const draft = drafted.drafts[0]
  const confirmed = (await f.mutate(drafted, 'confirm', { draftId: draft.id, text: draft.text })).body.data
  assert.equal(confirmed.question.requirementId, nextId)
  assert.deepEqual(confirmed.completedRequirementIds, [task.factGaps[0].id])
  assert.equal(confirmed.drafts[0].status, 'confirmed')
})

test('exhausted topic correction has distinct guidance and exact retry retains accepted answer identity', async t => {
  for (const streaming of [false, true]) await t.test(streaming ? 'SSE' : 'REST', async t => {
    let valid = false, calls = 0
    const f = await fixture(t, async ({ context, onContent }) => {
      calls++
      const result = valid ? sufficient(context) : {
        ...followup(context), question: { requirementId: 'another-topic', text: '另一主题的追问，不应显示。', hints: [] },
      }
      emitModelJSON(result, onContent)
      return result
    })
    const task = await f.create(gapSource())
    const input = { revision: task.revision, requestId: 'mismatch-retry', action: 'answer', answer: '我使用 TypeScript 实现了页面。' }
    if (streaming) {
      const events = streamEvents(await (await nativeCall(f, task, { operation: 'turn', ...input })).text())
      const failure = events.find(event => event.error)
      assert.equal(failure.code, 'topic_mismatch')
      assert.match(failure.error, /偏离了当前待补充项.*回答已保存.*继续当前待补充项/)
      assert.doesNotMatch(failure.error, /完整、可用的回复/)
      assert.equal(events.filter(event => event.accepted).length, 1)
      assert.doesNotMatch(events.filter(event => event.content).map(event => event.content).join(''), /另一主题/)
    } else {
      const failed = await f.mutate(task, 'turn', input)
      assert.equal(failed.status, 502)
      assert.equal(failed.body.code, 'topic_mismatch')
      assert.doesNotMatch(failed.body.message, /回答已保存/)
    }
    assert.equal(calls, 3)
    const failedTask = (await f.request('/career/tasks/' + task.id)).body.data
    assert.equal(failedTask.revision, task.revision)
    assert.equal(failedTask.question.requirementId, task.question.requirementId)
    assert.equal(failedTask.facts.length, 0)
    assert.equal(failedTask.drafts.length, 0)
    assert.deepEqual(failedTask.currentResume, task.currentResume)
    if (!streaming) assert.deepEqual(failedTask, task)
    const user = failedTask.messages.find(message => message.requestId === input.requestId)
    valid = true
    const saved = streaming
      ? streamEvents(await (await nativeCall(f, task, failedTask.pendingOperation)).text()).find(event => event.task).task
      : (await f.mutate(task, 'turn', input)).body.data
    assert.equal(calls, 4)
    assert.equal(saved.messages.filter(message => message.role === 'user').length, 1)
    if (streaming) assert.equal(saved.facts[0].evidence[0].turnId, user.id)
    assert.equal(saved.pendingOperation, streaming ? null : undefined)
  })
})

test('legacy semantic drift is excluded from the next generation scope without rewriting stored history or manual content', async t => {
  let observed
  const f = await fixture(t, async ({ context }) => {
    observed = context
    return { ...followup(context), question: { requirementId: context.question.requirementId, text: '你实际使用的开发语言是什么？', hints: [] } }
  })
  const task = await f.create(gapSource())
  const languageId = task.question.requirementId
  task.currentResume.projects[0].description = '用户手动保留的项目正文。'
  task.question.text = 'Markdown 文档的标题层级如何安排？'
  task.question.hints = ['接着问 HTTP API。']
  delete task.question.scopeVersion
  const old = { id: 'legacy-user', role: 'user', action: 'answer', content: '我整理了 Markdown 文档。', createdAt: task.createdAt }
  const cited = { id: 'cited-user', role: 'user', action: 'answer', content: '我使用 TypeScript。', createdAt: task.createdAt }
  task.messages.push(old, { id: 'drifted-assistant', role: 'assistant', content: task.question.text, createdAt: task.createdAt }, cited)
  task.facts.push(
    { id: 'current-fact', requirementId: languageId, text: cited.content, evidence: [{ turnId: cited.id, quote: cited.content }] },
    { id: 'other-fact', requirementId: task.factGaps[1].id, text: old.content, evidence: [{ turnId: old.id, quote: old.content }] },
  )
  f.storage.saveCareerProgress(ownerOf(f, task), task)
  const answer = '这是对之前文档问题的回答。'
  const result = await f.mutate(task, 'turn', { action: 'answer', answer })
  assert.equal(result.status, 200)
  assert.equal(observed.activeTopic.id, languageId)
  assert.equal(observed.activeTopic.objective, task.factGaps[0].description)
  assert.match(observed.activeTopic.completionCriteria, /个人行动.*结果、交付物或验证/)
  assert.match(observed.activeTopic.completionCriteria, /已有证据足够时.*sufficient.*语言、工具、日期/)
  assert.match(observed.activeTopic.progression, /确认草稿后服务才切换/)
  assert.deepEqual(observed.activeTopic.allowedBlockIds, ['p1-body'])
  assert.equal(observed.factGaps.length, 1)
  assert.equal(observed.factGaps[0].id, languageId)
  assert.deepEqual(observed.requirements, [])
  assert.doesNotMatch(observed.question.text + observed.question.hints.join(''), /Markdown|HTTP API/)
  assert.ok(observed.messages.every(message => message.role === 'user'))
  assert.equal(observed.messages.at(-1).content, answer)
  assert.equal(observed.messages.at(-1).topicId, languageId)
  assert.ok(observed.messages.some(message => message.id === cited.id))
  assert.ok(!observed.messages.some(message => message.id === old.id))
  assert.deepEqual(observed.facts, [task.facts[0]])
  assert.ok(observed.blocks.some(block => block.body === task.currentResume.projects[0].description))
  const saved = result.body.data
  assert.deepEqual(saved.currentResume, task.currentResume)
  assert.deepEqual(saved.facts, task.facts)
  assert.deepEqual(saved.messages.slice(0, task.messages.length), task.messages)
  assert.equal(saved.question.requirementId, languageId)
  assert.equal(saved.question.text, '你实际使用的开发语言是什么？')
  assert.equal(saved.question.scopeVersion, 'active-topic-v2')
})

test('a validated specific followup remains in context so short answers retain their referent', async t => {
  let calls = 0
  const question = { text: '这份访谈记录由你独立完成，还是协助整理？', hints: ['只需要确认你本人的工作范围。'] }
  const f = await fixture(t, async ({ context }) => {
    calls++
    if (calls === 1) return { ...followup(context), question: { ...question, requirementId: context.question.requirementId } }
    assert.equal(context.question.text, question.text)
    assert.deepEqual(context.question.hints, question.hints)
    assert.equal(context.question.scopeVersion, 'active-topic-v2')
    assert.equal(context.messages.at(-1).content, '协助整理。')
    assert.ok(context.messages.some(message => message.content === '我整理过用户访谈记录。'))
    assert.ok(context.messages.every(message => message.role === 'user'))
    assert.equal(context.activeTopic.objective, '用户调研')
    return sufficient(context)
  })
  let task = await f.create()
  task = (await f.mutate(task, 'turn', { action: 'answer', answer: '我整理过用户访谈记录。' })).body.data
  assert.equal(task.question.text, question.text)
  task = (await f.mutate(task, 'turn', { action: 'answer', answer: '协助整理。' })).body.data
  assert.equal(task.status, 'draft_ready')
  assert.equal(task.drafts[0].requirementId, task.question.requirementId)
  assert.deepEqual(task.completedRequirementIds, [])
})

test('reflection streams live while question text stays hidden until all domain validation succeeds', async t => {
  let enter, release, invalid = true
  const entered = new Promise(resolve => { enter = resolve })
  const gate = new Promise(resolve => { release = resolve })
  t.after(() => release())
  const questionText = '你还有哪项与当前目标有关的依据？'
  const f = await fixture(t, async ({ context, onContent }) => {
    const result = invalid ? { ...sufficient(context), question: { requirementId: context.question.requirementId, text: questionText, hints: [] } }
      : { ...followup(context), question: { requirementId: context.question.requirementId, text: questionText, hints: [] } }
    if (invalid) result.draft.text += '提升了99%。'
    emitModelJSON(result, onContent)
    enter()
    await gate
    return result
  })
  const task = await f.create()
  const input = { operation: 'turn', revision: task.revision, requestId: 'held-question', action: 'answer', answer: '我完成了用户访谈记录。' }
  const response = await nativeCall(f, task, input)
  await entered
  const reader = response.body.getReader()
  let raw = new TextDecoder().decode((await reader.read()).value)
  assert.match(streamEvents(raw).filter(event => event.content).map(event => event.content).join(''), /已经说明了/)
  assert.doesNotMatch(raw, /当前目标有关的依据/)
  const partial = (await f.request('/career/tasks/' + task.id)).body.data
  assert.equal(partial.messages.at(-1).partial, true)
  assert.doesNotMatch(partial.messages.at(-1).content, /当前目标有关的依据/)
  release()
  for (;;) { const next = await reader.read(); if (next.done) break; raw += new TextDecoder().decode(next.value) }
  const failure = streamEvents(raw).find(event => event.error)
  assert.equal(failure.code, 'unverified_number')
  assert.doesNotMatch(streamEvents(raw).filter(event => event.content).map(event => event.content).join(''), /当前目标有关的依据/)
  invalid = false
  const retry = streamEvents(await (await nativeCall(f, task, partial.pendingOperation)).text())
  const publicContent = retry.filter(event => event.content).map(event => event.content).join('')
  assert.equal(publicContent.split(questionText).length - 1, 1)
  const saved = retry.find(event => event.task).task
  assert.equal(saved.messages.at(-1).content.split(questionText).length - 1, 1)
  assert.equal(saved.question.text, questionText)
})

test('disconnect during the correction attempt preserves one accepted answer and exact retry uses its evidence ID', async t => {
  let enter, cancel, valid = false, calls = 0
  const entered = new Promise(resolve => { enter = resolve })
  const cancelled = new Promise(resolve => { cancel = resolve })
  const f = await fixture(t, async ({ context, onContent, signal }) => {
    calls++
    if (valid) return sufficient(context)
    if (!context.correction) {
      const result = { ...followup(context), question: { requirementId: 'off-topic', text: '不应显示的问题', hints: [] } }
      emitModelJSON(result, onContent)
      return result
    }
    assert.equal(onContent, undefined)
    enter()
    await new Promise((resolve, reject) => signal.addEventListener('abort', () => { cancel(); reject(new Error('cancelled correction')) }, { once: true }))
  })
  const task = await f.create()
  const controller = new AbortController()
  const input = { operation: 'turn', revision: task.revision, requestId: 'cancel-correction', action: 'answer', answer: '我整理了课程需求。' }
  const response = await nativeCall(f, task, input, controller.signal)
  const consumed = response.text().catch(error => error)
  await entered
  controller.abort()
  await cancelled
  await consumed
  const stopped = (await f.request('/career/tasks/' + task.id)).body.data
  assert.equal(calls, 2)
  assert.equal(stopped.messages.filter(message => message.role === 'user').length, 1)
  assert.equal(stopped.facts.length, 0)
  assert.equal(stopped.drafts.length, 0)
  assert.equal(stopped.revision, task.revision)
  assert.doesNotMatch(stopped.messages.at(-1).content, /不应显示的问题/)
  const userId = stopped.messages.find(message => message.role === 'user').id
  valid = true
  const saved = streamEvents(await (await nativeCall(f, task, stopped.pendingOperation)).text()).find(event => event.task).task
  assert.equal(calls, 3)
  assert.equal(saved.facts[0].evidence[0].turnId, userId)
  assert.equal(saved.messages.filter(message => message.role === 'user').length, 1)
})
