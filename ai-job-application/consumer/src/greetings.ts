import { autofillProfiles } from './autofillProfiles'
import { getPlatformReader } from './api'
import { bridge } from './bridge'
import type { PlatformJobTarget } from './jobActions'
import { platformJobId, platformJobLink } from './platforms'
import {
  activeGreetingTemplate,
  readGreetingSettings,
} from './greetingSettings'
import type { GreetingTemplate } from './greetingTypes'
export {
  activeGreetingTemplate,
  readGreetingSettings,
  saveGreetingSettings,
  defaultGreetingSettings,
} from './greetingSettings'
export type { GreetingSettings, GreetingTemplate } from './greetingTypes'

interface GreetingTarget {
  operationId: string
  job: PlatformJobTarget
}
interface GreetingIdentity {
  ownerId: string
  resumeId: string
  revision: string
}
export interface GreetingBatch extends GreetingIdentity {
  targets: GreetingTarget[]
  template: string
  templateName: string
}
export interface GreetingReceipt {
  state: 'sent' | 'already_contacted' | 'failed' | 'unknown' | 'needs_review' | 'template_not_sent'
  message: string
  contactConfirmed?: true
  diagnostic?: string
  pause?: boolean
  reviewTabId?: number
  reason?: 'login' | 'verification' | 'home' | 'other_job' | 'job_closed'
}
type GreetingDispatch = GreetingReceipt | { state: 'queued' }
export const greetingSentEvent = 'knowvia-boss-greeting-sent'
export interface GreetingSentDetail {
  ownerId: string
  jobId: string
}
interface ResumeSource {
  ownerId: string
  revision: string
  resumeDocument: unknown
  sourceSnapshotHash: string
}
let resumeSource: ((id: string) => Promise<ResumeSource>) | undefined
export function registerGreetingResumeSource(read: typeof resumeSource) {
  resumeSource = read
}
export function greetingOwner() {
  return autofillProfiles().choices().ownerId
}
export async function assertCurrent(draft: GreetingIdentity) {
  if (greetingOwner() !== draft.ownerId)
    throw new Error('Knowvia 账号已变化，请重新准备招呼。')
  if (draft.resumeId) {
    const current = await resumeSource?.(draft.resumeId)
    if (
      current?.ownerId !== draft.ownerId ||
      current.revision !== draft.revision
    )
      throw new Error('所选简历已变化，请重新生成招呼。')
  }
}
function validJob(job: PlatformJobTarget) {
  return (
    job.platform === 'boss' &&
    platformJobLink(job.jobUrl, 'boss') &&
    platformJobId(job.jobUrl, 'boss') === job.jobId
  )
}
export async function prepareGreetingTemplate(
  template: GreetingTemplate,
  signal?: AbortSignal,
  force = false,
) {
  const ownerId = greetingOwner()
  const resumeId = template.resumeId
  if (!resumeId || !resumeSource)
    throw new Error('请先为这份招呼模板绑定简历。')
  signal?.throwIfAborted()
  const source = await resumeSource(resumeId)
  const identity = { ownerId, resumeId, revision: source.revision }
  await assertCurrent(identity)
  const saved = template.generatedFrom
  let text = template.template
  if (
    force ||
    !saved ||
    saved.resumeRevision !== source.revision ||
    saved.sourceSnapshotHash !== source.sourceSnapshotHash ||
    saved.wordCount !== template.wordCount
  ) {
    const requestId = crypto.randomUUID()
    const response = await fetch('/api/resume/greeting', {
      method: 'POST',
      credentials: 'same-origin',
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(45000)])
        : AbortSignal.timeout(45000),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...source,
        requestId,
        mode: 'template',
        wordCount: template.wordCount,
        company: '贵公司',
        title: '{job_title}',
        jobDescription:
          '根据这份简历中的求职意向与个人项目经历生成首次招呼模板。',
        templateName: template.name,
      }),
    }).catch(() => {
      throw new Error('AI 招呼服务连接中断或等待超时，请重试。')
    })
    const result = await response.json().catch(() => null)
    if (!response.ok)
      throw new Error(result?.error?.message || 'AI 招呼暂时生成失败，请重试。')
    if (
      result?.requestId !== requestId ||
      result.sourceSnapshotHash !== source.sourceSnapshotHash ||
      typeof result.text !== 'string'
    )
      throw new Error('招呼结果与当前简历版本不一致，请重新生成。')
    text = result.text.trim()
  }
  signal?.throwIfAborted()
  if (!text || text.length > 500)
    throw new Error('招呼内容需要在 1–500 字以内，请调整后重试。')
  await assertCurrent(identity)
  return {
    ...identity,
    sourceSnapshotHash: source.sourceSnapshotHash,
    text,
    generatedFrom: {
      resumeRevision: source.revision,
      sourceSnapshotHash: source.sourceSnapshotHash,
      wordCount: template.wordCount,
    },
  }
}
export function renderGreeting(template: string, job: PlatformJobTarget) {
  return template
    .replace(/\{company\}|\{job_title\}/gu, (variable) =>
      variable === '{company}' ? job.company : job.title,
    )
    .trim()
}
export async function prepareGreetings(
  jobs: PlatformJobTarget[],
  signal?: AbortSignal,
  templateId?: string,
): Promise<GreetingBatch> {
  if (
    !jobs.length ||
    jobs.length > 50 ||
    new Set(jobs.map((job) => job.jobId)).size !== jobs.length ||
    jobs.some((job) => !validJob(job))
  ) {
    throw new Error('请勾选有效的 BOSS 岗位。当前招呼发送先接入 BOSS。')
  }
  const settings = readGreetingSettings(greetingOwner())
  const template = templateId
    ? settings.templates.find((item) => item.id === templateId)
    : activeGreetingTemplate(settings)
  if (!template) throw new Error('所选招呼模板已不存在，请重新选择。')
  const prepared = template.method === 'ai'
    ? await prepareGreetingTemplate(template, signal)
    : { ownerId: greetingOwner(), resumeId: '', revision: '', text: template.template }
  const { ownerId, resumeId, revision, text } = prepared
  signal?.throwIfAborted()
  return {
    ownerId, resumeId, revision,
    targets: jobs.map(job => ({ job, operationId: crypto.randomUUID() })),
    template: text,
    templateName: template.name,
  }
}
export async function greetingConcurrency() {
  const capabilities = await bridge<{ greetings?: boolean; greeting_concurrency?: number; greeting_retry?: boolean; updating?: boolean }>('PING')
  if (!capabilities.greetings || capabilities.updating || capabilities.greeting_concurrency !== 2 || !capabilities.greeting_retry)
    throw new Error('请重新加载最新版 Knowvia 浏览器助手后发送招呼。')
  return capabilities.greeting_concurrency
}

