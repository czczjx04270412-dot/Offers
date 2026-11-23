import type { CareerTask } from './career-types'
import { recordDirectionScore } from './careerScoreReceipt'
import { asksForSkillChecklist, resumeReviewStages, sectionReviewAgenda } from './careerProduct'
import { refreshStoredRequirementHint, scopeVersion } from './careerTopic'

const { nextGeneralGap } = require('@knowvia/agent-learning/career-agenda') as typeof import('../src/lib/career-agenda.mjs')

export function updateFinalAssessment(task: CareerTask) {
  if (!task.finalResume) return
  const rating = task.general?.directionRating
  if (task.reassessment !== 'current' || (task.general && rating?.version !== 4)) {
    delete task.finalAssessment
    return
  }
  task.finalAssessment = rating ? { requirements: rating.assessments, score: rating.current }
    : { requirements: task.requirements, score: task.score }
}

export function useConfirmedResumeForFinal(task: CareerTask) {
  task.finalResume = structuredClone(task.currentResume)
  task.finalSelectionVersion = 3
  delete task.finalBudget
  updateFinalAssessment(task)
}

export const closingPrompt = '还有什么需要补充的吗？如果没有了，我会整理你已确认的内容，生成最新简历供你下载。'

export function endOfReview(task: CareerTask) {
  const next = nextGeneralGap(task)
  const review = next?.generalReview
  if (!next || !review?.needsReview) return closingPrompt
  if (review.autoPlan) {
    const section = task.document.sections.find((entry: any) => entry.blocks.some((block: any) => block.blockId === next.relatedBlockId))
    return `接下来核对「${section?.title || review.label}」。`
  }
  return `「${review.label}」还待核对。${review.savedAnswerId ? '你的回答已保存。' : ''}你可以重试这段，或沿用原文后继续。`
}

