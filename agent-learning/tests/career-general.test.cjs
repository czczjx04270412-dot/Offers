const assert = require('node:assert/strict')
const test = require('node:test')
const { source, fixture, nativeCall, streamEvents } = require('./career-fixture.cjs')

test('a malformed direction recommendation can be corrected once and still keep grounded candidates', async t => {
  const { resume, document, targets } = source()
  const candidates = [
    { directionId: 'consumer', blockId: 'p1-body', quote: '参与课程项目。' },
    { directionId: 'agent', blockId: 'p1-body', quote: '没有原文依据' },
    { directionId: 'frontend', blockId: 'p1-body', quote: '参与课程项目。' },
  ]
  let calls = 0
  const { create } = await fixture(t, async ({ phase, context }) => {
    assert.equal(phase, 'recommend_direction')
    calls++
    if (calls === 1) return { directions: candidates }
    assert.ok(context.correction?.instruction)
    return { suggestions: [...candidates, {}] }
  })
  const task = await create({ mode: 'general', resume, document, targets })
  assert.equal(calls, 2)
  assert.deepEqual(task.general.suggestions.map(item => item.directionId), ['consumer', 'frontend'])
})

test('an interrupted start with unusable recommendations opens manual selection in the same chat', async t => {
  const { resume, document, targets } = source()
  let calls = 0
  const app = await fixture(t, async ({ phase }) => {
    if (phase === 'plan_direction') return { reviews: [] }
    assert.equal(phase, 'recommend_direction')
    calls++
    if (calls === 1) throw new SyntaxError('malformed JSON')
    return { directions: [] }
  }, ':memory:', { loadCareerGuidance: async () => ({
    guidance: ['以真实项目为依据'], ruleCards: [{ id: 'PM-01', title: '用户问题', content: '确认实际职责。' }],
  }) })
  const task = await app.createRaw({ mode: 'general', resume, document, targets })
  const start = { operation: 'start', requestId: 'pending-start', revision: task.revision, mode: 0 }
  const owner = app.storage.db.prepare('SELECT owner FROM career_tasks WHERE id=?').get(task.id).owner
  app.storage.saveCareerProgress(owner, { ...task, pendingOperation: start })

  const response = await nativeCall(app, task, start)
  const events = streamEvents(await response.text())
  assert.equal(calls, 2)
  assert.ok(events.every(event => !event.error))
  const result = events.find(event => event.task)?.task
  assert.equal(result?.sessionUuid, task.sessionUuid)
  assert.equal(result.pendingOperation, null)
  assert.ok(result.startedAt)
  assert.deepEqual(result.general.suggestions, [])
  assert.equal(result.general.direction, undefined)
  const selected = await app.mutate(result, 'direction', { directionId: 'consumer' })
  assert.equal(selected.status, 200, JSON.stringify(selected.body))
  assert.equal(selected.body.data.general.direction.id, 'consumer')
  assert.deepEqual(selected.body.data.completedRequirementIds, [])
  assert.equal(selected.body.data.factGaps[0].generalReview.needsReview, true)
  assert.doesNotMatch(selected.body.data.messages.at(-1).content, /已沿用原文|还有什么需要补充/)
})

test('Agent direction resumes stalled review using the original Wiki dimensions and asks one focused question per paragraph', async t => {
  const { resume, document, targets } = source()
  // This fixture exercises exactly two project blocks; skills have their own coverage.
  targets.splice(1)
  document.sections[0].blocks.splice(1)
  const second = '配置工具调用的状态判断，并用失败样例验证停止条件。'
  resume.projects.push({ id: 'p2', name: '工具流程项目', description: second })
  targets.push({ blockId: 'p2-body', section: 'projects', itemId: 'p2', text: second })
  document.sections[0].blocks.push({ blockId: 'p2-body', title: '工具流程项目', subtitle: null, dateRange: null, body: second })
  const rules = [{ id: 'DEV-02', title: '本人职责', content: '核对本人负责的工作。' },
    { id: 'DEV-03', title: '执行控制', content: '核对实际使用的执行条件。' }]
  const dimensions = [{ id: 'dimension-1', evidence: '本人负责哪一段流程', ruleIds: ['DEV-02'] },
    { id: 'dimension-2', evidence: '状态、工具选择或执行条件如何控制', ruleIds: ['DEV-03'] }]
  const rejection = '这个问题要求补造原文没有的验证指标。'
  let plans = 0
  const app = await fixture(t, async ({ phase, context }) => {
    if (phase === 'recommend_direction') return { suggestions: [] }
    assert.equal(phase, 'plan_direction')
    assert.deepEqual(context.blocks.map(block => block.blockId), ['p1-body', 'p2-body'])
    assert.equal(context.direction.id, 'agent')
    if (++plans === 2) {
      assert.equal(context.correction.issues.find(item => item.blockId === 'p1-body').issue, rejection)
      return { reviews: [] }
    }
    return { reviews: [{ blockId: 'p1-body', objective: '确认验证指标', dimensionId: dimensions[0].id,
      question: '你是否测过生产准确率？' }] }
  }, ':memory:', { reviewModel: async ({ context }) => ({ verdicts: context.checks.map(check => ({
    id: check.id, accepted: false, reason: rejection,
  })) }) })
  const task = await app.create({ mode: 'general', resume, document, targets })
  task.roleRules = rules
  task.general.direction = { id: 'agent', label: 'Agent 开发', revision: 'wiki-fixture', guidance: ['按真实经历核对。'], dimensions }
  task.factGaps = targets.filter(target => target.section === 'projects').map((target, index) => ({
    id: 'direction-review-' + target.blockId, category: 'OTHER', relatedBlockId: target.blockId, source: 'factGaps',
    description: '原待核对段落', generalReview: { label: '项目经历', dimensionId: dimensions[index].id, needsReview: true },
  }))
  task.status = 'closing'
  const owner = app.storage.db.prepare('SELECT owner FROM career_tasks WHERE id=?').get(task.id).owner
  app.storage.saveCareerProgress(owner, task)
  const selected = await nativeCall(app, task, { operation: 'direction', directionId: 'agent', revision: task.revision, requestId: 'recover-agent-paragraphs' })
  assert.equal(selected.status, 200)
  const events = streamEvents(await selected.text())
  assert.ok(events.every(event => !event.error), JSON.stringify(events.at(-1)))
  const updated = events.find(event => event.task).task
  assert.equal(plans, 2)
  assert.equal(updated.question.blockId, 'p1-body')
  assert.match(updated.question.text, /亲自负责的 Agent 流程/)
  assert.ok(updated.factGaps.every(gap => !gap.generalReview.needsReview && gap.generalReview.question))
  assert.deepEqual(updated.currentResume, task.currentResume)
  assert.deepEqual(updated.completedRequirementIds, [])
  assert.deepEqual(updated.drafts, [])
  const skip = await app.mutate(updated, 'turn', { action: 'skip' })
  assert.equal(skip.status, 200)
  assert.equal(skip.body.data.question.blockId, 'p2-body')
  assert.match(skip.body.data.question.text, /一条执行规则/)
})

