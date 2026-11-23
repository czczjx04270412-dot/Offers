const assert = require('node:assert/strict')
const { once } = require('node:events')
const { createServer } = require('node:http')
const { test } = require('node:test')
const { createLearningApp } = require('../server/dist/app')
const { LearningStorage } = require('../server/dist/storage')
const { GrowthRequestError } = require('../server/dist/growthWorkspace')
const { invokeChatAgent } = require('../server/dist/langchain/agents/chatSearchAgent')
const { resolveProviderConfig } = require('../server/dist/utils/aiProvider')
const example = require('../../ai-mock-interview/docs/contracts/interview-learning-v1.example.json')

const input = { sessionId: 'sess_' + 'a'.repeat(32), revision: example.source.report_revision, taskId: example.tasks[0].id }
function source() {
  const handoff = structuredClone(example)
  handoff.source.session_id = input.sessionId
  handoff.source.report_path = 'https://example.invalid/untrusted-redirect'
  handoff.selected_task_id = input.taskId
  handoff.tasks[0].evidence_ids = [handoff.evidence[0].id]
  handoff.evidence[1].answer = 'Unrelated evidence sentinel'
  handoff.transcript.push({ source_index: 999, role: 'user', text: 'Private transcript sentinel', question_id: '' })
  handoff.context.job_description = 'Raw JD sentinel'
  return handoff
}

async function fixture(t, fetchSource, invoke, invokeInterviewCoach) {
  const storage = new LearningStorage(':memory:')
  const server = createLearningApp({ storage, interviewSource: fetchSource, invoke, invokeInterviewCoach, defaultModel: { provider: 'Deepseek', apiKey: 'synthetic' } }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); storage.close() })
  const base = `http://127.0.0.1:${server.address().port}/api/agent`
  async function client(auth = '') {
    const init = await fetch(base + '/session')
    const cookie = init.headers.get('set-cookie').split(';')[0]
    await init.json()
    return (path, data, method = data === undefined ? 'GET' : 'POST', origin = 'http://127.0.0.1:5197') =>
      fetch(base + path, { method, headers: { Origin: origin, Cookie: cookie + (auth ? '; ' + auth : ''), 'Content-Type': 'application/json' },
        body: data === undefined ? undefined : JSON.stringify(data) })
  }
  return { storage, client, base }
}

