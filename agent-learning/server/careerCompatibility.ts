import type { CareerTask } from './career-types'
import { refreshStoredRequirementHint } from './careerTopic'

export const closingPrompt = '还有什么需要补充的吗？如果没有了，我会整理你已确认的内容，生成最新简历供你下载。'

/** Normalize old domain snapshots before projecting native history. Never replace prior evidence. */
export function normalizeCareerTask(task: CareerTask): boolean {
  let changed = refreshStoredRequirementHint(task)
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