test('six legacy objective-only reviews reopen in place and only evidence-backed decisions advance', async t => {
  const { resume, document, targets } = source()
  targets.splice(1)
  document.sections[0].blocks.splice(1)
  for (let n = 2; n <= 6; n++) {
    const blockId = 'p' + n + '-body'
    const body = '收集试用反馈并修订了第' + n + '版原型。'
    resume.projects.push({ id: 'p' + n, name: '项目' + n, description: body })
    targets.push({ blockId, section: 'projects', itemId: 'p' + n, text: body })
    document.sections[0].blocks.push({ blockId, title: null, subtitle: null, dateRange: null, body })
  }
  const rules = [{ id: 'PM-01', title: '用户任务', content: '交代一个实际用户场景。' }]
  const dimension = { id: 'dimension-1', evidence: '用户问题与验证', ruleIds: ['PM-01'] }
  let rounds = 0
  let keepChecks = 0
  const app = await fixture(t, async ({ phase, context }) => {
    if (phase === 'recommend_direction') return { suggestions: [] }
    assert.equal(phase, 'plan_direction')
    rounds++
    assert.equal(context.direction.revision, 'wiki-fixture')
    const ids = context.blocks.map(block => block.blockId)
    if (rounds === 1) assert.equal(ids.length, 6)
    if (rounds === 2) assert.deepEqual(ids, ['p3-body', 'p4-body', 'p5-body', 'p6-body'])
    return { reviews: context.blocks.flatMap(block => {
      const row = { blockId: block.blockId, dimensionId: dimension.id, objective: '核对原文的用户任务' }
      if (block.blockId === 'p1-body') return { ...row, question: '课程项目最初是为哪类用户设计的？' }
      if (block.blockId === 'p3-body') return row
      if (block.blockId === 'p4-body') return []
      const evidence = [{ blockId: block.blockId, quote: block.body }]
      if (block.blockId === 'p5-body') return { ...row, keepReason: '已说明改版依据。', evidence: [{ ...evidence[0], quote: '原文不存在的引用' }] }
      return { ...row, keepReason: '试用反馈是修订原型的直接依据。', evidence }
    }) }
  }, ':memory:', { reviewModel: ({ context }) => ({ verdicts: context.checks.map(check => {
    assert.deepEqual(check.rules, rules)
    if (check.kind === 'keep') { keepChecks++; assert.ok(check.blockText.includes(check.evidence[0])) }
    return { id: check.id, accepted: !check.id.endsWith('p6-body'), reason: '按测试所选维度核验' }
  }) }) })
  const task = await app.create({ mode: 'general', resume, document, targets })
  task.roleRules = rules
  task.general.direction = { id: 'community', label: '用户与社群运营', revision: 'wiki-fixture', guidance: ['用户问题'], dimensions: [dimension] }
  task.factGaps = targets.filter(target => target.section === 'projects').map(target => ({
    id: 'direction-review-' + target.blockId, category: 'OTHER', relatedBlockId: target.blockId, source: 'factGaps',
    description: '需要说明用户价值', generalReview: { label: '项目经历', dimensionId: dimension.id },
  }))
  task.completedRequirementIds = task.factGaps.map(gap => gap.id)
  task.status = 'closing'
  const owner = app.storage.db.prepare('SELECT owner FROM career_tasks WHERE id=?').get(task.id).owner
  app.storage.saveCareerProgress(owner, task)
  const reopened = (await app.request('/career/tasks/' + task.id)).body.data
  assert.deepEqual(reopened.completedRequirementIds, [])
  assert.equal(reopened.factGaps.filter(gap => gap.generalReview.needsReview).length, 6)
  assert.match(reopened.messages.at(-1).content, /6 段/)
  assert.deepEqual((await app.request('/career/tasks/' + task.id)).body.data.messages, reopened.messages)
  const response = await nativeCall(app, reopened, { operation: 'direction', revision: reopened.revision, requestId: 'repair-six', directionId: 'community' })
  const events = streamEvents(await response.text())
  assert.ok(events.every(event => !event.error), JSON.stringify(events.at(-1)))
  const selected = events.find(event => event.task).task
  assert.equal(selected.sessionUuid, task.sessionUuid)
  assert.equal(rounds, 2)
  assert.equal(keepChecks, 3)
  assert.equal(selected.question.blockId, 'p1-body')
  assert.equal(selected.factGaps.filter(gap => gap.generalReview.needsReview).length, 4)
  const skipped = (await app.mutate(selected, 'turn', { action: 'skip' })).body.data
  assert.equal(skipped.question, null)
  assert.match(skipped.messages.at(-1).content, /还待核对/)
  assert.equal(skipped.completedRequirementIds.length, 2)
  assert.equal(skipped.skippedRequirementIds.length, 1)
})

