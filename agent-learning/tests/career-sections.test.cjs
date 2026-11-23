const test = require('node:test')
const assert = require('node:assert/strict')
const { source, fixture } = require('./career-fixture.cjs')

function example() {
  const { resume, document, targets } = source()
  resume.education = [{ id: 'school', school: '合成大学', description: '' }]
  resume.experience = [{ id: 'work', details: '参与流程验收。' }]
  targets.push({ blockId: 'edu', section: 'education', itemId: 'school', text: '' },
    { blockId: 'work', section: 'experience', itemId: 'work', text: '参与流程验收。' })
  const [project, skill] = document.sections[0].blocks
  document.sections = [
    { sectionId: 'a', title: '教育背景', sectionType: 'EDUCATION', blocks: [{ blockId: 'edu', body: '', title: '合成大学', subtitle: null, dateRange: null }] },
    { sectionId: 'b', title: '实习经验', sectionType: 'EXPERIENCE', blocks: [{ blockId: 'work', body: '参与流程验收。', title: null, subtitle: null, dateRange: null }] },
    { sectionId: 'c', title: '项目经验', sectionType: 'PROJECT', blocks: [project] },
    { sectionId: 'd', title: '技能特长', sectionType: 'SKILL', blocks: [skill] },
  ]
  return { mode: 'general', resume, targets, document }
}
test('selected development direction covers real sections in source order including education with no body', async t => {
  const rules = [{ id: 'DEV-01', title: '开发交付', content: '核对实际贡献。' }]
  const app = await fixture(t, async ({ phase, context }) => phase === 'recommend_direction' ? { suggestions: [] } :
    { reviews: context.blocks.map(block => ({ blockId: block.blockId, dimensionId: 'dimension-1', objective: '核对交付内容', question: '你实际交付了什么？' })) },
    ':memory:', { loadCareerGuidance: async () => ({ revision: 'fixture', guidance: ['交付'], ruleCards: rules,
      dimensions: [{ id: 'dimension-1', evidence: '开发交付', ruleIds: ['DEV-01'], weight: 100 }] }) })
  const task = await app.create(example())
  const result = await app.mutate(task, 'direction', { directionId: 'agent' })
  assert.equal(result.status, 200, JSON.stringify(result.body))
  const selected = result.body.data
  assert.deepEqual(selected.factGaps.map(g => g.relatedBlockId), ['edu', 'work', 'p1-body', 'skills-body'])
  assert.deepEqual(selected.completedRequirementIds, ['direction-review-edu'])
  assert.equal(selected.question.blockId, 'work')
})

