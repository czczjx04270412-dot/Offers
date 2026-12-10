import { Router } from 'express'
import { z } from 'zod'
import type { LearningStorage } from './storage'
import { officialApplicationProgress as progress, recentApplicationHistory, recordApplicationActivity } from './officialApplicationProgress'
import type { OfficialApplicationActivity, OfficialApplicationProgressDetails, OfficialApplicationProgressSnapshot } from './officialApplicationProgress'
import { advanceOfficialApplication } from './officialApplicationWorkflow'
import { applicationFieldRequest, createApplicationFieldMatcher, type InvokeApplicationFields } from './officialApplicationFields'
import { createApplicationRecovery, officialTechnicalBlocker, type InvokeApplicationRecovery } from './officialApplicationRecovery'
import { createApplicationDecisionService, type InvokeApplicationDecision } from './officialApplicationDecisionService'
import { chatModelSelection, type createModelSettings } from './modelSettings'
import { createOfficialApplicationModels } from './officialApplicationModels'

// The current workbench has one local-preview identity. Individual browsers
// are isolated by the server-issued owner cookie. A header cannot create an identity.
const officialPreviewAccount = 'local-resume-preview'
const id = z.string().regex(/^[\w-]{1,100}$/)
const label = z.string().trim().min(1).max(200)
const target = z.object({ jobId: id, company: label, title: label,
  jobUrl: z.string().max(6000).url().refine(value => {
    if (!URL.canParse(value)) return false
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password && !url.port &&
      (url.hostname === 'app.mokahr.com' || /^[\w-]+\.(jobs\.feishu\.cn|zhiye\.com)$/.test(url.hostname))
  }) }).strict()
const selection = z.object({ operationId: z.string().uuid(), ownerId: id, resumeId: id, resumeRevision: label,
  jobs: z.array(target).min(1).max(50).refine(rows => new Set(rows.map(row => row.jobId)).size === rows.length) }).strict()
const creation = selection.extend({ modelSelection: chatModelSelection.nullable().optional() })
type Row = { session_id: string; selection: string; progress: string | null; activity: string | null; model_selection: string | null }
function savedProgress(row?: Row): OfficialApplicationProgressSnapshot | null {
  return row?.progress ? progress.parse(JSON.parse(row.progress)) : null
}
function applicationSystem(url: string) {
  const host = new URL(url).hostname
  return host.endsWith('.jobs.feishu.cn') ? 'feishu' : host.endsWith('.zhiye.com') ? 'beisen' : 'moka'
}
function storedView(row: Row) {
  const snapshot: OfficialApplicationProgressSnapshot | null = row.progress ? JSON.parse(row.progress) : null
  const activity: OfficialApplicationActivity = row.activity ? JSON.parse(row.activity) : recordApplicationActivity([], snapshot)
  const chosen = selection.parse(JSON.parse(row.selection))
  return { sessionId: row.session_id, ...chosen, progress: snapshot, activity,
    modelSelection: row.model_selection ? JSON.parse(row.model_selection) : null }
}

function findSession(storage: LearningStorage, owner: string, account: string, sessionId: string) {
  return storage.db.prepare('SELECT * FROM official_application_sessions WHERE session_id=? AND owner=? AND account=?')
    .get(sessionId, owner, account) as Row | undefined
}
export function isApplicationCode(text: string) {
  return /^\d{4,8}$/.test(text) || /(?:验证码|校验码|\bOTP\b)\s*(?:是|为|[:：=])?\s*\d{4,8}(?!\d)/i.test(text)
}
const pauseLabels: Record<NonNullable<OfficialApplicationProgressDetails['pauseReason']>, string> = {
  login_required: '需要在官网登录', verification_required: '需要验证码', missing_info: '需要补充资料',
  confirmation_required: '等待本人确认提交', manual_review_required: '需要人工核对官网',
  technical_blocker: '官网表单存在技术卡点', receipt_unconfirmed: '需要核对官网回执',
}

