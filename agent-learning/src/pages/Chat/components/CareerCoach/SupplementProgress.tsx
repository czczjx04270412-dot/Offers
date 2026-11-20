import type { CareerTask } from '@learning/api/career'
import { careerAgenda } from '@learning/lib/career-agenda.mjs'
import StepProgress from '../StepProgress'

export default function SupplementProgress({ task }: { task: CareerTask }) {
  const items = careerAgenda(task).filter(item => !task.guidedAgenda || item.kind === 'fact_gap')
  if (!items.length) return null

  const confirmed = new Set(task.drafts.filter(draft => draft.status === 'confirmed').map(draft => draft.requirementId))
  const newlyMatched = new Set(task.requirements.filter(item => item.after.status === 'MATCHED' && item.before.status !== 'MATCHED').map(item => item.id))
  const completed = new Set(task.completedRequirementIds)
  const skipped = new Set(task.skippedRequirementIds)
  const pending = new Set(task.drafts.filter(draft => draft.status === 'pending').map(draft => draft.requirementId))
  return <StepProgress label={task.general ? '经历优化进度' : '待补充事项进度'} items={items.map(item => {
    const matched = item.kind === 'requirement' && newlyMatched.has(item.id)
    const done = matched || (completed.has(item.id) && (task.general || confirmed.has(item.id)) && !skipped.has(item.id))
    const current = task.question?.requirementId === item.id
    const state = done ? 'confirmed' : skipped.has(item.id) ? 'skipped' : pending.has(item.id) ? 'review' : 'pending'
    const status = done ? (matched ? '已补足岗位依据' : confirmed.has(item.id) ? '已确认写入简历' : '已核对，沿用原文')
      : state === 'skipped' ? '已跳过，尚未补充' : state === 'review' ? '等待你确认表述'
      : current ? '正在补充' : completed.has(item.id) ? '暂无可补充的经历' : '待补充'
    return { ...item, label: task.general ? task.factGaps.find(gap => gap.id === item.id)?.generalReview?.label ?? item.label : item.label, state, current, status }
  })} />
}
