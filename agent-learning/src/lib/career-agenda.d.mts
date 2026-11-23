import type { CareerFactGap, CareerTask } from '../../server/career-types'

type Mark = { id: string; label: string; state: string; status: string; current: boolean }
export function sectionProgress(task: CareerTask, marks: Mark[]): (Mark & { entries: Mark[] })[]
export function nextGeneralGap(task: CareerTask): CareerFactGap | undefined
export function careerAgenda(task: CareerTask): { id: string; label: string; kind: 'fact_gap' | 'requirement' }[]
