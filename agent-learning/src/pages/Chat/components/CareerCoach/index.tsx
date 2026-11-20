import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Button, Input, Modal, message } from 'antd'
import { DownloadOutlined } from '@ant-design/icons'
import { Viewer } from '@bytemd/react'
import { Link, useNavigate } from 'react-router'
import type { CareerDraft, CareerStatus, CareerTask } from '@learning/api/career'
import type { ChatSessionRuntime } from '../../runtime'
import { useCareerConversation } from './useCareerConversation'
import { useStreamingAutoFollow } from '@learning/hooks/useStreamingAutoFollow'
import ScrollDownButton from '@learning/components/ScrollDownButton'
import { useAutoResizeTextarea } from '@learning/hooks/useAutoResizeTextarea'
import { markdownPluginsNoHighlight } from '@learning/utils/markdown'
import { applyCoachedResume } from '@resume/api/resume-coach'
import { normalizeResumes } from '@resume/utils/resumePersistence'
import { coachingResumeForDelivery } from '@resume/lib/finished-coaching-resume'
import { compactCareerResume } from '@resume/lib/resume-selection.mjs'
import { ResumePreview } from '@resume/components/PreviewPanel'
import ChatComposer from '../ChatComposer'
import CopyReplyButton from '../CopyReplyButton'
import QuestionOptions from '../QuestionOptions'
import chat from '../ChatId/index.module.less'
import styles from './index.module.less'
import SupplementProgress from './SupplementProgress'
import DirectionPicker from './DirectionPicker'
import { confirmedBody, currentDraftBody, reviewParagraphs } from './draftParagraphs'

const statusLabels: Record<CareerStatus, string> = { MATCHED: '已有匹配依据', PARTIAL: '可以补充细节', NOT_SHOWN: '待确认相关经历', MISMATCH: '存在明确差距' }
const errorText = (error: unknown, fallback: string) =>
  error instanceof Error && /\p{Script=Han}/u.test(error.message) && !/https?:\/\//i.test(error.message) ? error.message : fallback
const progress: Record<string, string> = { start: '正在阅读简历、核对岗位要求，整理第一条问题…', direction: '正在按你选择的方向梳理项目和实习经历…', turn: '正在梳理你的回答，核对经历细节…', confirm: '正在保存你确认的表述…', reassess: '正在依据新补充的经历评估岗位匹配…', finish: '正在整理最新简历…', learning: '正在保存学习练习…' }

