import { z } from 'zod'
import type { InterviewHandoff } from './interviewLearning'

export const interviewRubric = {
  consistency: '前后一致：0=关键事实互相冲突；1=职责、版本或范围仍含糊；2=明确区分范围和个人贡献，前后一致。',
  logic: '逻辑结构：0=只有结论或步骤堆砌；1=有做法但缺少必要的先后或理由；2=场景、做法和必要的理由或验证接得上。',
  expression: '表达清晰：0=重点不清；1=能理解但冗余或术语不清；2=先给重点，用简洁、具体的话解释。',
  relevance: '答题贴合：0=关键追问未回答；1=回应了部分问题；2=直接回应题眼并用相关细节支撑。',
} as const
const dimensions = ['consistency', 'logic', 'expression', 'relevance'] as const
const grade = z.number().int().min(0).max(2)
const gradesSchema = z.object({ consistency: grade, logic: grade, expression: grade, relevance: grade }).strict()
const short = (max: number) => z.string().trim().min(1).max(max)
const sourceQuote = z.object({ index: z.number().int().nonnegative(), quote: short(100) })
const issueSchema = z.object({
  dimension: z.enum(dimensions),
  label: short(24), observation: short(105), question: short(95), hint: short(105), criterion: short(90),
  questionId: short(200), anchors: z.array(sourceQuote).min(1).max(2), baseline: gradesSchema,
  conflict: z.boolean(),
})
type Issue = z.infer<typeof issueSchema> & { id: string }
type Grades = z.infer<typeof gradesSchema>
export type InterviewCoachState = {
  issues: Issue[]
  stage: 'drill' | 'reanswer' | 'ready'
  drills: number
  ratings: Record<string, { grades: Grades; quote: string }>
  asked: string[]
  skipped?: string[]
  lastTurnId?: number
}
const turnSchema = z.object({
  action: z.enum(['probe', 'rehearse', 'retry', 'ready', 'explain']),
  reflection: short(140), question: z.unknown(), rating: z.unknown(),
})
const practiceRating = z.object({ grades: gradesSchema, quote: short(100) })
export class InterviewReplyError extends Error {}
export type InterviewCoachReply = { state: InterviewCoachState; text: string; ready: boolean; advance?: boolean }
type PracticeMessage = { role: string; content: string }

