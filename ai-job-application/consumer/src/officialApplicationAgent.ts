import { applicationFieldInputs } from '../extension/application-fields.js'
import { savedJobProgress, canReconnectApplication } from '../extension/application-progress.js'
import { autofillProfiles } from './autofillProfiles'
import { readApplicationMaterial, type ApplicationMaterial } from './applicationMaterials'
import { autofillTaskCommand, currentAutofillTaskId, getAutofillStatus, notifyOfficialReceipt, startOfficialAutofill } from './autofillClient'
import { officialDestination } from '../extension/autofill-contract.js'
import { ensureLearningSession } from '@learning/utils/http'
import { readPreferredChatModel, type ChatModelSelection } from '@learning/api/model-settings'
import { retryChatRead } from '@learning/pages/Chat/runtime'
import type { ApplicationAnswer, ApplicationDecision, ApplicationDecisionResult, ApplicationFieldAnswer, ApplicationNavigationEvidence, ApplicationPrompt, ApplicationRecoveryDecision, ApplicationTechnicalBlocker,
  AutofillJobResult, AutofillProfile, AutofillTarget, AutofillTaskStatus } from './autofillTypes'

export type { ApplicationAnswer, ApplicationFieldAnswer, ApplicationFieldQuestion, ApplicationPrompt } from './autofillTypes'
export interface ApplicationProgressDetails extends Pick<AutofillJobResult, 'lastWorkerAt' | 'lastObservedAt' | 'pageIssue' | 'awaitingPage' | 'reconnecting' | 'contactStatus' | 'contactVerifiedAt'> {
  step: 'queued' | 'open_website' | 'check_login' | 'read_form' | 'fill_form' | 'review_form' | 'verify_receipt' | 'complete'
  pauseReason?: 'login_required' | 'verification_required' | 'missing_info' | 'confirmation_required' |
    'manual_review_required' | 'technical_blocker' | 'receipt_unconfirmed'
  attempts?: ('auxiliary_attempted' | 'submit_attempted')[]
  nextAction?: 'verify' | 'supply_info' | 'confirm_submit' | 'open_website' | 'check_receipt'
  receipt?: 'confirmed' | 'unknown'
  receiptSource?: 'job_detail'
  blocker?: ApplicationTechnicalBlocker
  agent?: ApplicationDecision
  attempt?: number
  readRetries?: number
}
export interface ApplicationProgress {
  version: number
  assistantVersion?: string
  state: AutofillTaskStatus['state']
  jobs: (Pick<AutofillJobResult, 'jobId' | 'state'> & { details?: ApplicationProgressDetails })[]
}
export type ApplicationActivityEntry = { version: number; assistantVersion?: string; state: AutofillJobResult['state'];
  agent?: { phase: ApplicationDecision['evidence']['phase']; result?: ApplicationDecisionResult; navigation?: ApplicationNavigationEvidence;
    verificationStage?: Extract<ApplicationPrompt, { kind: 'verification' }>['stage'] } } &
  Partial<Pick<ApplicationProgressDetails, 'step' | 'pauseReason' | 'attempts' | 'receipt' | 'receiptSource' | 'attempt' | 'readRetries' | 'pageIssue' | 'reconnecting' | 'contactStatus'>>