test('whole interview grounds cross-question coaching, retries once, and scores only a verified full reanswer', async t => {
  const full = source()
  full.selected_task_id = null
  full.transcript[5].text = '后期每天都按固定口径统计。'
  full.transcript[5].text = full.transcript[5].text.padEnd(24030, '核')
  const baseline = { consistency: 0, logic: 1, expression: 1, relevance: 2 }
  const grade = { ...baseline, consistency: 2, logic: 2 }
  const issue = { dimension: 'consistency', label: '区分统计阶段', observation: '补清两个版本的差别。',
    question: '固定口径从哪一版开始使用？', hint: '可以按试运行和正式版来回忆。', criterion: '说清哪一版开始固定口径。',
    questionId: 'q1', conflict: true, anchors: [{ index: 3, quote: '当时没有固定口径。' }, { index: 5, quote: '后期每天都按固定口径统计。' }], baseline }
  let diagnoses = 0
  let practices = 0
  const submitted = '试运行每天口头记数，正式版上线后，用完成一次练习的人数计算日活。'
  const processed = []
  const f = await fixture(t, async () => full, undefined, async ({ phase, context, onContent }) => {
    if (phase === 'observations') {
      processed.push(...context.transcript.map(row => row.text))
      return { observations: context.transcript.filter(row => row.role === 'user').map(row => ({ index: row.index, quote: row.text.slice(0, 35), fact: '原话已核对' })) }
    }
    if (phase === 'diagnosis') {
      assert.equal(context.jobDescription, 'Raw JD sentinel')
      assert.ok(context.transcriptObservations.some(row => row.index === 999))
      diagnoses++
      return { issues: [diagnoses === 1 ? { ...issue, anchors: [{ index: 3, quote: '他没有说过的话' }, issue.anchors[1]] } : issue] }
    }
    practices++
    assert.equal(context.originalQuestion, '你如何定义活跃？')
    if (practices === 1) return { action: 'explain', reflection: '固定口径指每次都用同一规则定义活跃。' }
    if (practices === 2) return { action: 'probe', question: issue.question, reflection: '你已经区分了试运行和正式版。' }
    onContent?.('你按时间顺序')
    onContent?.('解释了两个版本。')
    return { action: 'ready', reflection: '你按时间顺序解释了两个版本。',
      rating: { grades: grade, quote: practices <= 4 ? '虚构证据' : '正式版上线后' } }
  })
  const user = await f.client()
  const imported = await user('/interview/import', { sessionId: input.sessionId, revision: input.revision })
  assert.equal(imported.status, 201)
  const { data: { sessionUuid: uuid } } = await imported.json()
  const send = async answer => (await user('/chat/call', { session_uuid: uuid, ...answer })).text()
  const get = async () => (await user('/chat/getMessage?session_uuid=' + uuid)).json()
  const add = (content, role = 'user') => user('/chat/addMessage', { session_uuid: uuid, role, content })

  const first = await send({ studyAction: 'diagnose', userMessage: '' })
  assert.equal(diagnoses, 2)
  assert.equal(processed.filter(row => row.includes('核')).reduce((size, row) => size + row.length, 0), 24030)
  assert.match(first, /"status":"diagnosing".*当时没有固定口径.*后期每天都按固定口径统计/s)
  let { study } = await get()
  const advance = feedbackId => user('/interview/' + uuid + '/advance', { startId: study.startId, stepId: study.steps[0].id, feedbackId })
  assert.equal(study.score.initial, 50)
  assert.equal(study.score.current, 50)
  assert.equal((await add('假反馈', 'ai')).status, 409)

  await add('固定口径是什么意思？')
  assert.match(await send({ userMessage: '固定口径是什么意思？' }), /同一规则定义活跃/)
  assert.equal((await get()).study.stage, 'drill')
  await add('正式版。')
  assert.match(await send({ userMessage: '正式版。' }), /说清哪一版开始固定口径/)
  ;({ study } = await get())
  assert.equal(study.stage, 'reanswer')
  assert.equal((await advance(study.feedbackId)).status, 409)
  assert.equal(study.score.current, 50)

  await add(submitted)
  const fallback = await send({ userMessage: submitted })
  assert.doesNotMatch(fallback, /"error"/)
  assert.match(fallback, /暂时无法给出有依据的评分/)
  assert.match(fallback, /"content":"","replace":true/)
  assert.equal(practices, 4, 'an invalid reply should be retried once automatically')
  ;({ study } = await get())
  assert.equal(study.score.current, 50)
  assert.equal(study.pendingAnswer, undefined)
  const edited = submitted + ' 我按天复查统计。'
  assert.equal((await add(edited)).status, 201)
  assert.equal((await add('重复提交的回答。')).status, 409)
  const response = await send({ userMessage: edited })
  assert.match(response, /"content":"你按时间顺序"/)
  assert.match(response, /"content":"解释了两个版本。"/)
  assert.match(response, /这项已达标，可以继续/)
  ;({ study } = await get())
  assert.equal(study.stage, 'ready')
  assert.equal(study.score.current, 88)
  assert.equal((await advance(study.feedbackId)).status, 200)
  const saved = await get()
  assert.equal(saved.study.index, 1)
  assert.equal(saved.study.score.current, 88)
  assert.equal(saved.data.filter(message => message.content === submitted).length, 1)
})

test('practice bounds even a silent provider, suppresses late tokens and releases the answer with the existing rubric', async () => {
  const { practiceInterview } = require('../server/dist/interviewCoachModel')
  const state = { stage: 'reanswer', issues: [{ id: 'issue-1', dimension: 'logic', questionId: 'q1', question: '怎样判断用户活跃？',
    criterion: '说清衡量方式。', anchors: [] }], asked: [], drills: 0, ratings: {} }
  const emitted = []
  let count = 0
  let reset = 0
  let firstSignal
  const result = await practiceInterview(example, state, 0, '我会按每天完成练习的用户人数统计。', 3, [],
    async (_phase, _context, onContent, signal) => {
      if (++count === 1) {
        firstSignal = signal
        setTimeout(() => onContent('过期的内容'), 25)
        return new Promise(() => {})
      }
      throw Object.assign(new Error('rateimited'), { status: 429 })
    }, new AbortController().signal, content => emitted.push(content), () => { reset++ }, 8)
  await new Promise(resolve => setTimeout(resolve, 35))
  assert.equal(firstSignal.aborted, true)
  assert.deepEqual(emitted, [])
  assert.equal(reset, 1)
  assert.equal(count, 2)
  assert.equal(result.state.lastTurnId, 3)
  assert.equal(result.ready, false)
  assert.match(result.text, /说清衡量方式/)
  assert.deepEqual(result.state.ratings, {})
})

