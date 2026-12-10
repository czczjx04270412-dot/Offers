import { bridge as extensionBridge, type PlatformAccessFailure } from './bridge';
import { cityCodes } from './cities';
import { isJobPlatform, platformNames, platformJobId, platformJobPath, type JobPlatform } from './platforms';
import { failedSearch, loadClosedBossJobs, loadJobCache, pendingBossPage, recordFailedSearch, rejectBossPage, reuseBossJobs, saveClosedBossJob, saveJobCache, storeBossPage, type BossPagePayload, type CachedJobSearch, type SavedBossPage } from './jobCache';
import { applyJobDetails, compareSalaryDescending, effectiveFilters, initialFilters, jobFilterIssues, legacyBossKeyword, matchesJob, normalizeJob, sameQuery, type Filters, type Job } from './model';
import { isAgentDevelopmentSearch, agentSearchKeyword } from './jobKeywords';
import { compareJobTimeDescending, postingBefore } from './jobTime';
import { writeReaderDiagnostic } from './readerDiagnostics';
import { sendBossListRequest } from './bossSearchPacing';

type ReadStage = 'prepare' | 'list' | 'links' | 'detail' | 'metadata';
class PageStorageError extends Error {}

export interface Catalogue {
  items: Job[]; total: number; fetched_total: number; query: Filters | null; revision: number; page: number; page_size: number;
}
export interface ReaderStatus {
  extension_installed: boolean; browser_running: boolean; busy: boolean; cities: string[]; query: Filters | null; revision: number;
  extension_outdated: boolean; extension_updating: boolean; details_busy: boolean; detail_message: string;
  rendered_metadata: boolean; resumable: boolean;
  background_read: boolean;
  source_access: { state: 'unknown' | 'checking' | 'ready' | PlatformAccessFailure['state']; message: string; verificationAttempt?: number };
  failed_query: Filters | null;
  cache_error: string; cache_saved_at: string;
  detail_counts: Record<Job['detail_state'], number>;
  detail_fields?: { descriptions: number; graduation: number; deadlines: number };
  closed_jobs?: number;
  source_keyword?: string;
  candidates?: { matched: number; uncertain: number; excluded: number; legacy: number; unique: number; duplicates: number };
  run: { state: 'idle' | 'running' | 'done' | 'partial' | 'error'; message: string; found: number; raw_count: number; skipped_count: number;
    pages_read: number; next_page: number; stop_reason: 'page_limit' | 'page_boundary' | 'source_end' | 'repeated' | 'unconfirmed' | 'error' | 'cancelled' | null;
    list_issue?: 'repeated' | 'unconfirmed'; confirmed_end?: boolean; recovered_count?: number; last_page_duplicate?: boolean;
    list_checked_at?: string; incremental?: { since: string; nextPage: number; added: string[] };
    started_at?: string; access_problem?: PlatformAccessFailure['state']; user_paused?: boolean };
}
// Match the request boundary in extension/protocol.js.
export const bossLastRequestPage = 500;
export const bossJobClosedEvent = 'knowvia-boss-job-closed';
export function createReader(platform: JobPlatform) {
  if (!isJobPlatform(platform)) throw new Error('不支持的招聘平台。');
  const sourceName = platformNames[platform];
  const openCommand = ({ boss: 'OPEN_BOSS', liepin: 'OPEN_LIEPIN', shixiseng: 'OPEN_SHIXISENG' } as const)[platform];
  const emptyRun = (): ReaderStatus['run'] => ({ state: 'idle', message: '', found: 0, raw_count: 0, skipped_count: 0, pages_read: 0, next_page: 1, stop_reason: null });
  const status: Omit<ReaderStatus, 'resumable' | 'detail_counts'> = { extension_installed: false, browser_running: false, background_read: false, source_access: { state: 'unknown', message: '' }, failed_query: null, busy: false, cities: Object.keys(cityCodes), query: null, revision: 0, run: emptyRun(), extension_outdated: false, extension_updating: false, details_busy: false, detail_message: '', rendered_metadata: false, cache_error: '', cache_saved_at: '' };
  // The current task uses memory. Its latest results and cursor also live in browser IndexedDB.
  const rows = new Map<string, Job>();
  const seen = new Set<string>();
  // Missing graduation or keyword evidence is resolved before a candidate is shown.
  const pendingDetails = new Map<string, Job>();
  const excluded = new Map<string, Job>();
  const closedJobs = new Set<string>();
  let sourceEnd: 'source_end' | 'repeated' | null = null;
  let prepared = false;
  let searchReady: boolean | undefined;
  const listBatchPages = 2;
  let generation = 0;
  let active = false;
  let uncommittedPageId: string | undefined;
  let readerEnabled = platform === 'boss';
  function cachedAccessProblem(saved: CachedJobSearch) {
    if (saved.run.access_problem || platform !== 'boss' || saved.run.stop_reason !== 'error') return saved.run.access_problem;
    // Older BOSS searches saved the user-facing error without its access state.
    const prefix = saved.failedQuery ? `新查询“${saved.failedQuery.keyword}”未完成。` : '';
    const message = saved.run.message.startsWith(prefix) ? saved.run.message.slice(prefix.length) : saved.run.message;
    if (message.startsWith('请先登录 BOSS')) return 'login_required';
    if (message.startsWith('BOSS 暂时限制了访问')) return 'verification_required';
    if (message.startsWith('BOSS 提示请求较频繁')) return 'rate_limited';
  }
  function restoreSnapshot(saved: CachedJobSearch) {
    uncommittedPageId = undefined;
    rows.clear(); pendingDetails.clear(); excluded.clear(); seen.clear();
    saved.jobs.forEach(job => placeCandidate(job, saved.query));
    saved.pending.forEach(job => placeCandidate(job, saved.query));
    saved.excluded?.forEach(job => placeCandidate(job, saved.query));
    saved.seen.forEach(id => seen.add(id));
    sourceEnd = platform === 'boss' && saved.sourceEnd === 'repeated' ? null : saved.sourceEnd;
    status.query = saved.query;
    status.source_keyword = saved.sourceKeyword || (platform === 'boss' ? legacyBossKeyword(saved.query) : agentSearchKeyword(saved.query.keyword));
    status.failed_query = saved.failedQuery && cityCodes[saved.failedQuery.city] ? saved.failedQuery : null;
    status.source_access = { state: 'unknown', message: '' };
    status.run = { ...saved.run, found: rows.size, started_at: saved.run.started_at || saved.savedAt,
      list_checked_at: saved.run.list_checked_at || (saved.run.pages_read ? saved.run.started_at || saved.savedAt : undefined),
      access_problem: cachedAccessProblem(saved) };
    if (platform === 'boss' && saved.sourceEnd === 'repeated') status.run.list_issue = 'repeated';
    if (status.run.state === 'running') {
      status.run.state = 'partial'; status.run.stop_reason = 'cancelled';
    }
    status.run.message = saved.jobs.length || saved.pending.length || saved.run.state === 'done'
      ? `已恢复浏览器缓存。${cacheProgress()}` : saved.run.message;
    status.busy = false; status.details_busy = false; status.detail_message = '';
    prepared = false;
    status.cache_saved_at = saved.savedAt;
    status.revision++;
    logProgress('cache_restored');
  }
  function cacheProgress() {
    if (status.run.incremental) return `增量更新可从第 ${status.run.incremental.nextPage} 页继续。`;
    if (platform !== 'boss') return '可继续查看岗位。';
    if (hasNextPage()) return `列表可从第 ${status.run.next_page} 页继续读取。`;
    if (detailJobs().some(job => job.detail_state !== 'complete')) return '还有岗位详情可继续补全。';
    return '可继续查看岗位，或点击“读取最新”更新结果。';
  }
  const cacheLoaded = Promise.all([loadJobCache(platform), platform === 'boss' ? loadClosedBossJobs() : []]).then(([saved, closed]) => {
    closed.forEach(id => closedJobs.add(id));
    if (!saved || !cityCodes[saved.query.city]) return;
    restoreSnapshot(saved);
  }).catch(() => {
    status.cache_error = '浏览器岗位缓存读取失败，仍可重新搜索。';
    writeReaderDiagnostic({ platform, event: 'storage_failed', operation: 'read' });
  });
  async function restoreCachedJobs(): Promise<void> { await cacheLoaded; }
  async function markClosedJob(id: string): Promise<boolean> {
    if (platform !== 'boss' || !platformJobPath('boss', id)) return false;
    await cacheLoaded;
    if (!closedJobs.has(id)) {
      closedJobs.add(id);
      rows.delete(id); pendingDetails.delete(id); excluded.delete(id);
      status.run.found = rows.size;
      status.revision++;
      window.dispatchEvent(new Event(bossJobClosedEvent));
    }
    try { await saveClosedBossJob(id); return true; }
    catch {
      status.cache_error = '岗位已从本页移除，浏览器未能保存关闭状态。';
      return false;
    }
  }
  let cacheWrite: Promise<void> = Promise.resolve();
  function persistSearch(pageId?: string): Promise<void> {
    if (!status.query) return Promise.resolve();
    if (!seen.size && !rows.size && !pendingDetails.size && ['error', 'cancelled'].includes(status.run.stop_reason || '')) return Promise.resolve();
    const saved: CachedJobSearch = structuredClone({ version: 1, savedAt: new Date().toISOString(),
      query: status.query, ...(status.failed_query ? { failedQuery: status.failed_query } : {}), jobs: [...rows.values()], pending: [...pendingDetails.values()],
      seen: [...seen], sourceEnd, run: status.run, sourceKeyword: status.source_keyword,
      ...(platform === 'boss' ? { excluded: [...excluded.values()] } : {}) });
    cacheWrite = cacheWrite.then(async () => {
      const stored = await saveJobCache(saved, platform, pageId);
      if (stored) status.cache_saved_at = saved.savedAt;
      status.cache_error = stored ? '' : '浏览器中已有较新的搜索进度，当前页面的结果仍可查看。';
    }).catch(() => {
      if (status.cache_error !== '浏览器未能保存岗位缓存，请检查浏览器存储空间或权限。')
        writeReaderDiagnostic({ platform, event: 'storage_failed', operation: 'write' });
      status.cache_error = '浏览器未能保存岗位缓存，请检查浏览器存储空间或权限。';
    });
    return cacheWrite;
  }
  // The page owns reader lifetime; switching sources pauses work without erasing rows.
  function bridge<T>(...args: Parameters<typeof extensionBridge>): Promise<T> {
    if (!readerEnabled) return Promise.reject(new Error('已停止读取。'));
    const [command, payload] = args;
    return extensionBridge<T>(command, platform === 'boss' ? payload : { ...(payload as Record<string, unknown> || {}), platform });
  }
  function setReaderEnabled(enabled: boolean) {
    if (readerEnabled === enabled) return;
    readerEnabled = enabled;
    if (!enabled) {
      if (active || status.busy) void request('/collect/stop');
      else generation++;
    }
  }
  let extensionVersion = '';
  let lastPing = 0;
  let pingTask: Promise<void> | undefined;
  let delayTimer: ReturnType<typeof setTimeout> | undefined;
  let wake: (() => void) | undefined;
  function waitBetweenReads(minimumMs: number, maximumMs: number): Promise<void> {
    return waitForDelay(minimumMs + Math.floor(Math.random() * (maximumMs - minimumMs + 1)));
  }
  function waitForDelay(delayMs: number): Promise<void> {
    return new Promise(resolve => {
      wake = resolve;
      delayTimer = setTimeout(resolve, delayMs);
    });
  }
  function pauseForJobNavigation() {
    if (active || status.busy || status.details_busy) {
      void request('/collect/stop');
      status.run.message = '已暂停后台读取，当前岗位保留。';
    }
    prepared = false;
  }
  const degreeCodes: Record<string, string> = { 大专: '202', 本科: '203', 硕士: '204', 博士: '205' };
  // This exact pre-0.4 error means its in-memory tab binding is missing, not that
  // BOSS rejected authentication. Never retry login/verification/network errors.
  const legacyMissingTab = `请先点击「连接 ${sourceName}」，在当前浏览器完成登录。`;
  function readError(error: unknown) {
    const message = error instanceof Error ? error.message : '读取未完成。';
    return message === legacyMissingTab ? `${sourceName} 搜索连接已中断，请确认 ${sourceName} 搜索标签页仍打开后重新搜索。` : message;
  }
  function sourceSucceeded() {
    status.source_access = { state: 'ready', message: `本次 ${sourceName} 请求已成功，可在平台标签页关闭时后台读取。` };
  }
  function sourceFailed(error: unknown, stage: ReadStage, page?: number, attemptedKeyword?: string) {
    const access = (error as { platformAccess?: PlatformAccessFailure } | undefined)?.platformAccess;
    const state = access?.state || 'unavailable';
    status.source_access = { state, message: readError(error),
      ...(platform === 'boss' && state === 'verification_required' ? { verificationAttempt: generation } : {}) };
    status.run.access_problem = state;
    logProgress('failed', {
      stage, page, attemptedKeyword, access: state, httpStatus: access?.httpStatus, businessCode: access?.businessCode,
      reason: (error as { diagnosticReason?: string } | undefined)?.diagnosticReason,
    });
  }
  function placeCandidate(job: Job, query: Filters) {
    if (platform === 'boss') {
      if (closedJobs.has(job.id)) return;
      const issues = jobFilterIssues(job, query);
      const needsDetails = Boolean(job.detail_security_id) && job.detail_state !== 'complete' && issues.length > 0
        && issues.every(issue => issue.missing && (issue.field === 'keyword' || issue.field === 'job_type' || issue.field === 'graduate_year'));
      const target = !issues.length ? rows : needsDetails ? pendingDetails : excluded;
      for (const bucket of [rows, pendingDetails, excluded]) if (bucket !== target) bucket.delete(job.id);
      target.set(job.id, job);
      return;
    }
    if (matchesJob(job, query)) { pendingDetails.delete(job.id); rows.set(job.id, job); return; }
    rows.delete(job.id);
    const needsGraduation = Boolean(query.graduate_year && !job.graduate_year);
    const needsKeyword = isAgentDevelopmentSearch(query.keyword) && !job.description && job.detail_state !== 'complete';
    if ((needsGraduation || needsKeyword) && matchesJob(job, { ...query,
      graduate_year: needsGraduation ? '' : query.graduate_year, keyword: needsKeyword ? '' : query.keyword })) pendingDetails.set(job.id, job);
    else pendingDetails.delete(job.id);
  }
  function refreshBossCandidate(job: Job, query: Filters, updating = false) {
    if (platform !== 'boss' && !updating) return;
    const previous = rows.get(job.id) || pendingDetails.get(job.id) || excluded.get(job.id);
    if (!previous || (job.detail_state === 'complete' && previous.detail_state !== 'complete')) { placeCandidate(job, query); return; }
    const fields = ['title', 'company', 'salary', 'city', 'education', 'experience', 'industry', 'graduate_year', 'job_type', 'deadline', 'description', 'published_at', 'updated_at'] as const;
    const merged = { ...previous };
    for (const field of fields) if (!merged[field] && job[field]) merged[field] = job[field]!;
    if (updating && Date.parse(job.updated_at || job.published_at || '') > Date.parse(previous.updated_at || previous.published_at || '1970-01-01')) {
      for (const field of fields) if (job[field]) merged[field] = job[field]!;
    }
    if (!previous.company_tags.length && job.company_tags.length) Object.assign(merged, {
      company_tags: job.company_tags, company_type: job.company_type, company_source: job.company_source, company_focus: job.company_focus,
    });
    if (job.detail_security_id) Object.assign(merged, {
      url: job.url, detail_security_id: job.detail_security_id, source_page: job.source_page || previous.source_page,
    });
    placeCandidate(merged, query);
  }
  const detailJobs = () => [...rows.values(), ...pendingDetails.values()];
  const hasNextPage = () => !sourceEnd && (platform !== 'boss' || status.run.next_page <= bossLastRequestPage);
  const canResume = () => Boolean(status.query && !active && (status.run.incremental || hasNextPage() || detailJobs().some(job => job.detail_state !== 'complete')));
  const snapshot = (): ReaderStatus => {
    const counts = { unread: 0, reading: 0, complete: 0, partial: 0, error: 0 };
    const detailFields = { descriptions: 0, graduation: 0, deadlines: 0 };
    for (const job of detailJobs()) {
      counts[job.detail_state]++;
      if (job.description) detailFields.descriptions++;
      if (job.graduate_year) detailFields.graduation++;
      if (job.deadline) detailFields.deadlines++;
    }
    let candidates: ReaderStatus['candidates'];
    let closedCount = 0;
    for (const id of closedJobs) if (seen.has(id)) closedCount++;
    if (platform === 'boss' && status.query) {
      const uncertain = [...excluded.values()].filter(job => jobFilterIssues(job, status.query!).every(issue => issue.missing)).length;
      candidates = { matched: rows.size, uncertain: pendingDetails.size + uncertain, excluded: excluded.size - uncertain,
        unique: seen.size, duplicates: Math.max(0, status.run.raw_count - status.run.skipped_count - seen.size + (status.run.recovered_count || 0)),
        legacy: Math.max(0, seen.size - rows.size - pendingDetails.size - excluded.size - closedCount) };
    }
    return structuredClone({ ...status, candidates, resumable: canResume(), detail_counts: counts,
      ...(platform === 'boss' ? { detail_fields: detailFields, closed_jobs: closedCount } : {}) });
  };
  function logProgress(event: string, context: Record<string, unknown> = {}) {
    const current = snapshot();
    writeReaderDiagnostic({
      platform, event, ...context,
      displayedKeyword: current.query?.keyword,
      sourceKeyword: current.source_keyword,
      accessProblem: current.run.access_problem,
      pagesRead: current.run.pages_read, nextPage: current.run.next_page, stopReason: current.run.stop_reason,
      received: current.run.raw_count, skipped: current.run.skipped_count,
      matched: current.run.found, endConfirmed: current.run.confirmed_end === true,
      candidates: current.candidates, details: current.detail_counts, fields: current.detail_fields,
    });
  }
  async function ping(force = false) {
    if (!readerEnabled) return;
    if (pingTask) return pingTask;
    if (!force && Date.now() - lastPing < 4000) return;
    pingTask = (async () => {
      try {
        const result = await bridge<{ installed: boolean; browser_running: boolean; background_read?: boolean; version?: string; updating?: boolean; rendered_metadata?: boolean; search_ready?: boolean; platforms?: string[] }>('PING', { busy: active });
        status.extension_installed = result.installed;
        status.browser_running = result.browser_running;
        status.background_read = result.background_read === true;
        status.extension_outdated = Boolean(result.version && /^0\.[012]\./.test(result.version)) || (platform !== 'boss' && !result.platforms?.includes(platform));
        status.extension_updating = Boolean(result.updating);
        status.rendered_metadata = Boolean(result.rendered_metadata);
        searchReady = result.search_ready;
        extensionVersion = result.version || '';
      } catch { status.extension_installed = false; status.browser_running = false; status.background_read = false; }
      finally { lastPing = Date.now(); pingTask = undefined; }
    })();
    return pingTask;
  }
  async function sharedDetails(jobs: Job[]) {
    if (platform !== 'boss') return jobs;
    try { return await reuseBossJobs(jobs); }
    catch { throw new PageStorageError('未能读写浏览器岗位档案，已暂停，可稍后恢复读取。'); }
  }
  async function enrich(ids: string[], token: number) {
    status.details_busy = true;
    let completed = 0;
    let failed = 0;
    let lastError = '';
    try {
      for (const id of ids) {
        if (generation !== token) return false;
        const job = rows.get(id) || pendingDetails.get(id);
        if (!job) continue;
        const target = rows.has(id) ? rows : pendingDetails;
        target.set(id, { ...job, detail_state: 'reading' }); status.revision++;
        status.detail_message = `正在自动完善岗位详情 ${completed + failed + 1} / ${ids.length}，可先浏览已显示的岗位…`;
        let updated = job;
        const readDetail = async () => {
          if (generation !== token) return;
          if (platform === 'boss') {
            const [known] = await sharedDetails([job]);
            if (known.detail_state === 'complete') { updated = known; return; }
            if (generation !== token) return;
          }
          const url = new URL(job.url);
          const params = {
            jobId: platformJobId(url.href, platform), securityId: job.detail_security_id,
            needsGraduation: !job.graduate_year, needsDeadline: !job.deadline,
            ...(platform !== 'boss' ? { url: job.url } : {}),
          };
          const data = await bridge<Record<string, unknown>>('FETCH_DETAIL', params);
          if (generation !== token) return;
          sourceSucceeded();
          if (platform === 'boss' && data.jobClosed === true) { await markClosedJob(id); return; }
          updated = applyJobDetails(job, data);
          const detailAccess = data.detailAccess as PlatformAccessFailure | undefined;
          if (platform === 'boss' && updated.detail_error && detailAccess
            && ['login_required', 'verification_required', 'rate_limited', 'unavailable'].includes(detailAccess.state))
            throw Object.assign(new Error(updated.detail_error), { platformAccess: detailAccess });
          if (generation === token && !updated.graduate_year && status.rendered_metadata) {
            const metadata = await bridge<Record<string, unknown>>('READ_METADATA', params);
            if (generation === token && platform === 'boss' && metadata.jobClosed === true) { await markClosedJob(id); return; }
            const fields = Object.fromEntries(Object.entries(metadata).filter(([, value]) => value !== '' && value !== undefined));
            updated = applyJobDetails(updated, { ...data, ...fields, detailWarning: metadata.detailWarning });
          }
          if (generation === token && platform === 'boss' && updated.detail_state === 'complete') [updated] = await sharedDetails([updated]);
        };
        try {
          if (platform === 'boss' && navigator.locks) await navigator.locks.request(`knowvia:boss:detail:${id}`, readDetail);
          else await readDetail();
        } catch (error) {
          if (generation !== token) return false;
          if (error instanceof PageStorageError) {
            target.set(id, { ...updated, detail_state: 'error', detail_error: error.message });
            throw error;
          }
          const message = error instanceof Error ? error.message : '详情读取未完成。';
          const saved = { ...updated, detail_state: updated !== job && platform === 'boss' ? 'partial' as const : 'error' as const, detail_error: message };
          if (platform === 'boss' && status.query) placeCandidate(saved, status.query);
          else target.set(id, saved);
          status.run.found = rows.size;
          status.revision++;
          const access = (error as { platformAccess?: PlatformAccessFailure } | undefined)?.platformAccess;
          if (platform !== 'boss' || access || /^0\.3\./.test(extensionVersion) || status.rendered_metadata) {
            sourceFailed(error, updated !== job ? 'metadata' : 'detail', job.source_page);
            await persistSearch();
            throw error;
          }
          failed++;
          lastError = message;
          await persistSearch();
          if (completed + failed < ids.length) await waitBetweenReads(1000, 2000);
          continue;
        }
        if (generation !== token) return false;
        if (platform === 'boss' && status.query) placeCandidate(updated, status.query);
        else {
          if (!status.query || matchesJob(updated, status.query)) rows.set(id, updated);
          else rows.delete(id);
          pendingDetails.delete(id);
        }
        completed++; status.run.found = rows.size; status.revision++;
        await persistSearch();
        if (generation !== token) return false;
        // A valid job response may lack the optional HTML metadata. Keep it and
        // continue; rejected requests still throw above.
        if (completed + failed < ids.length) await waitBetweenReads(1000, 2000);
      }
      const partialCount = detailJobs().filter(job => job.detail_state === 'partial').length;
      const remainingCount = detailJobs().filter(job => ['unread', 'error'].includes(job.detail_state)).length;
      status.detail_message = failed
        ? `本轮有 ${failed} 个岗位详情读取失败，已保留列表内容。${lastError}`
        : partialCount
        ? `有 ${partialCount} 个岗位的补充信息页未能读取，已保留可用信息，缺失字段已标注。`
        : remainingCount
        ? `还有 ${remainingCount} 个岗位的详情待补全。`
        : `全部 ${rows.size} 个岗位详情已自动读取。未找到的字段已标注。`;
      return true;
    } catch (error) {
      if (error instanceof PageStorageError) throw error;
      if (generation === token) {
        status.run.state = 'partial';
        status.detail_message = `自动补全已暂停（本轮完成 ${completed} / ${ids.length}），${error instanceof Error ? error.message : '详情读取未完成。'} 已保留读取结果。`;
      }
      return false;
    } finally {
      if (generation === token) status.details_busy = false;
    }
  }
  async function ensureConnection(token: number) {
    await ping(true);
    if (generation !== token) throw new Error('已停止读取。');
    if (status.extension_outdated) throw new Error('当前浏览器助手版本暂不兼容，需由维护人员同步版本后使用。');
    if (status.extension_updating) throw new Error('浏览器助手正在更新，完成后会自动重连。请稍后搜索。');
    if (!status.extension_installed) throw new Error('请先在当前浏览器安装 Knowvia 岗位读取助手。');
    if (!status.browser_running && !status.background_read && (!extensionVersion || /^0\.[0123]\./.test(extensionVersion))) {
      await bridge(openCommand);
      status.browser_running = true;
    }
    if (!status.browser_running && !status.background_read) throw new Error(`请先点击“连接 ${sourceName}”，在当前浏览器打开并登录 ${sourceName} 后再读取。`);
  }
  async function read(query: Filters, maxPages: number, token: number, continued: boolean, retryPartial: boolean, startedAt: string, pendingPage?: SavedBossPage, update = false) {
    const current = () => generation === token;
    const scan = update ? status.run.incremental : undefined;
    const added = new Set(scan?.added);
    let committed = continued || Boolean(scan);
    let phase: ReadStage = 'prepare';
    let attemptedPage = 1;
    const cachedPages = continued ? status.run.pages_read : 0;
    const staleDetailIds = new Set(platform === 'boss' && continued
      ? detailJobs().filter(job => job.detail_state !== 'complete').map(job => job.id)
      : []);
    const keyword = continued && status.source_keyword ? status.source_keyword : platform === 'boss' ? query.keyword : agentSearchKeyword(query.keyword);
    const params = { keyword, city: platform === 'boss' ? cityCodes[query.city] : query.city, degree: platform === 'boss' ? degreeCodes[query.education] || '' : query.education || '', job_type: query.job_type, page: 1 };
    let needsConnection = Boolean(pendingPage);
    let storageFailed = false;
    async function connectAfterReplay() {
      if (!needsConnection) return;
      await ensureConnection(token);
      if (!current()) throw new Error('已停止读取。');
      await sourceRequest('PREPARE');
      if (!current()) throw new Error('已停止读取。');
      prepared = true;
      needsConnection = false;
    }
    async function sourceRequest<T>(command: 'PREPARE' | 'FETCH_PAGE', page = 1): Promise<T> {
      const input = { ...params, page };
      const dispatch = () => bridge<T>(command, input);
      if (platform !== 'boss' || command !== 'FETCH_PAGE') return dispatch();
      return sendBossListRequest(current, waitForDelay, dispatch);
    }
    async function fetchPage(page: number, forList: boolean) {
      await connectAfterReplay();
      const payload = await sourceRequest<BossPagePayload>('FETCH_PAGE', page);
      if (!current()) throw new Error('已停止读取。');
      if (!Array.isArray(payload?.jobs)) throw Object.assign(new Error('岗位返回格式变化，已停止读取。'), { diagnosticReason: 'invalid_list' });
      if (platform !== 'boss') return { payload, id: undefined };
      const raw: SavedBossPage = { page, id: crypto.randomUUID(), startedAt,
        payload: { jobs: payload.jobs, hasMore: typeof payload.hasMore === 'boolean' ? payload.hasMore : null } };
      try {
        if (!await storeBossPage(query, raw, forList, update)) throw new PageStorageError('已有较新的搜索，本次读取已暂停。');
      } catch (error) {
        if (error instanceof PageStorageError) throw error;
        throw new PageStorageError('本页未能保存到浏览器，读取已暂停。');
      }
      return raw;
    }
    async function saveProgress(pageId?: string) {
      await persistSearch(pageId);
      if (pageId && status.cache_error) {
        uncommittedPageId = pageId;
        throw new PageStorageError(status.cache_error);
      }
    }
    function incompleteDetails(includePartial = false) {
      return detailJobs().filter(job => job.detail_state !== 'complete' && (includePartial || job.detail_state !== 'partial'));
    }
    async function completePending(includePartial = false) {
      // Partial HTML metadata is terminal for this search. Do not retry the same
      // optional page on every pagination step or when continuing a batch.
      const pending = incompleteDetails(includePartial).filter(job => !staleDetailIds.has(job.id) && (!scan || added.has(job.id)));
      if (pending.length) await connectAfterReplay();
      if (query.sort === 'salary_desc') pending.sort(compareSalaryDescending);
      if (query.sort === 'company') pending.sort((a, b) => a.company.localeCompare(b.company, 'zh-CN'));
      if (query.sort === 'newest') pending.sort(compareJobTimeDescending);
      if (!pending.length || await enrich(pending.map(job => job.id), token)) return current();
      if (current()) {
        status.run.stop_reason = 'error'; status.run.state = rows.size ? 'partial' : 'error';
        status.run.message = `本轮列表已读取 ${status.run.pages_read} 页，详情补全已暂停。已保留 ${rows.size} 个符合条件的岗位。`;
      }
      return false;
    }
    async function renewCachedBossAccess() {
      const cached = await sharedDetails(incompleteDetails(retryPartial));
      if (!current()) return false;
      for (const job of cached) if (job.detail_state === 'complete') placeCandidate(job, query);
      const jobs = incompleteDetails(retryPartial).filter(job => staleDetailIds.has(job.id));
      const needsRenewal = new Set(jobs.map(job => job.id));
      const knownPages = [...new Set(jobs.flatMap(job => job.source_page ? [job.source_page] : []))].sort((a, b) => a - b);
      const pages = jobs.some(job => !job.source_page)
        ? Array.from({ length: cachedPages }, (_, index) => index + 1) : knownPages;
      for (const [index, page] of pages.entries()) {
        if (!needsRenewal.size) break;
        if (!current()) return false;
        attemptedPage = page;
        status.run.message = `正在更新缓存岗位的访问链接（${index + 1} / ${pages.length}）…`;
        const { payload } = await fetchPage(page, false);
        if (!current()) return false;
        const normalized = await sharedDetails(payload.jobs.map(normalizeJob).filter((job): job is Job => job !== null && (job.platform || 'boss') === 'boss'));
        if (!current()) return false;
        if (payload.jobs.length && !normalized.length) throw new Error(`第 ${page} 页没有可用的岗位详情链接，已暂停更新访问链接。`);
        sourceSucceeded();
        for (const job of normalized) {
          job.source_page = page;
          if (job.detail_security_id) {
            staleDetailIds.delete(job.id);
            needsRenewal.delete(job.id);
          }
          if (seen.has(job.id)) { refreshBossCandidate(job, query); continue; }
          seen.add(job.id);
          status.run.recovered_count = (status.run.recovered_count || 0) + 1;
          placeCandidate(job, query);
        }
        status.run.found = rows.size;
        status.revision++;
        await persistSearch();
      }
      return current();
    }
    function finish() {
      status.run.stop_reason = sourceEnd || status.run.list_issue || (hasNextPage() ? 'page_limit' : 'page_boundary');
      const incomplete = detailJobs().some(job => job.detail_state !== 'complete');
      status.run.state = sourceEnd === 'source_end' && !status.run.skipped_count && !incomplete ? 'done' : 'partial';
      if (sourceEnd === 'source_end') {
        status.run.message = `已读到 ${sourceName} 本次搜索返回的末页，共找到 ${rows.size} 个符合条件的岗位。`;
      } else if (status.run.list_issue || sourceEnd === 'repeated') {
        status.run.message = status.run.list_issue === 'unconfirmed'
          ? `${sourceName} 返回空页，且未确认已到末页。可从第 ${status.run.next_page} 页恢复读取。`
          : `${sourceName} 未返回新岗位，已暂停，无法确认已读完。`;
      } else if (status.run.stop_reason === 'page_boundary') {
        status.run.message = `已达到浏览器助手的页码上限（${bossLastRequestPage} 页），未确认已到末页。`;
      } else {
        status.run.message = `本轮已完成，共找到 ${rows.size} 个符合条件的岗位。可继续读取后续页。`;
      }
    }
    try {
      if (!pendingPage && (!prepared || (continued && searchReady === false))) { await sourceRequest('PREPARE'); if (current()) prepared = true; }
      if (!current()) return;
      if (continued && platform !== 'boss' && !await completePending(retryPartial)) return;
      if (continued && sourceEnd && platform !== 'boss') { finish(); return; }
      const start = scan?.nextPage ?? (continued ? status.run.next_page : 1);
      const last = platform === 'boss' ? Math.min(start + maxPages - 1, bossLastRequestPage) : start + maxPages - 1;
      phase = 'list';
      for (let page = start; (scan || !committed || !sourceEnd) && page <= last; page++) {
        if (!current()) return;
        attemptedPage = page;
        status.run.message = `正在读取第 ${page} 页…`;
        const replay = pendingPage?.page === page ? pendingPage : undefined;
        const { payload, id } = replay || await fetchPage(page, true);
        if (!current()) return;
        if (!replay) sourceSucceeded();
        if ((scan || (platform === 'boss' && !committed)) && !payload.jobs.length && payload.hasMore !== false) {
          if (id) await rejectBossPage(query, id);
          throw Object.assign(new Error(`${sourceName} 返回空页，且未确认已到末页。可恢复本次搜索。`), { diagnosticReason: 'empty_unconfirmed' });
        }
        // A malformed entry must not discard the valid jobs returned alongside it.
        // Never manufacture a homepage link for a job whose identity is missing.
        const normalized = await sharedDetails(payload.jobs.map(normalizeJob).filter((job): job is Job => job !== null && (job.platform || 'boss') === platform));
        if (!current()) return;
        if (payload.jobs.length && !normalized.length) {
          if (id) await rejectBossPage(query, id);
          if (platform === 'boss' && committed && !scan) {
            status.run.raw_count += payload.jobs.length;
            status.run.skipped_count += payload.jobs.length;
          }
          throw Object.assign(new Error(`第 ${page} 页没有可用的岗位详情链接（${payload.jobs.length} 条），已暂停读取。`),
            { diagnosticReason: 'missing_job_links' });
        }
        // Commit the new query only after the source returned a usable first page.
        // Until then, the previous results and cursor remain available.
        if (!committed) {
          uncommittedPageId = undefined;
          rows.clear(); seen.clear(); pendingDetails.clear(); excluded.clear(); sourceEnd = null;
          status.query = query; status.run = emptyRun(); status.run.state = 'running';
          status.run.started_at = startedAt;
          status.run.list_checked_at = startedAt;
          status.source_keyword = keyword;
          status.failed_query = null;
          committed = true;
        }
        if (scan) {
          // Source pages may mix dates. One old posting cannot end the scan.
          // A whole page of existing IDs also provides an overlap boundary on
          // platforms that omit posting times. Never discard unseen undated jobs.
          const since = Date.parse(scan.since);
          const overlap = normalized.length === payload.jobs.length && normalized.length > 0 &&
            normalized.every(job => seen.has(job.id) && !added.has(job.id) && postingBefore(job, since) !== false);
          for (const job of normalized) {
            if (platform === 'boss') job.source_page = page;
            if (seen.has(job.id)) { refreshBossCandidate(job, query, true); continue; }
            if (postingBefore(job, since)) continue;
            seen.add(job.id); added.add(job.id); placeCandidate(job, query);
            status.run.raw_count++;
          }
          status.run.found = rows.size;
          status.revision++;
          scan.nextPage = page + 1;
          scan.added = [...added];
          const finished = payload.hasMore === false || overlap;
          if (finished) status.run.list_checked_at = startedAt;
          if (finished || (platform === 'boss' && page === bossLastRequestPage)) delete status.run.incremental;
          await saveProgress(id);
          if (!current()) return;
          if (finished) break;
          continue;
        }
        status.run.raw_count += payload.jobs.length;
        status.run.skipped_count += payload.jobs.length - normalized.length;
        let newCount = 0;
        for (const job of normalized) {
          if (platform === 'boss') job.source_page = page;
          if (job.detail_security_id) staleDetailIds.delete(job.id);
          // Overlapping source pages must not discard details already read in this search.
          if (seen.has(job.id)) { refreshBossCandidate(job, query); continue; }
          seen.add(job.id); newCount++;
          placeCandidate(job, query);
        }
        status.revision++;
        status.run.found = rows.size;
        const duplicatePage = payload.jobs.length > 0 && newCount === 0;
        if (platform === 'boss' && payload.hasMore !== false
          && (!payload.jobs.length || (duplicatePage && status.run.last_page_duplicate))) {
          status.run.list_issue = payload.jobs.length ? 'repeated' : 'unconfirmed';
          await saveProgress(id);
          break;
        }
        status.run.pages_read++;
        status.run.next_page = page + 1;
        status.run.list_issue = undefined;
        if (page === last && payload.hasMore !== false && payload.jobs.length) {
          status.run.stop_reason = 'page_limit';
        }
        if (platform === 'boss') {
          if (payload.hasMore === false) {
            sourceEnd = 'source_end';
            status.run.confirmed_end = true;
          }
          status.run.last_page_duplicate = duplicatePage;
        } else if (duplicatePage || (!payload.jobs.length && payload.hasMore === true)) {
          sourceEnd = 'repeated';
        } else if (payload.hasMore === false || !payload.jobs.length) {
          sourceEnd = 'source_end';
        }
        await saveProgress(id);
        if (!current()) return;
        if (sourceEnd) break;
        if (platform !== 'boss' && (page - start + 1) % listBatchPages === 0 && !await completePending()) return;
        if (platform !== 'boss' && page < last) await waitBetweenReads(2000, 3000);
      }
      if (!current()) return;
      status.run.stop_reason ||= 'page_limit';
      if (scan) {
        if (!await completePending()) return;
        const capped = !status.run.incremental && status.run.list_checked_at !== startedAt;
        status.run.stop_reason = capped ? 'page_boundary' : status.run.incremental ? 'page_limit' : sourceEnd || 'page_limit';
        status.run.state = status.run.incremental || hasNextPage() || detailJobs().some(job => job.detail_state !== 'complete') ? 'partial' : 'done';
        status.run.message = capped ? '已达到读取上限。' : status.run.incremental ? '本轮增量读取已暂停，可继续读取。' : '已更新本次搜索的岗位。';
        return;
      }
      status.run.message = `本轮列表已读取 ${status.run.pages_read} 页，正在自动补全缺失信息，可先浏览已显示的岗位。`;
      if (platform === 'boss' && continued) {
        phase = 'links';
        if (!await renewCachedBossAccess()) return;
      }
      if (!await completePending(platform === 'boss' && retryPartial && continued)) return;
      if (incompleteDetails(retryPartial).some(job => staleDetailIds.has(job.id))) {
        status.detail_message += '部分缓存岗位未取得有效详情链接，已保留待核实。';
      }
      finish();
    } catch (error) {
      if (!current()) return;
      if (!committed || (error instanceof Error && error.message === legacyMissingTab)) prepared = false;
      if (error instanceof PageStorageError) {
        storageFailed = true;
        status.cache_error = error.message;
        if (status.source_access.state === 'checking') status.source_access = { state: 'unknown', message: '' };
        writeReaderDiagnostic({ platform, event: 'storage_failed', operation: 'write', stage: phase, page: attemptedPage });
      } else {
        sourceFailed(error, phase, attemptedPage, keyword);
        if (!committed) await recordFailedSearch(platform, query, { at: startedAt, message: readError(error), access: status.run.access_problem })
          .catch(() => { status.cache_error = '浏览器未能保存失败记录。'; });
        if (!current()) return;
      }
      status.failed_query = committed ? null : query;
      status.run.stop_reason = 'error'; status.run.state = rows.size ? 'partial' : 'error';
      status.run.message = `${!committed && status.query ? `新查询“${query.keyword}”未完成。` : ''}${readError(error)}${rows.size ? ` 已保留 ${rows.size} 个符合条件的岗位。` : ' 本次尚未找到符合条件的岗位，搜索未完成。'}`;
      const unread = [...rows.values(), ...pendingDetails.values()].filter(job => job.detail_state === 'unread').length;
      if (committed && unread) status.detail_message = phase === 'links'
        ? `详情链接更新暂停，${unread} 个岗位的详情尚未读取。`
        : `列表读取中断，${unread} 个岗位的详情尚未读取，缺失的毕业时间和截止日期尚未核实。`;
    } finally {
      active = false;
      if (current()) { status.busy = false; status.details_busy = false; }
      if (!storageFailed) await persistSearch();
      if (current()) {
        logProgress('read_finished', { attemptedKeyword: keyword });
        void ping(true);
      }
    }
  }
  // Local interface for UI orchestration; it never issues a backend HTTP request.
  async function request<T>(path: string, body?: unknown): Promise<T> {
    if (path !== '/collect/stop') await cacheLoaded;
    if (path === '/status') { await ping(Boolean((body as { refresh?: boolean } | undefined)?.refresh)); return snapshot() as T; }
    if (path === '/browser/start') {
      const token = generation;
      await ping(true);
      if (!readerEnabled || generation !== token) throw new Error('已停止读取。');
      if (!status.extension_installed) throw new Error('请先在当前 Chrome 或 Edge 浏览器安装 Knowvia 岗位读取助手，再刷新本页。');
      const verification = platform === 'boss' && (body as { verification?: boolean } | undefined)?.verification === true;
      const result = await bridge(openCommand, verification ? { verification: true } : undefined);
      status.browser_running = true;
      return result as T;
    }
    if (path === '/collect/stop') {
      generation++; clearTimeout(delayTimer); wake?.();
      status.run.user_paused = true;
      if (status.source_access.state === 'checking') status.source_access = { state: 'unknown', message: '' };
      for (const [id, job] of rows) if (job.detail_state === 'reading') rows.set(id, { ...job, detail_state: 'unread' });
      for (const [id, job] of pendingDetails) if (job.detail_state === 'reading') pendingDetails.set(id, { ...job, detail_state: 'unread' });
      status.revision++;
      if (status.details_busy) {
        status.busy = false; status.details_busy = false; status.detail_message = '已停止补全，已读详情保留在当前页面。';
        status.run.state = 'partial';
        if (status.run.stop_reason !== 'page_limit') status.run.stop_reason = 'cancelled';
        status.run.message = '已停止读取，已找到的岗位保留在当前页面。';
        await persistSearch();
        logProgress('stopped');
        return snapshot() as T;
      }
      status.busy = false; status.run.state = 'partial'; status.run.stop_reason = 'cancelled';
      status.run.message = '已停止读取，已找到的岗位保留在当前页面。';
      await persistSearch();
      logProgress('stopped');
      return snapshot() as T;
    }
    if (path === '/collect') {
      if (!readerEnabled) throw new Error('已停止读取。');
      if (active) throw new Error('上一轮读取正在结束，请稍后重试。');
      const input = body as Filters & { max_pages: number; continue_search: boolean; refresh?: boolean; cache_only?: boolean };
      const query = effectiveFilters(Object.fromEntries(Object.keys(initialFilters).map(key => [key, String(input[key as keyof Filters] ?? initialFilters[key as keyof Filters]).trim()])) as unknown as Filters);
      if (!query.keyword || query.keyword.length > 100 || !cityCodes[query.city]) throw new Error('请输入岗位关键词并选择工作城市。');
      const readToEnd = platform === 'boss' && input.max_pages === bossLastRequestPage;
      if (!readToEnd && (!Number.isInteger(input.max_pages) || input.max_pages < 1 || input.max_pages > 50))
        throw new Error('请选择有效的读取页数。');
      if ([query.salary_min, query.salary_max].some(value => value && (!Number.isFinite(Number(value)) || Number(value) < 0))
        || (query.salary_min && query.salary_max && Number(query.salary_min) > Number(query.salary_max))) throw new Error('请检查薪资上下限。');
      const retryPartial = status.run.stop_reason !== 'page_limit';
      if (input.continue_search && (!status.query || !sameQuery(status.query, query) || !canResume())) throw new Error('条件已变化或没有待恢复的任务，请重新搜索。');
      // Reserve the task before the first await, including simultaneous submissions.
      active = true;
      const token = ++generation;
      let startedAt = input.continue_search && status.run.started_at ? status.run.started_at : new Date().toISOString();
      try {
        await cacheWrite;
        if (generation !== token) throw new Error('已停止读取。');
        if (input.continue_search && uncommittedPageId) {
          await persistSearch(uncommittedPageId);
          if (status.cache_error) throw new PageStorageError(status.cache_error);
          uncommittedPageId = undefined;
          if (generation !== token) throw new Error('已停止读取。');
        }
        let pendingPage: SavedBossPage | undefined;
        const saved = !input.continue_search ? await loadJobCache(platform, query).catch(() => {
          writeReaderDiagnostic({ platform, event: 'storage_failed', operation: 'read' });
          throw new PageStorageError('未能打开浏览器岗位缓存，请检查存储空间或权限。');
        }) : null;
        const usable = saved && (platform !== 'boss' || (saved.sourceKeyword || legacyBossKeyword(saved.query)) === query.keyword);
        if (generation !== token) throw new Error('已停止读取。');
        if (usable && input.refresh) {
          restoreSnapshot(saved);
          status.query = query;
          status.failed_query = null;
        }
        const update = Boolean((input.refresh && usable) || (input.continue_search && status.run.incremental));
        if (update && status.run.incremental && status.run.started_at) startedAt = status.run.started_at;
        if (platform === 'boss' && (!input.refresh || update)) {
          try { pendingPage = await pendingBossPage(query, update ? status.run.incremental?.nextPage || 1 : input.continue_search ? status.run.next_page : 1, update); }
          catch {
            writeReaderDiagnostic({ platform, event: 'storage_failed', operation: 'read' });
            throw new PageStorageError('未能打开浏览器岗位缓存，请检查存储空间或权限。');
          }
          if (generation !== token) throw new Error('已停止读取。');
          if (input.continue_search && pendingPage?.startedAt !== startedAt) pendingPage = undefined;
          if (update && pendingPage && (pendingPage.startedAt <= (status.run.list_checked_at || '') ||
            (status.run.incremental && pendingPage.startedAt !== startedAt))) pendingPage = undefined;
        }
        if (!input.continue_search && !input.refresh) {
          if (usable && (input.cache_only || !pendingPage || pendingPage.startedAt < (saved.run.started_at || saved.savedAt))) {
            restoreSnapshot(saved);
            status.query = query;
            status.failed_query = null;
            status.run.message = `已使用浏览器缓存。${cacheProgress()}`;
            active = false;
            await persistSearch();
            return snapshot() as T;
          }
          if (input.cache_only) throw new Error('这组搜索条件的浏览器缓存已不可用。');
          const failure = await failedSearch(platform, query);
          if (generation !== token) throw new Error('已停止读取。');
          if (failure && !pendingPage) {
            status.failed_query = query; status.run.stop_reason = 'error';
            status.run.state = rows.size ? 'partial' : 'error';
            status.run.access_problem = failure.access;
            status.run.message = failure.message;
            active = false;
            return snapshot() as T;
          }
        }
        if (pendingPage) startedAt = pendingPage.startedAt;
        else await ensureConnection(token);
        if (generation !== token) throw new Error('已停止读取。');
        if (update) {
          status.run.incremental ||= { since: status.run.list_checked_at || status.run.started_at || startedAt, nextPage: 1, added: [] };
          status.run.started_at = startedAt;
        }
        if (!input.continue_search) {
          prepared = false;
          status.revision++; status.detail_message = '';
        }
        status.busy = true; status.details_busy = false; status.detail_message = '';
        status.run.state = 'running'; status.run.stop_reason = null;
        delete status.run.access_problem;
        delete status.run.user_paused;
        if (status.background_read && !pendingPage) status.source_access = { state: 'checking', message: `正在通过本次岗位请求确认 ${sourceName} 可读取状态…` };
        status.run.message = status.background_read ? status.source_access.message : `正在打开当前浏览器中的 ${sourceName} 搜索结果…`;
        void read(query, input.max_pages, token, input.continue_search && !update, retryPartial, startedAt, pendingPage, update);
        return snapshot() as T;
      } catch (error) {
        active = false;
        if (generation === token) void ping(true);
        throw error;
      }
    }
    throw new Error('不支持此操作。');
  }
  function sessionJobs(): Job[] { return structuredClone([...rows.values()]); }
  async function listJobs(filters: Filters, page: number, scope: 'matched' | 'review' = 'matched', applied?: ReadonlySet<string>): Promise<Catalogue> {
    await cacheLoaded;
    const items = platform === 'boss'
      ? [...seen].flatMap(id => {
        const job = scope === 'review' ? pendingDetails.get(id) || excluded.get(id) : rows.get(id);
        return job ? [job] : [];
      })
      : [...rows.values()];
    if (filters.sort === 'salary_desc') items.sort(compareSalaryDescending);
    if (filters.sort === 'company') items.sort((a, b) => a.company.localeCompare(b.company, 'zh-CN'));
    if (filters.sort === 'newest') items.sort(compareJobTimeDescending);
    if (platform === 'boss' && applied?.size) {
      items.sort((a, b) => Number(applied.has(`boss:${a.id}`)) - Number(applied.has(`boss:${b.id}`)));
    }
    return { items: items.slice((page - 1) * 20, page * 20), total: items.length, fetched_total: seen.size,
      query: status.query, revision: status.revision, page, page_size: 20 };
  }

  function dismissVerification(attempt: number) {
    if (status.source_access.verificationAttempt === attempt) delete status.source_access.verificationAttempt;
    return snapshot();
  }
  return { request, listJobs, sessionJobs, restoreCachedJobs, setReaderEnabled, pauseForJobNavigation, dismissVerification, markClosedJob };
}
