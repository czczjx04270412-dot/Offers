import { initialFilters, sameQuery, type Filters, type Job } from './model'
import { normalizeJobTime } from './jobTime'
import { isJobPlatform, platformJobLink, platformJobPath, type JobPlatform } from './platforms'
import type { ReaderStatus } from './api'

export interface CachedJobSearch {
  version: 1
  savedAt: string
  query: Filters
  failedQuery?: Filters
  sourceKeyword?: string
  jobs: Job[]
  pending: Job[]
  excluded?: Job[]
  seen: string[]
  sourceEnd: 'source_end' | 'repeated' | null
  run: ReaderStatus['run']
}
const databaseName = 'knowvia-job-search'
const storeName = 'searches'
let platformCachesPruned = false
const jobFields = ['id', 'title', 'company', 'salary', 'city', 'education', 'experience', 'industry',
  'company_type', 'graduate_year', 'job_type', 'deadline', 'url', 'description', 'detail_security_id'] as const

function cachedJob(value: unknown, platform: JobPlatform): Job | null {
  if (!value || typeof value !== 'object') return null
  const job = value as Job
  if ((job.platform || 'boss') !== platform || !jobFields.every(key => typeof job[key] === 'string')
    || !platformJobLink(job.url, platform) || new URL(job.url).pathname !== job.id
    || !['unread', 'reading', 'complete', 'partial', 'error'].includes(job.detail_state)
    || !Array.isArray(job.company_tags)) return null
  const clean = Object.fromEntries(jobFields.map(key => [key, job[key]])) as unknown as Job
  if (platform !== 'boss') clean.platform = platform
  clean.company_tags = job.company_tags.filter(tag => typeof tag === 'string')
  clean.detail_state = job.detail_state === 'reading' ? 'unread' : job.detail_state
  if (typeof job.detail_error === 'string') clean.detail_error = job.detail_error
  if (platform === 'boss' && typeof job.source_page === 'number' && Number.isInteger(job.source_page)
    && job.source_page >= 1 && job.source_page <= 500) clean.source_page = job.source_page
  for (const field of ['published_at', 'updated_at'] as const) {
    const value = normalizeJobTime(job[field])
    if (value) clean[field] = value
  }
  if (typeof job.company_focus === 'string') clean.company_focus = job.company_focus
  if (typeof job.company_source === 'string') {
    try {
      const url = new URL(job.company_source)
      if (url.protocol === 'https:' && !url.username && !url.password) clean.company_source = job.company_source
    } catch { /* Ignore an invalid reference. */ }
  }
  return clean
}

function cachedFilters(value: unknown): Filters | null {
  if (!value || typeof value !== 'object') return null
  const fields = value as Partial<Filters>
  if (typeof fields.keyword !== 'string' || typeof fields.city !== 'string') return null
  return Object.fromEntries(Object.entries(initialFilters).map(([key, fallback]) =>
    [key, typeof fields[key as keyof Filters] === 'string' ? fields[key as keyof Filters] : fallback])) as unknown as Filters
}

function readCachedSearch(value: unknown, platform: JobPlatform): CachedJobSearch | null {
  if (!value) return null
  const data = value as CachedJobSearch
  if (data.version !== 1 || !data.query || typeof data.query.keyword !== 'string'
    || typeof data.query.city !== 'string' || !Array.isArray(data.jobs) || !Array.isArray(data.pending)
    || !Array.isArray(data.seen) || typeof data.savedAt !== 'string' || !Number.isFinite(Date.parse(data.savedAt))
    || !data.run || typeof data.run.message !== 'string'
    || !['idle', 'running', 'done', 'partial', 'error'].includes(data.run.state)
    || ![null, 'page_limit', 'page_boundary', 'source_end', 'repeated', 'unconfirmed', 'error', 'cancelled'].includes(data.run.stop_reason)
    || !['found', 'raw_count', 'skipped_count', 'pages_read', 'next_page'].every(key => {
      const number = data.run[key as keyof ReaderStatus['run']]
      return typeof number === 'number' && Number.isSafeInteger(number) && number >= 0
    }) || data.run.next_page < 1 || data.run.next_page > 501
    || ![null, 'source_end', 'repeated'].includes(data.sourceEnd)) throw new Error('Invalid cached search')
  const query = cachedFilters(data.query)!
  const failedQuery = cachedFilters(data.failedQuery)
  return { version: 1, savedAt: data.savedAt, query,
    ...(failedQuery ? { failedQuery } : {}),
    ...(typeof data.sourceKeyword === 'string' && data.sourceKeyword.trim() ? { sourceKeyword: data.sourceKeyword } : {}),
    jobs: data.jobs.map(job => cachedJob(job, platform)).filter((job): job is Job => Boolean(job)),
    pending: data.pending.map(job => cachedJob(job, platform)).filter((job): job is Job => Boolean(job)),
    ...(Array.isArray(data.excluded) ? { excluded: data.excluded.map(job => cachedJob(job, platform)).filter((job): job is Job => Boolean(job)) } : {}),
    seen: data.seen.filter(id => typeof id === 'string' && platformJobPath(platform, id)),
    sourceEnd: data.sourceEnd, run: { ...data.run } }
}