export function applicationJobReceipt(saved?: ApplicationProgress['jobs'][number], live?: AutofillJobResult) {
  if (live?.state === 'submitted' || saved?.state === 'submitted') return 'confirmed'
  if (live?.pendingSubmission || saved?.details?.receipt === 'unknown') return 'unknown'
}
export interface ApplicationSession {
  experienceMatches?: AutofillProfile['experienceMatches']
  sessionId: string
  operationId: string
  ownerId: string
  resumeId: string
  resumeRevision: string
  jobs: AutofillTarget[]
  progress: ApplicationProgress | null
  modelSelection?: ChatModelSelection | null
  modelCalls?: { jobId: string; version: number; kind: 'decision' | 'fields'; provider: string; model: string;
    revision: string | null; status: 'invoked' | 'unavailable' }[]
  activity?: { jobId: string; entries: ApplicationActivityEntry[] }[]
}
async function request<T = ApplicationSession>(path: string, method = 'GET', body?: unknown, signal?: AbortSignal): Promise<T> {
  await ensureLearningSession()
  const response = await fetch('/api/agent/official-applications' + path, {
    method, credentials: 'same-origin', signal, headers: { 'X-Knowvia-Account': autofillProfiles().choices().ownerId,
      ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
  const data = await response.json()
  if (!response.ok) throw Object.assign(new Error(data.message || '投递会话暂不可用。'), { code: data.code, status: response.status })
  return data
}
export async function createApplicationSession(operationId: string, jobs: AutofillTarget[], resumeId: string) {
  for (const job of jobs) officialDestination(job.jobUrl)
  const { revision, ownerId } = autofillProfiles().read(resumeId)
  const selection = { operationId, ownerId, resumeId, resumeRevision: revision, jobs }
  const session = await request('', 'POST', { ...selection, modelSelection: readPreferredChatModel() ?? null })
  if (selectionKey(session) !== selectionKey(selection)) throw new Error('任务与本次勾选的岗位或简历不一致，请重新选择。')
  return session
}
export function readApplicationSession(sessionId: string) {
  return retryChatRead(() => request('/' + encodeURIComponent(sessionId)), undefined, 3)
}
export function bindApplicationModel(sessionId: string, modelSelection: ChatModelSelection | null, previous: ChatModelSelection | null) {
  return request<ChatModelSelection>('/' + encodeURIComponent(sessionId) + '/model', 'PUT', { modelSelection, previous })
}

type Selection = Pick<ApplicationSession, 'operationId' | 'ownerId' | 'resumeId' | 'resumeRevision' | 'jobs'>
function selectionKey(selection: Selection) {
  return JSON.stringify([selection.operationId, selection.ownerId, selection.resumeId, selection.resumeRevision,
    selection.jobs.map(job => [job.jobId, job.jobUrl])])
}

// The catalog grants one launch to this tab. A copied chat link or history entry
// can read the session, but cannot replay the catalog click.
const launchKey = 'knowvia-official-application-launch'
export function applicationLaunchPath(session: ApplicationSession, target: Window) {
  const path = '/agent-learning/chat/' + encodeURIComponent(session.sessionId)
  if (session.progress) return path
  const nonce = crypto.randomUUID()
  target.sessionStorage.setItem(launchKey, JSON.stringify([nonce, session.sessionId, selectionKey(session)]))
  return path + '?launch=' + nonce
}

export function consumeApplicationLaunch(session: ApplicationSession) {
  const url = new URL(location.href)
  const nonce = url.searchParams.get('launch')
  if (!nonce) return false
  const approved = sessionStorage.getItem(launchKey)
  sessionStorage.removeItem(launchKey)
  url.searchParams.delete('launch')
  window.history.replaceState(window.history.state, '', url)
  return approved === JSON.stringify([nonce, session.sessionId, selectionKey(session)]) && !session.progress
}

function assertCurrent(session: ApplicationSession, needsBinding = true) {
  const { ownerId, revision, profile } = autofillProfiles().read(session.resumeId)
  if (session.ownerId !== ownerId || session.resumeRevision !== revision) throw new Error('账号或简历版本已变化，请重新选择。')
  if (needsBinding && currentAutofillTaskId() !== session.operationId) throw new Error('请返回发起此投递的浏览器标签页。')
  return profile
}

export interface ApplicationFieldSuggestions {
  matches: ApplicationFieldAnswer[]
  drafts: ApplicationFieldAnswer[]
}

// Keep the model request narrower than the local plugin profile.
export async function suggestApplicationFields(session: ApplicationSession, jobId: string,
  prompt: Extract<ApplicationPrompt, { kind: 'field' }>, signal?: AbortSignal): Promise<ApplicationFieldSuggestions> {
  const profile = assertCurrent(session)
  const { questions, facts } = applicationFieldInputs(profile, prompt)
  if (!questions.length || !facts.length) return { matches: [], drafts: [] }
  return request('/' + encodeURIComponent(session.sessionId) + '/jobs/' + encodeURIComponent(jobId) + '/field-matches', 'POST',
    { promptId: prompt.id, resumeId: session.resumeId, resumeRevision: session.resumeRevision, questions, facts }, signal)
}

export async function requestApplicationRecovery(session: ApplicationSession, jobId: string,
  blocker: ApplicationTechnicalBlocker, signal?: AbortSignal) {
  assertCurrent(session)
  return request<ApplicationRecoveryDecision>(
    '/' + encodeURIComponent(session.sessionId) + '/jobs/' + encodeURIComponent(jobId) + '/technical-recovery',
    'POST', { field: blocker.field, reason: blocker.reason }, signal)
}

export function requestApplicationDecision(session: ApplicationSession, jobId: string, decisionId: string, signal: AbortSignal) {
  assertCurrent(session)
  return request<ApplicationDecisionResult | { pending: true }>(
    '/' + encodeURIComponent(session.sessionId) + '/jobs/' + encodeURIComponent(jobId) + '/decision',
    'POST', { decisionId }, signal)
}

export async function applyApplicationDecision(session: ApplicationSession, jobId: string, decisionId: string,
  result: ApplicationDecisionResult, signal: AbortSignal) {
  const status = await answerApplicationPrompt(session, jobId, decisionId, { action: 'agent_decision', result }, signal)
  await saveProgress(session, status)
}

async function saveProgress(session: ApplicationSession, status: AutofillTaskStatus) {
  if (status.taskId !== session.operationId || !status.version) throw new Error('扩展返回的批次或版本无效。')
  if (status.backgroundAgent || (status.state === 'running' && session.progress?.version === status.version)) {
    // Model calls can finish or lose their configuration while the extension stays at the same step.
    let saved
    try { saved = await readApplicationSession(session.sessionId) }
    catch (problem) {
      // The extension can still observe the page while the progress service reconnects.
      if (status.backgroundAgent && (!(problem instanceof Error) || !('status' in problem) ||
        typeof problem.status === 'number' && problem.status >= 500)) return { session, status: { ...status, syncFailed: true } }
      throw problem
    }
    if (status.jobs.some(job => job.state === 'submitted' &&
      session.progress?.jobs.find(previous => previous.jobId === job.jobId)?.state !== 'submitted')) notifyOfficialReceipt()
    return { session: saved, status }
  }
  if (session.progress?.version !== status.version) {
    const saved = await request('/' + encodeURIComponent(session.sessionId) + '/progress', 'PUT', {
      version: status.version,
      ...(status.assistantVersion && { assistantVersion: status.assistantVersion }),
      state: status.state,
      jobs: status.jobs.map(job => ({
        jobId: job.jobId, state: job.state,
        ...(status.progressDetails ? { details: savedJobProgress(job) } : {}),
      })),
    })
    if (saved.progress?.jobs.some(job => job.state === 'submitted' &&
      session.progress?.jobs.find(previous => previous.jobId === job.jobId)?.state !== 'submitted')) notifyOfficialReceipt()
    return { session: saved, status }
  }
  return { session, status }
}
async function currentSelection(session: ApplicationSession) {
  const current = await readApplicationSession(session.sessionId)
  if (current.sessionId !== session.sessionId || selectionKey(current) !== selectionKey(session))
    throw new Error('任务的岗位或简历已变更，请重新选择。')
  assertCurrent(current, false)
  return current
}

async function requireApplicationModel(session: ApplicationSession) {
  if (session.modelSelection) return
  const preferred = readPreferredChatModel()
  if (!preferred) throw new Error('请为此投递任务选择主模型，然后继续填写。')
  await bindApplicationModel(session.sessionId, preferred, null)
}

export function canResumeApplicationMonitoring(progress: ApplicationProgress | null) {
  return canReconnectApplication(progress)
}

export async function resumeApplicationMonitoring(session: ApplicationSession) {
  const current = await currentSelection(session)
  if (!canResumeApplicationMonitoring(current.progress))
    throw new Error('已保留岗位进度。等待登录或补充资料的岗位可以恢复监听，请先核对待确认的提交结果。')
  await requireApplicationModel(current)
  const status = await startOfficialAutofill(current.sessionId, current.operationId, current.jobs, current.resumeId, { resumeMonitoring: true }, current.experienceMatches)
  return saveProgress(current, status)
}

export async function startApplicationSession(session: ApplicationSession) {
  session = await currentSelection(session)
  await requireApplicationModel(session)
  if (session.progress || currentAutofillTaskId() === session.operationId) return refreshApplicationSession(session)
  const status = await startOfficialAutofill(session.sessionId, session.operationId, session.jobs, session.resumeId, undefined, session.experienceMatches)
  return saveProgress(session, status)
}
export async function refreshApplicationSession(session: ApplicationSession) {
  assertCurrent(session)
  return saveProgress(session, await retryChatRead(() => getAutofillStatus(session.operationId), undefined, 3))
}
export async function retryApplicationSession(session: ApplicationSession, jobIds: string[], expectedAttempt?: number) {
  const current = await readApplicationSession(session.sessionId)
  assertCurrent(current, false)
  const progress = current.progress
  if (!progress || progress.state === 'cancelled' || !jobIds.length || !jobIds.every(id =>
    progress.jobs.some(job => job.jobId === id && job.state === 'failed' && !job.details?.receipt &&
      (expectedAttempt === undefined || (job.details?.attempt ?? 0) === expectedAttempt) &&
      !job.details?.attempts?.includes('submit_attempted'))))
    throw new Error('只有填写失败、尚未提交的岗位可以重新填写。')
  const status = await startOfficialAutofill(current.sessionId, current.operationId, current.jobs, current.resumeId, { retryJobIds: jobIds }, current.experienceMatches)
  return saveProgress(current, status)
}
export async function answerApplicationPrompt(session: ApplicationSession, jobId: string, promptId: string, answer: ApplicationAnswer,
  signal?: AbortSignal) {
  assertCurrent(session)
  let resumeFacts
  if (answer.action === 'continue_job' && session.progress?.jobs.some(job => job.jobId === jobId && job.state === 'needs_attention')) {
    const [current] = await Promise.all([readApplicationSession(session.sessionId), autofillProfiles().prepare?.(session.resumeId)])
    const profile = assertCurrent(current)
    resumeFacts = { resumeId: current.resumeId, revision: current.resumeRevision,
      experiences: profile.experiences, experienceMatches: current.experienceMatches }
  }
  signal?.throwIfAborted()
  return autofillTaskCommand('AUTOFILL_RESPOND', { taskId: session.operationId, jobId, promptId, ...answer, ...(resumeFacts && { resumeFacts }) })
}
export async function respondToApplication(session: ApplicationSession, jobId: string, promptId: string, answer: ApplicationAnswer) {
  let status
  try {
    status = await answerApplicationPrompt(session, jobId, promptId, answer)
  } catch (error) {
    if (answer.action !== 'submit') throw error
    // The extension can lose the action response after recording the submission.
    // Recover by reading the original job, never by issuing the confirmation again.
    const current = await getAutofillStatus(session.operationId).catch(() => null)
    if (!current || !applicationJobReceipt(undefined, current.jobs.find(job => job.jobId === jobId))) throw error
    return saveProgress(session, current)
  }
  if (answer.action === 'submit' && status?.version) return saveProgress(session, status)
  return refreshApplicationSession(session)
}
export async function confirmExperienceMatch(session: ApplicationSession, jobId: string, siteName: string, sourceName: string) {
  assertCurrent(session)
  const updated = await request<ApplicationSession>('/' + encodeURIComponent(session.sessionId) + '/jobs/' + encodeURIComponent(jobId) +
    '/experience-match', 'PUT', { siteName, sourceName })
  return respondToApplication(updated, jobId, jobId, { action: 'continue_job', experienceMatch: { siteName, sourceName } })
}

function filePayload(file: File): Promise<{ name: string; type: string; base64: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('未能读取工作台中的附件。'))
    reader.onload = () => {
      const data = String(reader.result)
      const comma = data.indexOf(',')
      if (comma < 0 || !data.startsWith('data:')) { reject(new Error('附件读取结果无效。')); return }
      resolve({ name: file.name, type: file.type, base64: data.slice(comma + 1) })
    }
    reader.readAsDataURL(file)
  })
}