test('legacy partial review keeps confirmed edits and retries the saved answer without asking for it twice', async t => {
  const { nativeCall, streamEvents } = require('./career-fixture.cjs')
  const input = example()
  let reject = true
  const app = await fixture(t, async ({phase, context}) => {
    if (phase === 'recommend_direction') return {suggestions: []}
    if (phase === 'plan_direction') {
      assert.deepEqual(context.blocks.map(block => block.blockId), ['skills-body'])
      return {reviews: [{blockId:'skills-body', dimensionId:'dimension-1', objective:'核对实践', question:'这个工具实际用在哪个任务里？'}]}
    }
    assert.equal(phase, 'turn')
    assert.deepEqual(context.messages.map(message => message.id), ['reply'])
    if (reject) return {}
    return {decision: 'sufficient', reflection: '已核对验收工作。', question: null,
      facts: [{text: '检查任务最终状态。', requirementId: context.question.requirementId, evidence: [{turnId: 'reply', quote: '检查任务最终状态。'}]}],
      draft: {text: '参与流程验收，检查任务最终状态。', blockId: 'work', requirementId: context.question.requirementId, factIndexes: [0]} }
  })
  const task = await app.create(input)
  const [work, project] = ['work', 'p1-body'].map(id => ({
    id: 'direction-review-' + id, relatedBlockId: id, category: 'OTHER', source: 'factGaps', description: '核对执行结果',
    generalReview: {label: id, question: '你是怎么核对结果的？'},
  }))
  task.general.direction = {id: 'agent', label: 'Agent 开发', guidance: ['执行验证'], revision:'fixture', dimensions:[{id:'dimension-1', evidence:'执行验证', ruleIds:['DEV-01']}]}
  task.roleRules = [{id:'DEV-01',title:'开发交付',content:'核对实际交付。'}]
  task.factGaps = [work, project]
  task.skippedRequirementIds = [work.id]
  task.completedRequirementIds = [work.id, project.id]
  task.status = 'closing'
  task.messages.push({id:'reply', role:'user', action:'answer', topicId:work.id, content:'检查任务最终状态。', createdAt:task.updatedAt},
    {id:'deferred', role:'assistant', topicId:project.id, content:'你的回答已经保留。暂时无法核对的细节先放在一边，之后可以回来补充。', createdAt:task.updatedAt},
    {id:'later', role:'user', action:'answer', topicId:project.id, content:'另一个项目的回答。', createdAt:task.updatedAt})
  task.drafts.push({id:'confirmed', requirementId:project.id, blockId:'p1-body', text:'原有确认稿', status:'confirmed', factIds:[]})
  const owner = app.storage.db.prepare('SELECT owner FROM career_tasks WHERE id=?').get(task.id).owner
  app.storage.saveCareerProgress(owner, task)
  let result = (await app.request('/career/tasks/' + task.id)).body.data
  assert.deepEqual(result.factGaps.map(g => g.relatedBlockId), ['edu','work','p1-body','skills-body'])
  assert.deepEqual(result.skippedRequirementIds, [])
  assert.equal(result.factGaps[1].generalReview.savedAnswerId, 'reply')
  assert.deepEqual(result.drafts, task.drafts)
  assert.deepEqual(result, (await app.request('/career/tasks/' + task.id)).body.data)
  for (const requestId of ['background', 'resume']) {
    const response = await nativeCall(app, result, {operation:'turn', action:'retry_review', requirementId:work.id, revision:result.revision, requestId})
    const events = streamEvents(await response.text())
    assert.ok(events.every(event => !event.error), JSON.stringify(events.at(-1)))
    result = events.find(event => event.task).task
    assert.equal(result.messages.filter(m => m.action === 'answer').length, 2)
    assert.ok(!result.completedRequirementIds.includes(work.id))
    if (reject) {
      assert.equal(result.factGaps[1].generalReview.retriedAnswer, true)
      assert.deepEqual(result.skippedRequirementIds, [])
      assert.equal(result.question, null)
      assert.match(result.messages.at(-1).content, /「work」还待核对。你的回答已保存/)
      reject = false
    }
  }
  assert.equal(result.drafts.at(-1).status, 'pending')
  const saved = await app.mutate(result, 'confirm', {draftId:result.drafts.at(-1).id, text:result.drafts.at(-1).text})
  assert.equal(saved.status, 200)
  assert.equal(saved.body.data.factGaps[3].generalReview.autoPlan, true)
  assert.match(saved.body.data.messages.at(-1).content, /接下来核对「技能特长」/)
  const resumed = await app.mutate(saved.body.data, 'direction', {directionId:'agent'})
  assert.equal(resumed.body.data.question.blockId, 'skills-body')
  const skipped = await app.mutate(resumed.body.data, 'turn', {action:'skip'})
  assert.deepEqual(skipped.body.data.skippedRequirementIds, ['direction-review-skills-body'])
  assert.equal(skipped.body.data.status, 'closing')
  assert.equal(skipped.body.data.completedRequirementIds.length, 4)
  assert.match(skipped.body.data.messages.at(-1).content, /还有什么需要补充/)
  assert.equal(skipped.body.data.messages.filter(m => m.action === 'answer').length, 2)
})

