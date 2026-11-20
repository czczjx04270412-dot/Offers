import { useState } from 'react'
import { Link } from 'react-router'
import { ExternalLink, RefreshCw } from 'lucide-react'
import { useWorkspace } from '../WorkspaceLayout'
import {
  conversationUrl,
  progressLabels,
  followupPlatforms,
  type FollowupPlatform,
} from '../adapters/followup'
import PlatformGroup from '../components/PlatformGroup'
import RecordTimestamp from '../components/RecordTimestamp'
import RecordPagination, {
  RECORDS_PER_PAGE,
} from '../components/RecordPagination'
import styles from '../Workspace.module.less'

export default function ApplicationsPage() {
  const { followup } = useWorkspace()
  const [pages, setPages] = useState<Partial<Record<FollowupPlatform, number>>>(
    {},
  )
  return (
    <>
      <div className={styles.pageHeading}>
        <div>
          <h1>投递跟进</h1>
          <p>查看投递进度与新回复，前往原平台继续沟通。</p>
        </div>
      </div>
      {followupPlatforms.map((platform) => {
        const binding = followup.bindings[platform.id]
        const rows = binding?.snapshot?.records || []
        const page = Math.min(
          pages[platform.id] || 1,
          Math.max(1, Math.ceil(rows.length / RECORDS_PER_PAGE)),
        )
        const unread = rows.some((row) => row.hasNewReply)
        return (
          <PlatformGroup
            key={platform.id}
            platform={platform}
            unread={unread}
            status={
              followup.loading[platform.id]
                ? '正在同步…'
                : binding?.state === 'connected'
                  ? `${rows.length} 条记录`
                  : '待连接'
            }
          >
            <div className={styles.followupToolbar}>
              {platform.id === 'email' ? (
                <Link to="/workspace/email" className={styles.inlineLink}>
                  管理邮箱绑定与投递
                </Link>
              ) : (
                <button
                  className={styles.textButton}
                  type="button"
                  disabled={followup.loading[platform.id]}
                  onClick={() => void followup.read(platform.id, true, true)}
                >
                  连接{platform.name}
                </button>
              )}
              <button
                type="button"
                className={styles.textButton}
                disabled={followup.loading[platform.id]}
                onClick={() => void followup.read(platform.id, true)}
              >
                <RefreshCw size={14} />
                同步记录
              </button>
              {platform.id !== 'email' && binding?.enabled && (
                <button
                  type="button"
                  className={styles.textButton}
                  disabled={followup.loading[platform.id]}
                  onClick={() => void followup.disconnect(platform.id)}
                >
                  停止监控
                </button>
              )}
            </div>
            {binding?.error && (
              <p role="status" className={styles.feedback}>
                {binding.error}
              </p>
            )}
            <div className={styles.tableScroll}>
              <table
                className={styles.table}
                aria-label={`${platform.name}投递跟进`}
              >
                <thead>
                  <tr>
                    <th>企业名称</th>
                    <th>投递岗位</th>
                    <th>投递时间</th>
                    <th>简历版本</th>
                    <th>回复与进度</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {rows
                    .slice(
                      (page - 1) * RECORDS_PER_PAGE,
                      page * RECORDS_PER_PAGE,
                    )
                    .map((row) => {
                      const url = conversationUrl(row)
                      return (
                        <tr key={row.id}>
                          <td>{row.company || '平台未提供'}</td>
                          <td>{row.title || '平台未提供'}</td>
                          <td>
                            <RecordTimestamp value={row.appliedAt} />
                          </td>
                          <td>{row.resumeName || '平台未提供'}</td>
                          <td>
                            {row.hasNewReply ? (
                              <span className={styles.newReply}>有新回复</span>
                            ) : (
                              progressLabels[row.status] || '平台状态待核对'
                            )}
                          </td>
                          <td>
                            {url ? (
                              <a
                                className={styles.inlineLink}
                                href={url}
                                target="_blank"
                                rel="noopener noreferrer"
                                onClick={() =>
                                  binding &&
                                  void followup.acknowledge(
                                    platform.id,
                                    binding,
                                    row,
                                  )
                                }
                              >
                                前往聊天
                                <ExternalLink size={13} />
                              </a>
                            ) : (
                              '会话链接待同步'
                            )}
                            {row.mailboxAddress && (
                              <span className={styles.mailboxHint}>
                                登录 {row.mailboxAddress}
                              </span>
                            )}
                          </td>
                        </tr>
                      )
                    })}
                </tbody>
              </table>
            </div>
            {!rows.length && (
              <p className={styles.feedback}>
                {followup.loading[platform.id]
                  ? '正在读取记录…'
                  : binding?.state === 'connected'
                    ? '当前没有投递或回复记录。'
                    : '连接平台后显示可同步的记录。'}
              </p>
            )}
            <RecordPagination
              label={`${platform.name}跟进分页`}
              total={rows.length}
              page={page}
              loading={false}
              onChange={(value) =>
                setPages((previous) => ({ ...previous, [platform.id]: value }))
              }
            />
            {binding?.snapshot && (
              <p className={styles.panelNote}>
                最近同步{' '}
                {new Date(binding.snapshot.syncedAt).toLocaleString('zh-CN')}。
                {followup.loading[platform.id] &&
                  '正在更新，保留上次同步记录。'}
              </p>
            )}
          </PlatformGroup>
        )
      })}
    </>
  )
}
