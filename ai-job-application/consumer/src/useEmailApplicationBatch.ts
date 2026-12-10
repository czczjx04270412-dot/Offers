import { useEffect, useRef, useState } from 'react'
import {
  assertEmailResumeCurrent,
  getEmailReceipt,
  sendEmailApplication,
  type EmailApplication,
  type EmailReceipt,
} from './emailApplications'
import { mailAttachment, mailRequest, type MailBinding } from './mailbox'

export interface EmailBatchItem {
  application: EmailApplication
  receipt?: EmailReceipt
}

function applicationKey(application: EmailApplication) {
  return JSON.stringify([
    application.ownerId,
    application.job.jobId,
    application.resumeId,
    application.revision,
  ])
}

// One configuration and attachment serve every selected official email channel.
export function useEmailApplicationBatch(
  resumeKey: string,
  enabled: boolean,
  onSent: (ownerId: string, jobId: string) => void,
) {
  const [bindings, setBindings] = useState<MailBinding[]>([])
  const [bindingId, setBindingId] = useState('')
  const [attachment, setAttachment] = useState<File | null>(null)
  const [items, setItems] = useState<EmailBatchItem[]>([])
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const ledger = useRef<EmailBatchItem[]>([])
  const history = useRef(new Map<string, EmailBatchItem>())
  const sending = useRef(false)
  const stopped = useRef(false)
  const mounted = useRef(true)
  const previousKey = useRef(resumeKey)
  const currentKey = useRef(resumeKey)
  currentKey.current = resumeKey

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  async function refreshBindings() {
    try {
      const result = await mailRequest<{ bindings: MailBinding[] }>('/bindings')
      if (!mounted.current) return
      setBindings(result.bindings)
      setBindingId((previous) =>
        result.bindings.some(
          (item) => item.id === previous && item.state === 'connected',
        )
          ? previous
          : result.bindings.find((item) => item.state === 'connected')?.id ||
            '',
      )
      setMessage('')
    } catch (error) {
      if (mounted.current)
        setMessage(
          error instanceof Error ? error.message : '邮箱绑定读取失败。',
        )
    }
  }

  useEffect(() => {
    if (!enabled) return
    void refreshBindings()
    const refresh = () => {
      if (!sending.current) void refreshBindings()
    }
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [enabled])

  useEffect(() => {
    if (previousKey.current === resumeKey) return
    previousKey.current = resumeKey
    setAttachment(null)
    if (ledger.current.length)
      setMessage('简历或账号已变更，请重新选择当前简历附件。')
    ledger.current = []
    history.current.clear()
    setItems([])
  }, [resumeKey])

  function publish(next: EmailBatchItem[]) {
    ledger.current = next
    next.forEach((item) =>
      history.current.set(applicationKey(item.application), item),
    )
    if (mounted.current) setItems(next)
  }

  async function validate() {
    if (
      !bindings.some(
        (item) => item.id === bindingId && item.state === 'connected',
      )
    )
      throw new Error('请先在工作台绑定发件邮箱，并选择已连接的邮箱。')
    if (!attachment) throw new Error('请为本批岗位选择一次简历附件。')
    return mailAttachment(attachment)
  }

  async function send(applications: EmailApplication[], retry = false) {
    if (!applications.length || sending.current) return
    sending.current = true
    stopped.current = false
    setBusy(true)
    setMessage('')
    const runKey = currentKey.current
    try {
      const file = await validate()
      if (currentKey.current !== runKey || !mounted.current) return
      applications.forEach(assertEmailResumeCurrent)
      const batch = applications.map((application) => {
        const existing = history.current.get(applicationKey(application))
        if (existing && !(retry && existing.receipt?.state === 'failed'))
          return existing
        return {
          application: retry
            ? { ...application, operationId: crypto.randomUUID() }
            : application,
        } as EmailBatchItem
      })
      publish(batch)
      for (const item of batch) {
        if (item.receipt) continue
        if (stopped.current || !mounted.current || currentKey.current !== runKey) break
        assertEmailResumeCurrent(item.application)
        item.receipt = {
          operationId: item.application.operationId,
          state: 'pending',
          message: '正在发送…',
        }
        publish([...batch])
        item.receipt = await sendEmailApplication(
          item.application,
          bindingId,
          file,
        )
        if (item.receipt.state === 'sent')
          onSent(item.application.ownerId, item.application.job.jobId)
        if (currentKey.current !== runKey) break
        publish([...batch])
      }
    } catch (error) {
      if (mounted.current)
        setMessage(
          error instanceof Error
            ? error.message
            : '批量投递未完成，请检查发送结果。',
        )
    } finally {
      sending.current = false
      if (mounted.current) setBusy(false)
    }
  }

  async function query() {
    if (sending.current) return
    sending.current = true
    setBusy(true)
    const runKey = currentKey.current
    try {
      for (const item of ledger.current) {
        if (
          !item.receipt ||
          !['unknown', 'pending'].includes(item.receipt.state)
        )
          continue
        assertEmailResumeCurrent(item.application)
        item.receipt = await getEmailReceipt(item.application.operationId)
        if (item.receipt.state === 'sent')
          onSent(item.application.ownerId, item.application.job.jobId)
        if (currentKey.current !== runKey) return
        publish([...ledger.current])
      }
    } catch (error) {
      if (mounted.current)
        setMessage(
          error instanceof Error ? error.message : '发送结果暂不可用。',
        )
    } finally {
      sending.current = false
      if (mounted.current) setBusy(false)
    }
  }

  return {
    bindings,
    bindingId,
    setBindingId,
    attachment,
    setAttachment,
    items,
    message,
    busy,
    validate,
    send,
    stop: () => { stopped.current = true },
    query,
    refreshBindings,
  }
}

export type EmailApplicationBatch = ReturnType<typeof useEmailApplicationBatch>