test('product coaching resumes a stalled chat in document order, follows evidence across turns, and rates the chosen direction', async t => {
  const { resume, document, targets } = source()
  resume.experience.push({ id: 'job', company: '校内实习', details: '整理用户反馈。' })
  targets.push({ blockId: 'job-body', section: 'experience', itemId: 'job', text: '整理用户反馈。' })
  document.sections[0].blocks = document.sections[0].blocks.filter(block => block.blockId === 'p1-body')
  document.sections.push(
    { sectionId: 's2', title: '职业实践', sectionType: 'EXPERIENCE', blocks: [{ blockId: 'job-body', title: null, subtitle: null, dateRange: null, body: '整理用户反馈。' }] },
    { sectionId: 's3', title: '工具', sectionType: 'SKILL', blocks: [{ blockId: 'skills-body', title: null, subtitle: null, dateRange: null, body: '学习 TypeScript。' }] },
  )
  const rules = [{ id: 'PM-07', title: '验证过程', content: '依据试用或实际反馈。' }]
  const dimensions = [{ id: 'dimension-1', evidence: '验证过程', ruleIds: ['PM-07'], weight: 80 },
    { id: 'dimension-2', evidence: '用户反馈', ruleIds: ['PM-07'], weight: 20 }]
  let turns = 0
  let malformed = 0
  let qualityChecks = 0
  let ratingCalls = 0
  const answers = ['我把重复填写的问题整理成需求清单。', '我画了只填写一次的报名原型。', '我拿报名原型请同学现场试用。', '试用同学能一次填完报名信息。']
  const app = await fixture(t, async ({ phase, context }) => {
    if (phase === 'recommend_direction') return { suggestions: [] }
    assert.deepEqual(context.roleRules, rules)
    if (phase === 'rate_direction') {
      assert.deepEqual(context.blocks.map(block => block.blockId), ['p1-body', 'job-body'])
      ratingCalls++
      const supports = context.blocks[0].body.includes(answers[2])
      if (supports) assert.deepEqual(context.requirements.map(item => item.id), ['dimension-1'])
      return { assessments: context.requirements.map(item => ({ requirementId: item.id, assessment: item.id === 'dimension-2'
        ? { status: 'MATCHED', reason: '原文说明已整理用户反馈', evidence: [{ blockId: 'job-body', quote: '整理用户反馈。' }] }
        : supports ? { status: 'MATCHED', reason: '有具体试用方式', evidence: [{ blockId: 'p1-body', quote: answers[2] }] }
        : { status: 'NOT_SHOWN', reason: '原稿缺少验证过程', evidence: [] } })) }
    }
    if (phase === 'plan_direction') return { reviews: context.blocks.map(block => ({
      blockId: block.blockId, dimensionId: 'dimension-1', objective: '核对交付和验证', question: '你亲自完成了哪一项交付？'
    })) }
    assert.equal(phase, 'turn')
    assert.equal(context.activeTopic.stage, '项目经历')
    assert.deepEqual(context.direction.dimensions, dimensions)
    assert.equal(context.questions, undefined)
    const requirementId = context.question.requirementId
    if (context.messages.length === 1 && malformed++ < 3) return { invalid: 'synthetic' }
    if (turns < 3) return { reflection: '先把这一步补清楚。', decision: 'followup', facts: [],
      question: { requirementId, text: ['你把哪一项反馈变成了具体方案？', '你用什么方式验证这版方案？', '当场试用时你观察到了什么？'][turns++], hints: [] } }
    assert.equal(context.messages.length, 4)
    return { reflection: '需求、方案和验证已经能连起来。', decision: 'sufficient', question: null,
      facts: context.messages.map(message => ({ text: message.content, requirementId, evidence: [{ turnId: message.id, quote: message.content }] })),
      draft: { requirementId, blockId: 'p1-body', text: answers.join('\n'), factIndexes: [0, 1, 2, 3] } }
  }, ':memory:', {
    reviewModel: ({ context }) => ({ verdicts: context.checks.map(check => {
      if (check.kind === 'product_draft') { qualityChecks++; assert.deepEqual(check.rules, rules); assert.match(check.text, /现场试用/) }
      return { id: check.id, accepted: true, reason: '测试已核实' }
    }) }),
  })
  let task = await app.create({ mode: 'general', resume, document, targets })
  task.general.direction = { id: 'consumer-ai', label: 'C 端 AI 应用产品', revision: 'wiki-test', guidance: ['验证过程'], dimensions }
  task.roleRules = rules
  task.status = 'closing'
  task.factGaps = [{ id: 'direction-review-job-body', category: 'OTHER', source: 'factGaps', description: '旧版漏评', relatedBlockId: 'job-body',
    generalReview: { label: '实习', needsReview: true } }]
  const owner = app.storage.db.prepare('SELECT owner FROM career_tasks WHERE id=?').get(task.id).owner
  app.storage.saveCareerProgress(owner, task)
  const response = await nativeCall(app, task, { operation: 'direction', directionId: 'consumer-ai', requestId: 'retry-order', revision: task.revision })
  const events = streamEvents(await response.text())
  assert.ok(events.every(event => !event.error), JSON.stringify(events.at(-1)))
  task = events.find(event => event.task).task
  assert.equal(task.general.productReview, true)
  assert.deepEqual(task.factGaps.map(gap => gap.generalReview.label), ['项目 · 课程项目', '职业实践', '工具'])
  assert.equal(task.question.blockId, 'p1-body')
  const mutate = async (operation, payload) => {
    const result = await app.mutate(task, operation, payload)
    assert.equal(result.status, 200, JSON.stringify(result.body))
    task = result.body.data
  }
  await mutate('reassess')
  assert.equal(task.general.directionRating.original.value, 20)
  await mutate('turn', { action: 'answer', answer: answers[0] })
  const saved = task.factGaps[0]
  assert.equal(task.question, null)
  assert.equal(task.messages.filter(message => message.action === 'answer').length, 1)
  assert.ok(saved.generalReview.savedAnswerId)
  await mutate('turn', { action: 'retry_review', requirementId: saved.id })
  assert.match(task.question.text, /具体方案/)
  for (const answer of answers.slice(1)) {
    await mutate('turn', { action: 'answer', answer })
    assert.equal(task.question.blockId, 'p1-body')
  }
  assert.equal(qualityChecks, 1)
  assert.equal(task.drafts[0].status, 'pending')
  await mutate('confirm', { draftId: task.drafts[0].id, text: task.drafts[0].text })
  assert.equal(task.factGaps[1].generalReview.autoPlan, true)
  await mutate('direction', { directionId: 'consumer-ai' })
  assert.equal(task.question.blockId, 'job-body')
  assert.equal(task.reassessment, 'pending')
  await mutate('reassess')
  assert.equal(task.general.directionRating.current.value, 100)
  assert.equal(task.general.directionRating.original.value, 20)
  assert.equal(task.scoreFeedback.delta, 80)
  assert.deepEqual([task.changes[0].scoreReview.before, task.changes[0].scoreReview.after], [20, 100])
  assert.equal(task.scoreFeedback.gained[0].label, '验证过程')
  const completedRatingCalls = ratingCalls
  await mutate('reassess')
  assert.equal(task.general.directionRating.current.value, 100)
  assert.equal(ratingCalls, completedRatingCalls)
})

