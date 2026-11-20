import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { checkCareerNumbers } from './careerNumbers'
import { careerExperienceIssue } from './careerExperience'
import type { CareerFactGap, CareerTask, ResumeDirectionSuggestion } from './career-types'

export const { resumeDirections } = require('@knowvia/agent-learning/resume-directions') as typeof import('../src/lib/resume-directions.mjs')

interface ResumeBlock { blockId: string; title: string | null; body: string }
const text = (max: number) => z.string().trim().min(1).max(max)
const citation = z.object({ blockId: text(200), quote: text(5000) })
const suggestions = z.object({ suggestions: z.array(citation.extend({ directionId: text(100) })).max(2) })
const reviewEnvelope = z.object({ reviews: z.array(z.unknown()).max(200) })
const reviewSchema = z.object({ blockId: text(200), objective: text(250), question: text(240).optional(), hint: text(300).optional(),
  rewrite: text(12000).optional(), evidence: z.array(citation).max(8).optional() })

export function readDirectionSuggestions(raw: unknown, blocks: ResumeBlock[]): ResumeDirectionSuggestion[] | undefined {
  const result = suggestions.safeParse(raw)
  if (!result.success) return
  const seen = new Set<string>()
  return result.data.suggestions.filter(item => {
    if (seen.has(item.directionId) || !resumeDirections.some(direction => direction.id === item.directionId)
      || !blocks.some(block => block.blockId === item.blockId && block.body.includes(item.quote))) return false
    seen.add(item.directionId)
    return true
  })
}

export function readDirectionPlan(raw: unknown, blocks: ResumeBlock[], summaryIds: Set<string>) {
  const result = reviewEnvelope.safeParse(raw)
  if (!result.success) return
  const available = new Map(blocks.map(block => [block.blockId, block]))
  const gaps = new Map<string, CareerFactGap>()
  for (const item of result.data.reviews) {
    const parsed = reviewSchema.safeParse(item)
    if (!parsed.success) continue
    const { blockId, objective, question, hint, rewrite, evidence } = parsed.data
    const block = available.get(blockId)
    if (!block || gaps.has(blockId)) continue
    const summary = summaryIds.has(blockId)
    const label = summary ? '个人优势' : block.title || '项目经历'
    const generalReview: NonNullable<CareerFactGap['generalReview']> = { label }
    if (question && !rewrite && !summary && (question.match(/[?？]/gu)?.length ?? 0) <= 1
      && !/[，,；;]\s*(?:以及|并且|然后|最后|另外)?\s*(?:怎么|如何|为什么|有没有|你是否|有哪些)/u.test(question)) {
      generalReview.question = question
      generalReview.hint = hint
    } else if (rewrite && !question && rewrite !== block.body.trim() && evidence?.length
      && evidence.every(item => (summary || item.blockId === blockId) && available.get(item.blockId)?.body.includes(item.quote))
      && !careerExperienceIssue(rewrite, block.body, evidence.map(item => item.quote))
      && checkCareerNumbers(rewrite, { activeBlockText: block.body, userQuotes: evidence.map(item => item.quote) }).kind === 'supported') {
      generalReview.rewrite = rewrite
      generalReview.evidence = evidence
    }
    gaps.set(blockId, { id: 'direction-review-' + blockId, source: 'factGaps', category: 'OTHER', description: objective, relatedBlockId: blockId, generalReview })
  }
  for (const block of blocks) if (!gaps.has(block.blockId)) {
    const label = summaryIds.has(block.blockId) ? '个人优势' : block.title || '项目经历'
    gaps.set(block.blockId, { id: 'direction-review-' + block.blockId, source: 'factGaps', category: 'OTHER', description: label,
      relatedBlockId: block.blockId, generalReview: { label } })
  }
  return [...gaps.values()].sort((left, right) => Number(summaryIds.has(left.relatedBlockId!)) - Number(summaryIds.has(right.relatedBlockId!)))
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