function applicationStatus(state: string, details?: OfficialApplicationProgressDetails) {
  if (state === 'submitted') return '已投递'
  if (state === 'failed') return '填写或提交失败'
  if (state === 'cancelled') return '已停止'
  if (details?.receipt === 'unknown') return pauseLabels.receipt_unconfirmed
  if (details?.lastWorkerAt && Date.now() - details.lastWorkerAt > 90_000) return '助手状态已过期，等待重新连接'
  if (details?.pageIssue) return { page_closed: '官网页面已关闭', wrong_destination: '官网已离开原岗位', read_error: '官网页面读取失败', submission_rejected: '官网提示提交失败' }[details.pageIssue]
  if (details?.awaitingPage) return '等待打开岗位官网，切到该岗位后会自动继续'
  if (details?.reconnecting) return '主模型连接异常，正在重试'
  if (details?.agent?.evidence.phase === 'verification' && details.agent.evidence.stage === 'code_error') return '验证码未通过'
  if (details?.lastObservedAt && Date.now() - details.lastObservedAt > 90_000) return '最近的官网读数已过期'
  if (details?.agent && !details.agent.result) return '主模型正在判断下一步'
  if (details?.agent?.result?.action === 'use_auxiliary' && !details.blocker?.outcome) return '辅助模型正在诊断回读错误'
  if (details?.pauseReason) return pauseLabels[details.pauseReason]
  if (!details && state === 'waiting_login') return pauseLabels.login_required
  if (!details && state === 'needs_attention') return pauseLabels.manual_review_required
  if (!details && state === 'filled') return '已填写，等待核对'
  if (details?.step === 'queued' || state === 'queued') return '排队中'
  if (state === 'opening') return '正在打开官网'
  if (state === 'waiting_form') return '等候申请表'
  return '填写中'
}

export function applicationOverview(storage: LearningStorage, owner: string, sessionId: string, question: string) {
  const row = findSession(storage, owner, officialPreviewAccount, sessionId)
  if (!row) return null
  const chosen = selection.parse(JSON.parse(row.selection))
  // These fixed card queries also work offline. Free-form questions and commands
  // use the whole batch so exclusions, ordinals and earlier references stay meaningful.
  const q = question.trim().toLowerCase().replace(/[？?。！!]+$/, '')
  const named = chosen.jobs.filter(job => [job.company, job.title].some(name => q.startsWith(name.toLowerCase())))
  let query = q
  for (const job of named) {
    for (const name of [job.company, job.title]) if (q.startsWith(name.toLowerCase())) query = q.slice(name.length).replace(/^的/, '')
  }
  const scope = ['回执', '待核对回执', '哪些岗位的回执待核对'].includes(query) ? 'receipts'
    : ['哪些岗位失败了', '投递失败的岗位'].includes(query) ? 'failed'
    : ['哪些岗位需要我', '需要我处理什么', '需要我处理哪些岗位'].includes(query) ? 'attention'
    : ['哪些岗位已投递', '哪些岗位已经投递', '已经投递的岗位'].includes(query) ? 'submitted'
    : ['进度','状态','怎么样','整批进度','投递进度'].includes(query) ? 'all' : undefined
  const jobIds = new Set(scope ? named.map(job => job.jobId) : [])
  const snapshot = row.progress ? progress.parse(JSON.parse(row.progress)) : null
  const rows = chosen.jobs.map((job, i) => {
    const saved = snapshot?.jobs[i]
    return { jobId: job.jobId, company: job.company, title: job.title, state: saved?.state || 'queued', details: saved?.details }
  })
  const selected = rows.filter(row => {
    if (jobIds.size && !jobIds.has(row.jobId)) return false
    switch (scope) {
      case 'receipts': return row.details?.receipt === 'unknown'
      case 'submitted': return row.state === 'submitted'
      case 'failed': return row.state === 'failed'
      case 'attention': return Boolean(row.details?.nextAction) ||
        ['login_required', 'verification_required', 'manual_review_required', 'missing_info', 'confirmation_required'].includes(row.details?.pauseReason ?? '') ||
        (!row.details && ['waiting_login', 'needs_attention', 'filled'].includes(row.state))
      default: return true
    }
  })
  return {
    scope, state: snapshot?.state || 'preview',
    jobLinks: new Map(chosen.jobs.map(job => [job.jobId, job.jobUrl])),
    jobs: selected.map(({ jobId: _jobId, ...evidence }) => evidence),
    cards: selected.map(({ jobId, company, title, state, details }) =>
      ({ jobId, label: `${company} · ${title} · ${snapshot ? applicationStatus(state, details) : '待开始'}` })),
  }
}

