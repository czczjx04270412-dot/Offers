import { useState } from 'react'
import {
  Link,
  NavLink,
  Outlet,
  useLocation,
  useOutletContext,
} from 'react-router'
import {
  BriefcaseBusiness,
  FileText,
  FolderOpen,
  LayoutDashboard,
  Mail,
  RefreshCw,
  Settings2,
  SlidersHorizontal,
  Video,
} from 'lucide-react'
import { useInterviewHistory } from './adapters/interview'
import { useBrowserConnection } from './adapters/browser'
import { useFollowup } from './adapters/followup'
import styles from './Workspace.module.less'

const sections = [
  { path: '/workspace', label: '总览', icon: LayoutDashboard, end: true },
  {
    path: '/workspace/applications',
    label: '投递跟进',
    icon: BriefcaseBusiness,
  },
  { path: '/workspace/greetings', label: '招呼设置', icon: Settings2 },
  { path: '/workspace/interviews', label: '模拟面试记录', icon: Video },
  { path: '/workspace/email', label: '邮箱投递', icon: Mail },
  { path: '/workspace/resumes', label: '投递简历模板', icon: FileText },
  { path: '/workspace/materials', label: '网申资料库', icon: FolderOpen },
  { path: '/workspace/models', label: '模型设置', icon: SlidersHorizontal },
]

interface WorkspaceContext {
  history: ReturnType<typeof useInterviewHistory>
  browser: ReturnType<typeof useBrowserConnection>
  refreshVersion: number
  followup: ReturnType<typeof useFollowup>
}

export function useWorkspace() {
  return useOutletContext<WorkspaceContext>()
}

export default function WorkspaceLayout() {
  const { pathname } = useLocation()
  const needsHistory =
    /^\/workspace\/?$/.test(pathname) ||
    /^\/workspace\/interviews\/?$/.test(pathname)
  const history = useInterviewHistory(needsHistory)
  const browser = useBrowserConnection()
  const [refreshVersion, setRefreshVersion] = useState(0)
  const followup = useFollowup(refreshVersion)
  const hasNewReplies = Object.values(followup.bindings).some((binding) =>
    binding?.snapshot?.records.some((record) => record.hasNewReply),
  )
  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <Link to="/" className={styles.brand} aria-label="返回 KNOWVIA 首页">
          <img src="/imgs/knowvia-logo.png" alt="KNOWVIA" />
        </Link>
        <nav className={styles.mainNavigation} aria-label="主要功能">
          <Link to="/resume">AI简历优化</Link>
          <Link to="/interview-assistant">AI辅助面试</Link>
          <Link to="/interview">AI模拟面试</Link>
          <Link to="/applications">AI网申投递</Link>
          <Link to="/agent-learning">Agent学习</Link>
          <Link to="/workspace" aria-current="page">
            我的工作台
          </Link>
        </nav>
        <Link to="/" className={styles.back}>
          返回首页
        </Link>
      </header>
      <div className={styles.body}>
        <aside className={styles.sidebar}>
          <h2>我的工作台</h2>
          <nav aria-label="工作台分区" className={styles.sectionNavigation}>
            {sections.map(({ path, label, icon: Icon, end }) => (
              <NavLink key={path} to={path} end={end} aria-label={label}>
                {path === '/workspace/applications' && hasNewReplies && (
                  <span
                    className={styles.navigationReplyDot}
                    role="status"
                    aria-label="投递跟进有新回复"
                  />
                )}
                <Icon size={18} aria-hidden="true" />
                {label}
              </NavLink>
            ))}
          </nav>
          <div className={styles.connection}>
            <span>BOSS 浏览器助手</span>
            <p role="status">{browser.status}</p>
          </div>
        </aside>
        <main className={styles.main} id="workspace-content">
          <div className={styles.toolbar}>
            <button
              type="button"
              className={styles.textButton}
              disabled={history.loading || browser.checking}
              onClick={() => {
                history.refresh()
                browser.refresh()
                setRefreshVersion((value) => value + 1)
              }}
            >
              <RefreshCw size={14} aria-hidden="true" />
              刷新数据
            </button>
          </div>
          <Outlet
            context={
              {
                history,
                browser,
                refreshVersion,
                followup,
              } satisfies WorkspaceContext
            }
          />
        </main>
      </div>
    </div>
  )
}