test('progress groups multiple projects and follows custom document order without inserting absent headings', () => {
  const { sectionProgress } = require('@knowvia/agent-learning/career-agenda')
  const task = {document:{sections:[{sectionId:'s',title:'我的作品',blocks:[{blockId:'b',title:'乙'},{blockId:'a',title:'甲'}]},
    {sectionId:'empty',title:'教育',blocks:[]}]}, factGaps:[{id:'ga',relatedBlockId:'a'},{id:'gb',relatedBlockId:'b'}]}
  const marks = [{id:'ga',label:'甲',state:'confirmed',status:'写入',current:false},{id:'gb',label:'乙',state:'pending',status:'待核对',current:true}]
  const [section] = sectionProgress(task, marks)
  assert.equal(sectionProgress(task, marks).length,1)
  assert.equal(section.label,'我的作品')
  assert.deepEqual(section.entries.map(entry=>entry.id), ['gb','ga'])
  assert.equal(section.state, 'pending')
  marks[1].state='confirmed'
  assert.equal(sectionProgress(task,marks)[0].state,'confirmed')
})

test('skill plans can cite verified experience and still reject unrelated sources, false quotes and checklists', () => {
  const { readDirectionPlan } = require('../server/dist/careerGeneral')
  const skill = { blockId: 's', stage: 'skills', body: '学习 SQL。' }
  const work = { blockId: 'w', stage: 'experience', body: '用 SQL 核对订单。' }
  const school = { blockId: 'e', stage: 'education', body: '选修 SQL。' }
  const plan = (fields, target = skill) => readDirectionPlan({reviews:[{blockId:target.blockId,
    objective:'核对技能应用', ...fields}]}, [target], new Set(), undefined, [work, school, skill])[0].generalReview
  const rewrite = 'SQL：用于订单核对。'
  const evidence = [{blockId:'w', quote:'用 SQL 核对订单。'}]
  assert.equal(plan({rewrite, evidence}).rewrite, rewrite)
  assert.ok(plan({rewrite, evidence:[{blockId:'e',quote:school.body}]}).needsReview)
  assert.ok(plan({rewrite, evidence:[{blockId:'w',quote:'用 SQL 预测销量。'}]}).needsReview)
  assert.ok(plan({rewrite, evidence:[{blockId:'s',quote:skill.body}]}, work).needsReview)
  assert.ok(plan({question:'你用过哪个工具？你怎么验收的？'}).needsReview)
  assert.equal(plan({question:'当时用哪一个工具核对订单？'}).question, '当时用哪一个工具核对订单？')
})

test('resume a stranded skill section, verify against the latest confirmed work, and confirm just the skill', async t => {
  const input = example()
  const oldWork = input.resume.experience[0].details
  const currentWork = '用 TypeScript 编写验收脚本。'
  const app = await fixture(t, async ({phase, context}) => {
    if (phase === 'recommend_direction') return {suggestions:[]}
    assert.equal(phase, 'plan_direction')
    assert.deepEqual(context.blocks.map(block => block.blockId), ['skills-body'])
    assert.deepEqual(context.referenceBlocks.map(block => block.blockId), ['work','p1-body'])
    assert.equal(context.referenceBlocks[0].body, currentWork)
    assert.ok(context.correction.issues.length)
    return {reviews:[{blockId:'skills-body', dimensionId:'dimension-1', objective:'体现开发实践',
      rewrite:'TypeScript：编写验收脚本。', evidence:[{blockId:'work', quote:currentWork}]}]}
  })
  let task = await app.create(input)
  task.general.direction = {id:'agent', label:'Agent 开发', guidance:['交付'], revision:'fixture',
    dimensions:[{id:'dimension-1', evidence:'开发交付', ruleIds:['DEV-01']}]}
  task.general.sectionReview = true
  task.roleRules = [{id:'DEV-01',title:'开发交付',content:'核对本人实际交付。'}]
  task.currentResume.experience[0].details = currentWork
  const {sectionReviewAgenda} = require('../server/dist/careerProduct')
  task.factGaps = sectionReviewAgenda(task, false, task.document.sections.flatMap(section => section.blocks))
  task.completedRequirementIds = task.factGaps.slice(0,-1).map(gap => gap.id)
  const skill = task.factGaps.at(-1)
  const owner = app.storage.db.prepare('SELECT owner FROM career_tasks WHERE id=?').get(task.id).owner
  app.storage.saveCareerProgress(owner, task)
  task = (await app.request('/career/tasks/' + task.id)).body.data
  assert.equal(task.factGaps.at(-1).generalReview.autoPlan, true)
  const result = await app.mutate(task, 'direction', {directionId:'agent'})
  assert.equal(result.status, 200, JSON.stringify(result.body))
  task = result.body.data
  assert.equal(task.status, 'draft_ready')
  assert.deepEqual(task.completedRequirementIds, ['direction-review-edu','direction-review-work','direction-review-p1-body'])
  const draft = task.drafts.at(-1)
  assert.equal(draft.requirementId, skill.id)
  assert.deepEqual(task.facts.find(f => f.id === draft.factIds[0]).resumeEvidence, {blockId:'work',quote:currentWork})
  const confirmed = await app.mutate(task, 'confirm', {draftId:draft.id, text:draft.text})
  assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body))
  assert.equal(confirmed.body.data.currentResume.skillContent, draft.text)
  assert.equal(confirmed.body.data.currentResume.experience[0].details, currentWork)
  assert.equal(confirmed.body.data.originalResume.experience[0].details, oldWork)
})

