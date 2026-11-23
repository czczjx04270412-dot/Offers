const { test } = require('node:test')
const assert = require('node:assert/strict')
const { source, fixture, assessment } = require('./career-fixture.cjs')

const action = '我仅负责 SQL 查询模块，与同事共同复核了 18 份报表，耗时减少 12.5%。'
function inputForFinish() {
  const input = source()
  input.jobDescription += ' 负责 SQL 分析及实验。'
  input.resume.projects[0].description = ['参与课程项目。', '编写活动主持稿。', '整理社团照片。', '协助借用设备。', action, '编写 SQL 校验规则。', '设计报表实验。'].join('\n')
  input.targets[0].text = input.resume.projects[0].description
  input.document.sections[0].blocks[0].body = input.targets[0].text
  input.resume.skillContent += '\n' + action
  input.targets[1].text = input.resume.skillContent
  input.document.sections[0].blocks[1].body = input.targets[1].text
  for (const [index, row] of input.requirements.entries()) {
    row.before = assessment('MATCHED', [{ blockId: input.targets[index].blockId, quote: index ? '学习 TypeScript。' : '参与课程项目。' }])
  }
  return input
}

for (const route of ['finish', 'turn']) {
  test('copies the entire confirmed version to delivery on ' + route, async t => {
    const { create, mutate, request } = await fixture(t, async () => ({ decision: 'finish', reflection: '已确认。', facts: [], question: null }))
    const task = await create(inputForFinish())
    const response = await mutate(task, route, route === 'turn' ? { action: 'answer', answer: '生成最终简历。' } : {})
    assert.equal(response.status, 200, JSON.stringify(response.body))
    const finished = response.body.data
    assert.deepEqual(finished.originalResume, task.originalResume)
    assert.deepEqual(finished.currentResume, task.currentResume)
    assert.equal(finished.finalResumeVersion, task.resumeVersion)
    assert.equal(finished.finalSelectionVersion, 3)
    const project = finished.finalResume.projects[0]
    assert.ok(project.description.includes(action))
    assert.deepEqual(finished.finalResume, task.currentResume)
    assert.deepEqual((await request('/career/tasks/' + task.id)).body.data.finalResume, finished.finalResume)
  })
}

test('stale pagination retries cannot strip confirmed content or recalculate a smaller score', async t => {
  const input = inputForFinish()
  const skill = '使用 TypeScript 实现数据校验。'
  const niceToHave = '整理了竞品观察记录，' + '从真实用户动作核对各步骤对于任务成功的影响'.repeat(47)
  input.resume.skillContent = input.targets[1].text = input.document.sections[0].blocks[1].body = skill
  input.resume.projects[0].description += '\n' + niceToHave
  input.targets[0].text = input.document.sections[0].blocks[0].body = input.resume.projects[0].description
  input.requirements[0].before = assessment('MATCHED', [{ blockId: 'p1-body', quote: niceToHave }])
  input.requirements[0].priority = 'PREFERRED'
  input.requirements[1].priority = 'REQUIRED'
  input.requirements[1].before = assessment('MATCHED', [{ blockId: 'skills-body', quote: skill }])
  const { create, mutate, request } = await fixture(t)
  const task = await create(input)
  const finished = (await mutate(task, 'finish')).body.data
  const delivered = (await mutate(finished, 'finish', { budget: 900 })).body.data
  assert.equal(delivered.finalBudget, undefined)
  assert.deepEqual(delivered.finalResume, task.currentResume)
  assert.ok(delivered.finalResume.skillContent.includes(skill))
  assert.equal(delivered.requirements[0].after.status, 'MATCHED')
  assert.equal(delivered.finalAssessment.requirements[0].after.status, 'MATCHED')
  assert.equal(delivered.finalAssessment.requirements[1].after.status, 'MATCHED')
  assert.equal(delivered.finalAssessment.score.value, 100)
  assert.equal((await request('/career/tasks/' + task.id)).body.data.finalAssessment.score.value, 100)
})

