import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { checkCareerNumbers } from './careerNumbers'
import { isExperienceStage } from './careerProduct'
import { careerExperienceIssue } from './careerExperience'
import type { CareerFactGap, CareerTask, CareerWikiDimension, ProductReviewStage, ResumeDirectionSuggestion } from './career-types'

export const { resumeDirections } = require('@knowvia/agent-learning/resume-directions') as typeof import('../src/lib/resume-directions.mjs')

interface ResumeBlock { blockId: string; title: string | null; sectionTitle?: string; stage?: ProductReviewStage; body: string }
const text = (max: number) => z.string().trim().min(1).max(max)
const citation = z.object({ blockId: text(200), quote: text(5000) })
const suggestions = z.object({ suggestions: z.array(z.unknown()) })
const directionSuggestion = citation.extend({ directionId: text(100) })
const reviewEnvelope = z.object({ reviews: z.array(z.unknown()).max(200) })
const reviewSchema = z.object({ blockId: text(200), objective: text(250), dimensionId: text(40).optional(), question: text(240).optional(), hint: text(300).optional(),
  rewrite: text(12000).optional(), keepReason: text(500).optional(), evidence: z.array(citation).max(8).optional() })

export function readDirectionSuggestions(raw: unknown, blocks: ResumeBlock[]): ResumeDirectionSuggestion[] | undefined {
  const result = suggestions.safeParse(raw)
  if (!result.success) return
  const grounded: ResumeDirectionSuggestion[] = []
  for (const candidate of result.data.suggestions) {
    const parsed = directionSuggestion.safeParse(candidate)
    if (!parsed.success) continue
    const item = parsed.data
    if (grounded.some(previous => previous.directionId === item.directionId)
      || !resumeDirections.some(direction => direction.id === item.directionId)
      || !blocks.some(block => block.blockId === item.blockId && block.body.includes(item.quote))) continue
    grounded.push(item)
    if (grounded.length === 2) break
  }
  return grounded.length || !result.data.suggestions.length ? grounded : undefined
}

export function readDirectionPlan(raw: unknown, blocks: ResumeBlock[], summaryIds: Set<string>, dimensions?: CareerWikiDimension[], sources = blocks, checkLayout?: (blockId: string, rewrite: string) => string | undefined) {
  const result = reviewEnvelope.safeParse(raw)
  const available = new Map(sources.map(block => [block.blockId, block]))
  const requested = new Set(blocks.map(block => block.blockId))
  const gaps = new Map<string, CareerFactGap>()
  const labelOf = (block: ResumeBlock) => summaryIds.has(block.blockId) ? '个人优势' : block.title || block.sectionTitle || '简历段落'
  for (const item of result.success ? result.data.reviews : []) {
    const fields = item && typeof item === 'object' ? Object.fromEntries(Object.entries(item)
      .filter(([, value]) => value !== null && !(typeof value === 'string' && !value.trim()))) : item
    const parsed = reviewSchema.safeParse(fields)
    if (!parsed.success) continue
    const { blockId, objective, dimensionId, question, hint, rewrite, keepReason, evidence } = parsed.data
    const block = available.get(blockId)
    if (!block || !requested.has(blockId)) continue
    const duplicate = gaps.get(blockId)
    if (duplicate) {
      duplicate.generalReview = { label: labelOf(block), needsReview: true }
      continue
    }
    const summary = summaryIds.has(blockId)
    const skill = block.stage === 'skills'
    const supported = evidence?.length && evidence.every(item => {
      const source = available.get(item.blockId)
      return source?.body.includes(item.quote) && (source.blockId === blockId || summary || skill && isExperienceStage(source.stage))
    })
    const label = labelOf(block)
    const dimension = dimensions?.find(item => item.id === dimensionId)
    const generalReview: NonNullable<CareerFactGap['generalReview']> = { label, ...(dimension && { dimensionId: dimension.id }) }
    const layoutIssue = rewrite && checkLayout?.(blockId, rewrite)
    if (layoutIssue) {
      generalReview.needsReview = true
      generalReview.lastIssue = layoutIssue
    } else if ((dimensions && !dimension) || [question, rewrite, keepReason].filter(Boolean).length !== 1) {
      generalReview.needsReview = true
    } else if (keepReason && supported && evidence?.some(item => item.blockId === blockId) && (skill || evidence.every(item => item.blockId === blockId))) {
      generalReview.keepReason = keepReason
      generalReview.evidence = evidence
    } else if (question && !summary && (question.match(/[?？]/gu)?.length ?? 0) <= 1) {
      generalReview.question = question
      generalReview.hint = hint
    } else if (rewrite && !question && rewrite !== block.body.trim() && evidence?.length
      && supported
      && !careerExperienceIssue(rewrite, block.body, evidence.map(item => item.quote))
      && checkCareerNumbers(rewrite, { activeBlockText: block.body, userQuotes: evidence.map(item => item.quote) }).kind === 'supported') {
      generalReview.rewrite = rewrite
      generalReview.evidence = evidence
    } else {
      generalReview.needsReview = true
      if (skill) generalReview.lastIssue = question ? '技能栏一次只核对一项技能，避开已经有应用实例的内容。'
        : '技能改写须逐字引用当前技能栏或简历内的实习、项目经历；保留原文还需引用技能栏本身。'
    }
    gaps.set(blockId, { id: 'direction-review-' + blockId, source: 'factGaps', category: 'OTHER', description: objective, relatedBlockId: blockId, generalReview })
  }
  for (const block of blocks) if (!gaps.has(block.blockId)) {
    const label = labelOf(block)
    gaps.set(block.blockId, { id: 'direction-review-' + block.blockId, source: 'factGaps', category: 'OTHER', description: label,
      relatedBlockId: block.blockId, generalReview: { label, needsReview: true } })
  }
  return [...gaps.values()].sort((left, right) => Number(summaryIds.has(left.relatedBlockId!)) - Number(summaryIds.has(right.relatedBlockId!)))
}

