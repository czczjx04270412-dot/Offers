import { useCallback, useEffect, useImperativeHandle, useRef, useState, useSyncExternalStore, type Ref } from 'react'
import { Link } from 'react-router'
import { ArrowLeftOutlined, CheckOutlined, ClockCircleOutlined, PauseCircleOutlined, RightOutlined } from '@ant-design/icons'
import ChatWaiting from '@learning/pages/Chat/components/ChatWaiting'
import ApplicationMaterialChoices from './ApplicationMaterialChoices'
import { autofillProfiles } from './autofillProfiles'
import { AutofillBindingLostError, currentAutofillTaskId, supportsAutomaticResume } from './autofillClient'
import { applicationJobReceipt, applyApplicationMaterials, canResumeApplicationMonitoring, confirmExperienceMatch, resumeApplicationMonitoring, consumeApplicationLaunch, focusApplication, readApplicationSession, refreshApplicationSession, respondToApplication,
  retryApplicationSession, startApplicationSession, stopApplication, type ApplicationActivityEntry, type ApplicationProgressDetails, type ApplicationSession } from './officialApplicationAgent'
import type { ApplicationAnswer, ApplicationFieldAnswer, ApplicationPrompt, AutofillJobResult } from './autofillTypes'
import { useApplicationFieldSuggestions } from './useApplicationFieldSuggestions'
import type { ChatApplicationCommand, ChatApplicationResult } from '@learning/types/chat'
import { executeApplicationChatCommand } from './officialApplicationChatCommand'
import styles from './OfficialApplicationTask.module.less'

export const officialJobAnchor = (sessionId: string, jobId: string) => `official-job-${sessionId}-${jobId}`
export type OfficialApplicationControls = { execute: (command: ChatApplicationCommand) => Promise<ChatApplicationResult[]> }

const labels: Record<AutofillJobResult['state'], string> = {
  queued: '排队中', opening: '正在打开官网', waiting_form: '等候表单', waiting_login: '待验证',
  filling: '填写中', needs_attention: '待补资料', filled: '已填写，待提交', submitted: '已投递',
  failed: '填写失败', cancelled: '已停止',
}
const stepLabels: Record<ApplicationProgressDetails['step'], string> = {
  queued: '等待执行', open_website: '打开官网', check_login: '检查登录',
  read_form: '读取表单', fill_form: '填写表单', review_form: '核对表单',
  verify_receipt: '核对回执', complete: '处理结束',
}
const pauseLabels: Record<NonNullable<ApplicationProgressDetails['pauseReason']>, string> = {
  login_required: '待登录', verification_required: '待验证码', missing_info: '待补资料',
  confirmation_required: '待确认提交', manual_review_required: '需人工核对',
  technical_blocker: '技术卡点', receipt_unconfirmed: '待核对',
}
const pauseExplanation: Record<NonNullable<ApplicationProgressDetails['pauseReason']>, string> = {
  login_required: '官网要求登录。完成登录后，此岗位可以继续检查表单。',
  verification_required: '官网要求验证。完成对应岗位卡的验证后，助手会继续读取官网。',
  missing_info: '官网有待补字段。补齐资料后，助手会重新核对表单。',
  confirmation_required: '表单已经填写，等待你确认是否提交这个岗位。',
  manual_review_required: '需要在官网核对当前页面，才能确认能否继续。',
  technical_blocker: '官网表单的回读结果未通过，需要进一步核对。',
  receipt_unconfirmed: '提交结果待核对。拿到官网成功回执后才会标记为已投递。',
}
const educationFieldLabels: Record<string, string> = {
  school: '学校', major: '专业', degree: '学历', startDate: '入学时间', endDate: '毕业时间',
}
const decisionSteps = { start: '核对所选岗位', navigation: '判断如何继续读取官网', form: '判断表单可否填写', verification: '判断验证方式',
  technical: '判断是否需要协助', review: '核对提交条件' }
const decisionExplanations = { open_job: '打开所选岗位的官网。', inspect_page: '读取当前官网页面。', enter_form: '进入官网申请表。',
  read_fields: '读取官网表单标记的必填字段。',
  fill: '可以填写并回读表单。', await_user: '等待你完成官网验证。',
  prepare_verification: '准备官网登录信息，等待你确认验证。',
  use_auxiliary: '请辅助模型诊断这一个技术卡点。', prepare_confirmation: '可以请你核对并确认提交。',
  retry_read: '重新读取官网。', manual: '请在官网核对这一步。' }
