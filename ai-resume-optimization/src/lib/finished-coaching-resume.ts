import type { CareerTask } from '@learning/api/career'

export function coachingResumeForDelivery(task: CareerTask) {
  return task.finalSelectionVersion === 3 && task.finalResumeVersion === task.resumeVersion && task.finalResume
    ? task.finalResume : task.currentResume
}
