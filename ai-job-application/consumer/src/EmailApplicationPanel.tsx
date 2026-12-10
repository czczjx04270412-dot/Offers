import { Link } from 'react-router'
import type { EmailApplicationBatch } from './useEmailApplicationBatch'
import styles from './EmailApplicationPanel.module.less'

export default function EmailApplicationPanel({
  batch,
  locked,
  earliestStartDate,
  onEarliestStartDateChange,
}: {
  batch: EmailApplicationBatch
  locked: boolean
  earliestStartDate?: string
  onEarliestStartDateChange: (value: string) => void
}) {
  const { bindings, bindingId, setBindingId, setAttachment } = batch
  return (
    <section className={styles.emailPanel} aria-label="邮箱投递">
      <h3>邮箱投递设置</h3>
      <p>本批岗位共用所选邮箱和简历附件，核对收件人和邮件内容后点击「确认发送邮件」。</p>
      <div className={styles.emailAccount}>
        <label>
          发件邮箱{' '}
          <select
            aria-label="发件邮箱"
            value={bindingId}
            disabled={locked}
            onChange={(event) => setBindingId(event.target.value)}
          >
            <option value="">请选择已绑定邮箱</option>
            {bindings.map((item) => (
              <option
                value={item.id}
                key={item.id}
                disabled={item.state !== 'connected'}
              >
                {item.address}
                {item.state === 'connected' ? '' : '（需重新连接）'}
              </option>
            ))}
          </select>
        </label>
        <label>
          本批简历附件{' '}
          <input
            aria-label="本批简历附件"
            type="file"
            accept=".pdf,.doc,.docx"
            disabled={locked}
            onChange={(event) => setAttachment(event.target.files?.[0] || null)}
          />
        </label>
        {earliestStartDate !== undefined && (
          <label>
            最早到岗时间{' '}
            <input
              aria-label="最早到岗时间"
              type="date"
              value={earliestStartDate}
              disabled={locked}
              required
              onChange={(event) => onEarliestStartDateChange(event.target.value)}
            />
          </label>
        )}
        <div className={styles.emailActions}>
          <Link to="/workspace/email" target="_blank" rel="noreferrer">
            管理邮箱绑定
          </Link>
          <button
            type="button"
            disabled={locked}
            onClick={() => {
              void batch.refreshBindings()
            }}
          >
            刷新邮箱绑定
          </button>
        </div>
      </div>
    </section>
  )
}