const navigationReasons = { job_detail: '官网返回同一岗位详情', intermediate_redirect: '官网停在同站跳转页',
  loading_timeout: '官网页面加载超时', form_unrecognized: '申请页暂未识别到表单', read_error: '浏览器助手读取官网出错' }
const existingApplicationMessage = '官网显示该岗位已有投递记录。'
const verificationStages = {
  challenge: '请前往官网完成安全验证。',
  challenge_closed: '官网已关闭安全验证，请检查官网提示。',
  sms_sent: '官网已发送短信，请填写收到的验证码。',
  code_error: '官网提示验证码有误，请核对后重试。',
  ready: '官网验证已就绪。',
}
const verificationLabels = {
  challenge: '待官网验证', challenge_closed: '验证已关闭', sms_sent: '待输入验证码', code_error: '验证码有误', ready: '待验证码',
}
const pageIssues = { page_closed: '官网标签页已关闭', wrong_destination: '当前页面已离开所选岗位', read_error: '浏览器助手读取官网失败',
  submission_rejected: '官网提示提交失败，请查看该岗位的官网提示。' }
const contactLabels = { verified: '已在官网核对简历联系方式', user_edit: '已保留你在官网填写的联系方式',
  country_required: '官网未确认区号，请核对国家或地区', missing: '简历缺少该登录方式的联系方式', unconfirmed: '官网尚未确认填写结果' }
function displayTime(at: number) {
  const date = new Date(at)
  return date.toDateString() === new Date().toDateString()
    ? date.toLocaleTimeString('zh-CN', { hour12: false }) : date.toLocaleString('zh-CN', { hour12: false })
}
const staleObservation = (at: number | undefined) => !!at && Date.now() - at > 90_000
type Update = Awaited<ReturnType<typeof refreshApplicationSession>>
type Action = (session: ApplicationSession) => Promise<Update>

function ActivityTimeline({ entries, singleJob, calls }: { entries: ApplicationActivityEntry[]; singleJob: boolean; calls: NonNullable<ApplicationSession['modelCalls']> }) {
  return <details className={styles.activity} open={singleJob}>
    <summary>执行记录 <span>{entries.length} 条</span></summary>
    <ol aria-label="执行步骤">{entries.map((entry, index) => {
      const current = index === entries.length - 1
      const requests = calls.filter(call => call.version === entry.version)
      const finished = ['submitted', 'failed', 'cancelled'].includes(entry.state)
      const confirmed = entry.state === 'submitted'
      const readRetry = entry.readRetries && entry.readRetries > (entries[index - 1]?.attempt === entry.attempt ? entries[index - 1]?.readRetries ?? 0 : 0)
      const title = confirmed ? (entry.receiptSource === 'job_detail' ? '核对官网已有投递' : '核对官网回执') :
        readRetry ? `重试读取官网（${entry.readRetries}/3）` : entry.agent ? decisionSteps[entry.agent.phase] :
        entry.step && entry.step !== 'complete' ? stepLabels[entry.step] : labels[entry.state]
      const navigation = entry.agent?.navigation?.reason
      const issue = entry.pageIssue || entry.reconnecting || entry.contactStatus === 'unconfirmed' || entry.contactStatus === 'country_required' ||
        requests.some(call => call.status === 'unavailable') || entry.state === 'failed' || entry.pauseReason === 'technical_blocker' || entry.agent?.verificationStage === 'code_error' ||
        navigation === 'loading_timeout' || navigation === 'read_error' || navigation === 'form_unrecognized'
      const verifying = entry.pauseReason === 'verification_required' || entry.pauseReason === 'login_required'
      const status = finished ? (confirmed ? '已完成' : labels[entry.state]) : issue ? '遇到问题' :
        entry.pauseReason === 'receipt_unconfirmed' ? '等待官网回执' : entry.pauseReason ? pauseLabels[entry.pauseReason] : entry.agent?.result ? '已判断' :
        current ? (entry.step === 'queued' ? '排队中' : '进行中') : '已记录'
      const decision = entry.agent?.result
      const explanation = confirmed ? (entry.receiptSource === 'job_detail' ? existingApplicationMessage : '已收到官网成功回执，此岗位已投递。') :
        decision ? `${decision.source === 'main' ? '主模型' : '表单规则'} · ${decisionExplanations[decision.action]}` :
        entry.agent ? '正在判断下一步。' :
        entry.pauseReason ? pauseExplanation[entry.pauseReason] : labels[entry.state]
      return <li key={entry.version} data-tone={issue ? 'error' : verifying ? 'verification' : undefined}>
        <details>
          <summary>
            {confirmed ? <CheckOutlined className={styles.completed} /> :
              entry.pauseReason ? <PauseCircleOutlined /> : <ClockCircleOutlined />}
            <span>{title}</span><span className={styles.activityState}>{status}</span><RightOutlined className={styles.chevron} />
          </summary>
          <div className={styles.activityDetail}>
            <p>{explanation}</p>
            {entry.pageIssue && <p>{pageIssues[entry.pageIssue]}</p>}
            {entry.reconnecting && <p>正在重连主模型。</p>}
            {entry.contactStatus && <p>{contactLabels[entry.contactStatus]}</p>}
            {requests.map((call, i) => <p key={i}>{call.kind === 'fields' ? '字段匹配' : '步骤判断'} · {call.model} · {call.status === 'unavailable' ? '所选型号不可用' : '已发起请求'}</p>)}
            {entry.agent?.verificationStage && <p>{verificationStages[entry.agent.verificationStage]}</p>}
            {entry.agent?.navigation && <p>{navigationReasons[entry.agent.navigation.reason]} · 已重读 {entry.agent.navigation.readRetries}/3 次
              {entry.agent.navigation.receiptRead === 'not_visible' && ' · 当前页未识别到回执'}
              {entry.agent.navigation.receiptRead === 'unavailable' && ' · 本次回执读取未完成'}</p>}
            {entry.assistantVersion && <p>浏览器助手 {entry.assistantVersion}</p>}
            {entry.attempts?.includes('auxiliary_attempted') && <p>已尝试一次辅助处理，结果以官网回读为准。</p>}
          </div>
        </details>
      </li>
    })}</ol>
  </details>
}

