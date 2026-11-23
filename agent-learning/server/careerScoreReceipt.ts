import type { CareerRequirement, CareerTask } from './career-types'

/** Bind one verified assessment to the edits it actually evaluated. */
export function recordDirectionScore(task: CareerTask, previousVersion: number, previousTotal: number, previousRows: CareerRequirement[]) {
  const rating = task.general?.directionRating
  const change = task.changes.at(-1)
  if (!rating || !change || previousVersion >= task.resumeVersion || task.changes.length !== task.resumeVersion) return
  const edits = task.changes.slice(previousVersion)
  const blocks = new Set(edits.map(edit => edit.blockId))
  const topics = new Set(task.drafts.filter(draft => edits.some(edit => edit.draftId === draft.id)).map(draft => draft.requirementId))
  const dimensions = new Set(task.factGaps.filter(gap => topics.has(gap.id)).map(gap => gap.generalReview?.dimensionId))
  const points = (row: CareerRequirement) => (row.weight ?? 1) * (row.after.status === 'MATCHED' ? 1 : row.after.status === 'PARTIAL' ? 0.5 : 0)
  const rows = rating.assessments.flatMap(row => {
    const prior = previousRows.find(item => item.id === row.id)
    if (!prior || (!dimensions.has(row.id) && points(row) === points(prior) && !row.after.evidence.some(source => blocks.has(source.blockId)))) return []
    return [{ label: row.label, before: points(prior), after: points(row), weight: row.weight, reason: row.after.reason,
      standards: row.after.status === 'PARTIAL' ? task.general?.direction?.dimensions?.find(item => item.id === row.id)?.fullEvidence : undefined }]
  })
  change.scoreReview = { before: previousTotal, after: rating.current.value, edits: edits.length, rows }
}