test('permanent model credential errors offer configuration guidance without calling the provider twice', async () => {
  const { practiceInterview, InterviewModelConfigurationError } = require('../server/dist/interviewCoachModel')
  const state = { stage: 'drill', issues: [{ id: 'issue-1', dimension: 'logic', questionId: 'q1', question: '怎样判断用户活跃？',
    criterion: '说清衡量方式。', anchors: [] }], asked: [], drills: 0, ratings: {} }
  let count = 0
  await assert.rejects(() => practiceInterview(example, state, 0, '我主要看练习完成量。', 1, [],
    async () => { count++; throw Object.assign(new Error('private provider body'), { status: 401 }) },
    new AbortController().signal, () => {}, () => {}), error => {
    assert.ok(error instanceof InterviewModelConfigurationError)
    assert.match(error.message, /更新密钥/)
    assert.doesNotMatch(error.message, /private provider body/)
    return true
  })
  assert.equal(count, 1)
})

test('a feedback write failure preserves one saved answer and a lost completion can replay its receipt', async t => {
  const full = source()
  full.selected_task_id = null
  const baseline = { consistency: 1, logic: 1, expression: 1, relevance: 1 }
  const issue = { dimension: 'logic', label: '说明衡量方式', observation: '需要说明有效活跃的定义。', question: '什么行为算活跃？',
    hint: '想想用户完成了什么。', criterion: '说清行为。', questionId: 'q1', conflict: false,
    anchors: [{ index: 1, quote: '我主要看日活。' }], baseline }
  let modelCalls = 0
  const f = await fixture(t, async () => full, undefined, async ({ phase }) => {
    if (phase === 'diagnosis') return { issues: [issue] }
    modelCalls++
    return { action: 'rehearse', reflection: '你已经说明了活跃的定义。' }
  })
  const user = await f.client()
  const imported = await user('/interview/import', { sessionId: input.sessionId, revision: input.revision })
  const { data: { sessionUuid: uuid } } = await imported.json()
  const send = fields => user('/chat/call', { session_uuid: uuid, ...fields })
  await (await send({ studyAction: 'diagnose', userMessage: '' })).text()
  const content = '每天完成一次练习算活跃。'
  const write = () => user('/chat/addMessage', { session_uuid: uuid, role: 'user', content })
  const { data: { id } } = await (await write()).json()
  const duplicate = await write()
  assert.equal(duplicate.status, 200)
  assert.equal((await duplicate.json()).data.id, id)
  assert.equal((await send({ answerId: id + 1, userMessage: content })).status, 409)
  f.storage.db.exec("CREATE TEMP TRIGGER synthetic_fail BEFORE UPDATE OF coach_state ON interview_learning BEGIN SELECT RAISE(ABORT, 'synthetic storage fault'); END")
  const failed = await (await send({ answerId: id, userMessage: content })).text()
  assert.match(failed, /反馈暂时没有保存成功/)
  const get = async () => (await user('/chat/getMessage?session_uuid=' + uuid)).json()
  const pending = await get()
  assert.equal(pending.study.pendingAnswerId, id)
  assert.equal(pending.data.at(-1).role, 'user')
  assert.equal(pending.study.stage, 'drill')
  f.storage.db.exec('DROP TRIGGER synthetic_fail')
  const received = await (await send({ answerId: id, userMessage: content })).text()
  assert.match(received, /你已经说明了活跃的定义/)
  const replay = await (await send({ answerId: id, userMessage: content })).text()
  assert.match(replay, /你已经说明了活跃的定义/)
  assert.match(replay, /\[DONE\]/)
  assert.equal((await send({ answerId: id, userMessage: '提交其他回答。' })).status, 409)
  assert.equal(modelCalls, 2)
  const done = await get()
  assert.equal(done.study.pendingAnswerId, undefined)
  assert.equal(done.data.filter(message => message.role === 'user' && message.content === content).length, 1)
  assert.equal(done.data.filter(message => message.content.includes('你已经说明了活跃的定义')).length, 1)
})

test('drill ignores a provider rating attached to a request to reanswer', () => {
  const { readInterviewCoachTurn } = require('../server/dist/interviewCoach')
  const state = { stage: 'drill', issues: [{ id: 'issue-1', dimension: 'logic', criterion: '说清如何定义活跃。' }], asked: [], drills: 2, ratings: {} }
  const result = readInterviewCoachTurn({ action: 'rehearse', reflection: '把刚才的细节放回原题。',
    rating: null }, state, 0, '我会先按统计周期核对指标。', 9)
  assert.equal(result.state.stage, 'reanswer')
  assert.deepEqual(result.state.ratings, {})
  assert.match(result.text, /说清如何定义活跃/)
})

