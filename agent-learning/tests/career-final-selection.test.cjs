const { test } = require('node:test')
const assert = require('node:assert/strict')
const { source, fixture, assessment } = require('./career-fixture.cjs')

const action = '我仅负责 SQL 查询模块，与同事共同复核了 18 份报表，耗时减少 12.5%。'
test('selects bold imported bullets without dangling markup or duplicated markers', () => {
  const { compactResume } = require('@knowvia/ai-resume-optimization/selection')
  const resume = source().resume
  resume.projects[0].description = ['设计 SQL 查询。', '复核 SQL 数据质量。', '开发 SQL 分析工具。', '测试 SQL 规则。', '参与社团活动。'].map(text => `**• ${text}**`).join('\n')
  resume.projects[0].description = resume.projects[0].description.replace('查询。**', '查询。**\n  SQL 示例：** https://example.com/sql**')
  const body = compactResume(resume, { jobDescription: 'SQL 数据分析' }).projects[0].description
  assert.ok(body.includes('设计 SQL 查询。'))
  assert.ok(body.includes('https://example.com/sql'))
  assert.equal(body.split('\n').filter(line => line.startsWith('- ')).length, 4)
  assert.doesNotMatch(body, /\*\*|•/)
})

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
  test('produces a separate concise final version on ' + route, async t => {
    const { create, mutate, request } = await fixture(t, async () => ({ decision: 'finish', reflection: '已确认。', facts: [], question: null }))
    const task = await create(inputForFinish())
    const response = await mutate(task, route, route === 'turn' ? { action: 'answer', answer: '生成最终简历。' } : {})
    assert.equal(response.status, 200, JSON.stringify(response.body))
    const finished = response.body.data
    assert.deepEqual(finished.originalResume, task.originalResume)
    assert.deepEqual(finished.currentResume, task.currentResume)
    assert.equal(finished.finalResumeVersion, task.resumeVersion)
    assert.equal(finished.finalSelectionVersion, 2)
    const project = finished.finalResume.projects[0]
    assert.ok(project.description.includes(action))
    assert.ok(project.description.split('\n').length <= 4)
    assert.ok(!finished.finalResume.skillContent.includes(action))
    assert.deepEqual((await request('/career/tasks/' + task.id)).body.data.finalResume, finished.finalResume)
  })
}

test('delivery keeps scored skills and recalculates when a measured layout uses a smaller version', async t => {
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
  assert.equal(delivered.finalBudget, 900)
  assert.ok(delivered.finalResume.skillContent.includes(skill))
  assert.equal(delivered.requirements[0].after.status, 'MATCHED')
  assert.equal(delivered.finalAssessment.requirements[0].after.status, 'NOT_SHOWN')
  assert.equal(delivered.finalAssessment.requirements[1].after.status, 'MATCHED')
  assert.equal(delivered.finalAssessment.score.value, 67)
  assert.equal((await request('/career/tasks/' + task.id)).body.data.finalAssessment.score.value, 67)
})

test('retains a partial grade when one substantive citation survives and another is trimmed', async t => {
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
  assert.deepEqual(delivered.finalAssessment.requirements[0].after.evidence, [{ blockId: 'p1-body', quote: short }])
})

test('preserves non-body fields, trims repeated and irrelevant courses and limits self evaluation', () => {
  const { compactResume } = require('@knowvia/ai-resume-optimization/selection')
  const resume = inputForFinish().resume
  resume.education = [
    { id: 'school', school: '合成学校', courses: '统计学、数据库', description: '主修课程：统计学、数据库\n校内获得数据挑战赛二等奖。' },
    { id: 'training', school: '示例学院', description: '相关课程：统计学、舞蹈、数据库、实验分组、音乐欣赏' },
  ]
  resume.selfEvaluationContent = [action, '性格开朗。', '习惯复核实验分组。', '为数据字典记录定义。'].join('\n')
  const original = structuredClone(resume)
  const result = compactResume(resume, { jobDescription: '了解统计学、数据库与实验分组' })
  assert.deepEqual(resume, original)
  assert.deepEqual(result.basic, resume.basic)
  assert.equal(result.projects[0].role, resume.projects[0].role)
  assert.equal(result.education[0].courses, resume.education[0].courses)
  assert.equal(result.education[0].description, '校内获得数据挑战赛二等奖。')
  assert.equal(result.education[1].description, '相关课程：实验分组')
  assert.ok(result.selfEvaluationContent.split('\n').length <= 2)
  assert.ok(!result.selfEvaluationContent.includes(action))
  assert.deepEqual(compactResume(source().resume), source().resume)
})