export async function applyApplicationMaterials(session: ApplicationSession, jobId: string,
  offer: NonNullable<AutofillJobResult['materials']>, selected: Pick<ApplicationMaterial, 'id' | 'revision'>[]) {
  assertCurrent(session)
  let status: AutofillTaskStatus | undefined
  for (const { id, revision } of selected) {
    const item = await readApplicationMaterial(session.ownerId, id)
    if (!item || item.record.revision !== revision || !offer.kinds.includes(item.record.kind)) throw new Error('所选资料已变化，请重新勾选。')
    const { kind, title, url, description } = item.record
    const attachment = item.file ? await filePayload(item.file) : undefined
    status = await answerApplicationPrompt(session, jobId, offer.id, {
      action: 'fill_material', kind, material: { id, title, url, description, ...(attachment && { attachment }) },
    })
    const result = status.jobs.find(job => job.jobId === jobId)?.materials?.results?.find(row => row.id === id)
    if (!result) throw new Error('未收到该岗位的资料填写回执，请查看官网后重试。')
  }
  if (!status) throw new Error('请选择本次要填写的资料。')
  return saveProgress(session, status)
}
export async function focusApplication(session: ApplicationSession, jobId: string) {
  assertCurrent(session)
  await autofillTaskCommand('AUTOFILL_FOCUS', { taskId: session.operationId, jobId })
}
export async function stopApplication(session: ApplicationSession) {
  assertCurrent(session)
  return saveProgress(session, await autofillTaskCommand('AUTOFILL_CANCEL', { taskId: session.operationId }))
}