test('legacy unanswered skill checklist recovers once; two invalid plans leave one actionable question and verified turn citations', async t => {
  const input = example()
  const checklist = '工具甲、乙、丙，哪些是你实际用过的？'
  let attempts = 0
  let checklistReviews = 0
  const app = await fixture(t, async ({phase, context}) => {
    if (phase === 'recommend_direction') return {suggestions:[]}
    if (phase === 'plan_direction') {
      attempts++
      assert.deepEqual(context.referenceBlocks.map(b => b.blockId), ['work','p1-body'])
      return {reviews:[{blockId:'skills-body', dimensionId:'dimension-2', objective:'核对技能实践', question:checklist}]}
    }
    assert.equal(phase, 'turn')
    assert.equal(context.activeTopic.skillReview, true)
    assert.equal(context.direction.dimension.id, 'dimension-2')
    assert.deepEqual(context.referenceBlocks.map(b => b.blockId), ['work','p1-body'])
    assert.equal(context.messages.at(-1).content, '想保留验收这项。')
    return {reflection:'可以写下已做过的流程验收。', question:null, decision:'sufficient', facts:[],
      draft:{blockId:'skills-body',requirementId:context.question.requirementId,text:'实践：参与流程验收。',factIndexes:[],
        originalEvidence:[{blockId:'work',quote:'参与流程验收。'}]}}
  }, ':memory:', { reviewModel: ({context}) => ({ verdicts: context.checks.map(check => {
    const asksChecklist = check.kind === 'question' && check.text === checklist
    if (asksChecklist) checklistReviews++
    return { id:check.id, accepted:!asksChecklist, reason:asksChecklist ? '一次问了多个工具' : '合成核对通过' }
  }) }) })
  let task = await app.create(input)
  const {sectionReviewAgenda} = require('../server/dist/careerProduct')
  const {normalizeCareerTask} = require('../server/dist/careerCompatibility')
  task.general.direction = {id:'agent', label:'Agent 开发', guidance:['执行验证'], revision:'fixture',
    dimensions:[{id:'dimension-2', evidence:'执行验证', ruleIds:['DEV-01']}]}
  task.general.sectionReview = true
  task.roleRules = [{id:'DEV-01',title:'执行验证',content:'检查实际应用。'}]
  task.factGaps = sectionReviewAgenda(task, false, task.document.sections.flatMap(section => section.blocks))
  const skill = task.factGaps.at(-1)
  const prior = task.factGaps.slice(0,-1)
  prior.forEach(gap => { gap.generalReview.keepReason = '原文保留'; delete gap.generalReview.needsReview })
  task.completedRequirementIds = prior.map(gap => gap.id)
  task.status = 'interviewing'
  skill.generalReview = {label:'技能特长', question:checklist, dimensionId:'dimension-2'}
  task.question = {blockId:'skills-body', kind:'fact_gap', requirementId:skill.id, text:checklist, hints:[]}
  task.messages.push({id:'old-question',role:'assistant',topicId:skill.id,content:checklist,createdAt:task.updatedAt})
  const answered = structuredClone(task)
  answered.messages.push({id:'existing-reply',role:'user',topicId:skill.id,action:'answer',content:'我确认了甲。',createdAt:task.updatedAt})
  normalizeCareerTask(answered)
  assert.equal(answered.question.text, checklist)
  const expectedHistory = structuredClone(task.messages)
  normalizeCareerTask(task)
  assert.equal(task.question, null)
  assert.equal(normalizeCareerTask(task), false)
  assert.deepEqual(task.messages, expectedHistory)
  const owner = app.storage.db.prepare('SELECT owner FROM career_tasks WHERE id=?').get(task.id).owner
  app.storage.saveCareerProgress(owner, task)
  const {nativeCall, streamEvents} = require('./career-fixture.cjs')
  const planned = await nativeCall(app, task, {operation:'direction', directionId:'agent', revision:task.revision, requestId:'skill-recovery'})
  const events = streamEvents(await planned.text())
  assert.ok(events.every(event => !event.error), JSON.stringify(events.at(-1)))
  task = events.find(event => event.task).task
  assert.equal(attempts, 2)
  assert.equal(checklistReviews, 2)
  assert.equal(task.factGaps.at(-1).generalReview.needsReview, undefined)
  assert.equal(task.question.blockId, 'skills-body')
  assert.match(task.question.text, /哪一项/)
  assert.equal(task.drafts.length, 0)
  assert.deepEqual(task.completedRequirementIds, prior.map(gap => gap.id))
  const reply = await app.mutate(task, 'turn', {action:'answer',answer:'想保留验收这项。'})
  assert.equal(reply.status, 200, JSON.stringify(reply.body))
  assert.equal(reply.body.data.status, 'draft_ready')
  const fact = reply.body.data.facts.at(-1)
  assert.deepEqual(fact.resumeEvidence, {blockId:'work',quote:'参与流程验收。'})
  assert.deepEqual(reply.body.data.drafts.at(-1).factIds,[fact.id])
})

