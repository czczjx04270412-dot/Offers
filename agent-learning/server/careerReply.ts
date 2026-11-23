import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { CareerError, type CareerErrorCode } from './careerErrors'
import { careerExperienceIssue, hasExperienceDenial, onlyExperienceDenials } from './careerExperience'
import { checkCareerNumbers } from './careerNumbers'
import { prdContribution } from './careerTopic'
import { isExperienceStage, resumeReviewStages, usesProductReferences } from './careerProduct'
import type { CareerDraft, CareerFact, CareerMessage, CareerQuestion, CareerTask } from './career-types'

const text = (max: number) => z.string().trim().min(1).max(max)
const questionSchema = z.object({ requirementId: text(200), text: text(2000), hints: z.array(text(1000)).max(5) })
const resultSchema = z.object({
  reflection: text(3000), question: questionSchema.nullable(), decision: z.enum(['followup', 'explain', 'sufficient', 'no_experience', 'finish']),
  facts: z.array(z.object({ text: text(5000), requirementId: text(200),
    evidence: z.array(z.object({ turnId: text(200), quote: text(10000) })).min(1).max(8) })).max(20),
  draft: z.object({ blockId: text(200), requirementId: text(200), text: text(50000),
    factIndexes: z.array(z.number().int().nonnegative()).max(20),
    originalEvidence: z.array(z.object({ blockId: text(200), quote: text(5000) })).max(12).optional() }).optional(),
})

function reject(code: CareerErrorCode, reason: string): never { throw new CareerError(502, reason, code) }

export function readCareerStart(raw: unknown, question: CareerQuestion | null) {
  const parsed = z.object({ reflection: text(3000), question: questionSchema.extend({ text: text(400) }).nullable() }).safeParse(raw)
  if (!parsed.success || Boolean(parsed.data.question) !== Boolean(question)) reject('invalid_output', '请提供当前分析和一个有效的问题。')
  if (parsed.data.question?.requirementId !== question?.requirementId) reject('topic_mismatch', '追问必须对应当前主题。')
  if (parsed.data.question) checkQuestionText(parsed.data.question.text, question!.text)
  return parsed.data
}

function checkQuestionText(question: string, objective: string) {
  if ((question.match(/[？?]/gu)?.length ?? 0) > 1 || /[，,；;]\s*(?:以及|并且|然后|最后|另外|再说说)?\s*(?:当时|最后|后来)?(?:怎么|如何|为什么|有没有|你是否|有哪些)/u.test(question)) {
    reject('topic_mismatch', '一轮只问一个会改变写法的具体事实。')
  }
  if (/(?:薪酬|工资|薪资|待遇|salary)/iu.test(question) && !/(?:薪酬|工资|薪资|待遇|salary)/iu.test(objective)) {
    reject('topic_mismatch', '问题和当前待补充事项无关。')
  }
}

export class MetricClarification extends CareerError {
  constructor(readonly question: string) { super(502, '需要核对数字的统计对象或范围', 'unverified_number') }
}

function numericSource(check: ReturnType<typeof checkCareerNumbers>, stage: 'fact' | 'draft') {
  if (check.kind === 'clarify') throw new MetricClarification(check.question)
  if (check.kind === 'unknown') reject('unverified_number', stage === 'fact' ? '新增事实出现未经说明的数字，请重试' : 'AI 草稿出现未经确认的数字（' + check.tokens.slice(0, 8).join('、') + '）')
  return check.blockQuote
}

