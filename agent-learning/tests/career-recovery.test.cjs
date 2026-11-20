const { test } = require('node:test')
const assert = require('node:assert/strict')
const { source, fixture, nativeCall, streamEvents } = require('./career-fixture.cjs')

const projectBody = '整理课程报名活动的 500+ 条咨询。'
const gapDescription = '补充 500+ 条咨询的统计周期、来源渠道及去重口径。'
const channels = '我汇总了社群和私信的咨询，同一用户重复提交的相同问题只记一条。'
const answer = '统计的是10月和11月的记录。' + channels
const draftText = '整理10月和11月来自社群和私信的 500+ 条咨询，同一用户重复提交的相同问题只记一条。'

function projectSource(body = projectBody, description = gapDescription) {
  const input = source()
  input.resume.projects[0].description = body
  input.targets[0].text = body
  const projectBlock = input.document.sections[0].blocks[0]
  projectBlock.body = body
  const other = { id: 'p2', name: '图书交换', description: '整理图书交换活动的 830 条咨询。' }
  input.resume.projects.push(other)
  input.targets.push({ blockId: 'p2-body', section: 'projects', itemId: other.id, text: other.description })
  input.document.sections[0].blocks.push({ ...projectBlock, blockId: 'p2-body', title: other.name, body: other.description })
  input.factGaps = [{ factGapId: 'consultations', category: 'MISSING_METRIC', description, relatedBlockId: 'p1-body' }]
  return input
}

function proposal(context, text = draftText, quote = answer) {
  const user = context.messages.at(-1)
  const requirementId = context.question.requirementId
  return {
    decision: 'sufficient', reflection: '已整理统计周期和去重方法。', question: null,
    facts: [{ requirementId, text: answer, evidence: [{ turnId: user.id, quote }] }],
    draft: { blockId: 'p1-body', requirementId, text, factIndexes: [0] },
  }
}

async function answerEvents(f, task, requestId, content = answer) {
  const response = await nativeCall(f, task, {
    operation: 'turn', revision: task.revision, requestId, action: 'answer', answer: content,
  })
  assert.equal(response.status, 200)
  return streamEvents(await response.text())
}

function committed(events) {
  const failure = events.find(event => event.error)
  assert.equal(failure?.code, undefined, failure?.error)
  const tasks = events.filter(event => event.task)
  assert.equal(tasks.length, 1, 'expected one completed turn')
  return tasks[0].task
}

test('confirming a legacy proposal with an experience disclaimer reuses the answer and requires review before writing', async t => {
  const experience = '我没有使用完整 RAG。我按项目筛选资料，再拼接 Prompt。'
  const verified = '按项目筛选资料，再拼接 Prompt。'
  const original = '项目定位：面试助手。\n搭建资料筛选流程。\n交付桌面应用。'
  const replacement = original.replace('搭建资料筛选流程。', verified)
  let calls = 0
  const f = await fixture(t, async ({ context }) => {
    calls++
    const result = proposal(context, replacement, experience)
    result.facts[0].text = verified
    return result
  })
  const task = await f.create(projectSource(original, '核实资料筛选的实际做法。'))
  const pending = committed(await answerEvents(f, task, 'knowledge-context', experience))
  // Simulate an unconfirmed proposal saved by the previous service version.
  const old = pending.drafts[0]
  old.text = replacement.replace(verified, verified + '未使用完整 RAG 做知识检索。')
  f.storage.db.prepare('UPDATE career_tasks SET data=? WHERE id=?').run(JSON.stringify(pending), pending.id)
  const request = { operation: 'confirm', revision: pending.revision, draftId: old.id, text: old.text.replaceAll('\n', '\r\n'), edited: false, requestId: 'recheck-old' }
  const repair = async () => committed(streamEvents(await (await nativeCall(f, pending, request)).text()))
  const renewed = await repair()
  assert.equal(calls, 2)
  assert.equal(renewed.status, 'draft_ready')
  assert.equal(renewed.currentResume.projects[0].description, original)
  assert.equal(renewed.resumeVersion, 0)
  assert.equal(renewed.messages.filter(message => message.action === 'answer').length, 1)
  assert.equal(renewed.messages.filter(message => message.action === 'confirm').length, 0)
  assert.equal(renewed.drafts.length, 1)
  assert.notEqual(renewed.drafts[0].id, old.id)
  assert.equal(renewed.drafts[0].text, replacement)
  assert.deepEqual(await repair(), renewed)
  assert.equal(calls, 2)
  const confirmed = await f.mutate(renewed, 'confirm', { draftId: renewed.drafts[0].id, text: replacement })
  assert.equal(confirmed.status, 200)
  assert.equal(confirmed.body.data.currentResume.projects[0].description, replacement)
  assert.equal(confirmed.body.data.resumeVersion, 1)
})

