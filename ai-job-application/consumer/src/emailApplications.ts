import { mailAttachment, mailRequest, MailRequestError } from './mailbox'
import channelConfig from './application-channels.json'
import { autofillProfiles } from './autofillProfiles'
import type { AutofillTarget } from './autofillTypes'

interface EmailChannel {
  id: string
  origin: string
  pathname: string
  jobUrl?: string
  recipient: string
  company: string
  language: string
  evidence: string
  subjectTemplate?: string
}
const channels: {
  channels: EmailChannel[]
  providers: { id: string; label: string; domains: string[] }[]
} = channelConfig
export const emailProviders = channels.providers
export interface EmailApplication {
  operationId: string
  job: AutofillTarget
  channel: EmailChannel
  ownerId: string
  resumeId: string
  revision: string
  resumeTitle: string
  subject: string
  body: string
}
export interface EmailReceipt {
  operationId: string
  state: 'sent' | 'failed' | 'pending' | 'unknown'
  message: string
}

export function emailChannel(jobUrl: string): EmailChannel | undefined {
  try {
    const url = new URL(jobUrl)
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return undefined
    return channels.channels.find(
      (channel) =>
        channel.origin === url.origin && channel.pathname === url.pathname &&
        (!channel.jobUrl || channel.jobUrl === url.href),
    )
  } catch {
    return undefined
  }
}

export async function prepareEmailApplications(
  operationId: string,
  jobs: AutofillTarget[],
  resumeId?: string,
  earliestStartDate = '',
): Promise<EmailApplication[]> {
  const provider = autofillProfiles()
  const choices = provider.choices()
  const selected =
    resumeId ||
    choices.activeId ||
    (choices.resumes.length === 1 ? choices.resumes[0].id : '')
  if (!selected) throw new Error('请先选择用于邮件投递的简历。')
  const snapshot = provider.read(selected)
  const name = snapshot.profile.name
  if (!name) throw new Error('请先在所选简历中填写姓名。')
  return Promise.all(
    jobs.map(async (job) => {
      const channel = emailChannel(job.jobUrl)
      if (!channel) throw new Error('该岗位的招聘邮箱尚待核对。')
      if (channel.subjectTemplate?.includes('{earliestStartDate}')) {
        const timestamp = Date.parse(earliestStartDate)
        if (!/^\d{4}-\d{2}-\d{2}$/.test(earliestStartDate) || !Number.isFinite(timestamp) ||
            new Date(timestamp).toISOString().slice(0, 10) !== earliestStartDate)
          throw new Error(`请为「${job.company} · ${job.title}」填写最早到岗时间。`)
      }
      const contact = [name, snapshot.profile.phone, snapshot.profile.email]
        .filter(Boolean)
        .join('\n')
      // UUIDv8 keeps a batch/job pair stable across preparation retries.
      const digest = new Uint8Array(
        await crypto.subtle.digest(
          'SHA-256',
          new TextEncoder().encode(JSON.stringify([operationId, job.jobId])),
        ),
      ).slice(0, 16)
      digest[6] = (digest[6] & 15) | 128
      digest[8] = (digest[8] & 63) | 128
      const hex = Array.from(digest, (byte) =>
        byte.toString(16).padStart(2, '0'),
      ).join('')
      const emailOperationId = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
      return {
        operationId: emailOperationId,
        job,
        channel,
        ownerId: snapshot.ownerId,
        resumeId: selected,
        revision: snapshot.revision,
        resumeTitle:
          choices.resumes.find((resume) => resume.id === selected)?.title ||
          '所选简历',
        subject:
          channel.subjectTemplate
            ? channel.subjectTemplate.replace(/\{(name|title|earliestStartDate)\}/g, (_, field: 'name' | 'title' | 'earliestStartDate') =>
                ({ name, title: job.title, earliestStartDate })[field])
            : channel.language === 'en'
            ? `Application for ${job.title} - ${name}`
            : `应聘${job.title}-${name}`,
        body:
          channel.language === 'en'
            ? `Dear Recruitment Team,\n\nI would like to apply for the ${job.title} position. Please find my resume attached.\n\nThank you for your consideration.\n\n${contact}`
            : `招聘负责人您好：\n\n我希望应聘贵公司的${job.title}岗位，简历见附件，期待进一步沟通。\n\n感谢您的审阅。\n\n${contact}`,
      }
    }),
  )
}

export function assertEmailResumeCurrent(application: EmailApplication) {
  const current = autofillProfiles().read(application.resumeId)
  if (
    current.ownerId !== application.ownerId ||
    current.revision !== application.revision
  )
    throw new Error('简历或账号已变更，请重新生成邮件。')
}

export async function sendEmailApplication(
  application: EmailApplication,
  bindingId: string,
  attachment: Awaited<ReturnType<typeof mailAttachment>>,
) {
  assertEmailResumeCurrent(application)
  try {
    return await mailRequest<EmailReceipt>('/send', {
      operationId: application.operationId,
      bindingId,
      jobId: application.job.jobId,
      recipient: application.channel.recipient,
      ...(application.channel.jobUrl ? { officialJobUrl: application.channel.jobUrl } : {}),
      company: application.job.company,
      title: application.job.title,
      subject: application.subject,
      body: application.body,
      attachment,
    })
  } catch (error) {
    return {
      operationId: application.operationId,
      state:
        error instanceof MailRequestError && error.status < 500
          ? ('failed' as const)
          : ('unknown' as const),
      message:
        error instanceof Error
          ? error.message
          : '发送结果待确认，请查询发送结果。',
    }
  }
}
export const getEmailReceipt = (operationId: string) =>
  mailRequest<EmailReceipt>('/receipt', { operationId })