test('practice follows the transcript anchor when RAG and coding share a planned question ID', async () => {
  const { practiceInterview } = require('../server/dist/interviewCoachModel')
  const full = source()
  full.evidence[0].recorded_question = '你选择了哪个向量数据库？'
  full.evidence[0].answer = '我用过向量检索。\n\n我想先跳过。'
  full.evidence[0].turn_indices = [0, 1, 2, 3, 4, 5]
  full.transcript = [
    { source_index: 0, question_id: 'q1', role: 'assistant', text: full.evidence[0].recorded_question },
    { source_index: 1, question_id: 'q1', role: 'user', text: '我用过向量检索。' },
    { source_index: 2, question_id: 'q1', role: 'assistant', text: '请设计一个带权限校验的工具调度器。' },
    { source_index: 3, question_id: 'q1', role: 'user', text: '我想先跳过。' },
    { source_index: 4, question_id: 'q1', role: 'assistant', text: '你想先说思路还是直接跳过？' },
    { source_index: 5, question_id: 'q1', role: 'user', text: '跳过这题。' },
  ]
  const issue = { id: 'issue-1', dimension: 'logic', questionId: 'q1', question: '工具调度器怎样检查权限？',
    criterion: '说清检查的时机和越权后的处理。', anchors: [{ index: 5, quote: '跳过这题。' }, { index: 3, quote: '我想先跳过。' }] }
  const state = { stage: 'drill', issues: [issue], asked: [issue.question], drills: 0, ratings: {} }
  const result = await practiceInterview(full, state, 0, '每次执行前检查。', 8,
    [{ role: 'ai', content: '先说清时机。\n\n**请重新回答这道题，可以沿用刚才的表述。**\n\n你选择了哪个向量数据库？' }],
    async (_phase, context) => {
      assert.equal(context.originalQuestion, '请设计一个带权限校验的工具调度器。')
      assert.equal(context.originalAnswer, '我想先跳过。')
      assert.doesNotMatch(JSON.stringify(context.previousTurns), /向量数据库/)
      return { action: 'rehearse', reflection: '检查时机已经清楚。' }
    }, new AbortController().signal, () => {}, () => {})
  assert.match(result.text, /说清检查的时机和越权后的处理/)
  assert.doesNotMatch(result.text, /向量数据库|请设计一个/)
})

test('a complete first answer passes immediately with exact evidence and off-topic or partial answers stay in practice', () => {
  const { readInterviewCoachTurn, InterviewReplyError } = require('../server/dist/interviewCoach')
  const state = { stage: 'drill', issues: [{ id: 'issue-1', dimension: 'logic', criterion: '顺着处理流程说清负责的人。' }], asked: [], drills: 0, ratings: {} }
  const answer = '达到上限后，停止 Reflect。\n涉及权限的任务交由管理员审批。'
  const modelReply = { action: 'ready', reflection: '你已说明触发条件和处理人。',
    rating: { grades: { consistency: 2, logic: 2, expression: 2, relevance: 2 }, quote: '达到上限后,停止Reflect。' } }
  const rated = readInterviewCoachTurn(modelReply, state, 0, answer, 7)
  assert.equal(rated.ready, true)
  assert.equal(rated.state.stage, 'ready')
  assert.doesNotMatch(rated.text, /接着刚才的回答|重新回答/)
  assert.equal(rated.state.ratings['issue-1'].quote, '达到上限后，停止 Reflect。')
  const partial = readInterviewCoachTurn({ ...modelReply, rating: { ...modelReply.rating, grades: { ...modelReply.rating.grades, relevance: 0 } } },
    state, 0, answer, 8)
  assert.equal(partial.ready, false)
  assert.deepEqual(partial.state.ratings, {})
  assert.throws(() => readInterviewCoachTurn({ ...modelReply, rating: { ...modelReply.rating, quote: '达到第5次上限后，停止 Reflect。' } },
    state, 0, answer, 9), InterviewReplyError)
})

