import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { useSearchParams } from 'react-router'
import { Modal } from 'antd'
import { ChevronDown, ChevronLeft, ChevronRight, CircleHelp, Globe2, LoaderCircle, MapPin, RefreshCw, Search, X } from 'lucide-react'
import { effectiveFilters, initialFilters, sameQuery, salaryConversionDescription, salarySortDescription, getPlatformReader, type Catalogue, type Filters, type ReaderStatus } from './api'
import { companyCategories } from './companies'
import styles from './JobSearch.module.less'
import JobResults from './JobResults'
import { sessionRow } from './catalogViewModel'
import CatalogJobSearch from './CatalogJobSearch'
import JobBatchAction from './JobBatchAction'
import { platformJobTargets } from './jobActions'
import { platformNames, platformFullNames, type JobPlatform } from './platforms'
import { isAgentDevelopmentSearch } from './jobKeywords'
import { useJobSelection } from './useJobSelection'
import { JobSearchHeader, JobSearchHeading, JobSourceSelector, type JobSourceMode } from './JobSearchChrome'
import { industryOptions as industries, jobDirections as roles, jobFilterIssues } from './model'
import { bossJobClosedEvent, bossLastRequestPage } from './reader'
import { cachedQueries } from './jobCache'
import { useAppliedBossJobs } from './useAppliedBossJobs'
import { bridge } from './bridge'
import { greetingOwner, greetingSentEvent } from './greetings'

const commonCities = ['全国', '北京', '上海', '深圳', '广州', '杭州', '成都', '武汉', '南京', '苏州', '西安']
const errorMessage = (error: unknown) => error instanceof Error ? error.message : '操作未完成，请重试。'

function Options({ values, empty = '不限' }: { values: string[]; empty?: string }) {
  return <><option value="">{empty}</option>{values.map(value => <option key={value} value={value}>{value}</option>)}</>
}

function storedSort(platform: JobPlatform) {
  try {
    const value = localStorage.getItem(`knowvia-job-sort:${platform}`)
    if (value && ['salary_desc', 'newest', 'source', 'company'].includes(value)) return value
  } catch { /* Sorting remains available when browser storage is disabled. */ }
  return initialFilters.sort
}

export default function JobSearch() {
  const [params, setParams] = useSearchParams()
  const source = params.get('source')
  const mode: JobSourceMode = source === 'boss' || source === 'liepin' || source === 'shixiseng' || source === 'catalog' || source === 'announcement' ? source : 'all'
  useEffect(() => {
    if (source && mode === 'all') setParams(previous => {
      const updated = new URLSearchParams(previous)
      updated.delete('source')
      return updated
    }, { replace: true })
  }, [source, mode, setParams])
  const changeMode = (next: JobSourceMode) => {
    if (mode === 'boss' || mode === 'liepin' || mode === 'shixiseng') getPlatformReader(mode).setReaderEnabled(false)
    setParams(previous => {
      const updated = new URLSearchParams(previous)
      if (next === 'all') updated.delete('source')
      else updated.set('source', next)
      return updated
    })
  }
  return mode === 'boss' || mode === 'liepin' || mode === 'shixiseng' ? <PlatformJobSearch key={mode} platform={mode} onModeChange={changeMode} /> : <CatalogJobSearch mode={mode} onModeChange={changeMode} />
}

