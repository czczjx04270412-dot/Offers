import { Link } from 'react-router'
import type { EmailApplicationBatch } from './useEmailApplicationBatch'
import styles from './OfficialAutofillAction.module.less'

export default function EmailApplicationPanel({
  batch,
  locked,
}: {
  batch: EmailApplicationBatch
  locked: boolean
}) {
  const { bindings, bindingId, setBindingId, setAttachment, items, message } =
    batch
  const failed = items.filter((item) => item.receipt?.state === 'failed')
  const unresolved = items.some(
    (item) =>
      item.receipt && ['pending', 'unknown'].includes(item.receipt.state),
  )
  return (
    <section className={styles.emailPanel} aria-label="邮箱投递">
      <h3>邮箱投递设置</h3>
      <p>本批岗位共用所选邮箱和简历附件，点击“一键投递”后自动发送。</p>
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
      {message && <p role="status">{message}</p>}
      {items.length > 0 && (
        <>
          <p role="status">
            共 {items.length} 个邮箱岗位，已发送{' '}
            {items.filter((item) => item.receipt?.state === 'sent').length}{' '}
            个，失败 {failed.length} 个，待确认{' '}
            {
              items.filter(
                (item) =>
                  item.receipt &&
                  ['pending', 'unknown'].includes(item.receipt.state),
              ).length
            }{' '}
            个。
          </p>
          <details>
            <summary>查看投递结果（{items.length}）</summary>
            {items.map(({ application, receipt }) => (
              <article
                key={application.operationId}
                className={styles.emailDraft}
              >
                <h4>
                  {application.job.company} · {application.job.title}
                </h4>
                <p>{application.channel.recipient}</p>
                <p role="status">{receipt?.message || '等待发送'}</p>
                <details>
                  <summary>查看自动生成的邮件</summary>
                  <p>{application.subject}</p>
                  <p className={styles.emailBody}>{application.body}</p>
                </details>
              </article>
            ))}
          </details>
          {unresolved && (
            <button
              type="button"
              disabled={locked}
              onClick={() => {
                void batch.query()
              }}
            >
              查询发送结果
            </button>
          )}
          {failed.length > 0 && (
            <button
              type="button"
              disabled={locked}
              onClick={() => {
                void batch.send(
                  items.map((item) => item.application),
                  true,
                )
              }}
            >
              重试失败投递
            </button>
          )}
          <Link to="/workspace/applications">查看投递跟进</Link>
        </>
      )}
    </section>
  )
}