test('older Agent and operations chats use their selected Wiki weights and the shared SSE rating operation', async t => {
  const rules = [{ id: 'DEV-01', title: '任务', content: '核对真实交付。' }]
  const dimensions = ['任务', '控制', '异常', '验证'].map((evidence, index) => ({
    id: 'dimension-' + (index + 1), evidence, ruleIds: ['DEV-01'], weight: [30, 25, 25, 20][index],
    ...(index === 2 && { fullEvidence: ['发生的异常', '实际处理', '验证结果'] }),
  }))
  for (const directionId of ['agent', 'content']) {
    const calls = []
    const app = await fixture(t, async ({ phase, context }) => {
      if (phase === 'recommend_direction') return { suggestions: [] }
      assert.equal(phase, 'rate_direction')
      calls.push(context.requirements.map(item => item.id))
      if (calls.length === 1) return { assessments: context.requirements.filter(item => item.id !== 'dimension-1').map(item => ({
        requirementId: item.id, assessment: { status: 'NOT_SHOWN', reason: '暂无对应依据', evidence: [] },
      })) }
      assert.equal(context.correction.issues[0].requirementId, 'dimension-1')
      return { assessments: context.requirements.map(item => ({ requirementId: item.id, assessment: item.id === 'dimension-1'
        ? { status: 'MATCHED', reason: '核对原文的合成判定', evidence: [{ blockId: 'p1-body', quote: '参与课程项目。' }] }
        : { status: 'NOT_SHOWN', reason: '暂无对应依据', evidence: [] } })) }
    }, ':memory:', { loadCareerGuidance: async direction => {
      assert.equal(direction.id, directionId)
      return { revision: 'wiki-fixture', guidance: ['岗位规则'], dimensions, ruleCards: rules }
    } })
    const task = await app.create({ mode: 'general', ...source(), jobDescription: undefined, requirements: undefined })
    task.general.direction = { id: directionId, label: '测试方向', revision: 'wiki-fixture', guidance: ['岗位规则'],
      dimensions: dimensions.map(({ weight, ...dimension }) => dimension) }
    task.roleRules = rules
    task.status = 'closing'
    task.factGaps = [{ id: 'direction-review-p1-body', category: 'OTHER', source: 'factGaps', description: '待核对',
      relatedBlockId: 'p1-body', generalReview: { label: '项目', needsReview: true } }]
    const owner = app.storage.db.prepare('SELECT owner FROM career_tasks WHERE id=?').get(task.id).owner
    app.storage.saveCareerProgress(owner, task)
    const events = streamEvents(await (await nativeCall(app, task, { operation: 'reassess', revision: task.revision, requestId: 'legacy-direction-rating' })).text())
    assert.ok(events.every(event => !event.error), JSON.stringify(events.at(-1)))
    const rated = events.find(event => event.task).task
    assert.equal(rated.general.directionRating.version, 4)
    assert.equal(rated.general.directionRating.original.value, 30)
    assert.equal(rated.general.directionRating.current.value, 30)
    assert.deepEqual(rated.factGaps[0], task.factGaps[0])
    assert.equal(rated.factGaps[1].relatedBlockId, 'skills-body')
    assert.equal(rated.factGaps[1].generalReview.needsReview, true)
    assert.deepEqual(rated.completedRequirementIds, [])
    assert.deepEqual(rated.currentResume, task.currentResume)
    assert.deepEqual(calls, [dimensions.map(item => item.id), ['dimension-1']])
    const result = await app.mutate(rated, 'finish')
    assert.equal(result.status, 200)
    assert.equal(result.body.data.finalAssessment.score.value, 30)
  }
})

