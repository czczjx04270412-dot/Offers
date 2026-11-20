import { useEffect, useState } from 'react'
import { Alert, Button, Spin } from 'antd'
import { Link, useParams, useSearchParams } from 'react-router'
import { getCareerTask } from '@learning/api/career'
import { applyCoachedResume, hasCoachedResume } from '@resume/api/resume-coach'
import Workbench from '@resume/components/Workbench'
import { coachingResumeForDelivery } from '@resume/lib/finished-coaching-resume'

export default function CareerResumeRecovery() {
  const { id = '' } = useParams()
  const [params] = useSearchParams()
  const taskId = params.get('careerTask') || ''
  const [loading, setLoading] = useState(() => !!taskId)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!taskId) { setLoading(false); return }
    const controller = new AbortController()
    setLoading(true); setError('')
    void (async () => {
      if (await hasCoachedResume(id, controller.signal)) return
      const task = await getCareerTask(taskId, controller.signal)
      controller.signal.throwIfAborted()
      if (task.currentResume.id !== id) throw new Error('这项任务对应另一份简历，请从岗位适配任务重新进入。')
      await applyCoachedResume(task.originalResume, coachingResumeForDelivery(task), task.jobDescription, task.drafts,
        { signal: controller.signal, restoreOnly: true, taskId: task.id })
    })().catch(error => { if (!controller.signal.aborted) setError(error instanceof Error ? error.message : '简历暂时无法恢复。') })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [id, taskId, attempt])
  if (loading) return <div style={{ padding: 32 }} role="status"><Spin /> 正在恢复已确认的简历版本…</div>
  if (error) return <div style={{ padding: 32 }}><Alert type="error" title={error} /><Button onClick={() => setAttempt(value => value + 1)}>重新加载</Button><Link to={`/agent-learning/chat?careerTask=${encodeURIComponent(taskId)}`}>返回学习助手</Link></div>
  return <Workbench />
}
