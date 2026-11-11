import { useEffect, useRef, useState } from 'react'
import { Alert, Button, Input, Spin } from 'antd'
import { ArrowLeft, ArrowRight, Sparkles } from 'lucide-react'
import { Navigate, useNavigate, useParams } from 'react-router'
import { changedContent, contentFingerprint, optimizeResume } from '@resume/api/resume-optimization'
import { matchResume } from '@resume/api/resume-match'
import store from '@/shared/store'
import { useAppDispatch, useAppSelector } from '@/shared/store/hooks'
import { replaceResume, setActiveResume, setActiveSection } from '@resume/store/resumeStore'
import { confirmOptimization, resetOptimizationResult, setOptimizationJob, setOptimizationMatch, setOptimizationResult, type CompletedOptimization } from '@resume/store/optimizationStore'
import JobMatchPanel from '@resume/pages/JobMatchPanel'
import OptimizationReview from '@resume/pages/OptimizationReview'
import PreviewPanel from '@resume/components/PreviewPanel'
import styles from '@resume/pages/OptimizePage.module.less'

export default function OptimizePage() {
  const { id = '' } = useParams()
  const navigate = useNavigate()
  const dispatch = useAppDispatch()
  const resume = useAppSelector(state => state.resume.resumes.find(item => item.id === id))
  const session = useAppSelector(state => state.optimization.sessions[id])
  const completed = session?.completed
  const jobDescription = session?.jobDescription || ''
  const [busy, setBusy] = useState(false)
  const [matching, setMatching] = useState(false)
  const [error, setError] = useState('')
  const generation = useRef<AbortController | null>(null)
  const analysis = useRef<AbortController | null>(null)
  useEffect(() => {
    if (resume) dispatch(setActiveResume(id))
    return () => { generation.current?.abort(); analysis.current?.abort() }
  }, [id, dispatch, !!resume])

  const analyze = async (result: CompletedOptimization) => {
    analysis.current?.abort()
    const request = new AbortController()
    analysis.current = request
    setMatching(true)
    try {
      const requirements = await matchResume(result.original, result.optimized, jobDescription, request.signal)
      request.signal.throwIfAborted()
      if (store.getState().optimization.sessions[id]?.completed?.original.updatedAt !== result.original.updatedAt) return
      dispatch(setOptimizationMatch({ id, requirements }))
    } catch (failure) {
      if (!request.signal.aborted) dispatch(setOptimizationMatch({ id, error: failure instanceof Error ? failure.message : '岗位匹配暂未完成，请重试。' }))
    } finally { if (analysis.current === request) setMatching(false) }
  }
  useEffect(() => {
    if (completed && !completed.requirements && !completed.matchError && !analysis.current) void analyze(completed)
  }, [completed])

  if (!resume) return <Navigate to="/resume" replace />

  const cancel = () => {
    generation.current?.abort(); analysis.current?.abort()
    navigate(`/resume/${id}`)
  }
  const submit = async () => {
    if (busy) return
    const jd = jobDescription.trim()
    if (jd.length < 10) { setError('请填写完整的岗位职责或任职要求，至少 10 个字。'); return }
    const request = new AbortController()
    generation.current = request
    const original = structuredClone(resume)
    const fingerprint = contentFingerprint(original)
    setBusy(true); setError('')
    try {
      const result = await optimizeResume(original, jd, request.signal)
      request.signal.throwIfAborted()
      const current = store.getState().resume.resumes.find(item => item.id === id)
      if (!current || contentFingerprint(current) !== fingerprint) throw new Error('简历内容已变化，请基于当前内容重新优化。')
      dispatch(setOptimizationResult({ id, completed: { original, optimized: changedContent(original, result.changes), result, confirmed: false } }))
    } catch (failure) {
      if (!request.signal.aborted) setError(failure instanceof Error ? failure.message : '优化未完成，请重试。')
    } finally { if (generation.current === request) setBusy(false) }
  }
  const confirm = () => {
    if (!completed) return
    const current = store.getState().resume.resumes.find(item => item.id === id)
    if (!current || contentFingerprint(current) !== contentFingerprint(completed.confirmed ? completed.optimized : completed.original)) {
      setError('编辑器中的简历已变化，这份结果不能覆盖当前内容。请基于最新内容重新优化。')
      return
    }
    if (!completed.confirmed) {
      dispatch(replaceResume(changedContent(current, completed.result.changes)))
      const first = completed.result.changes[0]
      if (first) dispatch(setActiveSection(first.customSectionId || first.section))
      dispatch(confirmOptimization(id))
    }
    navigate(`/resume/${id}`)
  }
  return <section className={styles.page} data-testid="optimization-page" aria-label="简历优化页面">
    <header className={styles.header}>
      <div><button className={styles.back} type="button" onClick={cancel}><ArrowLeft size={16} />返回编辑器</button>
        <h1>{completed ? '简历优化结果' : 'AI 简历优化'}</h1>
        <p>{completed ? '对照岗位要求核对内容，确认后返回编辑器调整样式。' : '粘贴岗位要求，结合你的真实经历优化简历。'}</p>
      </div>
      <span className={styles.documentName}>{resume.title}</span>
    </header>
    {error && <div className={styles.pageError}><Alert type="error" showIcon title={error} />
      {completed && <Button onClick={() => { dispatch(resetOptimizationResult(id)); setError('') }}>基于当前简历重新开始</Button>}</div>}
    <div className={styles.columns}>
      <section className={styles.jobColumn} aria-label="岗位信息">
        <div className={styles.panelHeading}><h2>岗位信息</h2><span>本次分析使用的招聘原文</span></div>
        {completed ? <pre className={styles.jobText}>{jobDescription}</pre> : <div className={styles.jobForm}>
          <label htmlFor="resume-job-description">岗位要求</label>
          <Input.TextArea id="resume-job-description" value={jobDescription} onChange={event => dispatch(setOptimizationJob({ id, text: event.target.value }))}
            rows={18} maxLength={12000} showCount disabled={busy} placeholder="粘贴招聘信息中的岗位职责、任职要求……" />
          <p>尽量粘贴完整 JD，保留学历、技能和经历要求。</p>
        </div>}
      </section>
      <section className={styles.analysisColumn} aria-label="岗位匹配">
        <JobMatchPanel requirements={completed?.requirements} error={completed?.matchError} busy={matching}
          onRetry={() => completed && void analyze(completed)} original={completed?.original || resume} optimized={completed?.optimized || resume} />
      </section>
      <section className={styles.resumeColumn} aria-label="简历内容">
        {completed ? <OptimizationReview completed={completed} /> : <>
          <div className={styles.panelHeading}><h2>当前简历</h2><span>优化将基于这份内容生成</span></div>
          {busy && <div className={styles.generationStatus} role="status"><Spin size="small" /><span>正在逐段核对与优化，请稍候……</span></div>}
          <div className={styles.resultPreview}><PreviewPanel resume={resume} printing /></div>
        </>}
      </section>
    </div>
    <footer className={styles.footer}>
      <p>{completed ? '确认后应用优化内容，模板、颜色和间距可继续调整。' : '请核对生成内容是否符合真实经历，编辑完成后及时导出。'}</p>
      <div>{completed ? <Button type="primary" size="large" onClick={confirm}>确认并调整样式<ArrowRight size={16} /></Button> : <>
        <Button onClick={cancel}>{busy ? '取消优化' : '返回编辑器'}</Button>
        <Button type="primary" size="large" icon={<Sparkles size={16} />} loading={busy} onClick={() => void submit()}>{busy ? '正在优化' : '开始优化'}</Button>
      </>}</div>
    </footer>
  </section>
}