test('an older perfect Agent score is recalibrated when the failure evidence comes from different cases', async t => {
  const { resume, document, targets } = source()
  const actions = ['用心跳和租约接管失联任务。', '完成实验室节点宕机恢复演练。']
  resume.projects[0].description = targets[0].text = document.sections[0].blocks[0].body = actions[0]
  resume.projects.push({ id: 'p2', name: '节点调度', description: actions[1] })
  targets.push({ blockId: 'p2-body', section: 'projects', itemId: 'p2', text: actions[1] })
  document.sections[0].blocks.push({ blockId: 'p2-body', title: '节点调度', subtitle: null, dateRange: null, body: actions[1] })
  const evidence = actions.map((quote, index) => ({ blockId: ['p1-body', 'p2-body'][index], quote }))
  const previous = { status: 'MATCHED', evidence, reason: '两个项目合起来说明了处理和恢复。' }
  const dimensions = [
    { id: 'controls', evidence: '执行控制', weight: 75, ruleIds: ['DEV-03'] },
    { id: 'failure', evidence: '一次真实的故障处理', weight: 25, ruleIds: ['DEV-04'],
      fullEvidence: ['同一故障的具体表现', '本人的处理措施', '实际观察到的验证结果'] },
  ]
  let calls = 0
  const app = await fixture(t, async ({ phase, context }) => {
    if (phase === 'recommend_direction') return { suggestions: [] }
    calls++
    assert.equal(context.previousAssessments, undefined)
    return { assessments: context.requirements.map(item => ({ requirementId: item.id, assessment: item.id === 'failure'
      ? { ...previous, proof: [0, 0, 1] }
      : { status: 'MATCHED', evidence: [evidence[0]], reason: '说明了执行控制措施。' } })) }
  }, ':memory:', { loadCareerGuidance: async () => ({ revision: 'wiki-new', dimensions, guidance: ['故障核对'],
    ruleCards: [{ id: 'DEV-04', title: '故障', content: '同一故障中的表现、处理与核验。' }] }) })
  const task = await app.create({ mode: 'general', resume, document, targets })
  task.general.direction = { id: 'agent', label: 'Agent 开发', guidance: ['故障核对'],
    dimensions: dimensions.map(({ fullEvidence, ...dimension }) => dimension) }
  task.general.directionRating = { version: 3, original: { value: 100 }, current: { value: 100 },
    assessments: dimensions.map(item => ({ id: item.id, before: previous, after: previous })) }
  const owner = app.storage.db.prepare('SELECT owner FROM career_tasks WHERE id=?').get(task.id).owner
  app.storage.saveCareerProgress(owner, task)
  const response = await app.mutate(task, 'reassess')
  assert.equal(response.status, 200, JSON.stringify(response.body))
  const rated = response.body.data
  assert.equal(rated.general.directionRating.version, 4)
  assert.equal(rated.general.directionRating.original.value, 88)
  assert.equal(rated.general.directionRating.current.value, 88)
  assert.equal(rated.general.directionRating.assessments[1].after.status, 'PARTIAL')
  assert.equal(rated.resumeVersion, 0)
  assert.equal(rated.currentResume.projects[1].description, actions[1])
  assert.equal(calls, 1)
})

test('a single Agent failure keeps full credit only when the full evidence check passes', async t => {
  const quotes = ['演练时断开任务节点后，任务无法继续。', '我实现了从检查点恢复任务。', '恢复后确认已完成的步骤没有重复执行。']
  const body = quotes.join('\n')
  const dimensions = [{ id: 'failure', evidence: '实际故障处理', weight: 100, ruleIds: ['DEV-04'],
    fullEvidence: ['观察到的异常', '本人的处置', '实际验证结果'] }]
  for (const accepted of [false, true]) {
    const { resume, document, targets } = source()
    resume.projects[0].description = targets[0].text = document.sections[0].blocks[0].body = body
    let attempts = 0
    const app = await fixture(t, async ({ phase, context }) => {
      if (phase === 'recommend_direction') return { suggestions: [] }
      assert.equal(phase, 'rate_direction')
      if (++attempts === 2) assert.match(context.correction.issues[0].reason, /数字必须逐字引自/)
      return { assessments: [{ requirementId: 'failure', assessment: {
        status: 'MATCHED', reason: attempts === 1 ? '恢复后耗时降低了 90%。' : '节点中断后从检查点恢复，已完成步骤不重复执行。',
        evidence: quotes.map(quote => ({ blockId: 'p1-body', quote })), proof: [0, 1, 2],
      } }] }
    }, ':memory:', { reviewModel: ({ context }) => ({ verdicts: context.checks.map(check => {
      if (check.kind === 'direction_full') assert.deepEqual(check.criteria.map(part => part.quote), quotes)
      return { id: check.id, accepted: check.kind !== 'direction_full' || accepted, reason: '合成复核判定' }
    }) }) })
    const task = await app.create({ mode: 'general', resume, document, targets })
    task.general.direction = { id: 'agent', label: 'Agent 开发', guidance: ['故障核对'], dimensions }
    const owner = app.storage.db.prepare('SELECT owner FROM career_tasks WHERE id=?').get(task.id).owner
    app.storage.saveCareerProgress(owner, task)
    const result = await app.mutate(task, 'reassess')
    assert.equal(result.status, 200, JSON.stringify(result.body))
    assert.equal(result.body.data.general.directionRating.current.value, accepted ? 100 : 50)
    assert.equal(attempts, 2)
  }
})

