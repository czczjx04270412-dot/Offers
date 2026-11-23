import { useEffect, useRef, useState } from 'react'
import { Alert, Button, Input, Spin } from 'antd'
import { ArrowLeft, ArrowRight, Sparkles } from 'lucide-react'
import { Navigate, useNavigate, useParams } from 'react-router'
import { changedContent, contentFingerprint, optimizeResume } from '@resume/api/resume-optimization'
import { matchResume } from '@resume/api/resume-match'
import { createCareerTask } from '@learning/api/career'
import { createResumeSnapshot } from '@resume/api/resume-ai-document'
import store from '@/shared/store'
import { useAppDispatch, useAppSelector } from '@/shared/store/hooks'
import { replaceResume, setActiveResume, setActiveSection } from '@resume/store/resumeStore'
import { confirmOptimization, resetOptimizationResult, setOptimizationJob, setOptimizationMatch, setOptimizationResult, type CompletedOptimization } from '@resume/store/optimizationStore'
import JobMatchDialog from '@resume/pages/JobMatchDialog'
import OptimizationReview from '@resume/pages/OptimizationReview'
import PreviewPanel from '@resume/components/PreviewPanel'
import { measureResumeLayout } from '@resume/lib/download-resume-pdf'
import { ResumePdfOverflowError } from '@resume/lib/resume-export'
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
  const [openingGeneral, setOpeningGeneral] = useState(false)
  const [matchAttempt, setMatchAttempt] = useState<number | null>(null)
  const [matchOpen, setMatchOpen] = useState(false)
  const [error, setError] = useState('')
  const generation = useRef<AbortController | null>(null)
  const analysis = useRef<AbortController | null>(null)
  const generalHandoff = useRef<AbortController | null>(null)
  useEffect(() => {
    if (resume) dispatch(setActiveResume(id))
    return () => { generation.current?.abort(); analysis.current?.abort(); generalHandoff.current?.abort() }
  }, [id, dispatch, !!resume])

  const analyze = async (result: CompletedOptimization) => {
    analysis.current?.abort()
    const request = new AbortController()
    analysis.current = request
    setMatchAttempt(0)
    const jd = jobDescription.trim()
    const isCurrent = () => {
      const current = store.getState().optimization.sessions[id]
      return analysis.current === request && !request.signal.aborted && current?.completed?.result === result.result
        && current.jobDescription.trim() === jd
    }
    try {
      const requirements = await matchResume(result.original, result.optimized, jd, request.signal, attempt => {
        if (isCurrent()) setMatchAttempt(attempt)
      })
      if (isCurrent()) dispatch(setOptimizationMatch({ id, requirements }))
    } catch (failure) {
      if (isCurrent()) dispatch(setOptimizationMatch({ id, error: failure instanceof Error ? failure.message : '岗位匹配暂未完成，请重试。' }))
    } finally {
      if (analysis.current === request) {
        analysis.current = null
        setMatchAttempt(null)
      }
    }
  }
  useEffect(() => {
    if (matchOpen && completed && !completed.requirements && !completed.matchError && !analysis.current) void analyze(completed)
  }, [completed, matchOpen])

  if (!resume) return <Navigate to="/resume" replace />

  const cancel = () => {
    generation.current?.abort(); analysis.current?.abort()
    navigate(`/resume/${id}`)
  }
  const openGeneral = async () => {
    if (generation.current || generalHandoff.current) return
    const request = new AbortController()
    generalHandoff.current = request
    setOpeningGeneral(true)
    setError('')
    try {
      const current = structuredClone(resume)
      const layout = await measureResumeLayout(current, request.signal)
      const snapshot = createResumeSnapshot(current)
      const task = await createCareerTask({
        mode: 'general', resume: current, layout, document: snapshot.document,
        targets: [...snapshot.targets].map(([blockId, { section, itemId, customSectionId, text }]) =>
          ({ blockId, section, itemId, customSectionId, text })),
      }, request.signal)
      request.signal.throwIfAborted()
      if (!task.sessionUuid) throw new Error('项目会话尚未准备好，请再试一次。')
      navigate(`/agent-learning/chat/${encodeURIComponent(task.sessionUuid)}`)
    } catch (failure) {
      if (!request.signal.aborted) setError(failure instanceof Error ? failure.message : '暂时无法开启通用简历优化，请重试。')
    } finally {
      if (generalHandoff.current === request) {
        generalHandoff.current = null
        setOpeningGeneral(false)
      }
    }
  }
  const closeMatch = () => {
    analysis.current?.abort()
    analysis.current = null
    setMatchAttempt(null)
    setMatchOpen(false)
  }
  const submit = async () => {
    if (generation.current || generalHandoff.current) return
    const jd = jobDescription.trim()
    if (jd.length < 10) { setError('请填写完整的岗位职责或任职要求，至少 10 个字。'); return }
    const request = new AbortController()
    generation.current = request
    const original = structuredClone(resume)
    const fingerprint = contentFingerprint(original)
    setBusy(true); setError('')
    try {
      const layout = await measureResumeLayout(original, request.signal)
      let result = await optimizeResume(original, jd, request.signal, layout)
      let optimized = changedContent(original, result.changes)
      let verifiedLayout
      try {
        verifiedLayout = result.changes.length ? await measureResumeLayout(optimized, request.signal) : layout
      } catch (failure) {
        if (!(failure instanceof ResumePdfOverflowError) || !layout.extraChars) throw failure
        result = await optimizeResume(original, jd, request.signal, { ...layout, extraChars: 0 })
        optimized = changedContent(original, result.changes)
        verifiedLayout = result.changes.length ? await measureResumeLayout(optimized, request.signal) : layout
      }
      request.signal.throwIfAborted()
      const state = store.getState()
      if (state.optimization.sessions[id]?.jobDescription.trim() !== jd) throw new Error('岗位要求已变化，请按当前内容重新优化。')
      const current = state.resume.resumes.find(item => item.id === id)
      if (!current || contentFingerprint(current) !== fingerprint) throw new Error('简历内容已变化，请基于当前内容重新优化。')
      dispatch(setOptimizationResult({ id, completed: { original, optimized, layout: verifiedLayout, result, confirmed: false } }))
      setMatchOpen(true)
    } catch (failure) {
      if (!request.signal.aborted) setError(failure instanceof Error ? failure.message : '优化未完成，请重试。')
    } finally {
      if (generation.current === request) {
        generation.current = null
        setBusy(false)
      }
    }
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
        <div className={styles.generalEntry}>
          <Button disabled={busy} loading={openingGeneral} onClick={() => void openGeneral()}>通用简历优化</Button>
          <p>还没有确定岗位？从现有经历出发，按求职方向优化简历。</p>
        </div>
      </section>
      <section className={styles.resumeColumn} aria-label="简历内容">
        {completed ? <OptimizationReview completed={completed} /> : <>
          <div className={styles.panelHeading}><h2>当前简历</h2><span>以当前版式核对两页空间后，再优化正文</span></div>
          {busy && <div className={styles.generationStatus} role="status"><Spin size="small" /><span>正在逐段核对与优化，请稍候……</span></div>}
          <div className={styles.resultPreview}><PreviewPanel resume={resume} printing /></div>
        </>}
      </section>
    </div>
    <footer className={styles.footer}>
      <p>{completed ? '确认后应用优化内容，模板、颜色和间距可继续调整。' : '请核对生成内容是否符合真实经历，编辑完成后及时导出。'}</p>
      <div>{completed ? <>
        <Button size="large" onClick={() => setMatchOpen(true)}>查看岗位匹配</Button>
        <Button type="primary" size="large" onClick={confirm}>确认并调整样式<ArrowRight size={16} /></Button>
      </> : <>
        <Button onClick={cancel}>{busy ? '取消优化' : '返回编辑器'}</Button>
        <Button type="primary" size="large" icon={<Sparkles size={16} />} disabled={openingGeneral} loading={busy} onClick={() => void submit()}>{busy ? '正在优化' : '开始优化'}</Button>
      </>}</div>
    </footer>
    {completed && <JobMatchDialog open={matchOpen} completed={completed} jobDescription={jobDescription} matchAttempt={matchAttempt}
      onRetry={() => void analyze(completed)} onClose={closeMatch} />}
  </section>
}
