import { useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { Check, Menu, X } from 'lucide-react'
import styles from './JobSearch.module.less'

export type JobSourceMode = 'all' | 'boss' | 'liepin' | 'shixiseng' | 'catalog' | 'announcement'
export interface SourceSelectorProps {
  mode: JobSourceMode
  onModeChange: (mode: JobSourceMode) => void
  enabled?: boolean
  onToggle?: () => void
}

export function JobSearchHeader() {
  const [menuOpen, setMenuOpen] = useState(false)
  return <header className={styles.header}>
    <Link to="/" className={styles.brand} aria-label="返回 KNOWVIA 首页"><img src="/imgs/knowvia-logo.png" alt="KNOWVIA" /></Link>
    <button type="button" className={styles.menuButton} aria-label={menuOpen ? '收起导航' : '展开导航'} aria-expanded={menuOpen} aria-controls="job-navigation" onClick={() => setMenuOpen(value => !value)}>{menuOpen ? <X size={16} /> : <Menu size={16} />}</button>
    <nav id="job-navigation" className={`${styles.navigation} ${menuOpen ? styles.navigationOpen : ''}`} aria-label="主要功能">
      <Link to="/resume">AI简历优化</Link><Link to="/interview-assistant">AI辅助面试</Link><Link to="/interview">AI模拟面试</Link><Link to="/applications" aria-current="page">AI网申投递</Link><Link to="/agent-learning">Agent学习</Link>
        <Link to="/workspace">我的工作台</Link>
    </nav>
    <Link to="/" className={styles.homeLink}>返回首页</Link>
  </header>
}

export function JobSearchHeading({ children }: { children?: ReactNode }) {
  return <div className={styles.pageHeading}><div><h1>网申投递</h1><p>按条件查找岗位，直达招聘详情</p></div>{children}</div>
}

const sources: { name: string; subtitle: string; logo: string; mode: JobSourceMode }[] = [
  { name: '全部', subtitle: '已收录与本次读取', logo: '', mode: 'all' },
  { name: '企业官网', subtitle: '企业官方发布', logo: '', mode: 'catalog' },
  { name: '人社', subtitle: '已收录招聘公告', logo: 'mohrss.jpeg', mode: 'announcement' },
  { name: 'BOSS直聘', subtitle: '招聘平台', logo: 'boss.ico', mode: 'boss' },
  { name: '猎聘网', subtitle: '招聘平台', logo: 'liepin.ico', mode: 'liepin' },
  { name: '实习僧', subtitle: '招聘平台', logo: 'shixiseng.ico', mode: 'shixiseng' },
]

export function JobSourceSelector({ mode, onModeChange, enabled = true, onToggle }: SourceSelectorProps) {
  return <section className={styles.sourceSection} aria-labelledby="job-sources-heading">
    <div className={styles.sectionLabel}><h2 id="job-sources-heading">招聘来源</h2><span>先查询已收录岗位，连接平台后可读取新岗位</span></div>
    <div className={styles.sources}>{sources.map(source => {
      const selected = source.mode === mode && enabled
      return <button type="button" key={source.name}
        aria-label={source.name} aria-pressed={selected}
        className={`${styles.source} ${selected ? styles.sourceSelected : ''}`}
        onClick={() => { if (source.mode === mode) onToggle?.(); else onModeChange(source.mode) }}>
        {source.logo ? <img className={styles.sourceLogo} src={`/imgs/job-sources/${source.logo}`} alt={`${source.name}标志`} /> : <span className={styles.officialBadge} aria-hidden="true">{source.mode === 'all' ? '全部' : '官网'}</span>}
        <span className={styles.sourceText}><strong>{source.name}</strong><small>{source.subtitle}</small></span>
        <span className={styles.sourceCheck}>{selected && <Check size={13} strokeWidth={2.4} />}</span>
      </button>
    })}</div>
  </section>
}