test('a failed answer is retried before advancing to another already planned resume block', async t => {
  const app = await fixture(t, async ({ phase, context }) => {
    if (phase === 'recommend_direction') return { suggestions: [] }
    assert.equal(phase, 'turn')
    const answer = context.messages.at(-1)
    if (!context.correction?.issue?.includes('已保存的回答')) return {}
    const {requirementId} = context.question
    assert.equal(requirementId, 'direction-review-work')
    return { decision:'sufficient', reflection:'梳理了验收职责。', question:null,
      facts:[{ requirementId, text:answer.content, evidence:[{turnId:answer.id, quote:answer.content}] }],
      draft:{ requirementId, blockId:'work', text:'参与流程验收，检查任务最终状态。', factIndexes:[0] } }
  })
  let task = await app.create(example())
  const {nextQuestion} = require('../server/dist/careerTopic')
  task.general.direction = {id:'agent', label:'Agent 开发', guidance:['交付'], dimensions:[]}
  task.general.sectionReview = true
  task.factGaps = ['work','p1-body'].map(blockId => ({ id:'direction-review-' + blockId, relatedBlockId:blockId,
    category:'OTHER', source:'factGaps', description:'核对个人工作', generalReview:{label:blockId, question:'你当时亲自核对了什么？'} }))
  task.question = nextQuestion(task)
  const owner = app.storage.db.prepare('SELECT owner FROM career_tasks WHERE id=?').get(task.id).owner
  app.storage.saveCareerProgress(owner, task)
  const reply = await app.mutate(task,'turn',{action:'answer',answer:'检查任务最终状态。'})
  assert.equal(reply.status, 200, JSON.stringify(reply.body))
  task = reply.body.data
  assert.equal(task.question, null)
  assert.match(task.messages.at(-1).content, /先重新核对「work」/)
  const retried = await app.mutate(task,'turn',{action:'retry_review',requirementId:'direction-review-work'})
  assert.equal(retried.status, 200, JSON.stringify(retried.body))
  task = retried.body.data
  assert.equal(task.drafts[0].blockId, 'work')
  assert.equal(task.messages.filter(message => message.action === 'answer').length, 1)
  const confirmed = await app.mutate(task,'confirm',{draftId:task.drafts[0].id,text:task.drafts[0].text})
  assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body))
  assert.equal(confirmed.body.data.question.blockId, 'p1-body')
})