export const isWholeInterview = (snapshot: InterviewHandoff) => !!snapshot.report && !snapshot.selected_task_id
export const escapeInterviewText = (text: string) => text.replace(/[\\*`_{}\[\]<>!|#]/gu, '\\$&').replace(/\s/gu, ' ')
const plain = (text: string) => escapeInterviewText(text).replace(/ +/gu, ' ').trim()
const bold = (text: string) => '**' + plain(text) + '**'
const key = (text: string) => text.normalize('NFKC').replace(/[\s\p{P}]/gu, '').toLowerCase()
const singleQuestion = (text: string) => (text.match(/[?？]/gu)?.length ?? 0) <= 1
  && !/[，,；;]\s*(?:以及|并且|接着|再)?\s*(?:怎么|如何|为什么|有没有|你是否|有哪些)/u.test(text)

export function interviewSources(snapshot: InterviewHandoff) {
  const rows = snapshot.transcript
    .filter(turn => turn.text.trim())
    .map(turn => ({ index: turn.source_index, questionId: turn.question_id || '', role: turn.role, text: turn.text }))
    .sort((left, right) => left.index - right.index)
  if (!rows.some(turn => turn.role === 'user')) {
    return snapshot.evidence.filter(row => row.answer.trim()).map((row, index) => ({
      index, questionId: row.question_id, role: 'user' as const, text: row.answer,
    }))
  }
  return rows
}

export function interviewPracticeSource(snapshot: InterviewHandoff, issue?: Issue) {
  if (!issue) return { question: '', answer: '', anchors: [] }
  const sources = interviewSources(snapshot)
  const evidence = snapshot.evidence.find(row => row.question_id === issue.questionId)
  const anchors = sources.filter(row => row.role === 'user' &&
    issue.anchors.some(anchor => anchor.index === row.index && row.text.includes(anchor.quote)))
  const belongsToQuestion = (row: typeof sources[number]) =>
    row.questionId === issue.questionId || (!row.questionId && evidence?.turn_indices.includes(row.index))
  const focus = anchors.find(belongsToQuestion)
  if (focus) {
    const question = sources.filter(row => row.index < focus.index && row.role === 'assistant').at(-1)
    if (question && belongsToQuestion(question)) {
      return {
        question: question.text,
        answer: sources.filter(row => row.index > question.index && row.index <= focus.index &&
          row.role === 'user' && belongsToQuestion(row)).map(row => row.text).join('\n\n'),
        anchors,
      }
    }
  }
  // When a transcript has no clearly associated question, the scoped coaching question is safer than the group's opening.
  return { question: issue.question, answer: focus?.text ?? '', anchors }
}

export function readInterviewDiagnosis(raw: unknown, snapshot: InterviewHandoff): InterviewCoachState {
  const parsed = z.object({ issues: z.array(z.unknown()).max(8) }).parse(raw)
  const sources = interviewSources(snapshot)
  const knownQuestions = new Set(snapshot.evidence.map(item => item.question_id))
  const patterns = new Set<string>()
  const issues: Issue[] = []
  for (const candidate of parsed.issues) {
    const result = issueSchema.safeParse(candidate)
    if (!result.success) continue
    const item = result.data
    const anchors = item.anchors.map(anchor => sources.find(turn => turn.index === anchor.index && turn.role === 'user' && turn.text.includes(anchor.quote)))
    const identity = item.dimension + ':' + key(item.label)
    if (patterns.has(identity) || !knownQuestions.has(item.questionId) || !singleQuestion(item.question)
      || anchors.some(anchor => !anchor) || new Set(item.anchors.map(anchor => anchor.index)).size !== anchors.length
      || !anchors.some(anchor => !anchor?.questionId || anchor.questionId === item.questionId)
      || (item.conflict && (item.dimension !== 'consistency' || anchors.length !== 2))) continue
    patterns.add(identity)
    issues.push({ ...item, id: 'issue-' + (issues.length + 1) })
    if (issues.length === 5) break
  }
  if (!issues.length && parsed.issues.length) throw new Error('Unverifiable interview diagnosis')
  return { issues, stage: 'drill', drills: 0, ratings: {}, asked: issues[0] ? [issues[0].question] : [] }
}

export function interviewCoachOpening(issue: Issue | undefined, snapshot: InterviewHandoff, skipped = false) {
  if (!issue) return skipped ? '本场练习已结束。你可以回看已练习的回答。'
    : '本场训练已完成。下次遇到类似问题，可以先说结论，再用一件你实际做过的事支撑。'
  const evidence = issue.anchors.map(anchor => '「' + plain(anchor.quote) + '」').join(' 与 ')
  if (isAvailabilityIssue(issue)) return bold('确认到岗安排') + '\n\n' + evidence + '\n\n' + bold(arrivalQuestion(snapshot))
  const note = issue.conflict ? '这两处说法可能指不同范围，先核实。' : plain(issue.observation)
  return bold(issue.label) + '\n\n' + evidence + '\n\n' + note + '\n\n' + bold(issue.question)
}

const isAvailabilityIssue = (issue: Issue) => /实习(?:时长|周期|时间|安排)|连续实习|到岗|入职时间|实习.{0,4}起止/u.test(issue.label + ' ' + issue.criterion)

function arrivalQuestion(snapshot: InterviewHandoff) {
  const requirements = [snapshot.context.job_description ?? '', ...snapshot.context.requirements].join('\n')
  const deadline = requirements.match(/((?:(?:20\d{2}年)?\d{1,2}月\d{1,2}(?:日|号)|[一二三四五六七八九十两\d]+(?:个工作日|天|周|个?月))\s*(?:之前|前|之内|内))\s*(?:到岗|入职|开始实习)/u)?.[1]
  return deadline ? '你能在' + deadline + '到岗吗？' : '收到通知后，你能按团队要求及时到岗吗？'
}

export function interviewAvailabilityHint(issue: Issue, snapshot: InterviewHandoff) {
  if (!isAvailabilityIssue(issue)) return issue.hint
  return arrivalQuestion(snapshot).includes('及时')
    ? '可以直接说能否配合团队的到岗时间。有课程、交接等限制时，说清限制即可。'
    : '对照岗位写明的到岗期限，说明能否赶上。有冲突时，说实际能到岗的时间。'
}

export function respondToInterviewControl(snapshot: InterviewHandoff, state: InterviewCoachState, index: number, answer: string, turnId: number,
  history: PracticeMessage[]): InterviewCoachReply | undefined {
  const issue = state.issues[index]
  if (!issue) return undefined
  const next = { ...state, lastTurnId: turnId }
  if (/^(?:(?:好(?:的)?|那就|可以|嗯)(?:吧)?[，,。！？!、\s]*)?(?:请)?(?:直接)?(?:下一个|下一(?:个|道)?[题项]|换(?:一)?[道题项]|(?:先)?跳过(?:这(?:个|道题|一项))?|(?:进入|继续)(?:下一[题项]|下一个))(?:吧|了)?[。！？!?\s]*$/u.test(answer)) {
    const skipped = state.stage === 'ready' ? state.skipped : [...(state.skipped ?? []), issue.id]
    return { state: { ...nextInterviewIssue(next, index + 1), skipped }, advance: true, ready: false,
      text: state.stage === 'ready' ? '好，我们继续。' : '好，这一项先跳过。' }
  }
  if (!isAvailabilityIssue(issue) || state.stage === 'ready') return undefined
  const question = arrivalQuestion(snapshot)
  const askedAboutArrival = history.filter(row => row.role === 'ai').at(-1)?.content.includes(question)
  const isQuestion = /[?？]|什么时候|哪天|什么意思|有(?:没有)?明确(?:日期|要求)/u.test(answer)
  const negative = /(?:不能|无法|没法|不一定|不确定|不能保证|看情况).{0,12}(?:到岗|入职)|^(?:暂时)?(?:不行|不能|不确定|看情况)[。！!\s]*$/u.test(answer)
  const canStart = !isQuestion && !negative && (/(?:能|可以|可|没问题).{0,12}(?:及时|按时|随时|立即|马上|尽快|按.{0,9}要求|配合.{0,5}时间).{0,10}(?:到岗|入职)|(?:到岗|入职).{0,8}没问题/u.test(answer)
    || (askedAboutArrival && /^(?:好的?[，,\s]*)?(?:可以|能|是的|没问题|能配合|可以配合|能的|能赶上)[。！!\s]*$/u.test(answer)))
  if (canStart) return { state: { ...next, stage: 'ready' }, ready: true,
    text: '明白，你能配合招聘方要求的到岗时间。\n\n' + bold('可以继续下一项。') }
  if (negative) return { state: next, ready: false, text: '已记下你暂时无法确认到岗。你可以说明实际能到岗的时间，或说「下一个」继续。' }
  const answers = [...history.filter(row => row.role === 'user').map(row => row.content), answer].reverse()
  const duration = answers.map(text => text.match(/(?:[一二三四五六七八九十两\d]+\s*个半?月|半年)/u)?.[0]).find(Boolean)
  const attendance = answers.map(text => text.match(/每(?:周|星期)\s*(?:到岗|出勤|实习)?\s*([一二三四五六七两\d]+\s*天)/u)?.[1]).find(Boolean)
  const hasDate = /(?:(?:\d{4}年\s*)?\d{1,2}月(?:\d{1,2}[日号])?\s*(?:起|开始|至|到|(?:可以|就能|才能|能)到岗)|(?:今[天日]|明[天日]|后天|[这本下]周[一二三四五六日天]).{0,8}(?:到岗|入职|开始实习))/u.test(answer)
  if (askedAboutArrival && hasDate && !isQuestion) {
    const openTiming = question.includes('及时')
    return { state: { ...next, stage: openTiming ? 'ready' : state.stage }, ready: openTiming,
      text: openTiming ? '已记下你给出的到岗时间。面试时直接报这个时间，让招聘方确认能否配合。\n\n' + bold('可以继续下一项。')
        : '已记下你给出的到岗时间。请对照岗位写明的期限确认能否赶上。你也可以说「下一个」继续。' }
  }
  const known = [duration && '实习时长' + duration, attendance && '每周到岗' + attendance].filter(Boolean)
  const note = isQuestion && question.includes('及时') ? '岗位说明没有写具体到岗日期，可以向招聘方确认。'
    : known.length ? '已记下你说的安排，' + known.join('、') + '。' : '先确认到岗时间。'
  return { state: { ...next, asked: [...new Set([...state.asked, question])] }, ready: false,
    text: note + '\n\n' + bold(question) }
}

export function nextInterviewIssue(state: InterviewCoachState, index: number): InterviewCoachState {
  const next = state.issues[index]
  return { ...state, stage: 'drill', drills: 0, asked: next ? [next.question] : [] }
}

export function interviewScore(state: InterviewCoachState) {
  if (!state.issues.length) return undefined
  const score = (rows: Grades[]) => Math.round(rows.reduce((sum, row) => sum + dimensions.reduce((points, dim) => points + row[dim], 0), 0) / (8 * rows.length) * 100)
  const original = state.issues.map(issue => issue.baseline)
  const revised = state.issues.map(issue => state.ratings[issue.id]?.grades || issue.baseline)
  const percentage = (rows: Grades[], dimension: typeof dimensions[number]) => Math.round(rows.reduce((sum, row) => sum + row[dimension], 0) / (2 * rows.length) * 100)
  return {
    initial: score(original), current: score(revised),
    dimensions: dimensions.map(dimension => ({ dimension, initial: percentage(original, dimension), current: percentage(revised, dimension) })),
  }
}

function quotedAnswer(quote: string, answer: string) {
  if (answer.includes(quote)) return quote
  const normalize = (text: string) => text.normalize('NFKC').replace(/\s/gu, '').replace(/[“”]/gu, '"').replace(/[‘’]/gu, "'")
  const search = normalize(quote)
  const offsets: { start: number; end: number }[] = []
  let normalized = ''
  let start = 0
  for (const char of answer) {
    const end = start + char.length
    const token = normalize(char)
    normalized += token
    for (let index = 0; index < token.length; index++) offsets.push({ start, end })
    start = end
  }
  const index = search ? normalized.indexOf(search) : -1
  if (index < 0) return undefined
  const source = answer.slice(offsets[index].start, offsets[index + search.length - 1].end)
  if (source.length <= 100 && normalize(source) === search) return source
  return undefined
}

function interviewReanswer(state: InterviewCoachState, turnId: number, criterion: string, feedback: string): InterviewCoachReply {
  return { state: { ...state, lastTurnId: turnId, stage: 'reanswer' },
    text: feedback + '\n\n' + bold('接着刚才的回答，把要点连成一段。') + (criterion ? '\n\n' + plain(criterion) : ''), ready: false }
}

export function readInterviewCoachTurn(raw: unknown, state: InterviewCoachState, index: number, answer: string, turnId: number):
  InterviewCoachReply {
  const result = turnSchema.parse(raw)
  const issue = state.issues[index]
  const feedback = plain(result.reflection)
  const next: InterviewCoachState = { ...state, lastTurnId: turnId }
  if (result.action === 'explain') return { state: next, text: feedback, ready: state.stage === 'ready' }
  if (!issue || state.stage === 'ready') throw new InterviewReplyError('Expected an explanation')
  const question = short(95).safeParse(result.question)
  const followUp = (result.action === 'probe' || result.action === 'retry') && state.drills < 2 &&
    question.success && singleQuestion(question.data) &&
    !state.asked.some(previous => key(previous) === key(question.data)) &&
    !state.issues.some(other => other.id !== issue.id && other.question && key(other.question) === key(question.data))
    ? question.data : undefined
  if (followUp) {
    next.drills += 1
    next.asked = [...next.asked, followUp]
  }
  const enoughToScore = Array.from(answer.replace(/[\s\p{P}]/gu, '')).length >= 10
  if (enoughToScore && (result.action === 'ready' || (state.stage === 'reanswer' && result.action === 'retry'))) {
    const rating = practiceRating.safeParse(result.rating)
    const quote = rating.success && quotedAnswer(rating.data.quote, answer)
    if (!rating.success || !quote) throw new InterviewReplyError('Practice rating needs verbatim answer evidence')
    const { grades } = rating.data
    const ready = result.action === 'ready' && grades[issue.dimension] === 2 && grades.relevance > 0
    if (ready || state.stage === 'reanswer') {
      next.ratings = { ...state.ratings, [issue.id]: { grades, quote } }
      next.stage = ready ? 'ready' : 'reanswer'
      const instruction = ready ? '这项已达标，可以继续。' : followUp || '在刚才的回答上补充这一点即可。'
      return { state: next, text: feedback + '\n\n' + bold(instruction), ready }
    }
  }
  if (followUp) return { state: next, text: feedback + '\n\n' + bold(followUp), ready: false }
  if (state.stage === 'drill') return interviewReanswer(state, turnId, issue.criterion, feedback)
  return { state: next, text: feedback + '\n\n' + bold('把这个细节接到刚才的回答里。'), ready: false }
}
