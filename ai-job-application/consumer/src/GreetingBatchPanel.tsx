import { useEffect, useRef, useState } from 'react'
import { bridge } from './bridge'
import {
  greetingConcurrency,
  renderGreeting,
  sendGreeting,
  type GreetingBatch,
  type GreetingReceipt,
} from './greetings'
import styles from './GreetingBatchPanel.module.less'
import JobBatchDialog, { type BatchJobState } from './JobBatchDialog'

const statusLabels = {
  sent: '模板已发送',
  already_contacted: '已沟通',
  failed: '发送失败',
  unknown: '待核对',
  needs_review: '待核对岗位',
  template_not_sent: '模板未发送',
}

const firstPassAttempts = 2
const maxAttempts = 4
const stoppingNotice = '已停止排队，正在等待已开始岗位的回执。'

interface GreetingProgress {
  receipt: GreetingReceipt
  unsentAttempts: number
}

function needsConversationReview(receipt: GreetingReceipt) {
  return receipt.state === 'template_not_sent' && (receipt.diagnostic === 'conversation_unconfirmed' || receipt.diagnostic === 'multiple_chat_targets')
}

function canSend(progress: GreetingProgress | undefined, attemptLimit = maxAttempts) {
  if (!progress) return true
  const { receipt, unsentAttempts } = progress
  return !needsConversationReview(receipt) && unsentAttempts < attemptLimit && (receipt.state === 'template_not_sent'
    || receipt.state === 'needs_review' || (receipt.state === 'failed' && receipt.pause))
}