const latestKey = (platform: JobPlatform) => platform === 'boss' ? 'latest' : `latest:${platform}`
const emptyFailure = (value: CachedJobSearch) => !value.jobs.length && !value.pending.length && !value.run.raw_count
  && ['error', 'cancelled'].includes(value.run.stop_reason || '')
const queryKey = (platform: JobPlatform, query: Filters) => `${latestKey(platform)}:query:${JSON.stringify(
  Object.keys(initialFilters).filter(key => key !== 'sort').map(key => String(query[key as keyof Filters]).trim()))}`

export function cachedQueries(platform: JobPlatform): Promise<Filters[]> {
  const prefix = latestKey(platform) + ':query:'
  const fields = Object.keys(initialFilters).filter(key => key !== 'sort')
  return withSearchStore('readonly', (store, result) => {
    const queries: Filters[] = []
    const cursor = store.openKeyCursor(IDBKeyRange.bound(prefix, prefix + '\uffff'))
    cursor.onsuccess = () => {
      const row = cursor.result
      if (!row) { result(queries); return }
      try {
        const values = JSON.parse(String(row.key).slice(prefix.length))
        if (Array.isArray(values) && values.length === fields.length && values.every(value => typeof value === 'string')) {
          queries.push({ ...initialFilters, ...Object.fromEntries(fields.map((field, index) => [field, values[index]])) })
        }
      } catch { /* Older or malformed query keys can be ignored. */ }
      row.continue()
    }
  })
}

interface FailedSearch { at: string; message: string; access?: ReaderStatus['run']['access_problem'] }
export function failedSearch(platform: JobPlatform, filters: Filters): Promise<FailedSearch | undefined> {
  return withSearchStore('readonly', (store, result) => {
    const request = store.get(['failed-search', queryKey(platform, filters)])
    request.onsuccess = () => result(request.result)
  })
}
export function recordFailedSearch(platform: JobPlatform, filters: Filters, failure: FailedSearch) {
  return withSearchStore<void>('readwrite', store => {
    const key = ['failed-search', queryKey(platform, filters)]
    const request = store.get(key)
    request.onsuccess = () => {
      if (!request.result || request.result.at <= failure.at) store.put(failure, key)
    }
  })
}

function canReplace(previous: CachedJobSearch | undefined, value: CachedJobSearch) {
  if (!previous) return true
  const savedBefore = Date.parse(previous.savedAt)
  if (!Number.isFinite(savedBefore)) return true
  const timestamp = (search: CachedJobSearch) => Date.parse(search.run?.started_at || '') || Date.parse(search.savedAt)
  const order = timestamp(value) - timestamp(previous)
  if (order === 0 && value.run.incremental && (
    (previous.run?.incremental && previous.run.incremental.nextPage > value.run.incremental.nextPage)
    || (!previous.run?.incremental && previous.run?.list_checked_at === value.run.started_at)
  )) return false
  return order > 0 || (order === 0 && (previous.run?.next_page || 1) <= value.run.next_page
    && Date.parse(value.savedAt) >= savedBefore)
}

function withSearchStore<T>(mode: IDBTransactionMode, use: (store: IDBObjectStore, result: (value: T) => void) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    try {
      for (const key of Object.keys(localStorage)) {
        if (key.startsWith('knowvia-job-sort:') && !isJobPlatform(key.slice('knowvia-job-sort:'.length))) localStorage.removeItem(key)
      }
    } catch { /* IndexedDB remains usable when preference storage is unavailable. */ }
    if (typeof indexedDB === 'undefined') { reject(new Error('Browser storage unavailable')); return }
    const opening = indexedDB.open(databaseName, 1)
    opening.onupgradeneeded = () => { opening.result.createObjectStore(storeName) }
    opening.onerror = () => reject(opening.error)
    opening.onblocked = () => reject(new Error('Browser storage blocked'))
    opening.onsuccess = () => {
      const db = opening.result
      let result: T
      const prune = !platformCachesPruned
      const transaction = db.transaction(storeName, prune ? 'readwrite' : mode)
      const store = transaction.objectStore(storeName)
      if (prune) {
        const cursor = store.openKeyCursor(IDBKeyRange.bound('latest:', 'latest;', false, true))
        cursor.onsuccess = () => {
          const entry = cursor.result
          if (!entry) return
          const key = String(entry.key)
          const namespace = key.split(':')[1]
          // BOSS query history uses latest:query; other platforms own latest:<platform>.
          if (namespace !== 'query' && !isJobPlatform(namespace)) store.delete(entry.primaryKey)
          entry.continue()
        }
      }
      use(store, value => { result = value })
      transaction.oncomplete = () => { platformCachesPruned = true; db.close(); resolve(result) }
      transaction.onabort = () => { db.close(); reject(transaction.error) }
      transaction.onerror = () => { db.close(); reject(transaction.error) }
    }
  })
}