export function readCareerTurn(raw: unknown, task: CareerTask, question: CareerQuestion, user: CareerMessage, closing: boolean,
  answers: CareerMessage[], readBody: (blockId: string) => string | undefined) {
  const parsed = resultSchema.safeParse(raw)
  if (!parsed.success) reject('invalid_output', '回复缺少有效的判断、事实、引文或追问。')
  const result = parsed.data
  const proposed = result.draft
  const productStage = task.factGaps.find(gap => gap.id === question.requirementId)?.generalReview?.productStage
  const stages = task.general?.direction && resumeReviewStages(task)
  const skills = question.kind === 'fact_gap' && stages?.get(question.blockId || '') === 'skills'
  const canCiteResume = !!task.general?.direction && question.kind === 'fact_gap' && !!question.blockId
  if (result.question && result.question.requirementId !== question.requirementId) reject('topic_mismatch', '追问偏离当前访谈主题。')
  if (result.question && task.general) {
    if ((result.question.text.match(/[？?]/gu)?.length ?? 0) > 1) reject('topic_mismatch', '一轮只问一个会改变写法的具体事实。')
  } else if (result.question && (task.jobFocused || task.guidedAgenda)) checkQuestionText(result.question.text, question.text)
  if (result.decision === 'explain' && (result.question || proposed || result.facts.length)) reject('invalid_output', '解释术语时只给说明，不提取经历、不换题。')
  if (result.decision === 'finish' && (!closing || proposed || result.facts.length || result.question)) reject('invalid_output', '当前访谈状态还不能结束。')
  if ((result.decision === 'sufficient' && !proposed) || (result.decision === 'followup' && !result.question)) reject('invalid_output', '请提供可确认的草稿或一个具体的下一步问题。')
  if (proposed && (result.decision !== 'sufficient' || proposed.requirementId !== question.requirementId
    || proposed.factIndexes.some(index => !result.facts[index])
    || (!proposed.factIndexes.length && (!canCiteResume || !proposed.originalEvidence?.length)))) reject('unverified_claim', '草稿缺少当前主题的事实引用。')
  if (proposed && question.blockId && proposed.blockId !== question.blockId) reject('draft_block', '草稿必须对应当前待补充项的简历区块')
  const pendingDraft = task.drafts?.find(item => item.status === 'pending')
  if (proposed && pendingDraft && proposed.blockId !== pendingDraft.blockId) reject('draft_block', '这轮只调整用户正在确认的同一段经历。')
  const body = question.blockId ? readBody(question.blockId) : undefined
  const facts: CareerFact[] = []
  for (const fact of result.facts) {
    if (fact.requirementId !== question.requirementId) reject('unverified_claim', '新增事实须属于当前主题。')
    const sourceTurns = fact.evidence.map(item => {
      const turn = answers.find(answer => answer.id === item.turnId && answer.content.includes(item.quote))
      if (!turn) reject('unverified_claim', '模型回复缺少有效的回答原文依据，请重试')
      return turn
    })
    let evidence = fact.evidence
    const definitionAnswers = sourceTurns.map(turn => turn.content)
    const checkEvidence = (citations: typeof evidence) => checkCareerNumbers(fact.text, {
      activeBlockText: body, userQuotes: citations.map(item => item.quote),
      definitionAnswers: definitionAnswers.filter((answer, index) => citations[index].quote === answer),
    })
    let check = checkEvidence(evidence)
    if (check.kind !== 'supported') {
      // Expand only the already authenticated turns. The persisted citations must support the same check.
      const expanded = evidence.map((item, index) => sourceTurns[index].content.length <= 10000 ? { ...item, quote: sourceTurns[index].content } : item)
      const full = checkEvidence(expanded)
      if (full.kind === 'supported') { evidence = expanded; check = full }
    }
    const quote = numericSource(check, 'fact')
    const resumeEvidence = quote && question.blockId ? { blockId: question.blockId, quote } : undefined
    const existing = [...task.facts, ...facts].find(previous => previous.requirementId === fact.requirementId
      && previous.text === fact.text && previous.resumeEvidence?.quote === resumeEvidence?.quote
      && previous.evidence.length === evidence.length
      && JSON.stringify(previous.evidence.map(item => item.quote).sort()) === JSON.stringify(evidence.map(item => item.quote).sort()))
    facts.push(existing || { ...fact, id: randomUUID(), evidence, ...(resumeEvidence && { resumeEvidence }) })
  }
  let draft: CareerDraft | undefined
  let clarification: string | undefined
  if (result.decision === 'no_experience') {
    if (result.facts.length) reject('unverified_claim', '没有相关经历时请返回空的 facts，不生成简历草稿。')
    if (!hasExperienceDenial(user.content)) clarification = '你是暂时想不起细节，还是确实没有参与过这项工作？'
    else if (!onlyExperienceDenials(user.content)) reject('unverified_claim', '请核对回答中具体做过的部分。如与主题相关，请整理事实或追问；如仍不明确，请询问候选人。')
  }
  if (proposed) {
    const targetBody = readBody(proposed.blockId)
    if (targetBody === undefined) reject('unverified_claim', '草稿引用的简历区块不存在。')
    if (canCiteResume && proposed.text.replace(/[\s\p{P}]/gu, '') === targetBody.replace(/[\s\p{P}]/gu, '')) {
      reject('invalid_output', '草稿仅调整了标点或排版。请根据已知事实做实质整理；没有新依据就说明可保留的内容。')
    }
    if (canCiteResume) for (const item of proposed.originalEvidence || []) {
      const synthesis = skills || usesProductReferences(productStage)
      const related = isExperienceStage(stages?.get(item.blockId))
      if ((item.blockId !== proposed.blockId && !(synthesis && related)) || !readBody(item.blockId)?.includes(item.quote)) {
        reject('unverified_claim', '草稿引用无法在允许的简历区块中逐字核对。')
      }
      facts.push({ id: randomUUID(), requirementId: question.requirementId, text: item.quote, evidence: [], resumeEvidence: item })
    }
    const usedFacts = [...new Map([...task.facts.filter(fact => fact.requirementId === proposed.requirementId),
      ...proposed.factIndexes.map(index => facts[index]), ...facts.filter(fact => fact.resumeEvidence && !fact.evidence.length)].map(fact => [fact.id, fact])).values()]
    const citations = usedFacts.flatMap(fact => fact.evidence)
    const userQuotes = [...citations.map(item => item.quote), ...usedFacts.flatMap(fact => fact.resumeEvidence ? [fact.resumeEvidence.quote] : [])]
    if (task.jobFocused && prdContribution(proposed.text) > prdContribution([targetBody, ...userQuotes].join('\n'))) {
      clarification = '先核对交付物。你当时亲手写过或改过的是哪一份文档？说一句自己处理的内容就好。'
    } else {
      const definitionAnswers = answers.filter(turn => citations.some(item => item.turnId === turn.id && item.quote === turn.content)).map(turn => turn.content)
      numericSource(checkCareerNumbers(proposed.text, { activeBlockText: targetBody, userQuotes, definitionAnswers }), 'draft')
      draft = { id: randomUUID(), blockId: proposed.blockId, requirementId: proposed.requirementId,
        text: proposed.text, factIds: usedFacts.map(fact => fact.id), status: 'pending' }
    }
  }
  // A clarification never persists the proposed facts or draft. Keep the
  // existing PRD/metric clarification path before validating persistable prose.
  if (!clarification) {
    const deniedTurns = new Set(answers.filter(answer => onlyExperienceDenials(answer.content)).map(answer => answer.id))
    if (facts.some(fact => fact.evidence.length && fact.evidence.every(item => deniedTurns.has(item.turnId)))) {
      reject('unverified_claim', '引用的回答只说明没有这段经历。请省略这条事实和相关简历表述；确无经历时返回 no_experience。')
    }
    const topicAnswers = answers.map(answer => answer.content)
    const claims = facts.map(fact => fact.text)
    if (draft) claims.push(draft.text)
    const issue = careerExperienceIssue(claims.join('\n'), proposed ? readBody(proposed.blockId) : body, topicAnswers)
    if (issue) reject('unverified_claim', issue)
  }
  return { result, facts, draft, clarification }
}
