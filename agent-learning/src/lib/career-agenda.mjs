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
