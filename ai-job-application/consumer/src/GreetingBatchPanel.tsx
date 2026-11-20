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

const statusLabels = {
  sent: '模板已发送',
  already_contacted: '已沟通',
  failed: '发送失败',
  unknown: '待核对',
  needs_review: '待核对岗位',
  template_not_sent: '模板未发送',
}

export default function GreetingBatchPanel({
  batch,
  onClose,
}: {
  batch: GreetingBatch
  onClose: () => void
}) {
  const [template, setTemplate] = useState(batch.template)
  const [receipts, setReceipts] = useState<Record<string, GreetingReceipt>>({})
  const [inFlight, setInFlight] = useState<string[]>([])
  const [sending, setSending] = useState(false)
  const [started, setStarted] = useState(false)
  const [notice, setNotice] = useState('')
  const running = useRef(false)
  const stopped = useRef(false)
  const mounted = useRef(false)
  const queue = batch.targets.filter(target => {
    const receipt = receipts[target.operationId]
    return !receipt || receipt.state === 'needs_review' || (receipt.state === 'failed' && receipt.pause)
      || receipt.state === 'template_not_sent'
  }).map(target => ({
    target, text: renderGreeting(template, target.job), reviewTabId: receipts[target.operationId]?.reviewTabId,
  }))
  const invalid = queue.some(({ text }) => !text || text.length > 500)
  const processed = Object.values(receipts).filter(item => item.state !== 'needs_review' && !(item.state === 'failed' && item.pause)).length
  const onlyUnsent = queue.every(({ target }) => receipts[target.operationId]?.state === 'template_not_sent')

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
      setStarted(true)
      const ordered = [...queue].sort((a, b) => Number(b.reviewTabId !== undefined) - Number(a.reviewTabId !== undefined))
      const source = ordered.values()
      const worker = async () => {
        while (!stopped.current) {
          const next = source.next()
          if (next.done) return
          const { target, text, reviewTabId } = next.value
          const id = target.operationId
          let receipt
          do {
            setInFlight(current => [...current, id])
            receipt = await sendGreeting(batch, target, text, () => stopped.current, batchId, reviewTabId)
            if (!mounted.current) return
            setInFlight(current => current.filter(item => item !== id))
            // The extension has not touched BOSS for a queued request.
            if (receipt?.state === 'queued' && !stopped.current) await new Promise(resolve => setTimeout(resolve, 1200))
          } while (receipt?.state === 'queued' && !stopped.current)
          if (!receipt || receipt.state === 'queued') return
          setReceipts(current => ({
            ...current, [id]: receipt.state === 'failed' && receipt.pause ? { reviewTabId, ...receipt } : receipt,
          }))
          if (receipt.pause) {
            stopped.current = true
            setNotice('队列已暂停。处理提示后可继续发送未完成的岗位。')
          }
        }
      }
      await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, worker))
    } catch (error) {
      if (mounted.current) setNotice(error instanceof Error ? error.message : '暂时无法开始发送。')
    } finally {
      if (pooled) await bridge('FINISH_GREETING_BATCH', { batchId }).catch(() => {})
      running.current = false
      if (mounted.current) setSending(false)
    }
  }
  useEffect(() => {
    mounted.current = true
    const initial = new AbortController()
    if (batch.autoSend) queueMicrotask(() => {
      if (!initial.signal.aborted) void send()
    })
    return () => {
      initial.abort()
      mounted.current = false
      stopped.current = true
    }
  }, [])

  return (
    <section className={styles.panel} aria-label="招呼发送预览">
      <div className={styles.summary}>
        <strong>已选 {batch.targets.length} 个岗位</strong>
        {started && <span>模板已发送 {Object.values(receipts).filter(item => item.state === 'sent').length} 个 · 已处理 {processed} / {batch.targets.length}</span>}
      </div>
      <ul aria-label="本次招呼岗位">
        {batch.targets.map(({ job, operationId }) => {
          const receipt = receipts[operationId]
          const state = receipt?.state
          const label = receipt?.reason === 'verification' ? '待平台验证'
            : receipt?.reason === 'login' ? '待登录' : state && statusLabels[state]
          return (
            <li key={operationId}>
              <div className={styles.jobRow}>
                <strong>{job.company} · {job.title}</strong>
                {started && <span className={styles.jobStatus} data-state={state}>{inFlight.includes(operationId) ? '发送中' : label || '待发送'}</span>}
              </div>
              {receipt && <p role="status">{receipt.message}</p>}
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
            </li>
          )
        })}
      </ul>
      <label>
        招呼内容
        <textarea rows={4} maxLength={500} value={template} disabled={sending || started}
          onChange={event => setTemplate(event.target.value)} />
      </label>
      <p>使用模板 · {batch.templateName}{/\{company\}|\{job_title\}/.test(template) && ' · 发送时填入各岗位的公司或职位'}</p>
      {invalid && <p role="alert">请填写招呼内容，替换公司和职位后每条最多 500 字。</p>}
      {notice && <p role="status">{notice}</p>}
      <div className={styles.actions}>
        {!!queue.length && (
          <button type="button" disabled={sending || invalid} onClick={() => void send()}>
            {sending || !started ? '确认发送招呼' : onlyUnsent ? '补发未发送模板' : '继续发送剩余岗位'}
          </button>
        )}
        <button type="button" onClick={() => {
          if (!sending) { onClose(); return }
          stopped.current = true
          setNotice('已停止排队，正在等待已开始岗位的回执。')
        }}>
          {sending ? '停止后续发送' : '关闭预览'}
        </button>
      </div>
    </section>
  )
}