export function officialApplicationRoutes(storage: LearningStorage, { modelSettings, invokeFields, invokeRecovery, invokeDecision }: {
  modelSettings: ReturnType<typeof createModelSettings>
  invokeFields?: InvokeApplicationFields
  invokeRecovery?: InvokeApplicationRecovery
  invokeDecision?: InvokeApplicationDecision
}) {
  const router = Router()
  const db = storage.db
  db.exec(`CREATE TABLE IF NOT EXISTS official_application_sessions (
    session_id TEXT PRIMARY KEY REFERENCES sessions(uuid) ON DELETE CASCADE, owner TEXT NOT NULL,
    account TEXT NOT NULL, operation_id TEXT NOT NULL, selection TEXT NOT NULL, progress TEXT, activity TEXT,
    UNIQUE(owner,account,operation_id))`)
  if (!db.prepare('PRAGMA table_info(official_application_sessions)').all().some(column => column.name === 'activity'))
    db.exec('ALTER TABLE official_application_sessions ADD COLUMN activity TEXT')
  const models = createOfficialApplicationModels(storage, modelSettings)
  const matchFields = createApplicationFieldMatcher(models.forCall, invokeFields)
  const recover = createApplicationRecovery(storage, modelSettings.resolveAuxiliary, invokeRecovery)
  const decisions = createApplicationDecisionService(storage, models.forCall, invokeDecision)
  db.exec(`CREATE TABLE IF NOT EXISTS official_experience_matches (
    session_id TEXT NOT NULL REFERENCES official_application_sessions(session_id) ON DELETE CASCADE,
    job_id TEXT NOT NULL, site_name TEXT NOT NULL, source_name TEXT NOT NULL,
    PRIMARY KEY(session_id,job_id,site_name))`)
  const view = (row: Row) => ({ ...storedView(row), modelCalls: models.list(row.session_id),
    experienceMatches: db.prepare('SELECT job_id AS jobId, site_name AS siteName, source_name AS sourceName FROM official_experience_matches WHERE session_id=?')
      .all(row.session_id) })
  const activityVersion = (row: Row, jobId: string) => storedView(row).activity
    .find(item => item.jobId === jobId)?.entries.at(-1)?.version ?? savedProgress(row)?.version ?? 0
  router.use((req, res, next) => {
    // The app checks the Origin allowlist before dispatch. Writes also require
    // the Origin header and all routes require an established HttpOnly session.
    if ((req.method !== 'GET' && !req.get('origin')) || req.get('sec-fetch-site') === 'cross-site') {
      res.status(403).json({ code: 'invalid_origin', message: '请在 Knowvia 任务页操作。' }); return
    }
    const account = id.safeParse(req.get('X-Knowvia-Account'))
    if (!account.success) { res.status(400).json({ code: 'invalid_account', message: '缺少工作台账号标识。' }); return }
    if (account.data !== officialPreviewAccount) {
      res.status(404).json({ code: 'not_found', message: '找不到此账号的投递会话。' }); return
    }
    res.locals.applicationAccount = officialPreviewAccount
    res.set('Cache-Control', 'no-store')
    next()
  })
  router.post('/', async (req, res, next) => {
    const input = creation.safeParse(req.body)
    if (!input.success || input.data.ownerId !== res.locals.applicationAccount) {
      res.status(400).json({ code: 'invalid_selection', message: '岗位或简历参数无效。' }); return
    }
    const { modelSelection, ...data } = input.data
    const owner = res.locals.owner
    const encoded = JSON.stringify(data)
    const existing = () => db.prepare('SELECT * FROM official_application_sessions WHERE owner=? AND account=? AND operation_id=?')
      .get(owner, data.ownerId, data.operationId) as Row | undefined
    const reuse = (old: Row) => {
      if (old.selection !== encoded) res.status(409).json({ code: 'operation_conflict', message: '同一操作已绑定其他选择。' })
      else res.json(view(old))
    }
    const old = existing()
    if (old) { reuse(old); return }
    let chosen
    try { chosen = modelSelection === undefined ? undefined : await models.validated(owner, modelSelection) }
    catch (error) { next(error); return }
    db.exec('BEGIN IMMEDIATE')
    try {
      const concurrent = existing()
      if (concurrent) {
        db.exec('COMMIT')
        reuse(concurrent); return
      }
      const session = storage.addSession(owner, `官网投递 · ${data.jobs[0].company}${data.jobs.length > 1 ? ' 等 ' + data.jobs.length + ' 个岗位' : ''}`)
      db.prepare("UPDATE sessions SET scene_type='official-application' WHERE id=?").run(session.id)
      db.prepare('INSERT INTO official_application_sessions(session_id,owner,account,operation_id,selection,model_selection) VALUES(?,?,?,?,?,?)')
        .run(session.uuid, owner, data.ownerId, data.operationId, encoded, chosen ? JSON.stringify(chosen) : null)
      db.exec('COMMIT')
      res.status(201).json({ sessionId: session.uuid, ...data, progress: null, activity: [], modelSelection: chosen ?? null, modelCalls: [] })
    } catch (error) { db.exec('ROLLBACK'); next(error) }
  })
  router.use('/:sessionId', (req, res, next) => {
    const row = findSession(storage, res.locals.owner, res.locals.applicationAccount, req.params.sessionId)
    if (!row) { res.status(404).json({ code: 'not_found', message: '找不到此投递会话。' }); return }
    res.locals.application = row; next()
  })
  router.get('/:sessionId', (_req, res) => { res.json(view(res.locals.application)) })
  router.put('/:sessionId/jobs/:jobId/experience-match', (req, res) => {
    const row: Row = res.locals.application
    const input = z.object({ siteName: label, sourceName: label }).strict().safeParse(req.body)
    const selected = selection.parse(JSON.parse(row.selection))
    if (!input.success || !selected.jobs.some(job => job.jobId === req.params.jobId)) {
      res.status(400).json({ message: '请选择本岗位官网和简历中对应的实习经历。' }); return
    }
    db.prepare(`INSERT INTO official_experience_matches(session_id,job_id,site_name,source_name) VALUES(?,?,?,?)
      ON CONFLICT(session_id,job_id,site_name) DO UPDATE SET source_name=excluded.source_name`)
      .run(row.session_id, req.params.jobId, input.data.siteName, input.data.sourceName)
    res.json(view(row))
  })
  router.put('/:sessionId/model', async (req, res, next) => {
    const input = z.object({ modelSelection: chatModelSelection.nullable(), previous: chatModelSelection.nullable() }).strict().safeParse(req.body)
    if (!input.success) { res.status(400).json({ message: '请选择投递任务使用的模型。' }); return }
    const row: Row = res.locals.application
    try {
      const chosen = await models.validated(res.locals.owner, input.data.modelSelection)
      const updated = db.prepare('UPDATE official_application_sessions SET model_selection=? WHERE session_id=? AND model_selection IS ?')
        .run(JSON.stringify(chosen), row.session_id, input.data.previous ? JSON.stringify(input.data.previous) : null)
      if (!updated.changes && findSession(storage, res.locals.owner, res.locals.applicationAccount, row.session_id)?.model_selection !== JSON.stringify(chosen)) {
        res.status(409).json({ code: 'model_conflict', message: '此任务的模型已在其他页面更改，请重新选择。' }); return
      }
      res.json(chosen)
    } catch (error) { next(error) }
  })
  router.post('/:sessionId/jobs/:jobId/decision', async (req, res, next) => {
    const input = z.object({ decisionId: z.string().uuid() }).strict().safeParse(req.body)
    const row: Row = res.locals.application
    const { jobId } = req.params
    const job = selection.parse(JSON.parse(row.selection)).jobs.find(job => job.jobId === jobId)
    if (!input.success || !job) {
      res.status(400).json({ code: 'invalid_decision', message: '岗位或决策参数无效。' }); return
    }
    const { decisionId } = input.data
    const currentGate = (current?: Row) => {
      const saved = savedProgress(current)
      const details = saved?.jobs.find(job => job.jobId === jobId)?.details
      if (saved?.state !== 'cancelled' && details?.agent?.id === decisionId) return details
    }
    const gate = currentGate(row)
    if (!gate?.agent) {
      res.status(409).json({ code: 'stale_decision', message: '岗位步骤已变化，请重新读取进度。' }); return
    }
    try {
      const blocker = gate.agent.evidence.phase === 'technical' ? gate.blocker : undefined
      const history = gate.agent.evidence.live && row.activity
        ? recentApplicationHistory(JSON.parse(row.activity), jobId) : []
      const result = await decisions.decide(res.locals.owner, [row.session_id, jobId, decisionId], {
        ...gate.agent.evidence, system: applicationSystem(job.jobUrl),
        ...(history.length && { history }),
        ...(blocker && { blocker: { field: blocker.field, reason: blocker.reason } }),
      }, activityVersion(row, jobId))
      if (!currentGate(findSession(storage, res.locals.owner, res.locals.applicationAccount, row.session_id))) {
        res.status(409).json({ code: 'stale_decision', message: '岗位步骤已变化，请重新读取进度。' }); return
      }
      res.json(result)
    } catch (error) { next(error) }
  })
  router.post('/:sessionId/jobs/:jobId/technical-recovery', async (req, res, next) => {
    const input = officialTechnicalBlocker.safeParse(req.body)
    const row: Row = res.locals.application
    const jobId = req.params.jobId
    const targetJob = selection.parse(JSON.parse(row.selection)).jobs.find(job => job.jobId === jobId)
    if (!input.success || !targetJob) {
      res.status(400).json({ code: 'invalid_blocker', message: '岗位或卡点无效。' }); return
    }
    const active = (current?: Row) => {
      const saved = savedProgress(current)
      const details = saved?.jobs.find(job => job.jobId === jobId)?.details
      const blocker = details?.blocker
      const gate = details?.agent
      return saved?.state === 'running' && blocker?.field === input.data.field &&
        blocker.reason === input.data.reason && !blocker.outcome && (!gate ||
          gate.evidence.phase === 'technical' && gate.result?.action === 'use_auxiliary' &&
            decisions.lookup([row.session_id, jobId, gate.id])?.action === 'use_auxiliary')
    }
    if (!active(row)) {
      res.status(409).json({ code: 'stale_blocker', message: '此岗位已离开该技术卡点。' }); return
    }
    const system = applicationSystem(targetJob.jobUrl)
    try {
      const result = await recover(res.locals.owner, row.session_id, jobId, { ...input.data, system, attempted: 'fill_and_read_back' })
      if (!active(findSession(storage, res.locals.owner, res.locals.applicationAccount, row.session_id))) {
        res.status(409).json({ code: 'stale_blocker', message: '此岗位已离开该技术卡点。' }); return
      }
      res.json(result)
    } catch (error) { next(error) }
  })
  router.post('/:sessionId/jobs/:jobId/field-matches', async (req, res, next) => {
    const input = applicationFieldRequest.safeParse(req.body)
    const row: Row = res.locals.application
    const session = view(row)
    const jobId = req.params.jobId
    if (!input.success || session.resumeId !== input.data.resumeId || session.resumeRevision !== input.data.resumeRevision ||
      !session.jobs.some((job: { jobId: string }) => job.jobId === jobId)) {
      res.status(400).json({ code: 'invalid_fields', message: '表单或所选简历已变更。' }); return
    }
    const isWaiting = (current: Row | undefined) => {
      const saved = current?.progress ? progress.parse(JSON.parse(current.progress)) : null
      return saved?.state === 'running' && saved.jobs.some(job => job.jobId === jobId &&
        job.state === 'needs_attention' && job.details?.nextAction === 'supply_info')
    }
    if (!isWaiting(row)) {
      res.status(409).json({ code: 'stale_fields', message: '此岗位已离开补资料步骤。' }); return
    }
    try {
      const result = matchFields(res.locals.owner, row.session_id, jobId, input.data, activityVersion(row, jobId), row.model_selection)
      if (!result) {
        res.status(409).json({ code: 'stale_fields', message: '表单任务卡已变更。' }); return
      }
      const matches = await result
      if (!isWaiting(findSession(storage, res.locals.owner, res.locals.applicationAccount, row.session_id))) {
        res.status(409).json({ code: 'stale_fields', message: '此岗位已离开补资料步骤。' }); return
      }
      res.json(matches)
    } catch (error) { next(error) }
  })
  router.put('/:sessionId/progress', async (req, res, next) => {
    const input = progress.safeParse(req.body)
    const row: Row = res.locals.application
    const session = view(row)
    if (!input.success || input.data.jobs.length !== session.jobs.length ||
      input.data.jobs.some((job, index) => job.jobId !== session.jobs[index].jobId)) {
      res.status(400).json({ code: 'invalid_progress', message: '进度必须对应原批次岗位。' }); return
    }
    const encoded = JSON.stringify(input.data)
    const version = session.progress?.version ?? 0
    if (version > input.data.version || (version === input.data.version && row.progress === encoded)) {
      res.json(session); return
    }
    if (version === input.data.version) {
      res.status(409).json({ code: 'progress_conflict', message: '进度版本冲突，请重新读取。' }); return
    }
    for (const job of input.data.jobs) {
      const gate = job.details?.agent
      if (!gate?.result) continue
      const saved = decisions.lookup([row.session_id, job.jobId, gate.id])
      if (saved?.action !== gate.result.action || saved.source !== gate.result.source) {
        res.status(409).json({ code: 'stale_decision', message: '岗位决策已变化，请重新读取进度。' }); return
      }
    }

    try {
      const checkpoint = await advanceOfficialApplication(session.progress, input.data)
      if (!checkpoint) {
        res.status(409).json({ code: 'progress_conflict', message: '岗位当前状态不能回退，请核对官网结果。' }); return
      }
      const activity = recordApplicationActivity(session.activity, checkpoint)
      const updated = db.prepare('UPDATE official_application_sessions SET progress=?, activity=? WHERE session_id=? AND progress IS ?')
        .run(JSON.stringify(checkpoint), JSON.stringify(activity), row.session_id, row.progress)
      if (updated.changes === 0) {
        const latest = findSession(storage, res.locals.owner, res.locals.applicationAccount, row.session_id)
        if (!latest) { res.status(404).json({ code: 'not_found', message: '找不到此投递会话。' }); return }
        const current = view(latest)
        if ((current.progress?.version ?? 0) > input.data.version || latest.progress === encoded) {
          res.json(current); return
        }
        res.status(409).json({ code: 'progress_conflict', message: '进度版本冲突，请重新读取。' }); return
      }
      res.json({ ...session, progress: checkpoint, activity })
    } catch (error) { next(error) }
  })
  return router
}
