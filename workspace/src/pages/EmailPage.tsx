import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { useWorkspace } from '../WorkspaceLayout'
import { mailRequest, type MailBinding, type MailSession } from '@jobs/mailbox'
import { conversationUrl, type FollowupRecord } from '../adapters/followup'
import RecordTimestamp from '../components/RecordTimestamp'
import RecordPagination, {
  RECORDS_PER_PAGE,
} from '../components/RecordPagination'
import styles from '../Workspace.module.less'

export default function EmailPage() {
  const { refreshVersion, followup } = useWorkspace()
  const records = followup.bindings.email?.snapshot?.records || []
  const [page, setPage] = useState(1)
  const [bindings, setBindings] = useState<MailBinding[]>([])
  const [session, setSession] = useState<MailSession | null>(null)
  const [provider, setProvider] = useState('qq')
  const [address, setAddress] = useState('')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  async function refresh(sync = true) {
    try {
      setSession(await mailRequest<MailSession>('/session'))
      const result = await mailRequest<{ bindings: MailBinding[] }>('/bindings')
      setBindings(result.bindings)
      if (sync) await followup.read('email', true)
      setMessage('')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '邮箱服务暂不可用。')
    }
  }
  useEffect(() => {
    void refresh(false)
    const visible = () => {
      if (document.visibilityState === 'visible') void refresh(false)
    }
    window.addEventListener('focus', visible)
    document.addEventListener('visibilitychange', visible)
    return () => {
      window.removeEventListener('focus', visible)
      document.removeEventListener('visibilitychange', visible)
    }
  }, [refreshVersion])
  async function bind() {
    setBusy(true)
    setMessage('')
    try {
      if (provider === 'gmail') {
        const result = await mailRequest<{ url: string }>('/oauth/start', {})
        const target = new URL(result.url)
        if (target.origin !== 'https://accounts.google.com')
          throw new Error('Google 授权地址无效。')
        location.assign(target.href)
      } else {
        await mailRequest('/bind', {
          provider,
          address,
          authorizationCode: code,
        })
        setCode('')
        await refresh()
      }
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : '绑定未成功，请核对授权。',
      )
    } finally {
      setCode('')
      setBusy(false)
    }
  }
  async function unbind(id: string) {
    setBusy(true)
    try {
      await mailRequest('/unbind', { bindingId: id })
      await refresh()
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '解除绑定未成功。')
    } finally {
      setBusy(false)
    }
  }
  async function openRecord(record: FollowupRecord) {
    const binding = followup.bindings.email
    if (binding) await followup.acknowledge('email', binding, record)
  }
  const currentPage = Math.min(
    page,
    Math.max(1, Math.ceil(records.length / RECORDS_PER_PAGE)),
  )
  return (
    <>
      <div className={styles.pageHeading}>
        <div>
          <h1>邮箱投递</h1>
          <p>管理发件邮箱，查看官网岗位的一键投递记录。</p>
        </div>
        <Link
          to="/applications?source=catalog"
          className={styles.primaryButton}
        >
          前往官网企业投递
        </Link>
      </div>
      {message && (
        <p className={styles.feedback} role="alert">
          {message}
        </p>
      )}
      {session?.identityMode === 'local-browser' && (
        <p className={styles.panelNote}>
          当前绑定属于本地浏览器会话，凭据加密保存在本机邮件服务。
        </p>
      )}
      <section className={styles.panel} aria-label="邮箱绑定">
        <header className={styles.panelHeading}>
          <h2>邮箱绑定</h2>
          <button
            type="button"
            className={styles.textButton}
            onClick={() => void refresh()}
          >
            刷新连接
          </button>
        </header>
        <form
          className={styles.emailForm}
          onSubmit={(event) => {
            event.preventDefault()
            void bind()
          }}
        >
          <label>
            邮箱服务
            <select
              value={provider}
              disabled={busy}
              onChange={(event) => {
                setProvider(event.target.value)
                setCode('')
              }}
            >
              <option value="qq">QQ邮箱</option>
              <option value="163">网易163邮箱</option>
              <option value="gmail">Gmail</option>
            </select>
          </label>
          {provider !== 'gmail' && (
            <>
              <label>
                邮箱地址
                <input
                  type="email"
                  required
                  value={address}
                  disabled={busy}
                  onChange={(event) => setAddress(event.target.value)}
                  autoComplete="email"
                />
              </label>
              <label>
                客户端授权码
                <input
                  type="password"
                  required
                  value={code}
                  disabled={busy}
                  onChange={(event) => setCode(event.target.value)}
                  autoComplete="new-password"
                />
              </label>
            </>
          )}
          {provider === 'gmail' && !session?.gmailConfigured && (
            <p>管理员需配置 Google Cloud 应用和 OAuth 回调地址后开放授权。</p>
          )}
          <button
            className={styles.primaryButton}
            disabled={
              busy || (provider === 'gmail' && !session?.gmailConfigured)
            }
          >
            {busy
              ? '正在验证…'
              : provider === 'gmail'
                ? 'Google 授权绑定'
                : '验证并绑定'}
          </button>
        </form>
        <ul className={styles.recordList}>
          {bindings.map((binding) => (
            <li key={binding.id}>
              <div>
                <strong>{binding.address}</strong>
                <p>
                  {binding.state === 'connected'
                    ? '已连接'
                    : binding.state === 'needs-auth'
                      ? '需要重新授权'
                      : '连接中断'}{' '}
                  {binding.error}
                </p>
                {binding.synced && (
                  <small>
                    最近同步 {new Date(binding.synced).toLocaleString('zh-CN')}
                  </small>
                )}
              </div>
              <button
                type="button"
                disabled={busy}
                className={styles.textButton}
                onClick={() => void unbind(binding.id)}
              >
                解除绑定
              </button>
            </li>
          ))}
        </ul>
      </section>
      <section className={styles.panel} aria-label="邮箱投递记录">
        <header className={styles.panelHeading}>
          <h2>邮箱投递记录</h2>
          <button
            type="button"
            className={styles.textButton}
            onClick={() => void refresh()}
          >
            刷新记录
          </button>
        </header>
        <div className={styles.tableScroll}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th>企业名称</th>
                <th>投递岗位</th>
                <th>投递时间</th>
                <th>简历版本</th>
                <th>回复</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {records
                .slice(
                  (currentPage - 1) * RECORDS_PER_PAGE,
                  currentPage * RECORDS_PER_PAGE,
                )
                .map((record) => {
                  const url = conversationUrl(record)
                  return (
                    <tr key={record.id}>
                      <td>{record.company}</td>
                      <td>{record.title}</td>
                      <td>
                        <RecordTimestamp value={record.appliedAt} />
                      </td>
                      <td>{record.resumeName}</td>
                      <td>
                        {record.hasNewReply && (
                          <span className={styles.newReply}>有新回复</span>
                        )}
                      </td>
                      <td>
                        {url && (
                          <a
                            href={url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className={styles.inlineLink}
                            onClick={() => void openRecord(record)}
                          >
                            前往聊天
                          </a>
                        )}
                        {record.mailboxAddress && (
                          <span className={styles.mailboxHint}>
                            登录 {record.mailboxAddress}
                          </span>
                        )}
                      </td>
                    </tr>
                  )
                })}
            </tbody>
          </table>
        </div>
        {!records.length && (
          <p className={styles.feedback}>发送简历后在这里查看投递记录。</p>
        )}
        <RecordPagination
          label="邮箱投递分页"
          total={records.length}
          page={currentPage}
          loading={false}
          onChange={setPage}
        />
      </section>
    </>
  )
}
