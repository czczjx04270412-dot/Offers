/** Group block-level decisions by the headings and order of the uploaded resume. */
export function sectionProgress(task, marks) {
  const byId = new Map(marks.map(mark => [mark.id, mark]))
  const byBlock = new Map(task.factGaps.map(gap => [gap.relatedBlockId, byId.get(gap.id)]))
  return task.document.sections.flatMap(section => {
    const entries = section.blocks.flatMap(block => {
      const mark = byBlock.get(block.blockId)
      return mark ? [{ ...mark, label: block.title || mark.label }] : []
    })
    if (!entries.length) return []
    const checked = entries.filter(mark => mark.state === 'confirmed').length
    const skipped = entries.filter(mark => mark.state === 'skipped').length
    const resolved = checked + skipped === entries.length
    const current = entries.some(mark => mark.current)
    const state = resolved ? (skipped ? 'skipped' : 'confirmed') : entries.some(mark => mark.state === 'review') ? 'review' : 'pending'
    const status = [`已核对 ${checked}/${entries.length} 段`, skipped ? `已跳过 ${skipped} 段` : ''].filter(Boolean).join('，')
    return [{ id: section.sectionId, label: section.title || entries[0].label, current, state, status, entries }]
  })
}

/** The next general-resume block follows the original document order. */
export function nextGeneralGap(task) {
  if (!task.general) return undefined
  const completed = new Set(task.completedRequirementIds)
  return task.factGaps.find(gap => !completed.has(gap.id))
}

/** Keep the interview queue and its progress rail on the same set of topics. */
export function careerAgenda(task) {
  const gaps = task.factGaps ?? []
  const coveredRequirements = new Set()
  for (const gap of gaps) {
    if (!gap.jobFocus) continue
    const matches = task.requirements.filter(requirement => requirement.jdEvidence.trim() === gap.jobFocus.jdQuote.trim())
    if (matches.length === 1) coveredRequirements.add(matches[0].id)
  }
  const requirements = task.jobFocused
    ? [...task.requirements].sort((left, right) => Number(right.priority === 'REQUIRED') - Number(left.priority === 'REQUIRED'))
    : task.requirements
  return [
    ...gaps.map(gap => ({ id: gap.id, label: gap.description, kind: 'fact_gap' })),
    ...requirements.filter(requirement => {
      const tracked = task.question?.requirementId === requirement.id || task.completedRequirementIds.includes(requirement.id)
      if (coveredRequirements.has(requirement.id) && !tracked) return false
      if (requirement.category === 'HARD' && requirement.priority === 'REQUIRED' && requirement.after.status === 'MISMATCH') return false
      return tracked || requirement.before.status !== 'MATCHED' || requirement.after.status !== 'MATCHED'
    }).map(requirement => ({ id: requirement.id, label: requirement.label, kind: 'requirement' })),
  ]
}