test('availability accepts duration and weekly days, asks about timely arrival, and honors the next-item request', async t => {
  const full = source()
  full.selected_task_id = null
  full.context.job_description = '实习5个月，每周至少到岗4天。'
  full.context.requirements = ['实习5个月，每周至少到岗4天']
  const baseline = { consistency: 1, logic: 1, expression: 1, relevance: 1 }
  const availability = { dimension: 'relevance', label: '实习时长与届别口径', observation: '请补充具体起止月份。',
    question: '你的实习具体起止月份是什么？', hint: '说清起止月份。', criterion: '给出实习起止月份、每周到岗天数。',
    questionId: 'q1', conflict: false, anchors: [{ index: 1, quote: '我主要看日活。' }], baseline }
  let modelPracticeCalls = 0
  const f = await fixture(t, async () => full, undefined, async ({ phase }) => {
    if (phase !== 'diagnosis') {
      modelPracticeCalls++
      return { action: 'probe', question: availability.question, reflection: '还要说明起止月份。' }
    }
    return { issues: [availability, { ...availability, dimension: 'logic', label: '统一比较条件', observation: '先说明比较周期。',
      question: '你会比较哪一天的留存？', hint: '从首次使用之后算起。', criterion: '说明比较周期。',
      questionId: 'q3', anchors: [{ index: 5, quote: '我会比较不同渠道的留存。' }] }] }
  })
  const user = await f.client()
  const create = await user('/interview/import', { sessionId: input.sessionId, revision: input.revision })
  const { data: { sessionUuid: uuid } } = await create.json()
  const stream = async fields => (await user('/chat/call', { session_uuid: uuid, ...fields })).text()
  const get = async () => (await user('/chat/getMessage?session_uuid=' + uuid)).json()
  const send = async content => {
    assert.equal((await user('/chat/addMessage', { session_uuid: uuid, role: 'user', content })).status, 201)
    return stream({ userMessage: content })
  }
  assert.match(await stream({ studyAction: 'diagnose', userMessage: '' }), /及时到岗/)
  const reply = await send('2028毕业，目前研1\n可实习六个月每周到岗五天')
  assert.match(reply, /六个月.*五天.*及时到岗/s)
  assert.doesNotMatch(reply, /起止月份/)
  const next = await send('好的下一个')
  assert.match(next, /先跳过.*比较哪一天的留存/s)
  const { study } = await get()
  assert.equal(modelPracticeCalls, 0)
  assert.equal(study.index, 1)
  assert.equal(study.steps[0].skipped, true)
  assert.equal(study.score.current, study.score.initial)
  assert.equal(study.pendingAnswer, undefined)
})

test('an explicit arrival deadline remains relevant and a short confirmation is enough', () => {
  const { respondToInterviewControl } = require('../server/dist/interviewCoach')
  const full = source()
  full.context.job_description = '希望12月1日前到岗，连续实习五个月。'
  const state = { stage: 'drill', issues: [{ id: 'issue-1', label: '确认实习安排', criterion: '到岗' }], asked: [], drills: 0, ratings: {} }
  const followup = respondToInterviewControl(full, state, 0, '我可以连续实习半年、每周到岗五天。', 1, [])
  assert.match(followup.text, /你能在12月1日前到岗吗/)
  const latest = [{ role: 'ai', content: followup.text }]
  const later = respondToInterviewControl(full, followup.state, 0, '我12月8日才能到岗。', 2, latest)
  assert.equal(later.ready, false)
  assert.match(later.text, /已记下你给出的到岗时间/)
  const confirmed = respondToInterviewControl(full, followup.state, 0, '可以。', 2, latest)
  assert.equal(confirmed.ready, true)
  assert.deepEqual(confirmed.state.ratings, {})
  full.context.job_description = '连续实习五个月。'
  const oldTurn = respondToInterviewControl(full, state, 0, '“2026年11月至5月”，并确认这六个月每周到岗五天。', 3,
    [{ role: 'ai', content: '请说明具体起止月份。' }])
  assert.match(oldTurn.text, /实习时长六个月.*每周到岗五天.*及时到岗/s)
  assert.doesNotMatch(oldTurn.text, /实习时长11月/)
})