test('direction download uses the complete version and its Wiki score', async t => {
  const { resume, targets, document } = source()
  const strong = '记录工具执行状态。'
  const optional = '测试异常恢复，' + '根据固定输入验证每一种边界场景并整理对应测试结论'.repeat(45)
  const body = [strong, optional].join('\n')
  resume.projects[0].description = targets[0].text = document.sections[0].blocks[0].body = body
  const dimensions = [
    { id: 'dimension-1', evidence: '执行状态', weight: 30, ruleIds: ['DEV-03'] },
    { id: 'dimension-2', evidence: '异常恢复', weight: 70, ruleIds: ['DEV-04'] },
  ]
  const app = await fixture(t, async ({ phase, context }) => {
    if (phase === 'recommend_direction') return { suggestions: [] }
    assert.equal(phase, 'rate_direction')
    return { assessments: context.requirements.map((item, index) => ({ requirementId: item.id,
      assessment: assessment('MATCHED', [{ blockId: 'p1-body', quote: [strong, optional][index] }]) })) }
  })
  let task = await app.create({ mode: 'general', resume, targets, document })
  task.general.direction = { id: 'agent', label: 'Agent 开发', revision: 'wiki-fixture', guidance: ['执行状态', '异常恢复'], dimensions }
  task.status = 'closing'
  const owner = app.storage.db.prepare('SELECT owner FROM career_tasks WHERE id=?').get(task.id).owner
  app.storage.saveCareerProgress(owner, task)
  task = (await app.mutate(task, 'reassess')).body.data
  assert.equal(task.general.directionRating.current.value, 100)
  const result = await app.mutate(task, 'finish', { budget: 900 })
  assert.equal(result.status, 200, JSON.stringify(result.body))
  const finished = result.body.data
  assert.equal(finished.general.directionRating.current.value, 100)
  assert.equal(finished.finalAssessment.score.value, 100)
  assert.equal(finished.finalAssessment.requirements[1].after.status, 'MATCHED')
  assert.equal(finished.finalResume.projects[0].description, body)
  assert.equal(finished.currentResume.projects[0].description, body)
})

test('retains both citations in a partial grade when delivery was requested with a stale budget', async t => {
  const input = inputForFinish()
  const short = '整理了三份用户访谈记录。'
  const long = '次要内容' + '核对实验记录和日期后按要求登记保管范围'.repeat(48)
  input.resume.projects[0].description += '\n' + short + '\n' + long
  input.targets[0].text = input.document.sections[0].blocks[0].body = input.resume.projects[0].description
  input.requirements[0].before = assessment('PARTIAL', [
    { blockId: 'p1-body', quote: short }, { blockId: 'p1-body', quote: long },
  ])
  input.guidedAgenda = true
  const { create, mutate } = await fixture(t)
  const task = await create(input)
  const finished = (await mutate(task, 'finish')).body.data
  const delivered = (await mutate(finished, 'finish', { budget: 900 })).body.data
  assert.equal(delivered.finalAssessment.requirements[0].after.status, 'PARTIAL')
  assert.deepEqual(delivered.finalAssessment.requirements[0].after.evidence, [{ blockId: 'p1-body', quote: short }, { blockId: 'p1-body', quote: long }])
})