test('the selected direction governs a project, vague answers are bounded and unsupported claims stay out', async t => {
  const { resume, document, targets } = source()
  const body = '为报名功能整理社群成员反馈。'
  resume.projects.push({ id: 'p2', name: '社群活动', description: body })
  targets.push({ blockId: 'p2-body', section: 'projects', itemId: 'p2', text: body })
  document.sections[0].blocks.push({ blockId: 'p2-body', title: '社群活动', subtitle: null, dateRange: null, body })
  const questions = ['你把反馈放在哪里？', '你后来把材料交给谁了？', '你怎么把相同反馈归在一起？', '其中哪条反馈进入了下一版计划？', '你核对过需求清单吗？']
  const { create, mutate } = await fixture(t, async ({ phase, context }) => {
    if (phase === 'recommend_direction') {
      return { suggestions: [{ directionId: 'consumer', blockId: 'p1-body', quote: '参与课程项目。' },
        { directionId: 'content', blockId: 'p2-body', quote: '未出现在简历中的依据' }] }
    }
    assert.equal(context.direction.id, 'community')
    assert.ok(context.roleRules.every(rule => rule.id.startsWith('OPS-')))
    if (phase === 'plan_direction') {
      assert.deepEqual(context.roleRules.map(rule => rule.id), ['OPS-01', 'OPS-07'])
      return { reviews: [{ blockId: 'skills-body', dimensionId: 'dimension-1', objective: '保留如实注明的学习范围',
        keepReason: '原文已限定为学习经历。', evidence: [{ blockId: 'skills-body', quote: '学习 TypeScript。' }] },
        { blockId: 'p2-body', dimensionId: 'dimension-4', objective: '明确反馈整理的交付物', question: '整理社群成员反馈后，你留下了哪份记录？', hint: '想想有没有一张共享表。' },
        { blockId: 'p1-body', dimensionId: 'dimension-1', objective: '梳理社群项目结果', rewrite: '通过社群推广，新增用户 3000 人。', evidence: [{ blockId: 'p1-body', quote: '参与课程项目。' }] }] }
    }
    assert.equal(phase, 'turn')
    assert.equal(context.direction.dimension.id, 'dimension-4')
    assert.deepEqual(context.roleRules.map(rule => rule.id), ['OPS-07'])
    assert.deepEqual(context.blocks.map(block => block.blockId), ['p2-body'])
    const progress = Math.min(4, context.messages.length - 1)
    assert.equal(context.activeTopic.followupsRemaining, 4 - progress)
    if (progress === 4) assert.equal(context.question.text, questions[3])
    return { reflection: '可以先想一项真实产物。', decision: 'followup', facts: [],
      question: { requirementId: context.question.requirementId, text: questions[progress], hints: [] } }
  }, ':memory:', { loadCareerGuidance: async ({ id, role, references }) => {
    assert.equal(id, 'community')
    assert.equal(role, 'operations')
    assert.deepEqual(references, ['用户与社群运营'])
    return { revision: 'fixture-wiki', guidance: ['回顾社群触达与反馈处理'],
      dimensions: [{ id: 'dimension-1', evidence: '目标', ruleIds: ['OPS-01'] }, { id: 'dimension-4', evidence: '反馈处理', ruleIds: ['OPS-07'] }],
      ruleCards: [{ id: 'OPS-01', title: '运营目标', content: '说明实际对象。' }, { id: 'OPS-07', title: '实际产物', content: '写清个人交付。' }] }
  } })
  let task = await create({ mode: 'general', resume, document, targets })
  assert.deepEqual(task.general.suggestions.map(item => item.directionId), ['consumer'])
  assert.equal(task.question, null)
  assert.equal((await mutate(task, 'turn', { action: 'answer', answer: '还没有选择。' })).status, 409)
  const select = await mutate(task, 'direction', { directionId: 'community' })
  assert.equal(select.status, 200, JSON.stringify(select.body))
  task = select.body.data
  assert.equal(task.question, null)
  assert.equal(task.factGaps[0].generalReview.needsReview, true)
  assert.equal(task.currentResume.projects[0].description, '参与课程项目。')
  const kept = await mutate(task, 'turn', { action: 'skip', requirementId: task.factGaps[0].id })
  assert.equal(kept.status, 200, JSON.stringify(kept.body))
  task = kept.body.data
  assert.equal(task.question.blockId, 'p2-body')
  assert.match(task.question.text, /留下了哪份记录/)
  for (const [index, answer] of ['把零散意见做了合并。', '放在共享表。', '交给运营同学。', '按报名环节归类。', '具体是哪条记不清。'].entries()) {
    const reply = await mutate(task, 'turn', { action: 'answer', answer })
    assert.equal(reply.status, 200, JSON.stringify(reply.body))
    task = reply.body.data
    if (index < 4) assert.equal(task.question.text, questions[index])
  }
  assert.equal(task.question, null)
  assert.equal(task.messages.filter(message => message.action === 'answer').length, 5)
  const deferred = task.factGaps.find(gap => gap.generalReview?.savedAnswerId)
  assert.equal(deferred.generalReview.savedQuestion.text, questions[3])
  const replay = await mutate(task, 'turn', { action: 'retry_review', requirementId: deferred.id })
  assert.equal(replay.status, 200, JSON.stringify(replay.body))
  task = replay.body.data
  assert.equal(task.question, null)
  assert.equal(task.messages.filter(message => message.action === 'answer').length, 5)
  assert.equal(task.drafts.length, 0)
  assert.equal(task.currentResume.projects[1].description, body)
  assert.deepEqual(task.requirements, [])
  assert.equal(task.reassessment, 'pending')
  const final = await mutate(task, 'finish')
  assert.equal(final.status, 200, JSON.stringify(final.body))
  assert.ok(final.body.data.finalResume)
  assert.deepEqual(final.body.data.finalResume.basic, task.currentResume.basic)
  assert.equal(final.body.data.finalAssessment, undefined)
  const revisit = await mutate(final.body.data, 'turn', { action:'revisit', requirementId:'direction-review-p1-body' })
  assert.equal(revisit.status, 200, JSON.stringify(revisit.body))
  assert.equal(revisit.body.data.question, null)
  assert.equal(revisit.body.data.factGaps[0].generalReview.autoPlan, true)
  assert.equal(revisit.body.data.finalResume, undefined)
  assert.match(revisit.body.data.messages.at(-1).content, /接下来核对/)
})