test('verified import creates one native chat, scopes tutor context, and preserves the source snapshot', async t => {
  let available = source()
  let seenCookies, tutor
  const f = await fixture(t, async (request, cookies) => {
    seenCookies = cookies
    if (request.revision !== available.source.report_revision) throw new GrowthRequestError(409, '请刷新复盘')
    return available
  }, async ({ res, tutor: supplied }) => {
    tutor = supplied
    res.setHeader('Content-Type', 'text/event-stream')
    res.end('data: {"content":"请试着解释你的取舍。"}\n\ndata: [DONE]\n\n')
    return { fullContent: '请试着解释你的取舍。', reasoningContent: '' }
  })
  const user = await f.client('sb-local-auth-token.0=test-auth; unrelated=never-forward')
  const other = await f.client()
  const imports = await Promise.all([user('/interview/import', input), user('/interview/import', input)])
  assert.deepEqual(imports.map(item => item.status).sort(), [200, 201])
  const paths = await Promise.all(imports.map(item => item.json()))
  const uuid = paths[0].data.sessionUuid
  assert.equal(paths[1].data.sessionUuid, uuid)
  assert.equal(paths[0].data.path, '/agent-learning/chat/' + uuid)
  assert.equal(seenCookies, 'sb-local-auth-token.0=test-auth')
  const projects = (await (await user('/chat/projects')).json()).data
  assert.equal(projects.length, 1)
  assert.equal(projects[0].kind, 'interview')
  const sessions = (await (await user('/chat/history')).json()).data
  assert.equal(sessions[0].scene_type, 'interview-learning')
  assert.equal(sessions[0].project_id, projects[0].id)
  assert.equal((await other('/interview/' + uuid)).status, 404)
  assert.equal((await other('/chat/getMessage?session_uuid=' + uuid)).status, 404)
  const history = (await (await user('/chat/getMessage?session_uuid=' + uuid)).json()).data
  assert.equal(history.length, 1)
  assert.match(history[0].content, /我们先练习/)
  assert.ok(history[0].content.includes(available.tasks[0].observations[0].suggestion))
  assert.ok(!history[0].content.includes(available.tasks[0].diagnostic_questions[0]))
  const saved = (await (await user('/interview/' + uuid)).json()).data
  assert.equal(saved.reportPath, '/mock-interview/report/' + input.sessionId)
  assert.equal(saved.skillId, 'interview-knowledge')
  assert.equal(saved.evidence.length, 1)
  assert.equal(saved.transcript.at(-1).text, 'Private transcript sentinel')
  assert.deepEqual(JSON.parse(f.storage.db.prepare('SELECT snapshot FROM interview_learning').get().snapshot), available)
  const turn = { session_uuid: uuid, content: '我会先核实需求。', role: 'user' }
  assert.equal((await user('/chat/addMessage', turn)).status, 201)
  assert.match(await (await user('/chat/call', { session_uuid: uuid, userMessage: turn.content })).text(), /解释你的取舍/)
  assert.equal(tutor.data.evidence.length, 1)
  assert.equal(tutor.data.evidence[0].answer, available.evidence[0].answer)
  assert.doesNotMatch(JSON.stringify(tutor), /Raw JD sentinel|Private transcript sentinel|Unrelated evidence sentinel|test-auth/)
  const changed = structuredClone(available)
  changed.source.report_revision = 'revision-2'
  changed.transcript.pop()
  available = changed
  assert.equal((await user('/interview/import', input)).status, 409)
  const fresh = await user('/interview/import', { ...input, revision: 'revision-2' })
  assert.equal(fresh.status, 201)
  assert.notEqual((await fresh.json()).data.sessionUuid, uuid)
  assert.equal((await (await user('/interview/' + uuid)).json()).data.transcript.at(-1).text, 'Private transcript sentinel')
  assert.equal((await user('/chat/delSession/' + uuid, undefined, 'DELETE')).status, 200)
  assert.equal((await user('/interview/' + uuid)).status, 404)
  assert.equal(f.storage.db.prepare('SELECT COUNT(*) AS count FROM interview_learning').get().count, 1)
  assert.equal((await user('/chat/projects/' + projects[0].id, undefined, 'DELETE')).status, 200)
  assert.equal(f.storage.db.prepare('SELECT COUNT(*) AS count FROM interview_learning').get().count, 0)
})

test('whole interview reuses the matching project and one chat, with all source materials', async t => {
  const full = source()
  full.selected_task_id = null
  full.source.created_at = '2026-11-13T12:48:00Z'
  full.context.role = 'AI Agent研发工程师'
  full.context.company = '字节跳动'
  let tutor
  const f = await fixture(t, async request => {
    assert.equal(request.taskId, undefined)
    assert.equal(request.revision, full.source.report_revision)
    return full
  }, async ({ res, tutor: context }) => {
    tutor = context
    res.end('data: [DONE]\n\n')
    return { fullContent: '一起回看原问答。' }
  })
  const user = await f.client()
  const secondUser = await f.client()
  const projectResponse = await user('/chat/projects', { name: '模拟面试' })
  assert.equal(projectResponse.status, 201)
  const project = (await projectResponse.json()).data
  const request = { sessionId: input.sessionId, revision: input.revision }
  const results = await Promise.all([user('/interview/import', request), user('/interview/import', request)])
  assert.deepEqual(results.map(result => result.status).sort(), [200, 201])
  const chats = await Promise.all(results.map(result => result.json()))
  const uuid = chats[0].data.sessionUuid
  assert.equal(chats[1].data.sessionUuid, uuid)
  const projects = (await (await user('/chat/projects')).json()).data
  assert.equal(projects.length, 1)
  const [session] = (await (await user('/chat/history')).json()).data
  assert.equal(session.project_id, project.id)
  assert.equal(session.session_title, 'AI Agent研发工程师 · 字节跳动 · 2026/11/13 20:48')
  const data = (await (await user('/interview/' + uuid)).json()).data
  assert.equal(data.skillId, 'interview-review')
  for (const key of ['context', 'report', 'coverage', 'evidence', 'tasks', 'transcript']) {
    assert.deepEqual(data[key], full[key])
  }
  assert.equal((await secondUser('/interview/' + uuid)).status, 404)
  await (await user('/chat/call', { session_uuid: uuid, userMessage: '先看第二题。' })).text()
  assert.equal(tutor.data.evidence.length, full.tasks[0].evidence_ids.length)
  assert.doesNotMatch(JSON.stringify(tutor), /Unrelated evidence sentinel/)
  assert.equal(tutor.data.company, full.context.company)
  assert.doesNotMatch(JSON.stringify(tutor), /Raw JD sentinel|Private transcript sentinel/)

  full.source.report_revision = 'revised-full'
  full.tasks = []
  const updatedRequest = { ...request, revision: 'revised-full' }
  const updated = await user('/interview/import', updatedRequest)
  assert.equal(updated.status, 200)
  assert.equal((await updated.json()).data.sessionUuid, uuid)
  assert.deepEqual((await (await user('/interview/' + uuid)).json()).data.tasks, [])
  assert.equal((await secondUser('/interview/import', updatedRequest)).status, 201)
  const newProjects = (await (await secondUser('/chat/projects')).json()).data
  assert.equal(newProjects.length, 1)
  assert.equal(newProjects[0].name, '模拟面试')
})