test('combines a metric in the bound project with the months, channels and deduplication rule in one answer', async t => {
  let calls = 0
  const f = await fixture(t, async ({ context }) => {
    calls++
    // The first model quotation is genuine but omits the months present in the same user turn.
    const result = proposal(context, draftText, calls === 1 ? channels : answer)
    if (calls === 1) result.facts[0].text = draftText
    return result
  })
  const task = await f.create(projectSource())
  const saved = committed(await answerEvents(f, task, 'consultation-months'))
  assert.ok(calls >= 1 && calls <= 3)
  assert.equal(saved.status, 'draft_ready')
  assert.equal(saved.drafts.length, 1)
  const draft = saved.drafts[0]
  assert.equal(draft.status, 'pending')
  assert.equal(draft.blockId, 'p1-body')
  for (const detail of ['500+', '10月', '11月', '社群', '私信', '相同问题只记一条']) assert.ok(draft.text.includes(detail), detail)
  const users = saved.messages.filter(message => message.role === 'user')
  assert.equal(users.length, 1)
  assert.equal(users[0].content, answer)
  const evidence = saved.facts.filter(fact => draft.factIds.includes(fact.id)).flatMap(fact => fact.evidence)
  const quotes = evidence.filter(item => item.turnId === users[0].id).map(item => item.quote)
  assert.ok(quotes.every(quote => answer.includes(quote)))
  for (const detail of ['10月', '11月', '社群', '私信', '相同问题只记一条']) assert.ok(quotes.some(quote => quote.includes(detail)), detail)
  assert.deepEqual(saved.completedRequirementIds, [])
  assert.deepEqual(saved.currentResume, task.currentResume)

  const confirmed = await f.mutate(saved, 'confirm', { draftId: draft.id, text: draft.text })
  assert.equal(confirmed.status, 200)
  assert.equal(confirmed.body.data.currentResume.projects[0].description, draft.text)
  assert.deepEqual(confirmed.body.data.currentResume.projects[1], task.currentResume.projects[1])
  assert.deepEqual(confirmed.body.data.completedRequirementIds, [task.question.requirementId])
})

test('rejects a number from another project even when the current draft names the right block', async t => {
  let calls = 0
  const f = await fixture(t, async ({ context }) => {
    calls++
    assert.deepEqual(context.blocks.map(block => block.blockId), ['p1-body'])
    return proposal(context, calls === 1 ? draftText.replace('500+', '830') : draftText)
  })
  const task = await f.create(projectSource())
  const saved = committed(await answerEvents(f, task, 'foreign-project-total'))
  assert.equal(saved.drafts.length, 1)
  assert.match(saved.drafts[0].text, /500\+/)
  assert.doesNotMatch(JSON.stringify([saved.drafts, saved.facts]), /830/)
  assert.deepEqual(saved.currentResume, task.currentResume)
})

for (const affirmative of [true, false]) {
  test('a clarification of 500+ counts uses the full applicant answer, affirmative=' + affirmative, async t => {
    const definition = '这里的数字是去重后的用户人数'
    const fullAnswer = (affirmative ? '' : '我不确定') + definition + '。'
    let calls = 0
    const f = await fixture(t, async ({ context }) => {
      calls++
      if (!affirmative && calls === 3) return {}
      const claim = '累计吸引 500+ 位不同用户主动咨询。'
      const result = proposal(context, claim, definition)
      result.facts[0].text = claim
      return result
    })
    const task = await f.create(projectSource('累计吸引 500+ 用户主动咨询。'))
    const saved = committed(await answerEvents(f, task, 'confirm-metric-unit', fullAnswer))
    assert.equal(saved.messages.filter(message => message.role === 'user').length, 1)
    if (affirmative) {
      assert.equal(calls, 1)
      assert.equal(saved.drafts.length, 1)
      assert.equal(saved.facts[0].evidence[0].quote, fullAnswer)
      assert.match(saved.facts[0].resumeEvidence.quote, /500\+ 用户主动咨询/)
    } else {
      assert.equal(calls, 3)
      assert.equal(saved.drafts.length, 0)
      assert.equal(saved.facts.length, 0)
      assert.equal(saved.question.requirementId, task.question.requirementId)
      assert.match(saved.question.text, /口径|人数/)
    }
  })
}