function PlatformJobSearch({ platform, onModeChange }: { platform: JobPlatform; onModeChange: (mode: JobSourceMode) => void }) {
  const { request, listJobs, sessionJobs, setReaderEnabled, dismissVerification } = getPlatformReader(platform)
  const sourceName = platformNames[platform]
  useEffect(() => {
    setReaderEnabled(true)
    return () => setReaderEnabled(false)
  }, [])
  const [filters, setFilters] = useState<Filters>(() => ({ ...initialFilters, sort: storedSort(platform) }))
  const [catalogue, setCatalogue] = useState<Catalogue | null>(null)
  const [status, setStatus] = useState<ReaderStatus | null>(null)
  const [page, setPage] = useState(1)
  const [scope, setScope] = useState<'matched' | 'review'>('matched')
  const [loading, setLoading] = useState(true)
  const [connecting, setConnecting] = useState(false)
  const [collecting, setCollecting] = useState(false)
  const [enabled, setEnabled] = useState(true)
  const [error, setError] = useState('')
  const [queryError, setQueryError] = useState('')
  const [notice, setNotice] = useState('')
  const [contactCheck, setContactCheck] = useState({ busy: false, message: '' })
  const [maxPages, setMaxPages] = useState('10')
  const [history, setHistory] = useState<Filters[]>([])
  useEffect(() => {
    let current = true
    if (!collecting) void cachedQueries(platform).then(items => { if (current) setHistory(items) }).catch(() => {})
    return () => { current = false }
  }, [collecting, platform, status?.query?.keyword])
  const [refresh, setRefresh] = useState(0)
  const requestVersion = useRef(0)
  const revision = useRef(-1)
  const restoredQuery = useRef(false)
  const selectionScope = JSON.stringify(effectiveFilters({ ...filters, sort: '' }))
  const selection = useJobSelection(selectionScope)
  const applied = useAppliedBossJobs(platform === 'boss')

  const change = <K extends keyof Filters>(key: K, value: Filters[K]) => {
    if (key === 'sort') {
      try { localStorage.setItem(`knowvia-job-sort:${platform}`, value) } catch { /* Keep the current selection in memory. */ }
    }
    setFilters(previous => ({ ...previous, [key]: value }))
    setPage(1)
  }

  const refreshStatus = useCallback(async (force = false) => {
    const next = await request<ReaderStatus>('/status', { refresh: force })
    setStatus(next)
    setCollecting(next.busy)
    if (!restoredQuery.current) {
      restoredQuery.current = true
      if (next.failed_query || next.query) setFilters(previous => ({ ...previous, ...(next.failed_query || next.query), sort: storedSort(platform) }))
    }
    if (next.revision !== revision.current) {
      revision.current = next.revision
      setRefresh(value => value + 1)
    }
  }, [])

  useEffect(() => {
    const ready = (event: MessageEvent) => {
      if (event.source === window && event.origin === location.origin && event.data?.channel === 'knowvia-jobs-ready') {
        void refreshStatus(true)
      }
    }
    window.addEventListener('message', ready)
    return () => window.removeEventListener('message', ready)
  }, [refreshStatus])

  useEffect(() => {
    if (platform !== 'boss') return
    const refreshClosed = () => { void refreshStatus() }
    window.addEventListener(bossJobClosedEvent, refreshClosed)
    return () => window.removeEventListener(bossJobClosedEvent, refreshClosed)
  }, [platform, refreshStatus])

  useEffect(() => {
    let cancelled = false
    const poll = async () => {
      try { if (!cancelled) await refreshStatus() } catch (problem) {
        if (!cancelled) setError(errorMessage(problem))
      }
    }
    void poll()
    const timer = setInterval(() => { void poll() }, collecting ? 1500 : 7000)
    return () => { cancelled = true; clearInterval(timer) }
  }, [collecting, refreshStatus])

  useEffect(() => {
    const version = ++requestVersion.current
    if (!enabled) { setLoading(false); return }
    setLoading(true)
    const timer = setTimeout(() => {
      listJobs(filters, page, scope, applied).then(result => {
        if (version !== requestVersion.current) return
        const lastPage = Math.max(1, Math.ceil(result.total / result.page_size))
        if (page > lastPage) { setPage(lastPage); return }
        setCatalogue(result)
        setQueryError('')
      }).catch(problem => {
        if (version === requestVersion.current) { setQueryError(errorMessage(problem)); setCatalogue(null) }
      }).finally(() => { if (version === requestVersion.current) setLoading(false) })
    }, 250)
    return () => { clearTimeout(timer); requestVersion.current++ }
  }, [filters, page, scope, enabled, refresh, applied])

  const searchCatalogue = (event: FormEvent) => {
    event.preventDefault(); void collect(false)
  }

  const verificationAttempt = status?.source_access.verificationAttempt
  const closeVerification = () => {
    if (verificationAttempt !== undefined) setStatus(dismissVerification(verificationAttempt))
  }
  const connect = async (verification = false) => {
    setConnecting(true); setError(''); setNotice(`正在连接当前浏览器中的 ${sourceName}…`)
    try {
      const result = await request<{ message: string }>('/browser/start', { verification })
      if (verification) closeVerification()
      setNotice(result.message)
      await refreshStatus()
    } catch (problem) { setError(errorMessage(problem)); setNotice('') }
    finally { setConnecting(false) }
  }

  const collect = async (continueSearch = false, refresh = false, cached?: Filters) => {
    const selected = cached ? { ...cached, sort: filters.sort } : filters
    if (!selected.keyword.trim()) { setError('请先输入要读取的岗位关键词，例如「AI 产品经理」。'); return }
    if (selected.salary_min && selected.salary_max && Number(selected.salary_min) > Number(selected.salary_max)) { setError('薪资下限不能高于上限。'); return }
    setError(''); setNotice(''); setCollecting(true)
    try {
      const query = effectiveFilters({ ...selected, keyword: selected.keyword.trim() })
      setFilters(query)
      await request('/collect', { ...query, max_pages: Number(maxPages), continue_search: continueSearch, refresh, cache_only: Boolean(cached) })
      if (!continueSearch) {
        selection.cancel(); setPage(1); setScope('matched')
        if (scope === 'review') setCatalogue(null)
      }
      await refreshStatus()
    } catch (problem) {
      setCollecting(false); setError(errorMessage(problem))
    }
  }

  const stop = async () => {
    try { await request('/collect/stop', {}); await refreshStatus() }
    catch (problem) { setError(errorMessage(problem)) }
  }
  const verifyContacts = async () => {
    setContactCheck({ busy: true, message: '正在核对已沟通岗位…' })
    try {
      const jobs = platformJobTargets(sessionJobs()).map(({ jobId, jobUrl }) => ({ jobId, jobUrl }))
      const result = await bridge<{ checked: number; confirmed: string[]; remaining: number; pause: string }>('VERIFY_BOSS_CONTACTS', {
        jobs, userId: greetingOwner(),
      })
      if (result.confirmed.length) window.dispatchEvent(new Event(greetingSentEvent))
      const counts = result.checked || result.remaining
        ? `已核对 ${result.checked} 个，确认 ${result.confirmed.length} 个，${result.remaining} 个仍待核对。`
        : '当前结果没有待核对的沟通记录。'
      setContactCheck({ busy: false, message: counts + (result.pause ? ` ${result.pause}` : '') })
    } catch (problem) {
      setContactCheck({ busy: false, message: errorMessage(problem) })
    }
  }
  const reset = () => { setFilters(previous => ({ ...initialFilters, keyword: previous.keyword, city: previous.city })); setPage(1); setError(''); setQueryError(''); setEnabled(true) }
  const cities = [...new Set([...commonCities, ...(status?.cities || [])])]
  const total = enabled ? catalogue?.total || 0 : 0
  const jobs = enabled ? catalogue?.items || [] : []
  const selectedCount = Object.entries(filters).filter(([key, value]) =>
    !['keyword', 'city', 'sort', 'salary_unit'].includes(key) && value !== '').length
  const displayedError = queryError || error
  const invalidSalary = Boolean(filters.salary_min && filters.salary_max && Number(filters.salary_min) > Number(filters.salary_max))
  const activeQuery = status?.query
  const resultRows = jobs.map(job => {
    const row = sessionRow(job)
    if (scope === 'matched' || !activeQuery) return row
    const reasons = jobFilterIssues(job, activeQuery).map(issue => `${issue.label}${issue.missing ? '待核实' : '不符合'}`)
    return { ...row, jobType: [row.jobType, ...reasons].join(' · ') }
  })
  const queryChanged = activeQuery && !sameQuery(activeQuery, filters)
  const canContinue = status?.resumable && !queryChanged
  const resumeLabel = status?.run.stop_reason === 'page_limit' ? '继续读取' : '恢复读取'
  const readFailed = status?.run.stop_reason === 'error'
  const skippedCount = status?.run.skipped_count || 0
  const access = status?.source_access
  const accessLabel = ({ unknown: '助手已连接，平台状态待确认', checking: `正在确认 ${sourceName} 可读取状态`, ready: `${sourceName} 本次访问正常`,
    login_required: `${sourceName} 需要登录`, verification_required: `${sourceName} 访问受限，请查看平台提示`, rate_limited: `${sourceName} 请求受限，已暂停`, unavailable: `${sourceName} 当前读取失败` } as const)[access?.state || 'unknown']
  const failedQuery = status?.failed_query
  const failure = status?.run.access_problem
  const pageCacheError = readFailed && !failure ? status?.cache_error : ''
  const bossVerification = platform === 'boss' && failure === 'verification_required'
  const platformActionLabel = bossVerification ? '前往 BOSS 验证' : failure === 'login_required' ? `前往 ${sourceName} 登录` : `查看 ${sourceName} 页面`
  const resultMessage = (() => {
    if (collecting) return status?.details_busy ? '正在补全岗位…' : '正在读取岗位…'
    if (status?.extension_outdated) return '请更新浏览器助手。'
    if (status?.extension_updating) return '浏览器助手正在更新。'
    if (readFailed) {
      if (pageCacheError) return pageCacheError
      const instructions = failure === 'login_required' ? `请登录 ${sourceName} 后恢复读取。`
        : failure === 'verification_required' ? `请在 ${sourceName} 查看访问提示。`
        : failure === 'rate_limited' ? '请求较频繁，请稍后恢复读取。'
        : '读取未完成，可重试。'
      return failedQuery && activeQuery ? `${instructions}当前显示上次搜索的岗位。` : instructions
    }
    if (notice) return notice
    if (status?.cache_error) return '浏览器缓存暂不可用。'
    if (queryChanged) return '当前显示上次搜索的岗位。'
    if (status?.run.user_paused || status?.run.stop_reason === 'cancelled') return '读取已暂停。'
    if (status?.run.stop_reason === 'page_boundary') return '已达到读取上限。'
    if (status?.run.stop_reason === 'repeated' || status?.run.stop_reason === 'unconfirmed') return '读取已暂停，可继续读取。'
    if (status?.detail_counts.error || status?.detail_counts.partial) return '部分岗位详情未读到。'
    if (status?.run.stop_reason === 'source_end' && (platform !== 'boss' || status.run.confirmed_end)) return '已读到末页。'
    return ''
  })()
  const canRetryQuery = failedQuery && sameQuery(failedQuery, filters)
  const backgroundBoss = platform === 'boss' && status?.background_read
  const sourceConnected = status?.background_read ? access?.state === 'ready' : status?.browser_running
  const connectionLabel = status?.background_read ? accessLabel
    : status?.browser_running ? '当前浏览器已连接' : status?.extension_installed ? '助手已连接' : '等待浏览器助手'

  return <div className={styles.page}>
    <JobSearchHeader />
    <Modal title="请前往 BOSS 完成安全验证" centered width={420}
      open={bossVerification && readFailed && !collecting && verificationAttempt !== undefined}
      okText="前往 BOSS 验证" cancelText="稍后处理" confirmLoading={connecting}
      onCancel={closeVerification} onOk={() => { void connect(true) }}>
      <p>岗位读取已暂停。请在 BOSS 按页面提示完成验证，再回到这里点击“{failedQuery ? '恢复本次搜索' : '恢复读取'}”。</p>
      {error && <p role="alert">{error} <a href="https://www.zhipin.com/web/geek/job" target="_blank" rel="noopener noreferrer">打开 BOSS 官网</a></p>}
    </Modal>
    <main className={styles.main}>
      <JobSearchHeading>
        <div className={styles.connection}>
          <span className={styles.connectionStatus} aria-live="polite"><span className={sourceConnected ? styles.connectedDot : styles.idleDot} />{connectionLabel}</span>
          <button type="button" className={styles.secondaryButton} onClick={() => { void connect() }} disabled={connecting || collecting}>
            {connecting ? <LoaderCircle size={16} className={styles.spin} /> : <Globe2 size={16} />}{connecting ? '正在打开' : status?.browser_running || status?.background_read ? `打开 ${sourceName}` : `连接 ${sourceName}`}
          </button>
        </div>
      </JobSearchHeading>

      {status && !status.extension_installed && <details className={styles.connectionGuide}>
        <summary>先连接你正在使用的浏览器</summary>
        <p>在当前 Chrome 或 Edge 安装一次「Knowvia 岗位读取助手」，之后 {sourceName} 登录、搜索和岗位详情都在这个浏览器中打开。</p>
        <ol><li>打开浏览器的扩展管理页：Chrome 输入 <code>chrome://extensions</code>，Edge 输入 <code>edge://extensions</code>。</li>
          <li>开启“开发者模式”，点击“加载已解压的扩展程序”，选择 <code>D:\knownai\ai-job-application\consumer\extension</code>。</li>
          <li>刷新本页，点击“连接 {sourceName}”，在新标签页登录，然后返回这里搜索。</li></ol>
        <p>当前本地版支持 Chrome、Edge。内置预览浏览器请改用上述浏览器打开 <a href="http://127.0.0.1:5186/applications">本地官网</a>。</p>
      </details>}

      <section className={styles.searchPanel} aria-label="岗位搜索与筛选">
        <form className={styles.searchBar} onSubmit={searchCatalogue}>
          <div className={styles.searchInput}><Search size={16} aria-hidden="true" /><input aria-label="岗位或公司关键词" placeholder="岗位或公司，如 AI 产品经理" maxLength={100} value={filters.keyword} onChange={event => change('keyword', event.target.value)} /></div>
          <div className={styles.cityInput}><MapPin size={16} aria-hidden="true" /><select aria-label="工作城市" value={filters.city} onChange={event => change('city', event.target.value)}>{cities.map(city => <option key={city}>{city}</option>)}</select></div>
          <button type="submit" className={styles.primaryButton} disabled={!enabled || collecting || connecting}>{status?.details_busy ? '正在完善详情…' : collecting ? '正在搜索…' : '搜索岗位'}</button>
        </form>

        <div className={styles.filters}>
          <label className={styles.field}>学历要求<select value={filters.education} onChange={event => change('education', event.target.value)}><Options values={['大专', '本科', '硕士', '博士']} /></select></label>
          <label className={styles.field}>行业<select value={filters.industry} onChange={event => change('industry', event.target.value)}><Options values={industries} /></select></label>
          <label className={styles.field}>岗位方向<select value={roles.includes(filters.keyword) ? filters.keyword : ''} onChange={event => change('keyword', event.target.value)}><Options values={roles} empty={filters.keyword && !roles.includes(filters.keyword) ? '自定义' : '不限'} /></select></label>
          <div className={styles.companyField}><span>企业类别</span><div className={styles.chips} role="group" aria-label="企业类别">{companyCategories.map(value => <button type="button" key={value} aria-pressed={filters.company_type === value} className={filters.company_type === value ? styles.selectedChip : styles.chip} onClick={() => change('company_type', value)}>{value || '不限'}</button>)}</div></div>
        </div>

        <div className={styles.secondRow}>
          <div className={styles.typeFilter}><span>招聘类型</span><div className={styles.chips} role="group" aria-label="招聘类型">{['', '实习', '校招', '社招'].map(value => <button type="button" key={value} aria-pressed={filters.job_type === value} className={filters.job_type === value ? styles.selectedChip : styles.chip} onClick={() => { change('job_type', value); change('graduate_year', ''); change('experience', '') }}>{value || '不限'}</button>)}</div></div>
          {selectedCount > 0 && <button type="button" className={styles.resetButton} onClick={reset}><X size={14} />清除条件 ({selectedCount})</button>}
        </div>

        <p className={styles.filterHint}>学历按岗位要求精确匹配；招聘类型为“不限”时，含“实习”的关键词会自动选择实习</p>
        {isAgentDevelopmentSearch(filters.keyword) && <p className={styles.filterHint}>按岗位名称和职责核对 Agent 开发方向。{platform === 'boss' && '职责待核实的岗位可在“查看未匹配岗位”中查看。'}</p>}
        <div className={styles.additionalFilters}>
          {filters.job_type === '校招' ? <label className={styles.field}>毕业届数<select value={filters.graduate_year} onChange={event => change('graduate_year', event.target.value)}><Options values={Array.from({ length: 4 }, (_, index) => String(new Date().getFullYear() - 1 + index))} /></select></label>
            : <label className={styles.field}>经验要求<select value={filters.experience} onChange={event => change('experience', event.target.value)}><Options values={['经验不限', '在校', '应届', '1年以内', '1-3年', '3-5年', '5-10年']} /></select></label>}
          <fieldset className={styles.salary}><legend>薪资范围</legend><input aria-label="最低薪资" type="number" min="0" placeholder="最低" value={filters.salary_min} onChange={event => change('salary_min', event.target.value)} /><span>—</span><input aria-label="最高薪资" type="number" min="0" placeholder="最高" value={filters.salary_max} onChange={event => change('salary_max', event.target.value)} /><select aria-label="薪资单位" value={filters.salary_unit} onChange={event => change('salary_unit', event.target.value)}><option value="月">元 / 月</option><option value="天">元 / 天</option></select></fieldset>
        </div>
        {(filters.salary_min || filters.salary_max) && <p className={styles.filterHint}>{salaryConversionDescription}薪资区间有重叠的岗位会保留。</p>}
      </section>

      <JobSourceSelector mode={platform} onModeChange={onModeChange} enabled={enabled} onToggle={() => { selection.cancel(); setEnabled(value => !value); setPage(1) }} />

      <section className={styles.results} aria-labelledby="job-results-heading" aria-busy={loading}>
        <div className={styles.resultsToolbar}>
          <div className={styles.resultsLead}>
            <JobBatchAction key={selectionScope} disabled={!enabled || total === 0 || scope === 'review'}
              selecting={selection.active} selectedCount={selection.selectedRows.length} onStart={selection.start} onCancel={selection.cancel}
              onSelectPage={!loading && scope === 'matched' && resultRows.length > 0 ? () => selection.toggle(resultRows, true) : undefined}
              selection={() => ({ type: 'platform_jobs', jobs: platformJobTargets(sessionJobs().filter(job => selection.selectedKeys.has(`${platform}:${job.id}`))) })} />
            <div className={styles.resultTitle}><h2 id="job-results-heading">岗位列表</h2><span aria-live="polite">{total} 个岗位</span>
              {status?.run.list_checked_at && <span>上次检查 <time dateTime={status.run.list_checked_at}>{new Date(status.run.list_checked_at).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })}</time></span>}
            </div>
          </div>
          <div className={styles.resultActions}>
            {platform === 'boss' && total > 0 && <button type="button" className={styles.readButton}
              disabled={contactCheck.busy || collecting} onClick={() => { void verifyContacts() }}>核对已沟通</button>}
            {history.length > 0 && <label className={styles.readCount}>历史搜索<select aria-label="历史搜索" value="" disabled={collecting} onChange={event => {
              const cached = history[Number(event.target.value)]
              if (cached) void collect(false, false, cached)
            }}><option value="" disabled>选择记录</option>{history.map((query, i) => <option key={JSON.stringify(query)} value={i}>{[query.keyword, query.city, query.education, query.job_type, query.industry, query.company_type, query.experience, query.graduate_year, query.salary_min && `最低${query.salary_min}元/${query.salary_unit}`, query.salary_max && `最高${query.salary_max}元/${query.salary_unit}`].filter(Boolean).join(' · ')}</option>)}</select></label>}
            <select aria-label="岗位排序" value={filters.sort} onChange={event => change('sort', event.target.value)}><option value="salary_desc">薪资从高到低</option><option value="newest">最新岗位优先</option><option value="source">{sourceName} 返回顺序</option><option value="company">按公司排列</option></select>
            <label className={styles.readCount}>读取范围<select aria-label="读取页数" disabled={collecting} value={maxPages} onChange={event => setMaxPages(event.target.value)}>{['1', '3', '5', '10', '20', '50'].map(value => <option key={value} value={value}>{value} 页</option>)}{platform === 'boss' && <option value={bossLastRequestPage}>读到末页</option>}</select></label>
            {collecting ? <button type="button" className={styles.readButton} onClick={() => { void stop() }}><X size={15} />停止读取</button>
              : canRetryQuery ? <button type="button" className={styles.readButton} disabled={connecting || !enabled} onClick={() => { void collect(false, true) }}><RefreshCw size={15} />恢复本次搜索</button>
              : canContinue ? <button type="button" className={styles.readButton} disabled={connecting || !enabled} onClick={() => { void collect(true) }}><RefreshCw size={15} />{resumeLabel}</button> : null}
            {!collecting && <button type="button" className={styles.readButton} disabled={connecting || !enabled || !filters.keyword.trim()} onClick={() => { void collect(false, true) }}><RefreshCw size={15} />读取最新</button>}
            {(scope === 'review' || Boolean(status?.candidates && status.candidates.uncertain + status.candidates.excluded > 0)) &&
              <button type="button" className={styles.readButton} onClick={() => {
                selection.cancel(); setPage(1); setScope(scope === 'matched' ? 'review' : 'matched')
              }}>{scope === 'matched' ? '查看未匹配岗位' : '返回匹配岗位'}</button>}
          </div>
        </div>

        <details className={styles.resultGuide}><summary><CircleHelp size={16} aria-hidden="true" />排序与岗位信息说明<ChevronDown size={16} aria-hidden="true" /></summary>
          {filters.sort === 'salary_desc' && <p>{salarySortDescription}</p>}
          {filters.sort === 'newest' && <p>按平台披露的发布或更新时间从新到旧排列，未披露时间的岗位排在最后。</p>}
          <p>岗位详情会自动补全。未获取到的岗位信息统一显示“未知”。</p>
        </details>
        {contactCheck.message && <div className={styles.resultFeedback} role="status">{contactCheck.message}</div>}
        {displayedError && <div className={styles.error} role="alert"><span>{displayedError}</span>{invalidSalary
          ? <button type="button" onClick={() => { change('salary_min', ''); change('salary_max', ''); setQueryError('') }}>清除薪资条件</button>
          : <button type="button" onClick={() => { setQueryError(''); void connect() }}>重试连接</button>}</div>}
        {!displayedError && resultMessage && <div className={styles.resultFeedback}>
          <span role="status">{resultMessage}</span>
          {!collecting && readFailed && !pageCacheError && (!failure || failure === 'login_required' || failure === 'verification_required') &&
            <button type="button" className={styles.readButton} disabled={connecting} onClick={() => { void connect(bossVerification) }}>{platformActionLabel}</button>}
        </div>}

        {Boolean(status?.closed_jobs) && <p className={styles.detailStatus} role="status">
          已确认 {status?.closed_jobs} 个职位关闭，已从岗位列表移除。
        </p>}
        {resultRows.length > 0 ? <JobResults jobs={resultRows} sort={filters.sort} applied={applied}
          selection={scope === 'matched' && selection.active ? { selectedKeys: selection.selectedKeys, onChange: selection.toggle } : undefined} /> : <div className={styles.empty}>
          {loading || collecting ? <LoaderCircle size={30} className={styles.spin} /> : <Search size={30} strokeWidth={1.4} />}
          <h3>{loading || collecting ? '正在查询岗位' : !enabled ? '请选择招聘来源' : invalidSalary ? '请调整薪资范围' : displayedError ? '暂时无法加载岗位' : readFailed ? '本次岗位读取未完成' : skippedCount ? '暂未获得可展示的岗位' : activeQuery ? '没有符合条件的岗位' : '从一个岗位关键词开始'}</h3>
          {!readFailed && <p>{loading || collecting ? '结果会逐页显示。' : !enabled ? `选择 ${platformFullNames[platform]}后搜索岗位。` : invalidSalary ? '最低薪资需要小于或等于最高薪资。' : displayedError ? '请恢复连接后重试。' : activeQuery ? '可调整关键词或筛选条件。' : backgroundBoss ? '输入关键词搜索岗位。' : `连接并登录 ${sourceName} 后搜索岗位。`}</p>}
          {!loading && !collecting && selectedCount > 0 && !displayedError && !readFailed && !skippedCount && <button type="button" className={styles.secondaryButton} onClick={reset}>清除筛选条件</button>}
        </div>}

        <div className={styles.resultsFooter}><p><CircleHelp size={16} aria-hidden="true" />已读取岗位保存在当前浏览器，重新打开后可继续查看。点击投递地址查看职位详情并投递。</p>
          {total > 20 && <nav className={styles.pagination} aria-label="岗位分页"><button type="button" aria-label="上一页" disabled={page <= 1 || loading} onClick={() => setPage(value => value - 1)}><ChevronLeft size={17} /></button><span>结果页 {page} / {Math.ceil(total / 20)}</span><button type="button" aria-label="下一页" disabled={page >= Math.ceil(total / 20) || loading} onClick={() => setPage(value => value + 1)}><ChevronRight size={17} /></button></nav>}
        </div>
      </section>
    </main>
  </div>
}