function DraftReview({ draft, task, busy, feedback, onConfirm, onKeep }: { feedback?: ReactNode; draft: CareerDraft; task: CareerTask; busy: boolean; onConfirm: (id: string, text: string, edited: boolean) => void; onKeep?: () => void }) {
  const current = currentDraftBody(task, draft.blockId)
  const review = useMemo(() => reviewParagraphs(current ?? '', draft.text), [current, draft.text])
  const [edits, setEdits] = useState<Record<number, string>>({})
  const [editing, setEditing] = useState(false)
  useEffect(() => { setEdits({}); setEditing(false) }, [draft.id, review])
  const body = confirmedBody(review, edits)
  const edited = review.changes.some((change, i) => edits[i] !== undefined && edits[i] !== change.text)
  if (current === undefined) return <p role="alert">暂时找不到这段草稿对应的简历内容，请刷新后再确认。</p>
  return <section className={styles.draft} aria-label="待确认的简历表述">
    <p>{review.changes.length ? (task.general ? '我按当前方向整理了以下表述。这样写准确吗？' : '根据你补充的经历，简历里有这些调整。这样写准确吗？') : '这次整理与当前简历的表述一致。'}</p>
    {review.changes.map((change, index) => {
      const value = edits[index] ?? change.text
      const count = value.split(/\r\n|\r|\n/).filter(line => line.trim()).length
      const label = review.changes.length === 1 ? '候选简历表述' : '候选简历表述（第' + (index + 1) + '处）'
      return <div key={index}>
        {change.before.length > count && <div>
          <span>{count ? '以下 ' + change.before.length + ' 段将替换为 ' + count + ' 段' : '将删除以下表述'}</span>
          <blockquote>{change.before.map(row => row.text).join('\n')}</blockquote>
        </div>}
        {editing ? <Input.TextArea aria-label={label} value={value} onChange={({ target: { value: next } }) => setEdits(previous => ({ ...previous, [index]: next }))}
          autoSize={{ minRows: 2, maxRows: 10 }} maxLength={50000} disabled={busy} />
          : !!count && <blockquote aria-label={label}>{value}</blockquote>}
      </div>
    })}
    <div className={styles.actions}><Button type="primary" disabled={!body.trim() || busy} onClick={() => onConfirm(draft.id, body, edited)}>准确，继续</Button>
      {onKeep && <Button type="text" disabled={busy} onClick={onKeep}>保留原文，继续</Button>}
      {!!review.changes.length && <Button type="text" disabled={busy} onClick={() => setEditing(value => !value)}>{editing ? '收起编辑' : '调整这段表述'}</Button>}</div>
    {feedback}
    <details><summary>查看补充依据</summary>{task.facts.filter(fact => draft.factIds.includes(fact.id)).map(fact => <div key={fact.id}>
      {fact.evidence.map((item, index) => <p key={index}>对话原文 · {item.quote}</p>)}
      {fact.resumeEvidence && <p>简历原文 · {fact.resumeEvidence.quote}</p>}
    </div>)}</details>
  </section>
}

