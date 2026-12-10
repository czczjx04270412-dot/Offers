import { useEffect, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { ArrowUpRight, Video } from 'lucide-react'
import ApplicationTemplatePanel from '../components/ApplicationTemplatePanel'
import { useWorkspace } from '../WorkspaceLayout'
import { useApplicationTemplates } from '../adapters/applicationTemplates'
import RecordPagination, {
  RECORDS_PER_PAGE,
} from '../components/RecordPagination'
import {
  formatRecordDate,
  interviewStatuses,
  reportPath,
  type InterviewRecord,
} from '../adapters/interview'
import styles from '../Workspace.module.less'

function PageHeading({
  title,
  description,
}: {
  title: string
  description: string
}) {
  return (
    <div className={styles.pageHeading}>
      <div>
        <h1>{title}</h1>
        <p>{description}</p>
      </div>
    </div>
  )
}

function EmptyState({
  icon,
  title,
  children,
}: {
  icon: ReactNode
  title: string
  children: ReactNode
}) {
  return (
    <div className={styles.empty}>
      {icon}
      <h3>{title}</h3>
      {children}
    </div>
  )
}

function HistoryFeedback() {
  const { history } = useWorkspace()
  if (history.loading)
    return (
      <p className={styles.feedback} role="status">
        正在读取面试记录…
      </p>
    )
  if (history.error)
    return (
      <div className={styles.error} role="alert">
        <p>{history.error}</p>
        <button
          type="button"
          className={styles.textButton}
          onClick={history.retry}
        >
          重新读取
        </button>
      </div>
    )
  if (history.items.length === 0)
    return (
      <EmptyState icon={<Video size={28} />} title="还没有面试记录">
        <p>这里展示已有的模拟面试记录与报告。</p>
      </EmptyState>
    )
  return null
}

function InterviewList({ items }: { items: InterviewRecord[] }) {
  return (
    <ul className={styles.recordList}>
      {items.map((item) => (
        <li key={item.session_id}>
          <div className={styles.recordDetails}>
            <h3>{item.job_title || '未命名岗位'}</h3>
            <p>
              <span>{item.company || '公司未填写'}</span>
              <time dateTime={item.created_at || undefined}>
                {formatRecordDate(item.created_at)}
              </time>
              <span className={styles.status}>
                {interviewStatuses[item.status]}
              </span>
            </p>
          </div>
          <div className={styles.recordAction}>
            {item.overall_score !== null && (
              <span className={styles.score}>
                {item.overall_score.toFixed(1)}
                <small> / 5</small>
              </span>
            )}
            <a href={reportPath(item.session_id)} className={styles.inlineLink}>
              {item.overall_score !== null ? '查看报告' : '查看记录'}
              <ArrowUpRight size={14} aria-hidden="true" />
            </a>
          </div>
        </li>
      ))}
    </ul>
  )
}

export function OverviewPage() {
  const { history, followup } = useWorkspace()
  const followedRecords = Object.values(followup.bindings).flatMap(
    (binding) => binding?.snapshot?.records || [],
  )
  const followupCount =
    Object.values(followup.loading).some(Boolean) && !followedRecords.length
      ? '—'
      : followedRecords.length
  const templateLibrary = useApplicationTemplates()
  const interviewCount =
    history.loading || history.error
      ? '—'
      : `${history.items.length}${history.hasMore ? '+' : ''}`
  return (
    <>
      <PageHeading title="我的工作台" description="汇总求职记录与历史数据。" />
      <dl className={styles.metrics}>
        <div>
          <dt>投递跟进</dt>
          <dd>{followupCount}</dd>
          <Link to="/workspace/applications">查看投递跟进</Link>
        </div>
        <div>
          <dt>邮箱投递</dt>
          <dd>{followup.bindings.email?.snapshot?.records.length ?? '—'}</dd>
          <Link to="/workspace/email">绑定邮箱与发送简历</Link>
        </div>
        <div>
          <dt>模拟面试记录</dt>
          <dd>{interviewCount}</dd>
          <Link to="/workspace/interviews">
            {history.error ? '查看读取状态' : '查看面试记录'}
          </Link>
        </div>
        <div>
          <dt>投递简历模板</dt>
          <dd>{templateLibrary.ready ? templateLibrary.templates.length : '—'}</dd>
          <Link to="/workspace/resumes">查看模板</Link>
        </div>
      </dl>
      <div className={styles.overviewColumns}>
        <section
          className={styles.panel}
          aria-labelledby="recent-interviews-title"
        >
          <header className={styles.panelHeading}>
            <h2 id="recent-interviews-title">最近面试</h2>
            <Link to="/workspace/interviews">
              全部记录
              <ArrowUpRight size={14} aria-hidden="true" />
            </Link>
          </header>
          <HistoryFeedback />
          {history.items.length > 0 && (
            <InterviewList items={history.items.slice(0, 3)} />
          )}
        </section>
        <ApplicationTemplatePanel key={templateLibrary.ownerId} library={templateLibrary} compact />
      </div>
    </>
  )
}

export function InterviewsPage() {
  const { history } = useWorkspace()
  const [page, setPage] = useState(1)
  const loadedPages = Math.max(
    1,
    Math.ceil(history.items.length / RECORDS_PER_PAGE),
  )
  const currentPage = Math.min(page, loadedPages)
  const items = history.items.slice(
    (currentPage - 1) * RECORDS_PER_PAGE,
    currentPage * RECORDS_PER_PAGE,
  )
  useEffect(() => {
    if (history.items.length === 0) setPage(1)
  }, [history.items.length])
  const changePage = (nextPage: number) => {
    setPage(nextPage)
    if (nextPage > loadedPages) {
      if (history.error) history.retry()
      else history.loadMore()
    }
  }
  return (
    <>
      <PageHeading
        title="模拟面试记录"
        description="读取已有面试记录，打开原始报告。"
      />
      <section className={styles.panel} aria-label="面试历史">
        <HistoryFeedback />
        {items.length > 0 && <InterviewList items={items} />}
        <RecordPagination
          label="面试记录分页"
          total={history.items.length}
          page={currentPage}
          hasMore={history.hasMore}
          loading={history.loading}
          onChange={changePage}
        />
      </section>
    </>
  )
}

export function ResumesPage() {
  const templateLibrary = useApplicationTemplates()
  return (
    <>
      <PageHeading
        title="投递简历模板"
        description="上传投递用的简历，在网申时选择对应版本。"
      />
      <ApplicationTemplatePanel key={templateLibrary.ownerId} library={templateLibrary} />
    </>
  )
}

