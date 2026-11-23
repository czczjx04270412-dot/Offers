import { useEffect, useRef, useState } from 'react'
import { Modal } from 'antd'
import {
  requestJobAction,
  type JobActionRequest,
  type JobActionSelection,
} from './jobActions'
import styles from './JobSearch.module.less'
import GreetingBatchPanel from './GreetingBatchPanel'
import {
  greetingOwner,
  readGreetingSettings,
  saveGreetingSettings,
  defaultGreetingSettings,
  type GreetingBatch,
} from './greetings'

export default function JobBatchAction({
  action,
  selection,
  disabled,
  selecting,
  selectedCount,
  onStart,
  onCancel,
  onSelectPage,
}: {
  action: JobActionRequest['action']
  selection: () => JobActionSelection
  disabled: boolean
  selecting: boolean
  selectedCount: number
  onStart: () => void
  onCancel: () => void
  onSelectPage?: () => void
}) {
  const pending = useRef(false)
  const preparation = useRef<AbortController | null>(null)
  useEffect(() => () => preparation.current?.abort(), [])
  const [submitting, setSubmitting] = useState(false)
  const [message, setMessage] = useState('')
  const [greetings, setGreetings] = useState<GreetingBatch | null>(null)
  const [settings, setSettings] = useState(() => {
    try {
      return readGreetingSettings(greetingOwner())
    } catch {
      return structuredClone(defaultGreetingSettings)
    }
  })
  useEffect(() => {
    if (selecting) {
      try {
        setSettings(readGreetingSettings(greetingOwner()))
      } catch (error) {
        setMessage(
          error instanceof Error ? error.message : '招呼设置无法读取。',
        )
      }
    }
  }, [selecting])
  async function submit() {
    if (pending.current) return
    if (!selecting) {
      setMessage('')
      onStart()
      return
    }
    if (selectedCount === 0) return
    pending.current = true
    const controller = new AbortController()
    preparation.current = controller
    setSubmitting(true)
    try {
      const result = await requestJobAction(
        {
          version: 1,
          operationId: crypto.randomUUID(),
          action,
          selection: selection(),
          greetingTemplateId: settings.activeTemplateId,
        },
        controller.signal,
      )
      if (controller.signal.aborted) {
        setMessage('招呼准备已取消。')
        return
      }
      if (result.status === 'greeting_ready') {
        setGreetings(result.batch)
        setMessage('')
        return
      }
      setMessage(
        result.status === 'blocked'
          ? result.message
          : '任务已创建，可在工作台查看进度。',
      )
      if (result.status !== 'blocked') onCancel()
    } catch {
      setMessage('暂时无法发起操作，请稍后重试。')
    } finally {
      pending.current = false
      setSubmitting(false)
    }
  }
  return (
    <div className={styles.batchAction}>
      <div className={`${styles.batchControls} ${styles.greetingControls}`}>
        <button
          type="button"
          className={styles.batchButton}
          disabled={
            disabled || submitting || (selecting && selectedCount === 0)
          }
          onClick={() => {
            void submit()
          }}
        >
          {action === 'greet' ? '一键打招呼' : '一键投递'}
        </button>
        {selecting && (
          <>
            <span className={styles.selectionCount} aria-live="polite">
              已选 {selectedCount} 个岗位
            </span>
            <div className={styles.selectionActions}>
              <button
                type="button"
                className={styles.cancelSelection}
                disabled={submitting}
                onClick={() => {
                  setMessage('')
                  onCancel()
                }}
              >
                取消选择
              </button>
              <button type="button" className={styles.cancelSelection} disabled={submitting || !onSelectPage} onClick={onSelectPage}>
                一键勾选
              </button>
            </div>
          </>
        )}
      </div>
      {message && <p role="status">{message}</p>}
      {selecting && action === 'greet' && (
        <label>
          本次招呼模板
          <select
            aria-label="本次招呼模板"
            value={settings.activeTemplateId}
            disabled={submitting || !settings.templates.length}
            onChange={(event) => {
              try {
                const latest = {
                  ...readGreetingSettings(greetingOwner()),
                  activeTemplateId: event.target.value,
                }
                saveGreetingSettings(greetingOwner(), latest)
                setSettings(latest)
              } catch (error) {
                setMessage(
                  error instanceof Error ? error.message : '模板未能切换。',
                )
              }
            }}
          >
            {!settings.templates.length && <option value="">暂无模板</option>}
            {settings.templates.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <Modal
        title="BOSS 一键打招呼"
        open={action === 'greet' && (submitting || !!greetings)}
        footer={null}
        width={760}
        maskClosable={!greetings}
        keyboard={!greetings}
        closable={!greetings}
        onCancel={() => {
          preparation.current?.abort()
          setGreetings(null)
        }}
      >
        {submitting && (
          <div>
            <p role="status">正在准备招呼内容…</p>
            <button type="button" onClick={() => preparation.current?.abort()}>
              取消准备
            </button>
          </div>
        )}
        {greetings && (
          <GreetingBatchPanel
            key={greetings.targets[0].operationId}
            batch={greetings}
            onSendStart={onCancel}
            onClose={() => setGreetings(null)}
          />
        )}
      </Modal>
    </div>
  )
}