export async function sendGreeting(
  batch: GreetingBatch, target: GreetingTarget, text: string, stopped: () => boolean, batchId: string, reviewTabId?: number, retryUnsent = false,
): Promise<GreetingDispatch | undefined> {
  try {
    await assertCurrent(batch)
  } catch (error) {
    return {
      state: 'failed', pause: true,
      message: error instanceof Error ? error.message : '当前简历无法核对，请重新准备招呼。',
    }
  }
  if (stopped()) return
  try {
    const receipt = await bridge<GreetingDispatch>('SEND_GREETING', { ...target, userId: batch.ownerId, text, reviewTabId, batchId, retryUnsent })
    if (receipt.state === 'failed' && receipt.reason === 'job_closed') {
      const saved = await getPlatformReader('boss').markClosedJob('/job_detail/' + target.job.jobId + '.html')
      return { ...receipt, message: receipt.message + (saved ? ' 已从岗位列表移除。' : ' 已从当前列表移除，关闭状态未能写入缓存。') }
    }
    if (receipt.state === 'sent' || receipt.state === 'already_contacted'
      || (receipt.state !== 'queued' && receipt.contactConfirmed === true)) {
      window.dispatchEvent(new CustomEvent<GreetingSentDetail>(greetingSentEvent, {
        detail: { ownerId: batch.ownerId, jobId: target.job.jobId },
      }))
    }
    return receipt
  } catch {
    return {
      state: 'unknown',
      message: '未收到浏览器助手的发送回执，请在 BOSS 核对该岗位。',
    }
  }
}