test('long input fits the editorial budget and smaller budgets keep complete verified claims', () => {
  const { compactCareerResume } = require('@knowvia/ai-resume-optimization/selection')
  const resume = source().resume
  const important = '团队完成了 5 个实验。我仅负责 SQL 分组验算，复核了 18 份结果，误差为 1.25%。'
  const different = '我仅负责 SQL 分组验算，复核了 18 份结果，误差为 12.5%。'
  const absent = '已带领 99 人参与企业数据库系统建设。'
  const contexts = ['归档前和同学核对了日期与原件，记录有差异的条目以便后续查找。', '向演示者收集材料，按流程标注测试版本并按要求归还原件。', '汇总该次课程的用户观察记录，保留涉及的问题和组内形成的初步假设。', '与同组成员逐一核实判定口径后，将仍有待确认的条目标记并说明依据。']
  resume.projects = Array.from({ length: 10 }, (_, project) => ({
    id: 'project-' + project, name: '合成课程项目' + project, role: '参与者', date: '2026',
    description: [
      ...(project === 0 ? [important, different] : []),
      ...Array.from({ length: 8 }, (_, i) => '针对第' + project + '次课程的第' + (i + 1) + '份材料，' + contexts[i % 4] + contexts[(i + 1) % 4]),
    ].map(line => '- ' + line).join('\n'),
  }))
  const task = {
    jobDescription: '要求熟悉 SQL 分组与实验验算过程',
    drafts: [{ status: 'confirmed', factIds: ['confirmed'] }],
    facts: [{ id: 'confirmed', text: important }, { id: 'pending', text: absent }],
    changes: [{ evidence: [{ quote: different }, { quote: absent }] }],
  }
  const compact = compactCareerResume(task, resume)
  const tighter = compactCareerResume(task, resume, 850)
  const chars = data => data.projects.map(p => p.name + p.role + p.date + p.description).join('').replace(/\s/g, '').length
  assert.ok(chars(resume) > 5000)
  assert.ok(chars(compact) >= 1800 && chars(compact) <= 2400, 'visible chars: ' + chars(compact))
  assert.ok(chars(tighter) <= 850)
  for (const result of [compact, tighter]) {
    assert.ok(result.projects[0].description.includes(important))
    assert.ok(result.projects[0].description.includes(different))
    assert.ok(!JSON.stringify(result).includes(absent))
    assert.deepEqual(result.projects.map(p => p.id), resume.projects.map(p => p.id))
    for (const [i, project] of result.projects.entries()) {
      for (const line of project.description.split('\n').filter(Boolean)) {
        assert.ok(resume.projects[i].description.includes(line))
      }
    }
  }
})

test('protected actor, decimals, hidden content and distinct numbers survive selection', () => {
  const { compactResume } = require('@knowvia/ai-resume-optimization/selection')
  const resume = source().resume
  const scoped = '团队共同完成对照实验。转化率提高 12.5%。我仅负责问卷的字段核对。'
  resume.projects[0].description = [scoped, '复查退款率为 1.25%。', '复查退款率为 12.5%。', '打印备忘录。', '完成其他工作。'].join('\n')
  resume.experience = [{ id: 'hidden', visible: false, details: scoped }]
  const result = compactResume(resume, { jobDescription: '需要实验与退款率复核经验' })
  assert.ok(result.projects[0].description.includes(scoped))
  assert.ok(result.projects[0].description.includes('1.25%'))
  assert.ok(result.projects[0].description.includes('复查退款率为 12.5%'))
  assert.deepEqual(result.experience, resume.experience)
})

test('compact result never detaches metrics from their simulation caveats or wrapped limitations', () => {
  const { compactCareerResume } = require('@knowvia/ai-resume-optimization/selection')
  const metric = '设计支付实验，转化率提高12%。'
  for (const caveat of ['该数字仅来自内部模拟，未进行线上验证。', '此数据只在离线样本中得到。', '实际生产环境尚未验证。', 'This figure applies only to a simulated trial.']) {
    for (const separator of ['', '\n', '\n- 注意：', '\n- **说明**：']) {
      const resume = source().resume
      resume.projects[0].description = [(separator.includes('-') ? '- ' : '') + metric + separator + caveat, '参与支付对账。', '设计支付页面。', '验证支付流程。', '完成支付测试。'].join('\n')
      for (const budget of [2400, 1800, 1300, 900, 90]) {
        const compact = compactCareerResume({ jobDescription: '设计支付实验，提高转化率' }, resume, budget)
        const body = compact.projects[0].description
        if (budget >= 900) assert.ok(body.includes(metric), caveat)
        assert.equal(body.includes(metric), body.includes(caveat), caveat)
      }
    }
  }
})