export interface BossPagePayload { jobs: unknown[]; hasMore: boolean | null }
export interface SavedBossPage { id: string; startedAt: string; page: number; payload: BossPagePayload }
const rawKey = (key: string, page: number, update = false) => [update ? 'boss-update-page' : 'boss-page', key, page]
const pendingKey = (key: string, update = false) => [update ? 'boss-update-pending' : 'boss-pending-page', key]

// One raw copy per query and page. A small pointer marks the page whose parsed
// snapshot has not yet committed. Old snapshots and their v1 keys stay readable.
export function storeBossPage(query: Filters, raw: SavedBossPage, forList: boolean, update = false): Promise<boolean> {
  const key = queryKey('boss', query)
  return withSearchStore('readwrite', (store, result) => {
    const request = store.get(rawKey(key, raw.page, update))
    const pending = store.get(pendingKey(key, update))
    const snapshot = store.get(key)
    snapshot.onsuccess = () => {
      const run = snapshot.result?.run
      if (request.result?.startedAt > raw.startedAt || pending.result?.startedAt > raw.startedAt
        || run?.started_at > raw.startedAt || (forList && run?.started_at === raw.startedAt && (update ? run.incremental?.nextPage : run.next_page) > raw.page)) {
        result(false)
        return
      }
      store.put(raw, rawKey(key, raw.page, update))
      if (forList) store.put({ page: raw.page, id: raw.id, startedAt: raw.startedAt }, pendingKey(key, update))
      result(true)
    }
  })
}

export function pendingBossPage(query: Filters, page: number, update = false): Promise<SavedBossPage | undefined> {
  const key = queryKey('boss', query)
  return withSearchStore('readonly', (store, result) => {
    const pending = store.get(pendingKey(key, update))
    pending.onsuccess = () => {
      if (pending.result?.page !== page) return
      const raw = store.get(rawKey(key, page, update))
      raw.onsuccess = () => { if (raw.result?.id === pending.result.id) result(raw.result) }
    }
  })
}

function acknowledgePage(store: IDBObjectStore, key: string, id: string) {
  for (const update of [false, true]) {
    const pending = store.get(pendingKey(key, update))
    pending.onsuccess = () => { if (pending.result?.id === id) store.delete(pendingKey(key, update)) }
  }
}

export function rejectBossPage(query: Filters, id: string): Promise<void> {
  return withSearchStore('readwrite', store => acknowledgePage(store, queryKey('boss', query), id))
}

function accessCache(mode: IDBTransactionMode, key: string, value?: CachedJobSearch, platform?: JobPlatform, pageId?: string): Promise<unknown> {
  return withSearchStore(mode, (store, setResult) => {
    const operation = store.get(key)
    operation.onsuccess = () => {
      setResult(operation.result)
      if (mode !== 'readwrite' || !platform || !value) return
      setResult(false)
      if (!canReplace(operation.result, value)) return
      const latest = latestKey(platform)
      const current = store.get(latest)
      current.onsuccess = () => {
        const previous = current.result as CachedJobSearch | undefined
        const previousQuery = cachedFilters(previous?.query)
        const previousKey = previousQuery ? queryKey(platform, previousQuery) : null
        if (previousKey === key && !canReplace(previous, value)) return
        store.put(value, key)
        if (value.run.pages_read && !value.failedQuery && value.run.started_at) {
          const failureKey = ['failed-search', key]
          const failure = store.get(failureKey)
          failure.onsuccess = () => {
            if (failure.result && failure.result.at <= value.run.started_at!) store.delete(failureKey)
          }
        }
        if (pageId) acknowledgePage(store, key, pageId)
        setResult(true)
        if (previousKey && previousKey !== key) {
          // Migrate single-slot legacy results without replacing newer query history.
          const history = store.get(previousKey)
          history.onsuccess = () => {
            if (history.result) return
            try {
              const validated = readCachedSearch(previous, platform)
              if (validated) store.put(validated, previousKey)
            } catch { /* Malformed legacy data is not migrated. */ }
          }
        }
        if (!previousKey || !previous || Date.parse(previous.savedAt) <= Date.parse(value.savedAt)) store.put(value, latest)
      }
    }
  })
}
export async function loadJobCache(platform: JobPlatform = 'boss', query?: Filters): Promise<CachedJobSearch | null> {
  if (!isJobPlatform(platform)) throw new Error('不支持的招聘平台。')
  if (!query) return readCachedSearch(await accessCache('readonly', latestKey(platform)), platform)
  for (const key of [queryKey(platform, query), latestKey(platform)]) {
    const raw = await accessCache('readonly', key)
    try {
      const saved = readCachedSearch(raw, platform)
      if (saved && sameQuery(saved.query, query) && !emptyFailure(saved)) return saved
    } catch { /* A malformed entry cannot supply this query. Keep storage errors visible. */ }
  }
  return null
}
export async function saveJobCache(value: CachedJobSearch, platform: JobPlatform = 'boss', pageId?: string): Promise<boolean> {
  if (!isJobPlatform(platform)) throw new Error('不支持的招聘平台。')
  if (emptyFailure(value)) return false
  return (await accessCache('readwrite', queryKey(platform, value.query), value, platform, pageId)) === true
}