const agentReviewQuestions: Record<string, { question: string; hint: string }> = {
  'dimension-1': { question: '这段经历里，哪一段由你亲自负责的 Agent 流程最值得突出？', hint: '可以直接选原文已有的一项职责或交付，团队分工也可以简要说明。' },
  'dimension-2': { question: '现有经历里，有哪一条执行规则最能体现你对 Agent 的控制？', hint: '可以选原文里的状态判断、工具选择或执行条件，只说你实际做过的。' },
  'dimension-3': { question: '哪一次你实际处理过的失败最值得写进这段经历？', hint: '可以选原文里的工具失败、状态异常或任务中断，只补你确定的处理动作。' },
  'dimension-4': { question: '原文中的哪项验证最能说明 Agent 确实完成了任务？', hint: '可以选已有的用例、回归检查或验收结果。已有数字可以直接沿用。' },
}

export function recoverAgentDirectionReview(gap: CareerFactGap, dimensions: CareerWikiDimension[], previous?: CareerFactGap): CareerFactGap {
  const review = gap.generalReview!
  const dimension = dimensions.find(item => item.id === review.dimensionId)
    ?? dimensions.find(item => item.id === previous?.generalReview?.dimensionId) ?? dimensions[0]
  const prompt = dimension && agentReviewQuestions[dimension.id]
  if (!prompt) return gap
  return { ...gap, description: dimension.evidence,
    generalReview: { label: review.label, dimensionId: dimension.id, ...prompt } }
}

export function stageGeneralReview(task: CareerTask) {
  const question = task.question
  const review = task.factGaps.find(gap => gap.id === question?.requirementId)?.generalReview
  if (!question || !review?.rewrite || !review.evidence?.length) return
  const blockId = question.blockId!
  const facts = review.evidence.map(resumeEvidence => ({ id: randomUUID(), requirementId: question.requirementId,
    text: resumeEvidence.quote, evidence: [], resumeEvidence }))
  task.facts.push(...facts)
  task.drafts.push({ id: randomUUID(), blockId, requirementId: question.requirementId, text: review.rewrite, factIds: facts.map(fact => fact.id), status: 'pending' })
  task.status = 'draft_ready'
}