export default function CareerCoach({ id, onUpdate, runtime, onConfigure }: { onConfigure: (onSaved: () => void) => void; id: string; onUpdate: (task: CareerTask) => void; runtime: ChatSessionRuntime }) {
  const navigate = useNavigate()
  const conversation = useCareerConversation(id, runtime, onUpdate)
  const { task: snapshot, loading, busy, kind, run, streamContent, submission, submissionMessageId, messages, feedback, retryRequest } = conversation
  const task = feedback === 'missing_task' || feedback === 'load' ? undefined : snapshot
  const [answer, setAnswer] = useState('')
  const [applyError, setApplyError] = useState<{ source: 'analysis' | 'download'; text: string }>()
  const [downloadError, setDownloadError] = useState('')
  const [showHints, setShowHints] = useState(false)
  const [mode, setMode] = useState<0 | 1>(0)
  const [downloading, setDownloading] = useState<'pdf' | 'word'>()
  const [applying, setApplying] = useState(false)
  const [previewOpen, setPreviewOpen] = useState(false)
  const [copyFailedId, setCopyFailedId] = useState('')
  const { textareaRef } = useAutoResizeTextarea({ value: answer, minHeight: 44, maxHeight: 280 })
  const { containerRef, endRef, showJumpToBottom, onUserScroll, scrollToBottomAndLock } = useStreamingAutoFollow({
    isStreaming: busy, depKey: `${messages?.length}-${streamContent.length}-${task?.drafts.length}`, bottomThreshold: 24,
  })
  useEffect(() => { setShowHints(false) }, [task?.question?.requirementId, task?.question?.text])
  const turn = async (action: 'answer' | 'hint' | 'skip' | 'no_experience' | 'revisit', requirementId?: string) => {
    if (!task || busy || (action === 'answer' && !answer.trim())) return
    const submitted = answer.trim()
    // Sending moves text into the conversation immediately; generation never writes into the composer.
    if (action === 'answer') setAnswer('')
    setShowHints(false); scrollToBottomAndLock()
    const next = await run('turn', { action, requirementId, mode, ...(action === 'answer' ? { answer: submitted } : {}) })
    if (next && action === 'hint') setShowHints(true)
  }
  const confirm = async (draftId: string, text: string, edited: boolean) => {
    const next = await run('confirm', { draftId, text, edited })
    if (next?.reassessment === 'pending') await run('reassess', { mode }, next)
  }
  const apply = async (source: 'analysis' | 'download') => {
    if (!task || applying) return
    setApplying(true); setApplyError(undefined)
    try {
      const resumeId = await applyCoachedResume(task.originalResume, coachingResumeForDelivery(task), task.jobDescription, task.drafts, { taskId: task.id })
      navigate(`/resume/${resumeId}?careerTask=${encodeURIComponent(task.id)}`)
    } catch (error) { setApplyError({ source, text: errorText(error, '简历尚未保存成功，请重新应用。') }) } finally { setApplying(false) }
  }
  const download = async (format: 'pdf' | 'word') => {
    if (downloading || !task?.finalResume || task.finalResumeVersion !== task.resumeVersion) return
    setDownloading(format); setDownloadError('')
    try {
      const deliveryTask = task.finalSelectionVersion === 2 ? task : await run('finish', {}, task)
      if (!deliveryTask?.finalResume) throw new Error('最新下载稿尚未生成，请重试。')
      const resume = normalizeResumes([coachingResumeForDelivery(deliveryTask)])[0]
      if (!resume) throw new Error('这份简历暂时无法导出，请重新生成。')
      if (format === 'pdf') {
        const { downloadResumePdf } = await import('@resume/lib/download-resume-pdf')
        const evidence = deliveryTask.changes.flatMap(change => change.evidence.map(item => item.quote))
        const { compacted } = await downloadResumePdf(resume, deliveryTask.jobDescription, evidence, {
          select: budget => normalizeResumes([compactCareerResume(deliveryTask, deliveryTask.currentResume, budget)])[0] || resume,
          save: async budget => {
            if (budget === undefined && (deliveryTask.finalAssessment || deliveryTask.general)) return
            const saved = await run('finish', budget === undefined ? {} : { budget }, deliveryTask)
            if (!saved || (!saved.general && !saved.finalAssessment) || budget !== undefined && saved.finalBudget !== budget) throw new Error('下载稿尚未同步，请重新下载。')
          },
        })
        if (compacted) message.success('PDF 已精简至两页以内，编辑稿保留完整内容。')
      } else {
        const { downloadResumeWord } = await import('@resume/lib/resume-word-export')
        await downloadResumeWord(resume)
      }
    } catch (error) { setDownloadError(`${format === 'pdf' ? 'PDF' : 'Word'} 下载未完成。${errorText(error, '请重新下载。')}`) } finally { setDownloading(undefined) }
  }
  const pendingDrafts = task?.drafts.filter(draft => draft.status === 'pending') || []
  const ready = !!task?.startedAt
  const general = task?.general
  const choosingDirection = ready && !!general && !general.direction
  const finalReady = !!task?.finalResume && !!task.finalizedAt && task.finalResumeVersion === task.resumeVersion && !task.pendingOperation
  const preview = previewOpen && finalReady ? normalizeResumes([task.finalResume])[0] : null
  const downloadAssessment = finalReady && task.finalSelectionVersion === 2 ? task.finalAssessment : undefined
  const displayedScore = downloadAssessment?.score ?? task?.score
  const displayedRequirements = downloadAssessment?.requirements ?? task?.requirements
  const closing = ready && !choosingDirection && !task?.question && !pendingDrafts.length && !finalReady
  const lastAssistantId = task?.messages.slice().reverse().find(message => message.role === 'assistant' && !message.partial)?.id
  const currentQuestion = task?.question
  // Task snapshots carry accepted and committed messages even when a history read lags the stream.
  const visibleMessages = ready ? (messages || []).filter(message => !message.career_message_id && !message.partial)
    .map(message => ({ id: String(message.id), role: message.role === 'ai' ? 'assistant' : 'user', content: message.content, createdAt: message.created_at || '' }))
    .concat((task?.messages || []).filter(message => !message.partial).map(message =>
      message.role === 'user' && message.action === 'confirm' ? { ...message, content: '已确认这次简历调整。' } : message))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt)) : []
  const missing = feedback === 'missing_task'
  const blocked = missing || feedback === 'load' || feedback === 'invalid_resume'
  const wantsInput = feedback === 'user_action' || feedback === 'invalid_request'
  let note: ReactNode
  let action: ReactNode
  if (missing) {
    note = '这段访谈已不存在。'
    action = <Link to="/agent-learning/chat?view=projects">返回项目列表</Link>
  } else if (feedback === 'load') {
    note = '暂时无法读取这段对话。'
    action = <button onClick={conversation.reload}>重新加载</button>
  } else if (feedback === 'configuration') {
    note = '配置模型后即可继续。'
    action = <button onClick={() => onConfigure(() => { void conversation.retry() })}>打开模型设置</button>
  } else if (feedback === 'invalid_resume') {
    note = '请核对简历和岗位要求，再重新分析。'
    action = <Link to={task?.originalResume.id ? `/resume/${task.originalResume.id}` : '/resume'}>查看简历</Link>
  } else if (feedback === 'review_answer') {
    note = '刚才的回答尚未发送，请核对当前问题。'
    action = <button disabled={!!answer} onClick={() => { setAnswer(submission); conversation.takeSubmission(); textareaRef.current?.focus() }}>编辑这条回答</button>
  } else if (wantsInput) {
    note = feedback === 'user_action' ? conversation.detail : '请核对刚才填写的内容。'
  } else if (feedback === 'busy') {
    note = '正在其他页面处理这段对话。'
    action = <button onClick={conversation.reload}>刷新对话</button>
  } else if (retryRequest || (!ready && !loading && !busy)) {
    const stopped = feedback === 'stopped'
    if (!stopped) note = submission && !submissionMessageId ? '这条回答尚未确认送达。' : ready ? '这次回复暂未完成。' : '简历分析暂未完成。'
    action = <button onClick={() => { if (retryRequest) void conversation.retry(); else conversation.reload() }}>{stopped ? '继续生成' : ready ? '重试回复' : '继续分析'}</button>
  }
  const localOperation = wantsInput || (retryRequest && !['configuration', 'invalid_resume', 'missing_task', 'load', 'busy', 'review_answer'].includes(feedback))
  const feedbackTarget = localOperation && pendingDrafts.length && (kind === 'confirm' || wantsInput) ? 'draft'
    : localOperation && kind === 'learning' && task?.learning.some(item => item.id === retryRequest?.learningId) ? 'learning'
    : localOperation && kind === 'reassess' && task?.reassessment === 'pending' ? 'reassess'
    : localOperation && closing && (kind === 'finish' || wantsInput) ? 'closing'
    : wantsInput || feedback === 'review_answer' ? 'composer' : 'conversation'
  if (['draft', 'learning', 'reassess', 'closing'].includes(feedbackTarget)) {
    action = null // The adjacent button already performs this operation.
    if (!wantsInput) note = feedback === 'stopped' ? null : kind === 'confirm' ? '这段表述尚未确认保存。' : kind === 'reassess' ? null : '刚才的操作暂未完成。'
  }
  const feedbackRow = !loading && !busy && (note || action) ? <div className={styles.feedback} role="status">{note}{action}</div> : null
  return <section className={`${chat.container} ${styles.page}`} data-testid="career-coach" aria-label="简历优化对话">
    <div className={chat.top}>
      <header className={styles.coachHeader}>
        {ready && general?.direction && <div className={styles.score}><div className={styles.scoreHeading}>当前方向</div><strong>{general.direction.label}</strong></div>}
        {ready && task && !general && <div className={styles.score} role="meter" aria-label="岗位适配度" aria-valuemin={0}
          aria-valuemax={100} aria-valuenow={task.score.value} aria-valuetext={`完整简历 ${task.score.value} 分，初始 ${task.originalScore.value} 分`}>
          <div className={styles.scoreHeading}>{finalReady ? '完整稿适配度' : '岗位适配度'} <strong>{task.score.value}<small> / 100</small></strong></div>
          <div className={styles.scoreTrack} aria-hidden="true">
            <span className={styles.scoreFill} style={{ width: `${task.score.value}%` }} />
            <i className={styles.scoreBaseline} style={{ left: `${task.originalScore.value}%` }} />
          </div>
          <div className={styles.scoreCaption}>初始 {task.originalScore.value} 分
            {task.reassessment === 'pending' ? <span>待复评</span> : task.score.value !== task.originalScore.value &&
              <span>{task.score.value > task.originalScore.value ? '+' : ''}{task.score.value - task.originalScore.value} 分</span>}
          </div>
        </div>}
        <div className={styles.resumeTitle} role="heading" aria-level={1}>{task?.title || '简历优化'}</div>
      </header>
      {ready && <SupplementProgress task={task!} />}
      <div className={`${chat.chatConversation} ${styles.conversation}`} ref={containerRef} onScroll={onUserScroll} role="log" aria-label="与 KNOWVIA AI 的对话">
        {ready && <div className={`${chat.aiReply} ${styles.assistant}`}>
          <div className={styles.analysis} aria-label={general ? '简历优化进度' : '岗位分析与评分'}>
            {!general && <><p>{downloadAssessment ? '下载稿岗位适配度' : '当前岗位适配度'} <strong>{displayedScore!.value} / 100</strong><span> · 初始 {task!.originalScore.value} 分</span>
              {downloadAssessment && displayedScore!.value !== task!.score.value && <span> · 完整稿 {task!.score.value} 分</span>}</p>
            {finalReady && task!.finalSelectionVersion !== 2 && <Button type="link" disabled={busy || !!downloading} onClick={() => void run('finish')}>重新生成下载稿</Button>}
            <details><summary>查看岗位分析与待补充事项</summary>
              <p>已有依据 {displayedScore!.matched} 项，可补充细节 {displayedScore!.partial} 项，待确认 {displayedScore!.unknown} 项。{displayedScore!.hardMismatch > 0 && `${displayedScore!.hardMismatch} 项硬条件存在明确差距。`}</p>
              {task!.factGaps?.map(gap => <p key={gap.id}>{gap.description}{task!.skippedRequirementIds.includes(gap.id) && <Button type="link" disabled={busy || !!pendingDrafts.length} onClick={() => void turn('revisit', gap.id)}>重新补充</Button>}</p>)}
              {displayedRequirements!.map(requirement => <details key={requirement.id}><summary>{requirement.label} · {statusLabels[requirement.after.status]}{requirement.priority === 'PREFERRED' && ' · 加分项'}</summary>
                <blockquote>{requirement.jdEvidence}</blockquote><p>{requirement.after.reason}</p>{requirement.after.evidence.map((evidence, index) => <blockquote key={index}>{evidence.quote}</blockquote>)}
                {(task!.skippedRequirementIds.includes(requirement.id) || task!.guidedAgenda && task!.requirements.some(row => row.id === requirement.id && row.after.status !== 'MATCHED') &&
                  !(requirement.category === 'HARD' && requirement.priority === 'REQUIRED' && requirement.after.status === 'MISMATCH')) && <Button type="link" disabled={busy || !!pendingDrafts.length} onClick={() => void turn('revisit', requirement.id)}>{task!.skippedRequirementIds.includes(requirement.id) ? '重新补充这项经历' : '选答这项经历'}</Button>}
              </details>)}
              <p>评分依据：必需项权重为 2，加分项为 1；已有匹配依据计全权重，部分匹配计一半。待确认及明确差距计 0，再换算成百分制。</p>
            </details>
            {task!.reassessment === 'pending' && <p>补充已保存，当前显示上次评分。<Button type="link" disabled={busy} onClick={() => void run('reassess', { mode })}>重新评估适配度</Button></p>}
            {feedbackTarget === 'reassess' && feedbackRow}</>}
            {general?.direction && task!.skippedRequirementIds.length > 0 && <details><summary>继续补充已跳过的经历</summary>
              {task!.factGaps.filter(gap => task!.skippedRequirementIds.includes(gap.id)).map(gap =>
                <Button key={gap.id} type="link" disabled={busy || !!pendingDrafts.length} onClick={() => void turn('revisit', gap.id)}>{gap.generalReview?.label || gap.description}</Button>)}
            </details>}
            <div className={styles.contextActions}><button onClick={() => navigate(`/resume/${task!.originalResume.id}?careerTask=${encodeURIComponent(id)}`)}>查看简历</button><Link to="/agent-learning/chat">稍后继续</Link>
              {task!.guidedAgenda && currentQuestion && !pendingDrafts.length && <button disabled={busy} onClick={() => void run('finish')}>按当前内容生成简历</button>}
              {!!task!.changes.length && <button disabled={busy || applying} onClick={() => void apply('analysis')}>{applying ? '正在应用简历…' : '应用到简历'}</button>}</div>
            {applyError?.source === 'analysis' && <p role="alert" className={styles.actionError}>{applyError.text}</p>}
          </div>
        </div>}
        {visibleMessages.map(message => <div key={message.id} className={message.role === 'user' ? chat.userQuestion : `${chat.aiReply} ${styles.assistant}`}>
          {message.role === 'user' ? message.content : <section aria-label={message.id === lastAssistantId && currentQuestion && !pendingDrafts.length ? '当前问题' : undefined}>
            <div className={chat.markdownContent}><Viewer value={message.content} plugins={markdownPluginsNoHighlight} /></div>
            {message.id === lastAssistantId && currentQuestion && !pendingDrafts.length && <QuestionOptions hints={currentQuestion.hints}
              expanded={showHints} disabled={busy} onHint={() => currentQuestion.hints.length ? setShowHints(value => !value) : void turn('hint')}>
              <button disabled={busy} onClick={() => void turn('skip')}>暂时想不起来</button>
              <button disabled={busy} onClick={() => void turn('no_experience')}>没有相关经历</button>
            </QuestionOptions>}
            <div className={chat.markdownBtn}><CopyReplyButton className={chat.iconBtn} content={message.content} onSuccess={() => setCopyFailedId('')} onError={() => setCopyFailedId(message.id)} />
              {copyFailedId === message.id && <span role="status" className={styles.feedback}>请选中文字复制。</span>}</div>
          </section>}
        </div>)}
        {choosingDirection && <div className={`${chat.aiReply} ${styles.assistant}`}><DirectionPicker task={task!} busy={busy}
          onSelect={directionId => { scrollToBottomAndLock(); void run('direction', { directionId, mode }) }} /></div>}
        {!!submission && !visibleMessages.some(message => message.id === submissionMessageId) && <div className={chat.userQuestion}>{submission}</div>}
        {pendingDrafts.map((draft, index) => <div className={`${chat.aiReply} ${styles.assistant}`} key={draft.id}><DraftReview draft={draft} task={task!} busy={busy} feedback={feedbackTarget === 'draft' && index === 0 ? feedbackRow : null} onConfirm={confirm} onKeep={general ? () => void turn('skip') : undefined} /></div>)}
        {task?.learning.map(item => <div className={`${chat.aiReply} ${styles.assistant}`} key={item.id}><details className={styles.learning} aria-label="岗位能力学习任务"><summary>{item.title}</summary><p>{item.exercise}</p>
          <div className={styles.actions}>{item.fileId ? <Link to="/agent-learning">已加入学习规划，前往查看</Link> : <Button disabled={busy} onClick={() => void run('learning', { learningId: item.id })}>加入学习规划</Button>}
            <Button disabled={busy || !!pendingDrafts.length} onClick={() => void turn('revisit', item.requirementId)}>练习后补充经历</Button></div>
          {feedbackTarget === 'learning' && item.id === retryRequest?.learningId && feedbackRow}
        </details></div>)}
        {closing && <div className={`${chat.aiReply} ${styles.assistant}`} aria-label="结束前的补充确认">
          <div className={styles.actions}><Button type="primary" disabled={busy} onClick={() => void run('finish')}>没有了，生成简历</Button>
            <Button disabled={busy} onClick={() => textareaRef.current?.focus()}>我还想补充</Button></div>
          {feedbackTarget === 'closing' && feedbackRow}
        </div>}
        {finalReady && <div className={`${chat.aiReply} ${styles.assistant}`}><section className={styles.result} aria-label="最新简历下载">
          <p>你的最新简历已整理好，可以直接下载，也可以继续补充。</p>
          <div className={styles.actions}>
            <Button type="primary" icon={<DownloadOutlined />} loading={downloading === 'pdf'} disabled={busy || !!downloading} onClick={() => void download('pdf')}>下载最新简历（PDF）</Button>
            <Button loading={downloading === 'word'} disabled={busy || !!downloading} onClick={() => void download('word')}>下载最新简历（Word）</Button>
            {general && <Button disabled={busy} onClick={() => setPreviewOpen(true)}>预览下载稿</Button>}
            <Button type="link" disabled={busy || applying} onClick={() => void apply('download')}>查看 / 编辑简历</Button>
          </div>
          {downloadError && <p role="alert" className={styles.actionError}>{downloadError}</p>}
          {applyError?.source === 'download' && <p role="alert" className={styles.actionError}>{applyError.text}</p>}
        </section></div>}
        {!!streamContent && <div className={`${chat.aiReply} ${styles.assistant}`} aria-label="正在生成的回复"><div className={chat.markdownContent}><Viewer value={streamContent} plugins={markdownPluginsNoHighlight} /></div></div>}
        {((busy && !streamContent) || loading) && <div className={`${chat.aiReply} ${styles.assistant}`}><div className={styles.thinking} role="status" aria-label="Agent 工作进度"><span className={styles.dots} aria-hidden="true"><i /><i /><i /></span>{loading ? '正在读取简历分析…' : conversation.resyncing ? '正在同步最新对话…' : conversation.checking ? '正在核对这段经历…' : general && kind === 'start' ? '正在根据你的经历梳理求职方向…' : progress[kind] || '正在整理信息…'}</div></div>}
        {feedbackTarget === 'conversation' && feedbackRow && <div className={`${chat.aiReply} ${styles.assistant}`}>{feedbackRow}</div>}
        <div ref={endRef} className={chat.scrollSentinel} />
      </div>
      {showJumpToBottom && busy && <div onClick={scrollToBottomAndLock} className={styles.jumpToBottom}><ScrollDownButton /></div>}
    </div>
    {feedbackTarget === 'composer' && feedbackRow}
    <ChatComposer value={answer} textareaRef={textareaRef} onChange={event => setAnswer(event.target.value)}
      onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); if (!busy && !choosingDirection) void turn('answer') } }}
      onSend={() => void turn('answer')} onStop={conversation.stop} busy={busy} disabled={!ready || choosingDirection || applying || blocked}
      mode={mode} onModeChange={() => setMode(value => value ? 0 : 1)} label="你的回答" maxLength={6000} />
    <div className={styles.footer}>内容由 AI 生成，请核对经历与数据</div>
    {preview && <Modal open title="预览优化后简历" width={880} footer={null} onCancel={() => setPreviewOpen(false)}
      styles={{ body: { maxHeight: '72dvh', overflowY: 'auto' } }}>
      <ResumePreview resume={preview} />
    </Modal>}
  </section>
}
