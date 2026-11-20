import type { CareerTask } from '../../server/career-types'

export function careerAgenda(task: CareerTask): { id: string; label: string; kind: 'fact_gap' | 'requirement' }[]
