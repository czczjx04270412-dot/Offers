export type JobPlatform = 'boss' | 'liepin' | 'shixiseng'

export function isJobPlatform(value: unknown): value is JobPlatform {
  return value === 'boss' || value === 'liepin' || value === 'shixiseng'
}

export const platformNames: Record<JobPlatform, string> = { boss: 'BOSS', liepin: '猎聘', shixiseng: '实习僧' }
export const platformFullNames: Record<JobPlatform, string> = { boss: 'BOSS直聘', liepin: '猎聘网', shixiseng: '实习僧' }
const platformOrigins = { boss: 'https://www.zhipin.com', liepin: 'https://www.liepin.com', shixiseng: 'https://www.shixiseng.com' }

export function platformJobPath(platform: JobPlatform, path: string): boolean {
  const paths = { boss: /^\/job_detail\/[\w-]+\.html$/, liepin: /^\/(?:job|a)\/\d{1,20}\.shtml$/, shixiseng: /^\/intern\/inn_[a-z0-9]{6,64}$/ }
  return isJobPlatform(platform) && paths[platform].test(path)
}

export function platformJobId(url: string, platform: JobPlatform): string {
  const path = new URL(url).pathname
  return platform === 'liepin' ? path.slice(1).replace(/\.shtml$/, '') : path.split('/').pop()!.replace(/\.html?$/, '')
}

export function platformJobLink(value: string, platform: JobPlatform): string | undefined {
  if (!isJobPlatform(platform)) return undefined
  try {
    const origin = platformOrigins[platform]
    const url = new URL(value, origin)
    return url.origin === origin && !url.username && !url.password && platformJobPath(platform, url.pathname) ? url.href : undefined
  } catch { return undefined }
}