test('recovers from incomplete output and a wrong project on one accepted SSE request', async t => {
  const attempts = []
  const f = await fixture(t, async ({ context, onContent }) => {
    attempts.push(context.messages.map(({ id, requestId, content }) => ({ id, requestId, content })))
    if (attempts.length === 1) return {}
    const result = proposal(context)
    if (attempts.length === 2) {
      result.draft.blockId = 'p2-body'
      result.reflection = '内部重写中的候选内容。'
      onContent?.(result.reflection)
    }
    return result
  })
  const task = await f.create(projectSource())
  const requestId = 'third-attempt-same-turn'
  const events = await answerEvents(f, task, requestId)
  const saved = committed(events)
  assert.equal(attempts.length, 3)
  const receipts = events.filter(event => event.accepted)
  assert.equal(receipts.length, 1)
  const operation = receipts[0].accepted.pendingOperation
  for (const attempt of attempts) assert.deepEqual(attempt, [{ id: operation.userMessageId, requestId, content: answer }])
  const check = events.findIndex(event => event.status === 'checking_reply')
  assert.ok(check > events.indexOf(receipts[0]) && check < events.findIndex(event => event.task))
  assert.ok(events.filter(event => event.status === 'checking_reply').every(event => !event.content && !event.error))
  assert.doesNotMatch(events.map(event => event.content || '').join(''), /内部重写/)
  const additions = saved.messages.slice(task.messages.length)
  assert.deepEqual(additions.map(message => message.role), ['user', 'assistant'])
  assert.equal(additions[0].id, operation.userMessageId)
  assert.equal(additions[1].id, operation.assistantMessageId)
  assert.doesNotMatch(additions[1].content, /内部重写/)
  assert.equal(saved.drafts.length, 1)
  assert.equal(saved.drafts[0].blockId, 'p1-body')
  assert.deepEqual(committed(await answerEvents(f, task, requestId)), saved)
  assert.equal(attempts.length, 3)
})

test('asks one question about the unresolved counting unit when repair keeps inventing a participant total', async t => {
  const uncertain = '时间是10月和11月，渠道是社群和私信。我记不清最后统计的是消息条数、会话数还是去重人数。'
  let calls = 0
  const f = await fixture(t, async ({ context }) => {
    calls++
    const result = proposal(context, '汇总10月和11月社群和私信中 500+ 位不同用户的咨询。', uncertain)
    result.facts[0].text = '汇总了 500+ 位不同用户的咨询。'
    return result
  })
  const task = await f.create(projectSource())
  const events = await answerEvents(f, task, 'counting-unit-unknown', uncertain)
  const saved = committed(events)
  assert.ok(calls >= 1 && calls <= 3)
  assert.equal(saved.status, 'interviewing')
  assert.equal(saved.question.requirementId, task.question.requirementId)
  assert.equal(saved.question.blockId, 'p1-body')
  assert.match(saved.question.text, /条数|消息|会话|人数|统计单位|统计口径|统计对象/u)
  const replies = saved.messages.slice(task.messages.length).filter(message => message.role === 'assistant')
  assert.equal(replies.length, 1)
  assert.equal((replies[0].content.match(/[？?]/gu) || []).length, 1)
  assert.ok(replies[0].content.includes(saved.question.text))
  assert.doesNotMatch(JSON.stringify(saved.facts), /500\+ 位不同用户/u)
  assert.equal(saved.drafts.length, 0)
  assert.deepEqual(saved.completedRequirementIds, [])
  assert.deepEqual(saved.currentResume, task.currentResume)
})
