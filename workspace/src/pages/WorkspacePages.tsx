import { useEffect, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import {
  ArrowUpRight,
  ChevronDown,
  FileText,
  Settings2,
  Video,
} from 'lucide-react'
import MarkdownContent from '@resume/components/templates/shared/MarkdownContent'
import { targetKey } from '@resume/api/resume-ai-document'
import { useWorkspace } from '../WorkspaceLayout'
import { useWorkspaceResumes } from '../adapters/resume'
import { useFollowup } from '../adapters/followup'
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

function OptimizationRecords({
  items,
}: {
  items: ReturnType<typeof useWorkspaceResumes>['optimizations']
}) {
  return (
    <ul className={styles.recordList}>
      {items.map(({ resume, completed, session }) => (
        <li key={resume.id} className={styles.optimizationRecord}>
          <details>
            <summary className={styles.optimizationSummary}>
              <div className={styles.recordDetails}>
                <h3>{resume.title}</h3>
                <p>{session.jobDescription || '岗位要求未填写'}</p>
                <p>
                  <span>{completed.result.changes.length} 项修改</span>
                  <span className={styles.status}>
                    {completed.confirmed ? '已采纳' : '待确认'}
                  </span>
                </p>
              </div>
              <span className={styles.inlineLink}>
                查看对比
                <ChevronDown size={14} aria-hidden="true" />
              </span>
            </summary>
            <div className={styles.recordComparison}>
              {completed.result.changes.length === 0 && (
                <p>本次没有内容修改。</p>
              )}
              {completed.result.changes.map((change) => (
                <article key={targetKey(change)}>
                  <div className={styles.comparisonColumns}>
                    <section aria-label="优化前">
                      <h4>优化前</h4>
                      {change.before ? (
                        <MarkdownContent content={change.before} />
                      ) : (
                        <p>未填写内容</p>
                      )}
                    </section>
                    <section aria-label="优化后">
                      <h4>优化后</h4>
                      <MarkdownContent content={change.after} />
                    </section>
                  </div>
                  {change.reason && (
                    <p className={styles.changeReason}>{change.reason}</p>
                  )}
                </article>
              ))}
              {completed.result.questions.length > 0 && (
                <section aria-label="建议补充信息">
                  <h4>建议补充信息</h4>
                  <ul>
                    {completed.result.questions.map((question, index) => (
                      <li key={index}>{question}</li>
                    ))}
                  </ul>
                </section>
              )}
            </div>
          </details>
        </li>
      ))}
    </ul>
  )
}

export function OverviewPage() {
  const { history, refreshVersion } = useWorkspace()
  const followup = useFollowup(refreshVersion)
  const followedRecords = Object.values(followup.bindings).flatMap(
    (binding) => binding?.snapshot?.records || [],
  )
  const followupCount =
    Object.values(followup.loading).some(Boolean) && !followedRecords.length
      ? '—'
      : followedRecords.length
  const { optimizations } = useWorkspaceResumes()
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
          <dt>简历优化记录</dt>
          <dd>{optimizations.length}</dd>
          <span>本次页面会话</span>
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
        <section
          className={styles.panel}
          aria-labelledby="recent-optimizations-title"
        >
          <header className={styles.panelHeading}>
            <h2 id="recent-optimizations-title">简历优化记录</h2>
            <Link to="/workspace/resumes">
              全部记录
              <ArrowUpRight size={14} aria-hidden="true" />
            </Link>
          </header>
          {optimizations.length > 0 ? (
            <OptimizationRecords items={optimizations.slice(0, 3)} />
          ) : (
            <EmptyState icon={<FileText size={28} />} title="当前没有优化记录">
              <p>这里展示简历优化结果与采纳状态。</p>
            </EmptyState>
          )}
        </section>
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
  const { optimizations } = useWorkspaceResumes()
  const [page, setPage] = useState(1)
  const currentPage = Math.min(
    page,
    Math.max(1, Math.ceil(optimizations.length / RECORDS_PER_PAGE)),
  )
  const items = optimizations.slice(
    (currentPage - 1) * RECORDS_PER_PAGE,
    currentPage * RECORDS_PER_PAGE,
  )
  return (
    <>
      <PageHeading
        title="简历优化记录"
        description="查看本次页面会话的优化结果与采纳状态。"
      />
      <section className={styles.panel} aria-labelledby="resume-results-title">
        <header className={styles.panelHeading}>
          <h2 id="resume-results-title">优化结果</h2>
          <span>本次页面会话</span>
        </header>
        {items.length ? (
          <OptimizationRecords items={items} />
        ) : (
          <EmptyState icon={<FileText size={28} />} title="当前没有优化结果">
            <p>在简历编辑器完成 AI 优化后，这里会显示结果与采纳状态。</p>
          </EmptyState>
        )}
        <RecordPagination
          label="优化记录分页"
          total={optimizations.length}
          page={currentPage}
          onChange={setPage}
        />
        <p className={styles.panelNote}>
          优化结果沿用简历模块的页面会话状态，刷新或重新打开页面后可能清空。
        </p>
      </section>
    </>
  )
}

export function GreetingsPage() {
  return (
    <>
      <PageHeading title="招呼设置" description="管理招呼内容与发送方式。" />
      <section className={styles.panel}>
        <EmptyState icon={<Settings2 size={30} />} title="招呼设置接口尚未接入">
          <p>模板、AI 草稿与发送规则将在平台设置接口接入后开放。</p>
        </EmptyState>
        <dl className={styles.settingRows}>
          <div>
            <dt>招呼模板</dt>
            <dd>待接入</dd>
          </div>
          <div>
            <dt>发送方式</dt>
            <dd>待接入</dd>
          </div>
          <div>
            <dt>自动发送</dt>
            <dd>未启用</dd>
          </div>
          <div>
            <dt>HR 自动回复</dt>
            <dd>未启用</dd>
          </div>
        </dl>
      </section>
    </>
  )
}
