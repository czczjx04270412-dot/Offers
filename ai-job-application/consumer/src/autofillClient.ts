import { officialDestination } from '../extension/autofill-contract.js'
import { bridge } from './bridge'
import { autofillProfiles } from './autofillProfiles'
import type { AutofillProfile, AutofillTarget, AutofillTaskStatus } from './autofillTypes'
import { waitForChatRead } from '@learning/pages/Chat/runtime'

interface ActiveTask {
  taskId: string
  ownerId: string
  resumeId: string
  revision: string
}
const KEY = 'knowvia-official-autofill-task'
const pendingKey = 'knowvia-official-autofill-starting'
export class AutofillBindingLostError extends Error {}
export const officialReceiptChannel = 'knowvia-official-receipt-updates'
let subscribed = false
function readBinding(key: string): ActiveTask | null {
  try { return JSON.parse(sessionStorage.getItem(key) || 'null') as ActiveTask | null }
  catch { return null }
}
function activeTask() { return readBinding(pendingKey) ?? readBinding(KEY) }
function clearBinding(taskId: string) {
  for (const key of [pendingKey, KEY]) {
    if (readBinding(key)?.taskId === taskId) sessionStorage.removeItem(key)
  }
}
function confirmBinding(task: ActiveTask) {
  if (readBinding(pendingKey)?.taskId !== task.taskId) return
  sessionStorage.setItem(KEY, JSON.stringify(task))
  sessionStorage.removeItem(pendingKey)
}
function isCurrent(task: ActiveTask) {
  try {
    const current = autofillProfiles().read(task.resumeId)
    return current.ownerId === task.ownerId && current.revision === task.revision
  } catch { return false }
}
export async function cancelAutofill(taskId: string) {
  const result = await autofillTaskCommand('AUTOFILL_CANCEL', { taskId })
  clearBinding(taskId)
  return result
}
function watchProfile() {
  if (subscribed) return
  subscribed = true
  autofillProfiles().subscribe(() => {
    const task = activeTask()
    if (task && !isCurrent(task)) void cancelAutofill(task.taskId).catch(() => {})
  })
}
export function currentAutofillTaskId() { return activeTask()?.taskId || null }
export async function supportsAutomaticResume(operationId: string) {
  const result = await bridge<{ official_page_follow?: boolean; canResumeHere?: boolean }>('PING', { resumeTask: operationId })
  return result.official_page_follow === true && result.canResumeHere === true
}
export function notifyOfficialReceipt() {
  if (typeof BroadcastChannel !== 'function') return
  try {
    const channel = new BroadcastChannel(officialReceiptChannel)
    try { channel.postMessage('updated') } finally { channel.close() }
  } catch { /* The list also reads verified receipts when reopened or focused. */ }
}
export async function getAutofillStatus(taskId: string) {
  const task = activeTask()
  if (!task || task.taskId !== taskId) throw new Error('请回到发起此投递的标签页。')
  if (!isCurrent(task)) {
    await cancelAutofill(taskId).catch(() => {})
    throw new Error('简历或账号已变更，填写已停止，请重新发起。')
  }
  watchProfile()
  const status = await autofillTaskCommand('AUTOFILL_STATUS', { taskId })
  if (status.taskId !== taskId || !status.version) throw new Error('浏览器助手未能确认本次任务。')
  confirmBinding(task)
  return status
}
export async function autofillTaskCommand(command: 'AUTOFILL_STATUS' | 'AUTOFILL_CANCEL' | 'AUTOFILL_FOCUS' | 'AUTOFILL_RESPOND',
  payload: { taskId: string } & Record<string, unknown>) {
  try {
    if (command === 'AUTOFILL_RESPOND' && (payload.action === 'continue_job' || payload.action === 'refill_job')) {
      const capabilities = await bridge<{ official_chat_control?: boolean }>('PING')
      if (!capabilities.official_chat_control) throw new Error('请重新加载 Knowvia 浏览器助手，再从聊天里继续或重填岗位。')
    }
    return await bridge<AutofillTaskStatus>(command, payload)
  } catch (problem) {
    // The installed extension reports missing/foreign tasks using this legacy bridge message.
    if (problem instanceof Error && problem.message === '填写任务已结束或属于其他页面，请重新发起。') {
      clearBinding(payload.taskId)
      throw new AutofillBindingLostError(problem.message)
    }
    throw problem
  }
}
export async function startOfficialAutofill(sessionId: string, operationId: string, jobs: AutofillTarget[], selected: string,
  options?: { retryJobIds: string[] } | { resumeMonitoring: true }, experienceMatches?: AutofillProfile['experienceMatches']) {
  const source = autofillProfiles()
  await source.prepare?.(selected)
  const profile = source.read(selected)
  const checkAssistant = () => bridge<{ official_autofill?: boolean; official_agent_session?: boolean; official_retry?: boolean;
    official_agent_navigation?: boolean; official_chat_control?: boolean; official_background_agent?: boolean; official_autofill_systems?: string[]; updating?: boolean }>('PING')
  let capabilities = await checkAssistant()
  if (capabilities.updating) {
    await waitForChatRead(500)
    capabilities = await checkAssistant()
  }
  if (capabilities.updating) throw new Error('浏览器助手正在更新，请稍后重新启动填写。')
  if (!capabilities.official_agent_session) throw new Error('请重新加载支持 Agent 任务卡的 Knowvia 浏览器助手。')
  if (!capabilities.official_autofill) throw new Error('请在扩展管理页重新加载最新版 Knowvia 浏览器助手，然后重试。')
  if (!capabilities.official_agent_navigation) throw new Error('请更新 Knowvia 浏览器助手至 0.13.43 或更新版本，再开始填写。')
  if (!capabilities.official_background_agent) throw new Error('请重新加载支持后台投递任务的最新版 Knowvia 浏览器助手。')
  if (options && 'resumeMonitoring' in options && !capabilities.official_chat_control) throw new Error('请重新加载支持恢复监听的 Knowvia 浏览器助手。')
  if (options && 'retryJobIds' in options && !capabilities.official_retry) throw new Error('请先更新浏览器助手，再重新填写。')
  const systems = capabilities.official_autofill_systems || []
  if (jobs.some(job => !systems.includes(officialDestination(job.jobUrl).system)))
    throw new Error('请在扩展管理页重新加载支持所选招聘系统的 Knowvia 浏览器助手。')
  const latest = source.read(selected)
  if (latest.ownerId !== profile.ownerId || latest.revision !== profile.revision)
    throw new Error('简历或账号已变更，请重新发起填写。')
  const task = { taskId: operationId, ownerId: profile.ownerId, resumeId: selected, revision: profile.revision }
  // A refresh during the extension acknowledgement recovers via STATUS only.
  // This provisional binding contains no resume fields.
  sessionStorage.setItem(pendingKey, JSON.stringify(task))
  let result: AutofillTaskStatus
  try {
    result = await bridge<AutofillTaskStatus>('AUTOFILL_START', {
      sessionId, operationId, ownerId: profile.ownerId, resumeId: selected, revision: profile.revision,
      profile: { ...profile.profile, ...(experienceMatches?.length && { experienceMatches }) },
      jobs, ...options, agentEnabled: true, backgroundAgent: true,
    })
    if (result.taskId !== operationId || !result.version) throw new Error('浏览器助手未能确认本次启动，请重试。')
  } catch (problem) {
    if (readBinding(pendingKey)?.taskId === operationId) sessionStorage.removeItem(pendingKey)
    throw problem
  }
  if (!isCurrent(task)) {
    await cancelAutofill(result.taskId)
    throw new Error('简历资料已变更，请重新发起填写。')
  }
  confirmBinding(task)
  watchProfile()
  return result
}
