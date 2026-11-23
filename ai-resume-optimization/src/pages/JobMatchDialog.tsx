import { useEffect, useRef, useState } from 'react'
import { Alert, Button, Modal } from 'antd'
import { ArrowRight } from 'lucide-react'
import { useNavigate } from 'react-router'
import { createCareerTask } from '@learning/api/career'
import { measureResumeLayout } from '@resume/lib/download-resume-pdf'
import { createResumeSnapshot } from '@resume/api/resume-ai-document'
import type { CompletedOptimization } from '@resume/store/optimizationStore'
import JobMatchPanel from './JobMatchPanel'
import styles from './OptimizePage.module.less'

export default function JobMatchDialog({ open, completed, jobDescription, matchAttempt, onRetry, onClose }: {
  open: boolean; completed: CompletedOptimization; jobDescription: string; matchAttempt: number | null; onRetry: () => void; onClose: () => void
}) {
  const matching = matchAttempt !== null
  const navigate = useNavigate()
  const handoff = useRef<AbortController | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => () => handoff.current?.abort(), [])

  const close = () => {
    handoff.current?.abort()
    handoff.current = null
    setSaving(false)
    setError('')
    onClose()
  }

  const proceed = async () => {
    const requirements = completed.requirements
    if (!requirements?.length || matching || handoff.current) return
    const request = new AbortController()
    handoff.current = request
    setSaving(true)
    setError('')
    const resume = completed.optimized
    try {
      const layout = completed.layout ?? await measureResumeLayout(resume, request.signal)
      const snapshot = createResumeSnapshot(structuredClone(resume))
      const task = await createCareerTask({
        resume, document: snapshot.document, jobDescription, layout,
        requirements, originalResume: completed.original,
        originalDocument: createResumeSnapshot(completed.original).document, guidedAgenda: true,
        questions: completed.result.questions, factGaps: completed.result.factGaps, jobFocused: completed.result.jobFocused,
        targets: [...snapshot.targets].map(([blockId, target]) => ({ blockId, section: target.section,
          itemId: target.itemId, customSectionId: target.customSectionId, text: target.text })),
      }, request.signal)
      request.signal.throwIfAborted()
      if (!task.sessionUuid) throw new Error('项目会话尚未准备好，请再试一次。')
      navigate(`/agent-learning/chat/${encodeURIComponent(task.sessionUuid)}`)
    } catch (failure) {
      if (!request.signal.aborted) setError(failure instanceof Error ? failure.message : '补充任务暂时无法同步，请重试。')
    } finally {
      if (handoff.current === request) {
        handoff.current = null
        setSaving(false)
      }
    }
  }

  return <Modal open={open} title="岗位匹配分析" width="min(740px, calc(100vw - 32px))"
    onCancel={close} centered maskClosable={false} styles={{ body: { maxHeight: 'min(60dvh, 640px)', overflowY: 'auto', overscrollBehavior: 'contain' } }}
    footer={[
      <Button key="cancel" onClick={close}>取消优化</Button>,
      <Button key="proceed" type="primary" icon={<ArrowRight size={16} />} iconPlacement="end"
        loading={saving} disabled={matching || !completed.requirements?.length} onClick={() => void proceed()}>前往优化</Button>,
    ]}>
    <p className={styles.matchIntro}>基础优化稿已生成。前往学习助手可继续补充岗位相关的项目经历。</p>
    {error && <Alert type="error" title={error} />}
    <JobMatchPanel requirements={completed.requirements} error={completed.matchError} attempt={matchAttempt}
      onRetry={onRetry} original={completed.original} optimized={completed.optimized} />
  </Modal>
}