test('legacy compacted PDFs reopen from confirmed content without losing a subproject', async t => {
  const input = inputForFinish()
  const entry = '**合成客服项目**\n核对多轮问题并完成验收。'
  input.resume.projects[0].description += '\n' + entry
  input.targets[0].text = input.document.sections[0].blocks[0].body = input.resume.projects[0].description
  const {create, mutate, request, storage} = await fixture(t)
  const task = await create(input)
  const finalized = (await mutate(task, 'finish')).body.data
  finalized.finalSelectionVersion = 2
  finalized.finalBudget = 900
  finalized.finalResume.projects[0].description = '参与课程项目。'
  const owner = storage.db.prepare('SELECT owner FROM career_tasks WHERE id=?').get(task.id).owner
  storage.saveCareerProgress(owner, finalized)
  const resumed = (await request('/career/tasks/' + task.id)).body.data
  assert.equal(resumed.finalSelectionVersion, 3)
  assert.equal(resumed.finalizedAt, finalized.finalizedAt)
  assert.deepEqual(resumed.messages, finalized.messages)
  assert.deepEqual(resumed.finalResume, resumed.currentResume)
  assert.ok(resumed.finalResume.projects[0].description.includes(entry))
})

test('layout budget goes to direction planning before generation and repairs an oversized draft', async t => {
  const input = source()
  const heading = '**合成客服项目**'
  const before = heading + '\n完成了对常见用户咨询的分类和回访核对。'
  const after = heading + '\n分类用户咨询并核对回访。'
  input.resume.projects[0].description = input.targets[0].text = input.document.sections[0].blocks[0].body = before
  input.document.sections[0].blocks.pop()
  input.targets.pop()
  let attempts = 0
  const {create, mutate} = await fixture(t, async ({phase, context}) => {
    if (phase === 'recommend_direction') return {suggestions:[]}
    assert.equal(phase, 'plan_direction')
    attempts++
    assert.deepEqual(context.layout, {pages:2, maxPages:2, maxBodyChars:{'p1-body':before.replace(/\s/g,'').length}})
    if (attempts === 2) assert.match(context.correction.issues[0].issue, /当前版式限制/)
    return {reviews:[{blockId:'p1-body',dimensionId:'dimension-1',objective:'明确本人工作',rewrite:attempts === 1 ? before + '增长内容'.repeat(10) : after,
      evidence:[{blockId:'p1-body',quote:'完成了对常见用户咨询的分类和回访核对。'}]}]}
  }, ':memory:', {loadCareerGuidance:async () => ({revision:'fixture',guidance:['事实'],dimensions:[{id:'dimension-1',evidence:'真实贡献',weight:100,ruleIds:['DEV-01']}],
    ruleCards:[{id:'DEV-01',title:'职责',content:'按实际贡献整理。'}]})})
  const started = await create({mode:'general', resume:input.resume, document:input.document, targets:input.targets, layout:{pages:2,extraChars:0}})
  const planned = await mutate(started,'direction',{directionId:'agent'})
  assert.equal(planned.status,200,JSON.stringify(planned.body))
  assert.equal(attempts,2)
  assert.equal(planned.body.data.drafts[0].text,after)
  assert.equal(planned.body.data.currentResume.projects[0].description,before)
  const pending = planned.body.data
  const rejected = await mutate(pending, 'confirm', {draftId:pending.drafts[0].id, text:'分类用户咨询并核对回访。', edited:true})
  assert.equal(rejected.status,409,JSON.stringify(rejected.body))
  const saved = await mutate(pending, 'confirm', {draftId:pending.drafts[0].id, text:after})
  assert.equal(saved.status,200,JSON.stringify(saved.body))
  assert.equal(saved.body.data.currentResume.projects[0].description,after)
  const {resumeLayoutIssue} = require('@knowvia/ai-resume-optimization/layout')
  assert.match(resumeLayoutIssue(before, '分类用户咨询并核对回访。', 100), /保留独立加粗小标题/)
  const headings = '### 服务台\n接入工单\n#### 验收\n进行联调'
  assert.match(resumeLayoutIssue(headings, '#### 验收\n进行联调\n### 服务台\n接入工单'), /按原顺序/)
  assert.match(resumeLayoutIssue(headings, '### 服务台\n接入工单'), /按原顺序/)
  assert.equal(resumeLayoutIssue(headings, '### 服务台\n对接工单流程\n#### 验收\n完成联调'), undefined)
})