/** Normalize old domain snapshots before projecting native history. Never replace prior evidence. */
export function normalizeCareerTask(task: CareerTask): boolean {
  let changed = refreshStoredRequirementHint(task)
  if (task.finalizedAt && task.finalResumeVersion === task.resumeVersion && task.finalSelectionVersion !== 3 && !task.pendingOperation) {
    useConfirmedResumeForFinal(task)
    changed = true
  }
  if (task.general?.direction) {
    if (!task.general.sectionReview && !task.finalizedAt && !task.pendingOperation) {
      const product = !!task.general.productReview
      const ordered = sectionReviewAgenda(task, product, task.document.sections.flatMap((section: any) => section.blocks))
      const prior = new Map(task.factGaps.map(gap => [gap.id, gap]))
      const missing = ordered.filter(gap => !prior.has(gap.id))
      for (const gap of missing) if (!gap.generalReview?.keepReason && gap.generalReview) {
        gap.generalReview.needsReview = true
        gap.generalReview.autoPlan = true
      }
      const ids = new Set(ordered.map(gap => gap.id))
      task.factGaps = [...ordered.map(gap => prior.get(gap.id) ?? gap), ...task.factGaps.filter(gap => !ids.has(gap.id))]
      // A legacy automatic deferral wrote the next topic ID on the assistant receipt.
      // Only pair its exact system wording with the immediately preceding user answer.
      for (const [index, message] of task.messages.entries()) {
        if (message.role !== 'assistant' || !message.content.startsWith('你的回答已经保留。暂时无法核对的细节先放在一边，之后可以回来补充。')) continue
        const user = task.messages[index - 1]
        const gap = user?.topicId && prior.get(user.topicId)
        if (!gap || !gap.generalReview || user.role !== 'user' || user.action !== 'answer' || !task.skippedRequirementIds.includes(gap.id)
          || task.drafts.some(draft => draft.requirementId === gap.id)
          || task.messages.slice(index + 1).some(item => item.role === 'user' && item.topicId === gap.id && ['skip', 'no_experience', 'answer'].includes(item.action || ''))) continue
        gap.generalReview.needsReview = true
        gap.generalReview.savedAnswerId = user.id
        task.skippedRequirementIds = task.skippedRequirementIds.filter(id => id !== gap.id)
        task.completedRequirementIds = task.completedRequirementIds.filter(id => id !== gap.id)
      }
      for (const gap of missing) if (gap.generalReview?.keepReason && !task.completedRequirementIds.includes(gap.id)) task.completedRequirementIds.push(gap.id)
      if (missing.length && !task.question && !task.drafts.some(draft => draft.status === 'pending')) {
        const labels = [...new Set(missing.map(gap => gap.generalReview!.label))]
        task.messages.push({ id: 'section-review-' + task.id, role: 'assistant', createdAt: task.updatedAt,
          content: '已按原简历顺序补回「' + labels.join('」、「') + '」。已确认的修改已保留。' })
      }
      task.general.sectionReview = true
      changed = true
    }
    if (!task.finalizedAt && !task.pendingOperation && !task.question && task.status === 'closing' && task.factGaps.some(gap => gap.generalReview?.needsReview)) {
      task.status = 'interviewing'
      changed = true
    }
    if (!task.finalizedAt && !task.pendingOperation && !task.drafts.some(draft => draft.status === 'pending') && task.general.direction.dimensions?.length) {
      const stages = resumeReviewStages(task)
      for (const gap of task.factGaps) {
        const review = gap.generalReview
        if (!review || !gap.relatedBlockId || stages.get(gap.relatedBlockId) !== 'skills' || review.savedAnswerId
          || task.completedRequirementIds.includes(gap.id) || task.skippedRequirementIds.includes(gap.id)
          || task.messages.some(message => message.topicId === gap.id && message.role === 'user' && message.action === 'answer')) continue
        const active = task.question?.requirementId === gap.id
        const checklist = active && task.question!.scopeVersion !== scopeVersion && asksForSkillChecklist(task.question!.text)
        const stranded = review.needsReview && !review.autoPlan && !task.question
        if (!checklist && !stranded) continue
        if (active) task.question = null
        gap.generalReview = { label: review.label, dimensionId: review.dimensionId, productStage: review.productStage,
          needsReview: true, autoPlan: true, lastIssue: '结合已确认实习或项目原文核对技能，确有缺口只选一项。' }
        task.status = 'interviewing'
        changed = true
      }
    }
    const change = task.changes.at(-1)
    const rating = task.general.directionRating
    if (!task.pendingOperation && !task.finalizedAt && change && !change.scoreReview && task.resumeVersion === 1 && rating?.version === 4 && rating.resumeVersion === 1 && task.reassessment === 'current') {
      const index = task.messages.findIndex(message => message.role === 'user' && message.action === 'confirm' && message.content === change.after)
      const receipt = index >= 0 && task.messages[index + 1]
      if (receipt && receipt.role === 'assistant' && task.changes.length === 1) {
        recordDirectionScore(task, 0, rating.original.value, rating.assessments.map(row => ({ ...row, after: row.before })))
        receipt.reviewedDraftId = change.draftId
        changed = true
      }
    }
    const protectedIds = new Set([...task.skippedRequirementIds, ...task.drafts.map(draft => draft.requirementId)])
    const reopened = new Set<string>()
    for (const gap of task.factGaps) {
      const review = gap.generalReview
      if (!review || review.question || review.rewrite || review.keepReason || review.needsReview || protectedIds.has(gap.id)) continue
      review.needsReview = true
      const section = task.document.sections.find((section: any) => section.blocks.some((block: any) => block.blockId === gap.relatedBlockId))
      const block = section?.blocks.find((block: any) => block.blockId === gap.relatedBlockId)
      review.label = block?.title || section?.title || review.label
      reopened.add(gap.id)
      changed = true
    }
    if (reopened.size) {
      task.completedRequirementIds = task.completedRequirementIds.filter(id => !reopened.has(id))
      if (!task.question && !task.pendingOperation && !task.drafts.some(draft => draft.status === 'pending')) {
        task.messages.push({ id: 'wiki-review-correction-' + task.id, role: 'assistant',
          content: `上次核对有 ${reopened.size} 段缺少判断依据，已恢复为待核对。可以按原先选择的方向继续。`, createdAt: task.updatedAt })
      }
    }
  }
  if (!task.startedAt && (task.messages.some(message => message.role === 'user') || task.drafts.length)) {
    task.startedAt = task.createdAt
    changed = true
  }
  if (!task.finalizedAt && !task.question && !task.drafts.some(draft => draft.status === 'pending') && (task.status === 'completed' || task.status === 'learning')) {
    task.status = 'closing'
    const id = 'legacy-closing-' + task.id
    if (!task.messages.some(message => message.id === id)) task.messages.push({ id, role: 'assistant', content: closingPrompt, createdAt: task.updatedAt })
    changed = true
  }
  const known = new Map(task.changes.map(change => [change.draftId, change]))
  const drafts = task.drafts.filter(draft => draft.status === 'confirmed' && draft.confirmedText !== undefined)
  const recovered = drafts.filter(draft => !known.has(draft.id) && task.changes.some(change => change.blockId === draft.blockId))
  if (recovered.length) {
    const previousBody = new Map<string, string>()
    for (const change of task.changes) if (!previousBody.has(change.blockId)) previousBody.set(change.blockId, change.before)
    const chronological = drafts.flatMap(draft => {
      const before = previousBody.get(draft.blockId)
      if (before === undefined) return []
      const after = draft.confirmedText!
      previousBody.set(draft.blockId, after)
      const saved = known.get(draft.id)
      const evidence = saved?.evidence || draft.factIds.flatMap(id => task.facts.find(fact => fact.id === id)?.evidence || [])
      return [{ blockId: draft.blockId, draftId: draft.id, before, after, evidence }]
    })
    const rebuilt = new Set(chronological.map(item => item.draftId))
    task.changes = [...chronological, ...task.changes.filter(item => !rebuilt.has(item.draftId))]
    changed = true
  }
  return changed
}