test('two internships and two projects stay in order when the second internship cannot be verified', async t => {
  const input = example()
  input.resume.experience.push({ id:'work-two', company:'第二段实习', details:'联调桌面审核功能。' })
  input.resume.projects.push({ id:'p2', name:'第二个项目', description:'对接文件校验。' })
  const work = { blockId:'work-two', title:'第二段实习', subtitle:null, dateRange:null, body:'联调桌面审核功能。' }
  const project = { blockId:'p2-body', title:'第二个项目', subtitle:null, dateRange:null, body:'对接文件校验。' }
  input.document.sections[1].blocks.push(work)
  input.document.sections[2].blocks.push(project)
  input.targets.push({ blockId:work.blockId, section:'experience', itemId:'work-two', text:work.body },
    { blockId:project.blockId, section:'projects', itemId:'p2', text:project.body })
  let checks = 0
  const app = await fixture(t, async ({ phase, context }) => {
    if (phase === 'recommend_direction') return { suggestions: [] }
    if (phase === 'plan_direction') return { reviews: context.blocks.map(block => ({
      blockId:block.blockId, objective:'确认个人贡献', question:'你亲自完成了哪一次联调或验收？',
    })) }
    assert.equal(phase, 'turn')
    assert.equal(context.question.blockId, work.blockId)
    checks++
    return {}
  }, ':memory:', { loadCareerGuidance: async () => ({ guidance:['核对贡献'], ruleCards:[{id:'DEV-01', title:'贡献', content:'真实贡献'}] }) })
  let task = await app.create(input)
  const apply = async (operation, payload) => {
    const response = await app.mutate(task, operation, payload)
    assert.equal(response.status, 200, JSON.stringify(response.body))
    task = response.body.data
  }
  await apply('direction', { directionId:'agent' })
  assert.equal(task.question.blockId, 'work')
  await apply('turn', { action:'skip' })
  assert.equal(task.question.blockId, work.blockId)
  await apply('turn', { action:'answer', answer:'我核对了桌面审核结果。' })
  await apply('turn', { action:'retry_review', requirementId:'direction-review-work-two' })
  assert.equal(checks, 6)
  assert.equal(task.question, null)
  assert.equal(task.status, 'interviewing')
  assert.match(task.messages.at(-1).content, /第二段实习」还待核对。你的回答已保存/)
  assert.deepEqual(task.completedRequirementIds, ['direction-review-edu','direction-review-work'])
  assert.equal(task.messages.filter(message => message.action === 'answer').length, 1)
  const blocked = await app.mutate(task, 'direction', { directionId:'agent' })
  assert.equal(blocked.status, 409)
  await apply('turn', { action:'skip', requirementId:'direction-review-work-two' })
  assert.equal(task.question.blockId, 'p1-body')
  await apply('turn', { action:'skip' })
  assert.equal(task.question.blockId, project.blockId)
  await apply('turn', { action:'skip' })
  assert.equal(task.question.blockId, 'skills-body')
  await apply('turn', { action:'skip' })
  assert.equal(task.status, 'closing')
  await apply('finish', {})
  assert.deepEqual(task.finalResume.experience.map(item => item.details), input.resume.experience.map(item => item.details))
  assert.deepEqual(task.finalResume.projects.map(item => item.description), input.resume.projects.map(item => item.description))
  await apply('turn', { action:'revisit', requirementId:'direction-review-work-two' })
  assert.equal(task.question, null)
  assert.equal(task.status, 'interviewing')
  assert.equal(task.messages.filter(message => message.action === 'answer').length, 1)
  await apply('turn', { action:'retry_review', requirementId:'direction-review-work-two' })
  assert.equal(checks, 9)
  assert.match(task.messages.at(-1).content, /第二段实习」还待核对。你的回答已保存/)
})
