import { useEffect, useReducer, useRef, useState } from 'react'
import type { ChatModelSelection } from '@learning/api/model-settings'
import type { ChatAttachmentSummary } from '@learning/types/chat'
import http from '@learning/utils/http'
import styles from './DocumentStudyPanel.module.less'

type Study = {
  attachmentIndex: number
  status: 'awaiting_goal' | 'generating' | 'completed' | 'failed'
  goal: string
  feedback: { quote: string; feedback: string; exercise: string } | null
  error: string | null
}
type Props = {
  sessionUuid: string
  messageId?: number
  attachments?: ChatAttachmentSummary[]
  modelSelection?: ChatModelSelection
}
type Action = 'start' | 'answer' | 'retry'
const goals = ['理解核心概念', '练习实际应用', '准备面试']

function StudyCard({ name, index, multiple, study, busy, disabled, act }: {
  name: string; index: number; multiple: boolean; study?: Study; busy?: Action; disabled: boolean
  act: (index: number, action: Action, goal?: string) => void
}) {
  const [goal, setGoal] = useState('')
  if (!study) return <button type="button" className={styles.start} onClick={() => act(index, 'start')} disabled={disabled}>
    {busy ? '正在读取资料…' : '研读资料'}{multiple && ` · ${name}`}
  </button>
  return <section className={styles.card} aria-label={`资料研读 · ${name}`}>
    <header><span>资料研读</span><strong>{name}</strong></header>
    {study.status === 'awaiting_goal' && busy !== 'answer' && <form onSubmit={event => {
      event.preventDefault()
      if (goal.trim()) act(index, 'answer', goal.trim())
    }}>
      <label>你想用这份资料学什么，或准备哪个岗位？
        <input value={goal} onChange={event => setGoal(event.target.value)} maxLength={500} placeholder="输入学习目标或目标岗位" />
      </label>
      <div className={styles.choices}>
        {goals.map(choice => <button type="button" key={choice} onClick={() => setGoal(choice)} aria-pressed={goal === choice}>{choice}</button>)}
        <button type="submit" className={styles.submit} disabled={!goal.trim() || disabled}>生成反馈</button>
      </div>
    </form>}
    {study.goal && <p className={styles.goal}>学习目标 · {study.goal}</p>}
    {(study.status === 'generating' || busy === 'answer' || busy === 'retry') && <p role="status">正在结合原文生成反馈…</p>}
    {study.status === 'failed' && !busy && <>
      <p role="status">{study.error}</p>
      <button type="button" disabled={disabled} onClick={() => act(index, 'retry')}>重试研读</button>
    </>}
    {study.status === 'completed' && study.feedback && <>
      <blockquote>{study.feedback.quote}</blockquote>
      <p>{study.feedback.feedback}</p>
      <p><strong>练习</strong>　{study.feedback.exercise}</p>
    </>}
  </section>
}

function SavedDocumentStudies({ url, attachments, modelSelection }: {
  url: string; attachments: ChatAttachmentSummary[]; modelSelection?: ChatModelSelection
}) {
  const [studies, setStudies] = useState<Study[]>()
  const [busy, setBusy] = useState<{ index: number; action: Action }>()
  const [error, setError] = useState('')
  const [actionError, setActionError] = useState('')
  const [refresh, reload] = useReducer((index: number) => index + 1, 0)
  const loadedRefresh = useRef(-1)
  const running = studies?.some(study => study.status === 'generating') ?? false
  useEffect(() => {
    const abort = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    async function read() {
      try {
        const { data } = await http<{ data: Study[] }>({ url, method: 'get', fetchOptions: { signal: abort.signal } })
        if (abort.signal.aborted) return
        loadedRefresh.current = refresh
        setStudies(data)
        setError('')
        if (data.some(study => study.status === 'generating')) timer = setTimeout(() => void read(), 1800)
      } catch {
        if (!abort.signal.aborted) setError('暂时无法读取研读进度。')
      }
    }
    if (!busy && loadedRefresh.current !== refresh) void read()
    else if (!busy && running) timer = setTimeout(() => void read(), 1800)
    return () => { abort.abort(); clearTimeout(timer) }
  }, [url, refresh, busy, running])

  async function act(index: number, action: Action, goal?: string) {
    if (busy) return
    setBusy({ index, action })
    setActionError('')
    try {
      const { data } = await http<{ data: Study }>({ url: `${url}/${index}/${action}`, method: 'post',
        data: action === 'start' ? {} : { goal, modelSelection } })
      setStudies(current => [...(current ?? []).filter(study => study.attachmentIndex !== index), data])
    } catch (failure) {
      setActionError(failure instanceof Error ? failure.message : '暂时无法提交，请重新读取进度。')
    } finally { setBusy(undefined) }
  }

  const docs = attachments.flatMap((attachment, index) => attachment.kind === 'document' ? [{ index, name: attachment.name }] : [])
  return <div className={styles.panel} aria-busy={!!busy || running}>
    {studies && docs.map(({ name, index }) => <StudyCard key={index} name={name} index={index} multiple={docs.length > 1}
      study={studies.find(item => item.attachmentIndex === index)} disabled={!!busy} busy={busy?.index === index ? busy.action : undefined}
      act={(i, action, goal) => { void act(i, action, goal) }} />)}
    {(error || actionError) && <p role="alert">{error || actionError} <button type="button" onClick={() => { setActionError(''); reload() }}>重新读取研读进度</button></p>}
  </div>
}

export default function DocumentStudyPanel({ sessionUuid, messageId, attachments, modelSelection }: Props) {
  if (!sessionUuid || !messageId || messageId < 0 || !attachments?.some(item => item.kind === 'document')) return null
  const url = `/chat/document-study/${encodeURIComponent(sessionUuid)}/${messageId}`
  return <SavedDocumentStudies key={url} url={url} attachments={attachments} modelSelection={modelSelection} />
}