const closedBossKey = (path: string) => ['boss-closed-job', path]

export function loadClosedBossJobs(): Promise<string[]> {
  return withSearchStore('readonly', (store, done) => {
    const request = store.getAllKeys(IDBKeyRange.bound(closedBossKey(''), closedBossKey('\uffff')))
    request.onsuccess = () => done(request.result.flatMap(key =>
      Array.isArray(key) && typeof key[1] === 'string' && platformJobPath('boss', key[1]) ? [key[1]] : []))
  })
}

export function saveClosedBossJob(path: string): Promise<void> {
  return withSearchStore('readwrite', (store, done) => {
    const request = store.put(true, closedBossKey(path))
    request.onsuccess = () => done(undefined)
  })
}

const bossRecordKey = (id: string) => ['boss-completed-job', id]
let bossIndexReady: Promise<void> | undefined

function indexExistingBossJobs() {
  // Version 1 stored completed jobs inside individual query snapshots.
  // Build the shared index once, in a single transaction including its completion marker.
  return bossIndexReady ||= withSearchStore<void>('readwrite', store => {
    const marker = 'boss-completed-jobs-index-v1'
    const check = store.get(marker)
    check.onsuccess = () => {
      if (check.result) return
      const indexed = new Set<string>()
      function index(value: unknown) {
        let saved
        try { saved = readCachedSearch(value, 'boss') } catch { return }
        if (!saved) return
        for (const job of [...saved.jobs, ...saved.pending, ...(saved.excluded || [])]) {
          if (job.detail_state !== 'complete' || indexed.has(job.id)) continue
          indexed.add(job.id)
          const key = bossRecordKey(job.id)
          const found = store.getKey(key)
          found.onsuccess = () => { if (!found.result) store.put(job, key) }
        }
      }
      const latest = store.get('latest')
      latest.onsuccess = () => index(latest.result)
      const cursor = store.openCursor(IDBKeyRange.bound('latest:query:', 'latest:query:\uffff'))
      cursor.onsuccess = () => {
        const entry = cursor.result
        if (!entry) { store.put(true, marker); return }
        index(entry.value)
        entry.continue()
      }
    }
  }).catch(error => { bossIndexReady = undefined; throw error })
}

// A successful write is the receipt. Checking and inserting in the same transaction
// keeps the first committed job, including when different tabs see the same ID.
export async function reuseBossJobs(jobs: Job[]): Promise<Job[]> {
  if (!jobs.length) return jobs
  await indexExistingBossJobs()
  return withSearchStore(jobs.some(job => job.detail_state === 'complete') ? 'readwrite' : 'readonly', (store, done) => {
    const savedById = new Map<string, Job>()
    const distinct = new Map<string, Job>()
    for (const job of jobs) if (distinct.get(job.id)?.detail_state !== 'complete') distinct.set(job.id, job)
    let remaining = distinct.size
    for (const job of distinct.values()) {
      const key = bossRecordKey(job.id)
      const lookup = store.get(key)
      lookup.onsuccess = () => {
        const saved = cachedJob(lookup.result, 'boss')
        if (saved?.detail_state === 'complete' && saved.id === job.id) savedById.set(job.id, saved)
        else if (job.detail_state === 'complete') {
          store.put(job, key)
          savedById.set(job.id, job)
        }
        if (--remaining === 0) done(jobs.map(current => {
          const record = savedById.get(current.id)
          if (!record) return current
          const merged = { ...record, url: current.url, detail_security_id: current.detail_security_id, source_page: current.source_page }
          // Reuse the verified detail while displaying the listing as returned for this search.
          for (const field of ['title', 'company', 'salary', 'city', 'education', 'experience', 'industry', 'published_at', 'updated_at'] as const) {
            if (current[field]) merged[field] = current[field]!
          }
          if (current.company_tags.length) Object.assign(merged, {
            company_tags: current.company_tags, company_type: current.company_type,
            company_source: current.company_source, company_focus: current.company_focus,
          })
          return merged
        }))
      }
    }
  })
}
