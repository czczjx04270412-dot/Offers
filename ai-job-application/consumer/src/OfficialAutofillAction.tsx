import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { autofillProfiles } from './autofillProfiles'
import { requestJobAction, type JobActionSelection, type JobActionResponse } from './jobActions'
import type { AutofillResumeChoice } from './autofillTypes'
import { resolveApplicationRoute } from './applicationRoutes'
import { applicationLaunchPath } from './officialApplicationAgent'
import EmailApplicationPanel from './EmailApplicationPanel'
import { useEmailApplicationBatch } from './useEmailApplicationBatch'
import styles from './JobSearch.module.less'

type Prepared = Extract<JobActionResponse, { status: 'form_draft' | 'email_ready' | 'manual_ready' }>

export default function OfficialAutofillAction({
  selection,
  disabled,
  selectedCount,
  onCancel,
  onApplied,
}: {
  selection: () => JobActionSelection
  disabled: boolean
  selectedCount: number
  onCancel: () => void
  onApplied: (ownerId: string, jobId: string) => void
}) {
  const [resumes, setResumes] = useState<AutofillResumeChoice[]>([])
  const [resumeId, setResumeId] = useState('')
  const [earliestStartDate, setEarliestStartDate] = useState('')
  const [ownerId, setOwnerId] = useState('')
  const navigate = useNavigate()
  const [prepared, setPrepared] = useState<{ key: string; batch: Prepared } | null>(null)
  const [pending, setPending] = useState(false)
  const [message, setMessage] = useState('')
  const submitting = useRef(false)
  const resumeSelect = useRef<HTMLSelectElement>(null)
  const operation = useRef({ key: '', id: '' })
  const mixedTask = useRef<{ operationId: string; tab: Window } | null>(null)
  const chosen = selection()
  const routes = chosen.jobs.map(job => resolveApplicationRoute(job.jobUrl))
  const hasEmail = routes.some(route => route.method === 'email')
  const needsDate = routes.some(route => route.method === 'email' && route.requiresEarliestStartDate)
  const resumeKey = JSON.stringify([ownerId, resumeId, resumes.find(item => item.id === resumeId)?.revision])
  const key = JSON.stringify([resumeKey, chosen.jobs, earliestStartDate])
  const currentKey = useRef(key)
  currentKey.current = key
  useEffect(() => () => { currentKey.current = '' }, [])
  const batch = prepared?.key === key ? prepared.batch : null
  const email = useEmailApplicationBatch(resumeKey, hasEmail, onApplied)
  const locked = pending || email.busy
  useEffect(() => {
    try {
      const provider = autofillProfiles()
      const refresh = () => {
        const next = provider.choices()
        setOwnerId(next.ownerId)
        setResumes(next.resumes)
        setResumeId((previous) =>
          next.resumes.some((item) => item.id === previous)
            ? previous
            : next.activeId ||
              (next.resumes.length === 1 ? next.resumes[0].id : ''),
        )
      }
      refresh()
      return provider.subscribe(refresh)
    } catch {
      setMessage('简历资料尚未就绪，请重新打开页面。')
    }
  }, [])

  async function prepare() {
    if (submitting.current || email.busy) return
    setMessage('')
    if (!selectedCount) { setMessage('请先勾选要投递的岗位。'); return }
    if (!resumeId && routes.some(route => route.method !== 'manual')) {
      setMessage(resumes.length ? '请选择一份用于填写的简历。' : '请先在工作台上传投递简历模板。')
      resumeSelect.current?.focus()
      return
    }
    if (operation.current.key !== key) operation.current = { key, id: crypto.randomUUID() }
    const previous = mixedTask.current
    if (previous?.operationId === operation.current.id && !previous.tab.closed) {
      previous.tab.focus()
      return
    }
    // Open during the catalog click so the current tab can retain its mail
    // attachment and explicit send button while the official form starts.
    const mixed = routes.some(route => route.method === 'form') && routes.some(route => route.method !== 'form')
    let taskTab = mixed ? window.open('about:blank', '_blank') : null
    if (taskTab) taskTab.opener = null
    submitting.current = true
    setPending(true)
    try {
      const result = await requestJobAction({ version: 1, action: 'apply', operationId: operation.current.id,
        selection: chosen, resumeVersionId: resumeId, earliestStartDate })
      if (currentKey.current !== key) return
      if (result.status === 'blocked') { setMessage(result.message); return }
      setMessage(result.message || '')
      if (result.status === 'form_draft') {
        if (result.session.ownerId !== ownerId || result.session.resumeId !== resumeId ||
          result.session.resumeRevision !== resumes.find(item => item.id === resumeId)?.revision)
          throw new Error('账号或简历版本已变更，请重新选择。')
        if (!mixed) {
          navigate(applicationLaunchPath(result.session, window))
          return
        }
        if (taskTab && !taskTab.closed) {
          taskTab.location.replace(applicationLaunchPath(result.session, taskTab))
          mixedTask.current = { operationId: result.operationId, tab: taskTab }
          taskTab = null
        } else setMessage([result.message, '官网任务标签页未打开。点击「进入官网填写任务」可在当前页启动。'].filter(Boolean).join(' '))
      }
      setPrepared({ key, batch: result })
    } catch (error) {
      if (currentKey.current === key) setMessage(error instanceof Error ? error.message : '投递准备失败，请重试。')
    } finally {
      taskTab?.close()
      submitting.current = false
      setPending(false)
    }
  }

  const emails = batch && 'emails' in batch ? batch.emails : []
  const sent = email.items.filter(item => item.receipt?.state === 'sent').length
  const failed = email.items.filter(item => item.receipt?.state === 'failed').length
  const unknown = email.items.filter(item => ['pending', 'unknown'].includes(item.receipt?.state || '')).length
  return <div className={styles.batchAction}>
    <div className={styles.batchControls}>
      <button type="button" className={styles.batchButton} disabled={disabled || locked} onClick={() => void prepare()}>一键投递</button>
      <span className={styles.selectionCount}>已选 {selectedCount} 个岗位</span>
      {selectedCount > 0 && <button type="button" className={styles.cancelSelection} disabled={locked} onClick={onCancel}>清空选择</button>}
      <label>填写简历 <select ref={resumeSelect} aria-label="填写简历" value={resumeId} disabled={locked} onChange={e => setResumeId(e.target.value)}>
        <option value="">{resumes.length ? '请选择简历模板' : '暂无投递简历模板'}</option>
        {resumes.map(item => <option key={item.id} value={item.id}>{item.title || '未命名简历'}</option>)}
      </select></label>
      <Link to={resumeId ? '/workspace/resumes?template=' + encodeURIComponent(resumeId) : '/workspace/resumes'} target="_blank" rel="noreferrer">
        {resumeId ? '核对投递模板' : resumes.length ? '管理投递简历模板' : '上传投递简历模板'}
      </Link>
    </div>
    {message && <p role="status">{message}</p>}
    {hasEmail && <EmailApplicationPanel key={resumeKey} batch={email} locked={locked}
      earliestStartDate={needsDate ? earliestStartDate : undefined} onEarliestStartDateChange={setEarliestStartDate} />}
    {(batch || email.message || email.items.length > 0) && <section aria-label="官网填写进度">
      {batch?.status === 'form_draft' && <Link to={'/agent-learning/chat/' + batch.session.sessionId}
        onClick={event => {
          if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
          event.preventDefault()
          const opened = mixedTask.current
          if (opened?.operationId === batch.operationId && !opened.tab.closed) opened.tab.focus()
          else if (opened?.operationId === batch.operationId) navigate('/agent-learning/chat/' + batch.session.sessionId)
          else navigate(applicationLaunchPath(batch.session, window))
        }}>进入官网填写任务（{batch.session.jobs.length} 个岗位）</Link>}
      {batch?.manualJobs?.map(job => <p key={job.jobId}>{job.company} · {job.title}　{job.reason} {job.href &&
        <a href={job.href} target="_blank" rel="noreferrer">打开投递入口</a>}</p>)}
      {emails && emails.length > 0 && <>
        {emails.map(item => <details key={item.job.jobId}><summary>{item.job.company} · {item.job.title}</summary>
          <p>{item.channel.recipient} · {item.subject}</p><p>{item.body}</p></details>)}
        <button type="button" disabled={locked} onClick={() => void email.send(emails)}>确认发送邮件</button>
      </>}
      {email.items.length > 0 && <p>邮箱已发送 {sent} 个，失败 {failed} 个，待确认 {unknown} 个。</p>}
      {email.items.map(item => item.receipt && <p key={item.application.job.jobId}>{item.application.job.company} · {item.receipt.message}</p>)}
      {email.message && <p role="status">{email.message}</p>}
      {email.busy && <button type="button" onClick={email.stop}>停止后续发送</button>}
      {failed > 0 && <button type="button" disabled={locked} onClick={() => void email.send(email.items.map(item => item.application), true)}>重试失败投递</button>}
      {unknown > 0 && <button type="button" disabled={locked} onClick={() => void email.query()}>查询发送结果</button>}
    </section>}
  </div>
}