test('the interview uses the same Wiki evidence requirements as the direction score', async t => {
  const { resume, document, targets } = source()
  const criteria = ['同一演练的实际异常', '本人采取的处置', '恢复后可观察的结果']
  const failure = { id: 'failure', evidence: '实际故障处理', weight: 25, ruleIds: ['DEV-04'], fullEvidence: criteria }
  const practice = '演练中节点失联后，我从检查点恢复了任务。'
  const outcome = '我核对了执行记录，确认恢复后已完成的步骤没有重复运行。'
  const { create, mutate } = await fixture(t, async ({ phase, context }) => {
    if (phase === 'recommend_direction') return { suggestions: [] }
    if (phase === 'plan_direction') return { reviews: [{ blockId: 'p1-body', dimensionId: failure.id,
      objective: '核对一次演练', question: '回忆一次由你处理的节点故障。' }] }
    assert.equal(phase, 'turn')
    criteria.forEach(item => assert.ok(context.activeTopic.completionCriteria.includes(item)))
    assert.match(context.activeTopic.completionCriteria, /定性结果/)
    assert.match(context.activeTopic.completionCriteria, /记不清/)
    const replies = context.messages
    const { requirementId } = context.question
    if (replies.length === 1) return { reflection: '已经有节点失联和检查点恢复的做法。', decision: 'followup', facts: [],
      question: { requirementId, text: '你看到什么现象才确认任务恢复了？', hints: [] } }
    assert.deepEqual(replies.map(reply => reply.content), [practice, outcome])
    return { reflection: '已从执行记录核对恢复结果。', decision: 'sufficient', question: null,
      facts: replies.map(reply => ({ requirementId, text: reply.content, evidence: [{ turnId: reply.id, quote: reply.content }] })),
      draft: { blockId: 'p1-body', requirementId, text: practice + outcome, factIndexes: [0, 1] } }
  }, ':memory:', { loadCareerGuidance: async () => ({ revision: 'fixture', dimensions: [failure], guidance: ['故障处理'],
    ruleCards: [{ id: 'DEV-04', title: '故障处理', content: '核对同一案例。' }] }) })
  document.sections[0].blocks.pop()
  const start = await create({ mode: 'general', resume, document, targets: targets.slice(0, 1) })
  const selected = await mutate(start, 'direction', { directionId: 'agent' })
  assert.equal(selected.status, 200)
  const prompted = await mutate(selected.body.data, 'turn', { action: 'answer', answer: practice })
  assert.equal(prompted.status, 200, JSON.stringify(prompted.body))
  assert.match(prompted.body.data.question.text, /什么现象/)
  assert.equal(prompted.body.data.drafts.length, 0)
  const drafted = await mutate(prompted.body.data, 'turn', { action: 'answer', answer: outcome })
  assert.equal(drafted.status, 200, JSON.stringify(drafted.body))
  assert.equal(drafted.body.data.drafts[0].text, practice + outcome)
  assert.equal(drafted.body.data.currentResume.projects[0].description, resume.projects[0].description)
})

test('when a missing result cannot be recalled, a direction project can save an original-only rewrite', async t => {
  const { resume, document, targets } = source()
  const quote = '演练时节点失联，我实现了从检查点恢复任务。'
  const text = '实现任务检查点恢复，覆盖节点失联演练场景。'
  resume.projects[0].description = targets[0].text = document.sections[0].blocks[0].body = quote
  const fullEvidence = ['实际异常', '个人处置', '可观察的验证结果']
  const { create, mutate } = await fixture(t, async ({ phase, context }) => {
    if (phase === 'recommend_direction') return { suggestions: [] }
    if (phase === 'plan_direction') return { reviews: [{ blockId: 'p1-body', dimensionId: 'failure',
      objective: '核对恢复结果', question: '你通过什么现象确认任务恢复了？' }] }
    assert.equal(phase, 'turn')
    assert.equal(context.messages.at(-1).content, '现在记不清。')
    return { reflection: '先保留已确认的检查点恢复做法。', decision: 'sufficient', question: null, facts: [],
      draft: { blockId: 'p1-body', requirementId: context.question.requirementId, text, factIndexes: [],
        originalEvidence: [{ blockId: 'p1-body', quote }] } }
  }, ':memory:', { loadCareerGuidance: async () => ({ revision: 'fixture', guidance: ['故障处理'],
    dimensions: [{ id: 'failure', evidence: '故障处理', weight: 25, fullEvidence, ruleIds: ['DEV-04'] }],
    ruleCards: [{ id: 'DEV-04', title: '故障处理', content: '核对已完成的工作。' }] }) })
  document.sections[0].blocks.pop()
  const start = await create({ mode: 'general', resume, document, targets: targets.slice(0, 1) })
  const selected = await mutate(start, 'direction', { directionId: 'agent' })
  assert.equal(selected.status, 200)
  const drafted = await mutate(selected.body.data, 'turn', { action: 'answer', answer: '现在记不清。' })
  assert.equal(drafted.status, 200, JSON.stringify(drafted.body))
  const draft = drafted.body.data.drafts[0]
  assert.equal(draft.text, text)
  const confirmed = await mutate(drafted.body.data, 'confirm', { draftId: draft.id, text })
  assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body))
  assert.equal(confirmed.body.data.currentResume.projects[0].description, text)
  assert.equal(confirmed.body.data.originalResume.projects[0].description, quote)
})

test('a direction grade change is reviewed against the prior evidence even after an original-only draft is confirmed', async t => {
  const { resume, document, targets } = source()
  const prior = '整理报名表反馈。'
  const quote = prior + '体验记录：可一次提交。'
  const rewrite = prior + '用户试用后可一次提交报名表单。'
  resume.projects[0].description = targets[0].text = document.sections[0].blocks[0].body = quote
  document.sections[0].blocks.pop()
  let ratings = 0
  let comparisons = 0
  const rule = { id: 'OPS-07', title: '实际结果', content: '描述能核对的用户反馈或交付结果。' }
  const app = await fixture(t, async ({ phase, context }) => {
    if (phase === 'recommend_direction') return { suggestions: [] }
    if (phase === 'plan_direction') return { reviews: [{ blockId: 'p1-body', objective: '明确试用反馈', dimensionId: 'result',
      rewrite, evidence: [{ blockId: 'p1-body', quote }] }] }
    assert.equal(phase, 'rate_direction')
    ratings++
    if (ratings === 3) assert.match(context.correction.issues[0].reason, /明确依据/)
    const edited = context.blocks[0].body === rewrite
    return { assessments: [{ requirementId: 'result', assessment: edited
      ? { status: 'MATCHED', reason: '补清复核后的用户试用结果。', evidence: [{ blockId: 'p1-body', quote: rewrite }] }
      : { status: 'PARTIAL', reason: '已说明参与整理反馈。', evidence: [{ blockId: 'p1-body', quote: prior }] } }] }
  }, ':memory:', {
    loadCareerGuidance: async () => ({ revision: 'fixture', guidance: ['用户反馈'], ruleCards: [rule],
      dimensions: [{ id: 'result', evidence: '验证与反馈', ruleIds: [rule.id], weight: 100 }] }),
    reviewModel: ({context}) => ({ verdicts: context.checks.map(check => {
      if (check.text.startsWith('MATCHED')) {
        assert.deepEqual(check.previous, { status: 'PARTIAL', evidence: [prior], stillPresent: true })
        assert.deepEqual(check.evidence, [rewrite])
        if (++comparisons === 1) return { id: check.id, accepted: false, reason: '明确依据后再改档' }
      }
      return { id: check.id, accepted: true, reason: '测试通过' }
    }) }),
  })
  const task = await app.create({ mode: 'general', resume, document, targets: targets.slice(0, 1) })
  const selected = await app.mutate(task, 'direction', { directionId: 'community' })
  assert.equal(selected.status, 200)
  const initial = await app.mutate(selected.body.data, 'reassess')
  assert.equal(initial.body.data.general.directionRating.current.value, 50)
  const draft = initial.body.data.drafts[0]
  const saved = await app.mutate(initial.body.data, 'confirm', { draftId: draft.id, text: draft.text })
  assert.equal(saved.status, 200, JSON.stringify(saved.body))
  assert.deepEqual(saved.body.data.changes[0].evidence, [])
  const assessed = await app.mutate(saved.body.data, 'reassess')
  assert.equal(assessed.body.data.general.directionRating.current.value, 100)
  assert.equal(assessed.body.data.changes[0].scoreReview.after, 100)
  assert.equal(comparisons, 2)
  assert.equal(ratings, 3)
})

