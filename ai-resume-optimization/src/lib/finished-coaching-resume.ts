import type { CareerTask } from '@learning/api/career'
import { compactCareerResume } from './resume-selection.mjs'

/** Reopen older saved finals with the same editing rules used when finishing a new task. */
export function coachingResumeForDelivery(task: CareerTask) {
  if (!task.finalResume || task.finalResumeVersion !== task.resumeVersion) return task.currentResume
  return task.finalSelectionVersion ? task.finalResume : compactCareerResume(task, task.finalResume)
}
