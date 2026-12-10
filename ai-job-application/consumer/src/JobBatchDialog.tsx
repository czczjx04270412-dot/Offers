import type { ReactNode } from 'react'
import { Modal } from 'antd'
import styles from './GreetingBatchPanel.module.less'

export type BatchJobState = 'queued' | 'running' | 'applied' | 'attention' | 'failed' | 'cancelled'

export interface BatchJobResult {
  id: string
  company: string
  title: string
  state: BatchJobState
  label: string
  message?: string
  processed?: boolean
  applied?: boolean
  attention?: boolean
  details?: ReactNode
}

export default function JobBatchDialog({
  title, open, jobs, listName, regionName, showProgress, extraSummary, children, notice, actions, onDismiss,
}: {
  title: string
  open: boolean
  jobs: BatchJobResult[]
  listName: string
  regionName?: string
  showProgress?: boolean
  extraSummary?: ReactNode
  children?: ReactNode
  notice?: string
  actions?: ReactNode
  onDismiss?: () => void
}) {
  const applied = jobs.filter(job => job.applied ?? job.state === 'applied').length
  const attention = jobs.filter(job => job.attention ?? job.state === 'attention').length
  const failed = jobs.filter(job => job.state === 'failed').length
  const processed = jobs.filter(job => job.processed ?? !['queued', 'running'].includes(job.state)).length
  return (
    <Modal title={title} open={open} footer={null} width={760}
      closable={Boolean(onDismiss)} maskClosable={Boolean(onDismiss)} keyboard={Boolean(onDismiss)} onCancel={onDismiss}>
      <section className={styles.panel} aria-label={regionName}>
        {jobs.length > 0 && <>
          <div className={styles.summary}>
            <strong>已选 {jobs.length} 个岗位</strong>
            {showProgress && <span aria-live="polite">已投递 {applied} 个 · 待核对 {attention} 个
              {failed > 0 && <> · 失败 {failed} 个</>}{extraSummary} · 已处理 {processed} / {jobs.length}</span>}
          </div>
          <ul className={styles.jobs} aria-label={listName}>
            {jobs.map(job => (
              <li key={job.id}>
                <div className={styles.jobRow}>
                  <strong>{job.company} · {job.title}</strong>
                  {showProgress && <span className={styles.jobStatus} data-state={job.state}>{job.label}</span>}
                </div>
                {job.message && <p role="status">{job.message}</p>}
                {job.details}
              </li>
            ))}
          </ul>
        </>}
        {children}
        {notice && <p role="status">{notice}</p>}
        {actions && <div className={styles.actions}>{actions}</div>}
      </section>
    </Modal>
  )
}
