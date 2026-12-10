import { catalogJobId } from './catalogClient'
import type { SearchResultRow } from './catalogViewModel'
import { isJobPlatform, platformJobLink, platformJobId, type JobPlatform } from './platforms'
import type { Job } from './model'
import type { ApplicationSession } from './officialApplicationAgent'
import { assertEmailResumeCurrent, prepareEmailApplications, type EmailApplication } from './emailApplications'
import { resolveApplicationRoute, type ManualApplicationTarget } from './applicationRoutes'
import { prepareGreetings, type GreetingBatch } from './greetings'

export interface PlatformJobTarget {
  platform: JobPlatform
  jobId: string
  title: string
  company: string
  jobUrl: string
  description?: string
}
export type ApplicationJobTarget =
  | { source: 'catalog'; jobId: string; title: string; company: string; jobUrl?: string }
  | ({ source: 'platform' } & PlatformJobTarget)

export type JobActionSelection =
  | { type: 'platform_jobs'; jobs: PlatformJobTarget[] }
  | { type: 'selected_jobs'; jobs: ApplicationJobTarget[] }
export interface JobActionRequest {
  version: 1
  operationId: string
  action: 'greet' | 'apply'
  selection: JobActionSelection
  greetingTemplateId?: string
  resumeVersionId?: string
  earliestStartDate?: string
}
export type JobActionResponse =
  | { operationId: string; status: 'greeting_ready'; batch: GreetingBatch }
  | { operationId: string; status: 'form_draft'; session: ApplicationSession; message?: string; emails?: EmailApplication[]; manualJobs?: ManualApplicationTarget[] }
  | { operationId: string; status: 'email_ready'; emails: EmailApplication[]; message?: string; manualJobs?: ManualApplicationTarget[] }
  | { operationId: string; status: 'manual_ready'; manualJobs: ManualApplicationTarget[]; message?: string }
  | { operationId: string; status: 'blocked'; code: 'INVALID_REQUEST' | 'GREETING_TEMPLATE_REQUIRED' | 'APPLICATION_ADAPTER_UNAVAILABLE'; message: string }

export function platformJobTargets(jobs: Job[]): PlatformJobTarget[] {
  return jobs.map(job => {
    const platform = job.platform ?? 'boss'
    if (!isJobPlatform(platform) || !platformJobLink(job.url, platform)) throw new Error('Invalid selected job')
    return { platform, jobId: platformJobId(job.url, platform), title: job.title, company: job.company, jobUrl: job.url, description: job.description }
  })
}

export function selectedApplicationTargets(rows: SearchResultRow[]): ApplicationJobTarget[] {
  return rows.map(row => {
    const jobId = row.key.slice('catalog:'.length)
    if (row.key.startsWith('catalog:') && catalogJobId.test(jobId)) {
      return { source: 'catalog', jobId, title: row.title, company: row.company, jobUrl: row.href }
    }
    const platform = row.key.split(':')[0]
    if (!isJobPlatform(platform)) throw new Error('Invalid selected job')
    const jobUrl = platformJobLink(row.href || '', platform)
    if (!jobUrl || row.key !== `${platform}:${new URL(jobUrl).pathname}`) throw new Error('Invalid selected job')
    return {
      source: 'platform',
      platform,
      jobId: platformJobId(jobUrl, platform),
      title: row.title,
      company: row.company,
      jobUrl,
    }
  })
}
export function requestJobAction(input: JobActionRequest & { action: 'apply' }, signal?: AbortSignal): Promise<Exclude<JobActionResponse, { status: 'greeting_ready' }>>
export function requestJobAction(input: JobActionRequest & { action: 'greet' }, signal?: AbortSignal): Promise<Extract<JobActionResponse, { status: 'greeting_ready' | 'blocked' }>>
export function requestJobAction(input: JobActionRequest, signal?: AbortSignal): Promise<JobActionResponse>
export async function requestJobAction(input: JobActionRequest, signal?: AbortSignal): Promise<JobActionResponse> {
  if (input.version !== 1 || !input.operationId || !['greet', 'apply'].includes(input.action)
    || (input.action === 'greet' && input.selection.type !== 'platform_jobs')
    || (input.action === 'apply' && input.selection.type !== 'selected_jobs')
    || input.selection.jobs.length === 0
    || input.selection.jobs.some(job => 'platform' in job && !isJobPlatform(job.platform))
    || (input.action === 'apply' && (input.selection.jobs.length > 50
      || new Set(input.selection.jobs.map(job => job.jobId)).size !== input.selection.jobs.length))) {
    return { operationId: input.operationId, status: 'blocked', code: 'INVALID_REQUEST', message: '请重新选择岗位后重试。' }
  }
  if (input.action === 'greet') {
    try { return { operationId: input.operationId, status: 'greeting_ready', batch: await prepareGreetings(input.selection.jobs as PlatformJobTarget[], signal, input.greetingTemplateId) } }
    catch (error) { return { operationId: input.operationId, status: 'blocked', code: 'GREETING_TEMPLATE_REQUIRED', message: error instanceof Error ? error.message : '招呼准备失败，请重试。' } }
  }
  try {
    const targets = input.selection.jobs.map(job => ({
      jobId: job.jobId, title: job.title, company: job.company, jobUrl: job.jobUrl || '',
    }))
    const emailTargets: typeof targets = []
    const forms: typeof targets = []
    const manualJobs: ManualApplicationTarget[] = []
    for (const job of targets) {
      const route = resolveApplicationRoute(job.jobUrl)
      if (route.method === 'email') emailTargets.push(job)
      else if (route.method === 'form') forms.push(job)
      else manualJobs.push({ jobId: job.jobId, title: job.title, company: job.company, ...route })
    }
    const manualFields = manualJobs.length ? { manualJobs } : {}
    const emailDrafts = emailTargets.length
      ? prepareEmailApplications(input.operationId, emailTargets, input.resumeVersionId, input.earliestStartDate)
      : Promise.resolve([])
    async function createFormDraft() {
      if (!forms.length) return null
      if (!input.resumeVersionId) throw new Error('请选择用于官网填写的简历。')
      const { createApplicationSession } = await import('./officialApplicationAgent')
      return createApplicationSession(input.operationId, forms, input.resumeVersionId)
    }
    const [mail, form] = await Promise.allSettled([emailDrafts, createFormDraft()])
    const errors = [mail, form].flatMap(result => result.status === 'rejected'
      ? [result.reason instanceof Error ? result.reason.message : '投递渠道暂时无法连接。'] : [])
    const notice = errors.length ? { message: errors.join(' ') } : {}
    const emails = mail.status === 'fulfilled' ? mail.value : []
    emails.forEach(assertEmailResumeCurrent)
    const common = { operationId: input.operationId, ...manualFields, ...notice }
    if (form.status === 'fulfilled' && form.value) return { ...common, status: 'form_draft', session: form.value, emails }
    if (emails.length) return { ...common, status: 'email_ready', emails }
    if (manualJobs.length) return { ...common, status: 'manual_ready', manualJobs }
    throw new Error(notice.message || '请重新选择岗位。')
  } catch (error) {
    return { operationId: input.operationId, status: 'blocked', code: 'APPLICATION_ADAPTER_UNAVAILABLE',
      message: error instanceof Error ? error.message : '官网填写任务未能启动，请重试。' }
  }
}