test('guided learning persists one confirmed step at a time and excludes interrupted replies', async t => {
  const full = source()
  full.selected_task_id = null
  full.tasks.unshift({ ...full.tasks[0], id: 'later', topic: '稍后练习', priority: 'medium' })
  let interrupted = true
  let tutor, chatHistory
  const f = await fixture(t, async () => full, async params => {
    tutor = params.tutor; chatHistory = params.chatHistory
    params.res.end('data: [DONE]\n\n')
    return { fullContent: interrupted ? '部分反馈' : '这一句说明了统计对象，可以补上周期。', incomplete: interrupted }
  })
  const user = await f.client()
  const { sessionUuid: uuid } = (await (await user('/interview/import', { sessionId: input.sessionId, revision: input.revision })).json()).data
  const read = async () => (await user('/chat/getMessage?session_uuid=' + uuid)).json()
  const advance = async progress => user('/interview/' + uuid + '/advance', { stepId: progress.steps[progress.index]?.id, startId: progress.startId, feedbackId: progress.feedbackId })
  const answer = async text => {
    await user('/chat/addMessage', { session_uuid: uuid, role: 'user', content: text })
    await (await user('/chat/call', { session_uuid: uuid, userMessage: text })).text()
  }
  let { data, study } = await read()
  assert.equal(study.steps.length, 4)
  assert.match(study.steps[0].label, /产品指标设计.*拆解/)
  assert.match(study.hint, /我主要看日活.*定义一次有效活跃/)
  assert.equal((await read()).study.feedbackId, null)
  assert.doesNotMatch(data[0].content, /想先|选一道|稍后练习/)
  assert.match(data[0].content, /补充活跃事件[\s\S]*示范说法[\s\S]*改写一句/)
  await answer('请从零开始')
  assert.equal((await read()).study.feedbackId, null)
  assert.equal((await advance(study)).status, 409)
  interrupted = false
  await answer('我会统计每天完成一次练习的用户。')
  study = (await read()).study
  assert.equal(study.index, 0)
  assert.ok(study.feedbackId)
  const attempts = await Promise.all([advance(study), advance(study)])
  assert.deepEqual(attempts.map(res => res.status).sort(), [200, 409])
  const next = await read()
  assert.equal(next.study.index, 1)
  assert.equal(next.study.feedbackId, null)
  assert.match(next.study.hint, /统计对象、事件、去重方式与时间周期/)
  assert.notEqual(next.study.hint, study.hint)
  assert.match(next.data.at(-1).content, /小练习/)
  await answer('我会固定统计周期再比较。')
  assert.match(tutor.data.step, /产品指标设计.*练习/)
  assert.ok(!chatHistory.some(message => String(message.content).includes('请从零开始')))
  for (let i = 1; i < 4; i++) {
    if (i > 1) await answer('我准备好了。')
    assert.equal((await advance((await read()).study)).status, 200)
  }
  const end = await read()
  assert.equal(end.study.index, end.study.steps.length)
  assert.equal(end.study.hint, undefined)
  assert.match(end.data.at(-1).content, /已全部完成/)
})

