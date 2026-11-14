export interface ApplicationRecord {
  jobId: string
  title: string
  company: string
  status: 'applied'
  evidence: 'boss-deliver-list'
  appliedAt: string
  resumeName: string
  url: string
}
interface ApplicationSnapshot {
  accountId: string
  records: ApplicationRecord[]
  syncedAt: string
  complete: boolean
  stale?: boolean
}

export function parseApplications(value: unknown): ApplicationSnapshot {
  const data = value as ApplicationSnapshot
  if (
    !data ||
    typeof data.accountId !== 'string' ||
    !/^[\w-]{1,100}$/.test(data.accountId) ||
    typeof data.complete !== 'boolean' ||
    (data.stale !== undefined && typeof data.stale !== 'boolean') ||
    typeof data.syncedAt !== 'string' ||
    !Number.isFinite(Date.parse(data.syncedAt)) ||
    !Array.isArray(data.records) ||
    data.records.some(
      (row) =>
        !row ||
        typeof row.jobId !== 'string' ||
        !/^[\w-]{1,100}$/.test(row.jobId) ||
        row.status !== 'applied' ||
        row.evidence !== 'boss-deliver-list' ||
        ['title', 'company', 'appliedAt', 'resumeName', 'url'].some(
          (key) => typeof row[key as keyof ApplicationRecord] !== 'string',
        ) ||
        row.url !== `https://www.zhipin.com/job_detail/${row.jobId}.html`,
    )
  )
    throw new Error('平台投递记录格式异常，请重新同步。')
  return { ...data, records: [...new Map(data.records.map((row) => [row.jobId, row])).values()] }
}