function PromptCard({ prompt, disabled, answer, drafts = [], contactPending }: {
  prompt: ApplicationPrompt; disabled: boolean; answer: (value: ApplicationAnswer) => void; drafts?: ApplicationFieldAnswer[]; contactPending?: boolean
}) {
  const [value, setValue] = useState('')
  const [fields, setFields] = useState<Record<string, string>>({})
  if (prompt.kind === 'confirm_submit') return <button disabled={disabled} onClick={() => answer({ action: 'submit' })}>确认提交该岗位</button>
  if (prompt.kind === 'field' && prompt.questions?.length) {
    const answers = prompt.questions.flatMap((question, index) => {
      const content = fields[JSON.stringify(question)]?.trim()
      return content ? [{ index, value: content }] : []
    })
    const update = (key: string, content: string) => setFields(before => ({ ...before, [key]: content }))
    return <form onSubmit={event => {
      event.preventDefault()
      if (!disabled && answers.length) answer({ action: 'answer_fields', answers })
    }}>
      <small>{prompt.origin}</small>
      <p>请补充以下信息</p>
      {prompt.questions.map((question, index) => {
        const key = JSON.stringify(question)
        const content = fields[key] ?? ''
        const draft = drafts.find(item => item.index === index)
        return <div key={key}>
          <label>{question.label} {question.type === 'select' ?
            <select disabled={disabled} value={content} onChange={event => update(key, event.target.value)}>
              <option value="">请选择</option>{question.options.map(option => <option key={option}>{option}</option>)}
            </select> : question.type === 'textarea' ?
            <textarea disabled={disabled} maxLength={2000} value={content} onChange={event => update(key, event.target.value)} /> :
            <input disabled={disabled} type={question.type} maxLength={2000} autoComplete="off" value={content}
              onChange={event => update(key, event.target.value)} />}</label>
          {draft && <div><p>AI 草稿，提交前请核对</p><p>{draft.value}</p>
            <button disabled={disabled} type="button" onClick={() => update(key, draft.value)}>使用草稿</button></div>}
        </div>
      })}
      <button disabled={disabled || !answers.length}>填写已回答项</button>
    </form>
  }
  const code = prompt.kind === 'verification'
  return <form onSubmit={event => {
    event.preventDefault()
    if (disabled || !value.trim() || (code && !prompt.canVerify)) return
    answer({ action: code ? 'verify' : 'answer', value: value.trim() })
    setValue('')
  }}>
    <small>{prompt.origin}</small>
    {code && prompt.stage && (prompt.stage !== 'ready' || !contactPending && !prompt.needsConsent) &&
      <p role="status">{verificationStages[prompt.stage]}</p>}
    {code && prompt.needsConsent && <p>请先在官网确认隐私声明。</p>}
    {code && prompt.canRequestCode && <button disabled={disabled || prompt.needsConsent} type="button" onClick={() => answer({ action: 'request_code' })}>获取验证码</button>}
    {(!code || prompt.canVerify) && <><label>{prompt.label} {prompt.kind === 'field' && prompt.options.length ?
      <select disabled={disabled} value={value} onChange={e => setValue(e.target.value)}><option value="">请选择</option>
        {prompt.options.map(option => <option key={option}>{option}</option>)}</select> :
      <input disabled={disabled} type={code ? 'password' : 'text'} autoComplete="off" value={value} onChange={e => setValue(e.target.value)} />}</label>
      <button disabled={disabled || !value.trim() || (code && prompt.needsConsent)}>{code ? '提交验证码' : '填写此项'}</button></>}
  </form>
}