test('existing interview chats acquire a guided opening once and keep historical exchanges', async t => {
  const f = await fixture(t, async () => source())
  const user = await f.client()
  const uuid = (await (await user('/interview/import', input)).json()).data.sessionUuid
  f.storage.db.exec("UPDATE interview_learning SET step_start=NULL; UPDATE messages SET content='旧开场'")
  const read = async () => (await user('/chat/getMessage?session_uuid=' + uuid)).json()
  assert.match((await read()).data[0].content, /改写一句/)
  await user('/chat/addMessage', { session_uuid: uuid, role: 'user', content: '旧的学习记录' })
  f.storage.db.exec('UPDATE interview_learning SET step_start=NULL')
  const migrated = await read()
  assert.equal(migrated.data.length, 3)
  assert.equal(migrated.data[1].content, '旧的学习记录')
  assert.equal(migrated.study.startId, migrated.data[2].id)
  assert.deepEqual((await read()).data, migrated.data)
})

test('unverified, stale and malformed handoffs cannot create a session or inject a snapshot', async t => {
  let behavior = 'denied'
  let calls = 0
  const f = await fixture(t, async () => {
    calls++
    if (behavior === 'denied') throw new GrowthRequestError(404, '找不到可访问的面试记录')
    const handoff = source()
    if (behavior === 'schema') handoff.schema_version = '9.0'
    if (behavior === 'revision') handoff.source.report_revision = 'different-revision'
    if (behavior === 'evidence') handoff.tasks[0].evidence_ids = ['missing']
    return handoff
  })
  const firstUse = await fetch(f.base + '/interview/import', {
    method: 'POST', headers: { Origin: 'http://127.0.0.1:5197', 'Content-Type': 'application/json' }, body: JSON.stringify(input),
  })
  assert.equal(firstUse.status, 428)
  assert.equal(firstUse.headers.get('set-cookie'), null)
  const user = await f.client()
  assert.equal((await user('/interview/import', { ...input, snapshot: source() })).status, 400)
  assert.equal((await user('/interview/import', input, 'POST', 'https://evil.example')).status, 403)
  assert.equal(calls, 0)
  assert.equal((await user('/interview/import', input)).status, 404)
  for (const [kind, status] of [['schema', 502], ['revision', 409], ['evidence', 502]]) {
    behavior = kind
    assert.equal((await user('/interview/import', input)).status, status)
  }
  assert.deepEqual((await (await user('/chat/history')).json()).data, [])
  assert.deepEqual((await (await user('/chat/projects')).json()).data, [])
})

test('the tutor uses the native live SSE adapter with a tool-free model request', async t => {
  let requestBody, finish
  const gate = new Promise(resolve => { finish = resolve })
  const upstream = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    requestBody = JSON.parse(body)
    res.setHeader('Content-Type', 'text/event-stream')
    const send = (delta, reason = null) => res.write('data: ' + JSON.stringify({
      id: 'synthetic-chunk', object: 'chat.completion.chunk', created: 0, model: 'synthetic',
      choices: [{ index: 0, delta, finish_reason: reason }],
    }) + '\n\n')
    send({ role: 'assistant', content: '先确认理解。', reasoning_content: 'hidden reasoning' })
    await gate
    send({ content: '再试一个小练习。' })
    send({}, 'stop')
    res.end('data: [DONE]\n\n')
  }).listen(0, '127.0.0.1')
  await once(upstream, 'listening')
  t.after(async () => { finish(); upstream.closeAllConnections(); await new Promise(resolve => upstream.close(resolve)) })
  const provider = { ...resolveProviderConfig('OpenAI'), baseUrl: `http://127.0.0.1:${upstream.address().port}/v1/chat/completions` }
  const f = await fixture(t, async () => source(), params => invokeChatAgent({ ...params, provider, modelName: 'synthetic' }))
  const user = await f.client()
  const imported = await user('/interview/import', input)
  assert.equal(imported.status, 201)
  const { sessionUuid } = (await imported.json()).data
  const response = await user('/chat/call', { session_uuid: sessionUuid, userMessage: '我想先解释这个概念。' })
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let stream = ''
  try {
    while (!stream.includes('先确认理解。')) {
      const chunk = await reader.read()
      assert.equal(chunk.done, false)
      stream += decoder.decode(chunk.value, { stream: true })
    }
    assert.doesNotMatch(stream, /再试一个小练习/)
    assert.equal(requestBody.tools, undefined)
    assert.equal(requestBody.messages[0].role, 'system')
    finish()
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) break
      stream += decoder.decode(chunk.value, { stream: true })
    }
  } finally {
    finish()
    await reader.cancel().catch(() => undefined)
  }
  assert.match(stream, /再试一个小练习/)
  assert.match(stream, /\[DONE\]/)
  assert.doesNotMatch(stream, /hidden reasoning/)
})