test('missing full-evidence verification retries the dimension without reducing a saved grade', async t => {
  const { resume, document, targets } = source()
  const quotes = ['节点失联导致执行暂停。','我将任务转到健康节点。','任务恢复后，已完成步骤没有重复执行。']
  const body = quotes.join('\n')
  resume.projects[0].description = targets[0].text = document.sections[0].blocks[0].body = body
  const dimensions = [{ id:'failure', evidence:'故障处理', weight:100, ruleIds:['DEV-04'],
    fullEvidence:['故障现象','本人行动','恢复观察'] }]
  const assessment = { status:'MATCHED', reason:'有同一次故障的处理和恢复结果。', evidence:quotes.map(quote => ({blockId:'p1-body', quote})) }
  let fullCount = 0
  const {create, mutate, storage} = await fixture(t, async ({phase, context}) => {
    if (phase === 'recommend_direction') return {suggestions:[]}
    assert.equal(phase, 'rate_direction')
    if (fullCount) assert.match(context.correction.issues[0].reason, /缺少该项/)
    return {assessments:[{requirementId:'failure',assessment:{...assessment,proof:[0,1,2]}}]}
  }, ':memory:', {reviewModel:({context}) => ({verdicts:context.checks.flatMap(check => {
    if (check.kind === 'direction_match') assert.equal(check.previous.status, 'MATCHED')
    if (check.kind === 'direction_full' && ++fullCount === 1) return []
    return [{id:check.id,accepted:true,reason:'测试通过'}]
  })})})
  const task = await create({mode:'general',resume,document,targets})
  task.general.direction = {id:'agent',label:'Agent 开发',guidance:['故障处理'],dimensions}
  const score = {value:100,matched:1,partial:0,total:1}
  task.general.directionRating = {version:4,resumeVersion:0,original:score,current:score,
    assessments:[{id:'failure',label:'故障处理',weight:100,category:'EXPERIENCE',priority:'REQUIRED',jdEvidence:'',before:assessment,after:assessment}]}
  task.resumeVersion = 1
  task.reassessment = 'pending'
  const edited = '演练记录。\n' + body
  task.currentResume.projects[0].description = edited
  task.changes = [{blockId:'p1-body',before:body,after:edited,draftId:'one',evidence:[]}]
  const owner = storage.db.prepare('SELECT owner FROM career_tasks WHERE id=?').get(task.id).owner
  storage.saveCareerProgress(owner, task)
  const rated = await mutate(task, 'reassess')
  assert.equal(rated.status, 200, JSON.stringify(rated.body))
  assert.equal(fullCount, 2)
  assert.equal(rated.body.data.general.directionRating.current.value, 100)
  assert.equal(rated.body.data.reassessment, 'current')
})

test('a rubric refresh invalidates a current legacy direction rating before publishing new rules', async t => {
  const dimension = {id:'result',evidence:'用户反馈',weight:100,ruleIds:['OPS-07']}
  let ratings = 0
  const {create, mutate, storage} = await fixture(t, async ({phase, context}) => {
    if (phase === 'recommend_direction') return {suggestions:[]}
    assert.equal(phase, 'rate_direction')
    ratings++
    assert.deepEqual(context.requirements, [dimension])
    assert.equal(context.previousAssessments, undefined)
    return {assessments:[{requirementId:dimension.id,assessment:{status:'NOT_SHOWN',reason:'缺少用户反馈依据。',evidence:[]}}]}
  }, ':memory:', {loadCareerGuidance:async () => ({revision:'wiki-new',guidance:['用户反馈'],dimensions:[dimension],
    ruleCards:[{id:'OPS-07',title:'用户反馈',content:'核对用户反馈。'}]})})
  const {resume,document,targets} = source()
  const task = await create({mode:'general',resume,document,targets})
  task.general.direction = {id:'community',label:'用户与社群运营',guidance:['来源'],revision:'wiki-old',dimensions:[{id:'old',evidence:'来源',ruleIds:['OPS-07']}]}
  task.general.directionRating = {version:4,resumeVersion:0,original:{value:100},current:{value:100},assessments:[]}
  const owner = storage.db.prepare('SELECT owner FROM career_tasks WHERE id=?').get(task.id).owner
  storage.saveCareerProgress(owner, task)
  const rated = await mutate(task, 'reassess')
  assert.equal(rated.status, 200, JSON.stringify(rated.body))
  assert.equal(ratings, 1)
  assert.equal(rated.body.data.general.direction.revision, 'wiki-new')
  assert.deepEqual(rated.body.data.general.directionRating.assessments.map(row => row.id), ['result'])
  assert.equal(rated.body.data.general.directionRating.current.value, 0)
})