function Task({ id, controls }: { id: string; controls?: Ref<OfficialApplicationControls> }) {
  const [session, setSession] = useState<ApplicationSession>()
  const [live, setLive] = useState<Update['status']>()
  const [error, setError] = useState('')
  const [readError, setReadError] = useState('')
  const [bindingLost, setBindingLost] = useState(false)
  const [busy, setBusy] = useState(false)
  const [reload, setReload] = useState(0)
  const [checkingReceipt, setCheckingReceipt] = useState<string>()
  const generation = useRef(0)
  const locked = useRef(false)
  const statusRead = useRef({ inFlight: false, dirty: false, lastReadAt: 0 })
  const reportProblem = useCallback((problem: unknown) => {
    if (problem instanceof AutofillBindingLostError) {
      setLive(undefined)
      setBindingLost(true)
    } else setError(problem instanceof Error ? problem.message : '进度读取失败，请重试。')
  }, [])
  const runFor = useCallback(async (current: ApplicationSession, action: Action, submittingJobId?: string) => {
    if (locked.current) return
    locked.current = true
    const version = ++generation.current
    setBusy(true); setError(''); setBindingLost(false)
    if (submittingJobId) setCheckingReceipt(submittingJobId)
    try {
      const result = await action(current)
      if (version !== generation.current) return
      setSession(result.session); setLive(result.status); setReadError('')
      setCheckingReceipt(undefined)
    } catch (problem) {
      if (version === generation.current) reportProblem(problem)
    } finally {
      locked.current = false
      if (version === generation.current) setBusy(false)
    }
  }, [reportProblem])
  useEffect(() => {
    let active = true
    readApplicationSession(id).then(result => {
      if (!active) return
      setSession(result)
      setReadError('')
      if (consumeApplicationLaunch(result)) void runFor(result, startApplicationSession)
    })
      .catch(problem => { if (active) setError(problem.message) })
    return () => { active = false; generation.current++ }
  }, [id, reload, runFor])

  const bound = !!session && currentAutofillTaskId() === session.operationId
  const canResume = !!session && !bound && canResumeApplicationMonitoring(session.progress)
  const readOnlyRunning = !bound && session?.progress?.state === 'running'
  const oldAssistant = /^0\.13\.(\d+)$/.exec(live?.assistantVersion ?? '')
  const needsExperienceUpdate = bound && live?.state === 'running' && !!oldAssistant && Number(oldAssistant[1]) < 55 &&
    live.jobs.some(job => job.state === 'needs_attention') && !live.jobs.some(job => job.pendingSubmission)
  const operationId = session?.operationId
  useEffect(() => {
    if (!needsExperienceUpdate || !operationId) return
    // PING lets the installed development extension apply a packaged update once idle.
    const check = () => { void supportsAutomaticResume(operationId).catch(() => {}) }
    check()
    const timer = setInterval(check, 15000)
    return () => clearInterval(timer)
  }, [needsExperienceUpdate, operationId])
  useEffect(() => {
    if (!readOnlyRunning) return
    let disposed = false
    let timer = setTimeout(poll, 1500)
    async function poll() {
      try {
        const updated = await readApplicationSession(id)
        if (disposed) return
        setSession(updated); setReadError('')
      } catch (problem) {
        if (!disposed) setReadError(problem instanceof Error ? problem.message : '无法同步投递进度，正在重连。')
      }
      if (!disposed) timer = setTimeout(poll, 1500)
    }
    return () => { disposed = true; clearTimeout(timer) }
  }, [id, readOnlyRunning, reload, reportProblem])
  const awaitingLoginCard = live?.jobs.some(job => job.state === 'opening' ||
    (job.state === 'waiting_login' && (job.prompt?.kind !== 'verification' || job.prompt.needsConsent)))
  const statusPollDelay = awaitingLoginCard || (live?.state === 'running' && live.jobs.every(job => job.state === 'queued')) ? 450 : 1500
  useEffect(() => {
    if (!session || !bound || (live && live.state !== 'running' && !live.watchingSubmission && !live.syncFailed)) return
    const current = session
    let disposed = false
    let timer: ReturnType<typeof setTimeout>
    const read = statusRead.current
    const notificationDelay = () => Math.max(60, 350 - (performance.now() - read.lastReadAt))
    function onProgress(event: Event) {
      if (event.target !== window || (event as CustomEvent<{ taskId?: string }>).detail?.taskId !== current.operationId ||
        currentAutofillTaskId() !== current.operationId || read.dirty) return
      read.dirty = true
      if (!read.inFlight && !locked.current) {
        clearTimeout(timer)
        timer = setTimeout(poll, notificationDelay())
      }
    }
    async function poll() {
      const version = generation.current
      if (!locked.current && !read.inFlight) {
        read.inFlight = true
        read.dirty = false
        read.lastReadAt = performance.now()
        try {
          const update = await refreshApplicationSession(current)
          if (disposed || version !== generation.current) return
          setSession(update.session)
          setLive(update.status)
          setCheckingReceipt(undefined)
          setReadError('')
          if (update.status.state !== 'running' && !update.status.watchingSubmission && !update.status.syncFailed) return
        } catch (problem) {
          if (disposed || version !== generation.current) return
          if (problem instanceof AutofillBindingLostError) { reportProblem(problem); return }
          setReadError(problem instanceof Error ? problem.message : '浏览器助手连接异常，正在重试。')
        } finally { read.inFlight = false }
      }
      if (!disposed) timer = setTimeout(poll, read.dirty && !read.inFlight && !locked.current ? notificationDelay() : statusPollDelay)
    }
    timer = setTimeout(poll, read.dirty ? notificationDelay() : live ? statusPollDelay : 0)
    if (live?.backgroundAgent) window.addEventListener('knowvia-application-progress', onProgress)
    return () => {
      disposed = true
      clearTimeout(timer)
      window.removeEventListener('knowvia-application-progress', onProgress)
    }
  }, [session, bound, live, reload, reportProblem, statusPollDelay])

  function run(action: Action, submittingJobId?: string) {
    if (session) return runFor(session, action, submittingJobId)
  }
  function retry(jobIds: string[]) {
    if (!session) { setError('正在读取投递任务，请稍后重试。'); return }
    void run(current => retryApplicationSession(current, jobIds))
  }
  useImperativeHandle(controls, () => ({
    async execute(command) {
      if (!session || locked.current) return command.jobIds.map(jobId => ({ jobId, status: session ? 'busy' : 'unavailable' }))
      const results = command.jobIds.map((jobId): ChatApplicationResult => ({ jobId, status: 'not_run' }))
      await runFor(session, current => executeApplicationChatCommand(current, command, results))
      return results
    },
  }))

  const resume = autofillProfiles().choices().resumes.find(item => item.id === session?.resumeId)
  const currentRevision = !!session && resume?.revision === session.resumeRevision
  const started = !!(live || session?.progress)
  const autoAttempt = useRef('')
  useEffect(() => {
    if (bound) { autoAttempt.current = ''; return }
    if (!session || !canResume || !currentRevision || locked.current) return
    const current = session
    let disposed = false
    const recover = async () => {
      if (autoAttempt.current === current.operationId || locked.current) return
      if (!await supportsAutomaticResume(current.operationId).catch(() => false) || disposed || locked.current) return
      autoAttempt.current = current.operationId
      await runFor(current, resumeApplicationMonitoring)
    }
    void recover()
    return () => { disposed = true }
  }, [session, canResume, bound, currentRevision, runFor])
  const { drafts, applying, cancelSuggestions } = useApplicationFieldSuggestions(session, live, bound && currentRevision && !busy && !error)
  const activity = new Map(session?.activity?.map(item => [item.jobId, item.entries]))
  const rows = session?.jobs.map((job, i) => ({ job, row: live?.jobs[i], saved: session.progress?.jobs[i], entries: activity.get(job.jobId) }))
    .sort((a, b) => Number(applicationJobReceipt(a.saved, a.row) === 'confirmed') - Number(applicationJobReceipt(b.saved, b.row) === 'confirmed'))

  return <section className={styles.task} aria-label="官网填写进度">
    <header className={styles.header}>
      <Link className={styles.back} to="/applications?source=catalog"><ArrowLeftOutlined /> 返回岗位列表</Link>
      <h2>官网投递任务</h2>
    </header>
    {(error || readError || live?.syncFailed) && <div className={styles.notice} role="alert">{error || readError || '浏览器助手未能同步进度，正在重试。'}
      <button className={styles.control} disabled={busy} onClick={() => { setError(''); setReload(n => n + 1) }}>重新读取</button>
    </div>}
    {session && rows ? <>
      <p className={styles.selection}>已选 {session.jobs.length} 个岗位{resume && <> · 简历 {resume.title}</>}</p>
      <div className={styles.intro}>
        {needsExperienceUpdate && <p>浏览器助手 {live?.assistantVersion} 正在等待更新。可在扩展管理页重新加载 Knowvia 浏览器助手，再回到本页继续填写。</p>}
        {!started && currentRevision && <p>我会用这份简历填写官网表单。需要验证、补资料或确认提交时，会在对应岗位下提示你。</p>}
        {!currentRevision && <p className={styles.problem} role="alert">这次选择的简历已变更或已不可用，请返回岗位列表重新选择。</p>}
        {bindingLost && <p className={styles.problem} role="alert">{started
          ? canResume ? '正在重新连接浏览器助手，已保留本批岗位进度。' : '已保留岗位进度，请在官网核对提交记录。'
          : '浏览器助手没有找到原来的连接。已保存这次选择，可以重新开始填写。'}</p>}
        {!started && currentRevision && !bound && !busy && <button className={styles.primary}
          onClick={() => void run(startApplicationSession)}>{error ? '重试启动' : '开始填写'}</button>}
        {canResume && currentRevision && <button className={styles.control} disabled={busy} onClick={() => void run(resumeApplicationMonitoring)}>恢复监听</button>}
        {started && currentRevision && !bound && !bindingLost && !canResume && <p>这里显示已保存的进度。若原助手仍在运行，请返回发起任务的标签页；连接已丢失时，请在官网核对这些岗位。</p>}
        {started && bound && !live && !error && <ChatWaiting text="正在恢复填写进度…" />}
        {!started && currentRevision && (busy || (bound && !error)) && <ChatWaiting text="正在连接浏览器助手…" />}
        {bound && started && (live ? live.state !== 'cancelled' && (live.state === 'running' || live.watchingSubmission) : session.progress?.state === 'running') &&
          <button className={styles.control} disabled={busy} onClick={() => { cancelSuggestions(); void run(stopApplication) }}>停止后续处理</button>}
      </div>
      <ul className={styles.jobCards} aria-label="本次投递岗位">{rows.map(({ job, row, saved, entries }) => {
        const state = row?.state || saved?.state
        const receipt = applicationJobReceipt(saved, row) ?? (checkingReceipt === job.jobId ? 'unknown' : undefined)
        const blocker = row ? row.technicalBlocker : saved?.details?.blocker
        const gate = row ? row.agent : saved?.details?.agent
        const calls = (session.modelCalls ?? []).filter(call => call.jobId === job.jobId)
        const lastCall = calls.at(-1)
        const modelUnavailable = lastCall?.status === 'unavailable' && lastCall.model === session.modelSelection?.model &&
          (!entries?.length || lastCall.version === entries.at(-1)?.version || (row ?? saved?.details)?.reconnecting)
        const suggestions = row?.drafts ?? drafts[job.jobId]
        const [, educationIndex, field] = blocker?.field.split('.') ?? []
        const obs = row ?? saved?.details
        const active = !!state && !['submitted', 'cancelled', 'failed'].includes(state) && (live?.state ?? session.progress?.state) === 'running'
        const stage = row?.prompt?.kind === 'verification' ? row.prompt.stage : gate?.evidence.phase === 'verification' ? gate.evidence.stage : undefined
        const reason = gate?.evidence.phase === 'navigation' ? gate.evidence.reason : undefined
        const fieldRead = gate?.evidence.phase === 'navigation' && gate.result?.action === 'read_fields' ? gate.evidence.page : undefined
        const fieldReview = fieldRead && state === 'needs_attention' && (row ? !row.prompt : saved?.details?.pauseReason !== 'missing_info')
        const disconnected = active && (bindingLost || staleObservation(obs?.lastWorkerAt))
        const contact = state === 'waiting_login' ? obs?.contactStatus : undefined
        const issue = receipt !== 'confirmed' && (disconnected ? '助手连接中断，等待重新连接' : obs?.pageIssue ? pageIssues[obs.pageIssue] :
          modelUnavailable ? '所选主模型 ' + lastCall?.model + ' 不可用，请检查供应商或切换型号' :
          obs?.reconnecting ? '主模型连接异常，正在重试' : stage === 'code_error' ? verificationStages.code_error :
          fieldReview ? `已读到 ${fieldRead.editableFields} 个可编辑控件，尚未定位到可续填的必填项。` :
          !fieldRead && reason && (['loading_timeout','form_unrecognized','read_error'].includes(reason) ||
            reason === 'intermediate_redirect' && gate?.result?.action === 'manual') ? navigationReasons[reason] :
          contact && ['country_required','missing','unconfirmed'].includes(contact) && (!stage || stage === 'ready') ? contactLabels[contact] :
          active && staleObservation(obs?.lastObservedAt) ? '官网读取超时，等待新的页面状态' : '')
        const label = receipt === 'confirmed' ? '已投递' : disconnected ? '连接中断' : receipt === 'unknown' ? '待核对' : obs?.awaitingPage ? '等待打开岗位' :
          obs?.pageIssue ? pageIssues[obs.pageIssue] : modelUnavailable ? '主模型不可用' : obs?.reconnecting ? '主模型重连中' : issue ? (stage === 'code_error' ? '验证码有误' : '官网需检查') :
          row?.prompt?.kind === 'verification' ? verificationLabels[row.prompt.stage ?? 'ready'] :
            gate && !gate.result ? '主模型判断中' : blocker ? '技术卡点' : saved?.details?.pauseReason ? pauseLabels[saved.details.pauseReason] :
          state ? labels[state] : busy ? '正在启动' : error ? '启动待重试' : '待开始'
        const tone = receipt === 'confirmed' ? 'success' : issue || state === 'failed' || blocker || (!state && error) || receipt === 'unknown' ||
          gate?.result?.action === 'manual' && state !== 'waiting_login' ? 'error' : state === 'waiting_login' ? 'verification' :
          state === 'needs_attention' || state === 'filled' ? 'attention' : 'default'
        return <li key={job.jobId} id={officialJobAnchor(id, job.jobId)} className={styles.jobCard} data-tone={tone} tabIndex={-1}>
          <div className={styles.cardHeader}><strong>{job.company} · {job.title}</strong><span className={styles.status}>{label}</span></div>
          {issue && <p className={styles.problem} role="status">{issue}</p>}
          {active && <p className={styles.step}>{obs?.lastObservedAt
            ? <>{!disconnected && !obs.pageIssue && !staleObservation(obs.lastObservedAt) ? '正在监听官网 · ' : ''}上次成功读取 {displayTime(obs.lastObservedAt)}</>
            : '尚无官网成功读取记录'}</p>}
          {contact && issue !== contactLabels[contact] && <p className={styles.step}>{contactLabels[contact]}{contact === 'verified' && obs?.contactVerifiedAt ? ' · ' + displayTime(obs.contactVerifiedAt) : ''}</p>}
          {saved?.details && saved.details.step !== 'complete' && <p className={styles.step}>{stepLabels[state === 'needs_attention' && saved.details.step === 'queued' ? 'review_form' : saved.details.step]}</p>}
          {gate?.result?.action === 'use_auxiliary' && !blocker?.outcome &&
            <p className={styles.step}>辅助模型正在处理回读错误。</p>}
          {blocker && (!gate || blocker.outcome) && saved?.details?.attempts?.includes('auxiliary_attempted') &&
            <p className={styles.step}>已尝试辅助处理，仍需核对。</p>}
          {receipt === 'unknown' && <p>等待官网回执。可以前往官网核对申请记录。</p>}
          {!row && saved?.details?.receiptSource === 'job_detail' && <p>{existingApplicationMessage}</p>}
          {blocker && <p>第 {Number(educationIndex) + 1} 条教育经历 · {educationFieldLabels[field]}回读未通过</p>}
          {lastCall && <p className={styles.step}>最近一次{lastCall.kind === 'fields' ? '字段匹配' : '步骤判断'} · {lastCall.model}
            {lastCall.status === 'unavailable' && ' · 型号不可用'}</p>}
          {entries?.length ? <ActivityTimeline entries={entries} singleJob={rows.length === 1} calls={calls} /> : null}
          {row && <><p className={tone === 'error' ? styles.problem : undefined}>{row.message}</p>
            {bound && currentRevision && row.materials && !receipt && <ApplicationMaterialChoices key={row.materials.id}
              ownerId={session.ownerId} offer={row.materials} disabled={busy || row.state === 'filling'}
              apply={ids => void run(current => applyApplicationMaterials(current, job.jobId, row.materials!, ids))}
              omit={kind => void run(current => respondToApplication(current, job.jobId, row.materials!.id, { action: 'omit_material', kind }))} />}
            {row.fields.length > 0 && <details><summary>已核验 {row.fields.filter(f => ['filled', 'existing'].includes(f.status)).length} 项，待处理 {row.fields.filter(f => !['filled', 'existing'].includes(f.status)).length} 项</summary>
              {row.fields.map((field, index) => <p key={index}>{field.message}</p>)}</details>}
            {bound && currentRevision && live?.state === 'running' && row.state === 'needs_attention' && !row.prompt && !receipt &&
              [...new Set(row.fields.flatMap(field => field.siteName ? [field.siteName] : []))].map(siteName =>
                <form key={siteName} onSubmit={event => {
                  event.preventDefault()
                  const name = String(new FormData(event.currentTarget).get('source') || '')
                  if (name) void run(s => confirmExperienceMatch(s, job.jobId, siteName, name))
                }}>
                  <label>官网「{siteName}」对应哪段简历经历？
                    <select name="source" defaultValue="" required disabled={busy}>
                      <option value="">请选择</option>
                      {autofillProfiles().read(session.resumeId).profile.experiences?.filter(item => item.kind !== 'project')
                        .map((item, i) => <option key={i} value={item.name}>{item.name}</option>)}
                    </select>
                  </label>
                  <button disabled={busy}>确认并继续填写</button>
                </form>)}
            {bound && currentRevision && row.prompt && !receipt && <div className={styles.actionCard}><PromptCard
              key={row.prompt.kind === 'field' && row.prompt.questions?.length ? 'fields' : row.prompt.id}
              prompt={row.prompt} contactPending={!!contact && !['verified','user_edit'].includes(contact)}
              disabled={busy || applying[job.jobId] === row.prompt.id}
              drafts={suggestions?.promptId === row.prompt.id ? suggestions.answers : undefined}
              answer={answer => void run(s => respondToApplication(s, job.jobId, row.prompt!.id, answer),
                answer.action === 'submit' ? job.jobId : undefined)} /></div>}
            {row.awaitingPage && <a className={styles.control} href={job.jobUrl} target="_blank" rel="noopener noreferrer">打开岗位官网</a>}
            {bound && currentRevision && live?.backgroundAgent && live.state === 'running' && !receipt &&
              !saved?.details?.attempts?.includes('submit_attempted') && row.state === 'needs_attention' && !row.prompt &&
              !row.awaitingPage && (!gate || gate.result?.action === 'manual' || gate.result?.action === 'read_fields' || blocker?.outcome) && (!blocker || blocker.outcome) &&
              <button className={styles.primary} disabled={busy} onClick={() => void run(s =>
                respondToApplication(s, job.jobId, job.jobId, { action: 'continue_job' }))}>继续填写</button>}
            {bound && !row.awaitingPage && !['queued', 'cancelled', 'failed'].includes(row.state) && <button disabled={busy} onClick={() =>
              void focusApplication(session, job.jobId).catch(reportProblem)}>{row.state === 'waiting_login' ? '前往验证' : '查看官网'}</button>}
            {bound && currentRevision && live?.backgroundAgent && live.state === 'running' && !receipt && !['submitted', 'failed', 'cancelled'].includes(row.state) &&
              <button disabled={busy} onClick={() => void run(s => respondToApplication(s, job.jobId, job.jobId, { action: 'skip_job' }))}>跳过该岗位</button>}
          </>}
          {currentRevision && state === 'failed' && !receipt && !saved?.details?.attempts?.includes('submit_attempted') &&
            session.progress?.state !== 'cancelled' && <button disabled={busy} onClick={() => retry([job.jobId])}>重新填写</button>}
          {(state === 'failed' || (!bound && (receipt === 'unknown' || (bindingLost && state && !receipt)))) &&
            <a className={styles.control} href={job.jobUrl} target="_blank" rel="noopener noreferrer">查看官网</a>}
        </li>
      })}</ul>
    </> : !error && <ChatWaiting text="正在读取投递任务…" />}
  </section>
}

export default function OfficialApplicationTask({ id, controls }: { id: string; controls?: Ref<OfficialApplicationControls> }) {
  const provider = autofillProfiles()
  const owner = useSyncExternalStore(provider.subscribe, () => {
    const { ownerId, resumes } = provider.choices()
    return JSON.stringify([ownerId, resumes.map(item => [item.id, item.revision])])
  })
  return <Task key={id + owner} id={id} controls={controls} />
}