export default function GreetingBatchPanel({
  batch,
  onSendStart,
  onClose,
}: {
  batch: GreetingBatch
  onSendStart: () => void
  onClose: () => void
}) {
  const [template, setTemplate] = useState(batch.template)
  const [progress, setProgress] = useState<Record<string, GreetingProgress>>({})
  const [inFlight, setInFlight] = useState<string[]>([])
  const [sending, setSending] = useState(false)
  const [started, setStarted] = useState(false)
  const [notice, setNotice] = useState('')
  const running = useRef(false)
  const stopped = useRef(false)
  const mounted = useRef(false)
  const queue = batch.targets.filter(target => canSend(progress[target.operationId])).map(target => ({
    target, text: renderGreeting(template, target.job),
  }))
  const invalid = queue.some(({ text }) => !text || text.length > 500)
  const receipts = Object.values(progress).map(item => item.receipt)
  const onlyUnsent = queue.every(({ target }) => progress[target.operationId]?.receipt.state === 'template_not_sent')

  async function send() {
    if (running.current || invalid || !queue.length) return
    running.current = true
    stopped.current = false
    setSending(true)
    setNotice('')
    const batchId = crypto.randomUUID()
    let pooled = false
    try {
      const concurrency = await greetingConcurrency()
      if (stopped.current) return
      pooled = true
      if (!started) onSendStart()
      setStarted(true)
      const latest = { ...progress }
      const hasReviewTab = (id: string) => Number(latest[id]?.receipt.reviewTabId !== undefined)
      const ordered = [...queue].sort((a, b) => hasReviewTab(b.target.operationId) - hasReviewTab(a.target.operationId))

      async function deliver({ target, text }: (typeof queue)[number]) {
        const id = target.operationId
        const previous = latest[id]
        const reviewTabId = previous?.receipt.reviewTabId
        const unsentAttempts = previous?.unsentAttempts ?? 0
        let receipt
        do {
          setInFlight(current => [...current, id])
          receipt = await sendGreeting(batch, target, text, () => stopped.current, batchId, reviewTabId, unsentAttempts > 0)
          if (!mounted.current) return
          setInFlight(current => current.filter(item => item !== id))
          // The extension has not touched BOSS for a queued request.
          if (receipt?.state === 'queued' && !stopped.current) await new Promise(resolve => setTimeout(resolve, 1200))
        } while (receipt?.state === 'queued' && !stopped.current)
        if (!receipt || receipt.state === 'queued') return
        latest[id] = {
          receipt: receipt.state === 'failed' && receipt.pause ? { reviewTabId, ...receipt } : receipt,
          unsentAttempts: unsentAttempts + Number(receipt.state === 'template_not_sent'),
        }
        setProgress({ ...latest })
        if (receipt.pause && !stopped.current) {
          stopped.current = true
          setNotice('队列已暂停。处理提示后可继续发送未完成的岗位。')
        }
        return receipt
      }

      for (let limit = firstPassAttempts; limit <= maxAttempts && !stopped.current; limit++) {
        const pending = ordered.filter(({ target }) => canSend(latest[target.operationId], limit))
        for (let start = 0; start < pending.length && !stopped.current; start += concurrency) {
          // Wait for both jobs, including their eligible retries, before starting the next group.
          await Promise.all(pending.slice(start, start + concurrency).map(async job => {
            while (!stopped.current && canSend(latest[job.target.operationId], limit)) {
              const receipt = await deliver(job)
              if (receipt?.state !== 'template_not_sent') break
            }
          }))
        }
      }
    } catch (error) {
      if (mounted.current) setNotice(error instanceof Error ? error.message : '暂时无法开始发送。')
    } finally {
      if (pooled) await bridge('FINISH_GREETING_BATCH', { batchId }).catch(() => {})
      running.current = false
      if (mounted.current) {
        setSending(false)
        setNotice(current => current === stoppingNotice ? '已停止后续发送。' : current)
      }
    }
  }
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      stopped.current = true
    }
  }, [])

  const jobs = batch.targets.map(({ job, operationId }) => {
    const receipt = progress[operationId]?.receipt
    const state = receipt?.state
    const label = receipt?.reason === 'verification' ? '待平台验证'
      : receipt?.reason === 'login' ? '待登录'
        : receipt?.reason === 'job_closed' ? '职位已关闭'
          : receipt?.contactConfirmed && state === 'template_not_sent' ? '已投递 · 模板未发送'
            : receipt?.contactConfirmed && state === 'unknown' ? '已投递 · 模板待核对' : state && statusLabels[state]
    const active = inFlight.includes(operationId)
    const applied = Boolean(receipt?.contactConfirmed || state === 'sent' || state === 'already_contacted')
    const attention = state === 'unknown' || state === 'needs_review'
      || (state === 'template_not_sent' && !canSend(progress[operationId]))
    const commonState: BatchJobState = active ? 'running' : !state ? 'queued'
      : receipt?.pause || attention || state === 'template_not_sent' ? 'attention'
        : applied ? 'applied' : state === 'failed' ? 'failed' : 'attention'
    return {
      id: operationId, title: job.title, company: job.company, state: commonState,
      applied, attention: attention || Boolean(receipt?.pause),
      processed: Boolean(receipt && state !== 'needs_review' && !(state === 'failed' && receipt.pause)),
      label: active ? '发送中' : label || '待发送', message: receipt?.message,
      details: <>
        {receipt?.reviewTabId !== undefined ? (
          <button className={styles.reviewLink} type="button" disabled={inFlight.includes(operationId)}
            onClick={() => void bridge('FOCUS_GREETING', { operationId, jobId: job.jobId, reviewTabId: receipt.reviewTabId })
              .catch(error => setNotice(error instanceof Error ? error.message : '无法打开原岗位核对页。'))}>
            前往 BOSS 核对
          </button>
        ) : (state === 'failed' || state === 'unknown' || state === 'template_not_sent') && (
          <a href={job.jobUrl} target="_blank" rel="noopener noreferrer">前往 BOSS 核对</a>
        )}
        {(state === 'template_not_sent' || state === 'unknown') && (
          <button className={styles.copyTemplate} type="button" onClick={async () => {
            try {
              await navigator.clipboard.writeText(renderGreeting(template, job))
              setNotice('已复制「' + job.title + '」的招呼模板。请先核对会话，缺少这条模板时再粘贴发送。')
            } catch { setNotice('浏览器未允许复制，请检查剪贴板权限后重试。') }
          }}>复制本岗位模板</button>
        )}
      </>,
    }
  })

  return (
    <JobBatchDialog title="BOSS 一键打招呼" open jobs={jobs} listName="本次招呼岗位" regionName="招呼发送预览"
      showProgress={started} extraSummary={<> · 自定义模板已发送 {receipts.filter(item => item.state === 'sent').length} 个</>}
      notice={notice} actions={<>
        {!!queue.length && (
          <button type="button" disabled={sending || invalid} onClick={() => void send()}>
            {sending || !started ? '确认发送招呼' : onlyUnsent ? '补发未发送模板' : '继续发送剩余岗位'}
          </button>
        )}
        <button type="button" onClick={() => {
          if (!sending) { onClose(); return }
          stopped.current = true
          setNotice(stoppingNotice)
        }}>
          {sending ? '停止后续发送' : '关闭预览'}
        </button>
      </>}>
      <label>
        招呼内容
        <textarea rows={4} maxLength={500} value={template} disabled={sending || started}
          onChange={event => setTemplate(event.target.value)} />
      </label>
      <p>使用模板 · {batch.templateName}{/\{company\}|\{job_title\}/.test(template) && ' · 发送时填入各岗位的公司或职位'}</p>
      {invalid && <p role="alert">请填写招呼内容，替换公司和职位后每条最多 500 字。</p>}
    </JobBatchDialog>
  )
}
