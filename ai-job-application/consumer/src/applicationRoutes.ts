import { officialDestination } from '../extension/autofill-contract.js'
import { safeCatalogHref } from './catalogViewModel'
import { emailChannel } from './emailApplications'
import type { AutofillTarget } from './autofillTypes'

export type ApplicationRoute =
  | { method: 'form'; system: 'moka' | 'feishu' | 'beisen'; formUrl: string; sourceUrl: string }
  | { method: 'email'; recipient: string; sourceUrl: string; requiresEarliestStartDate?: true }
  | { method: 'manual'; sourceUrl?: string; href?: string; reason: string }

export type ManualApplicationTarget = Pick<AutofillTarget, 'jobId' | 'title' | 'company'> &
  Extract<ApplicationRoute, { method: 'manual' }>

const directForms = new Map([
  [
    'https://www.onetokencareers.com/job.html?id=agent-intern',
    'https://vcn87topi3ol.feishu.cn/share/base/form/shrcns2qI4hF1CILMqRZ9rbpjZb',
  ],
  [
    'https://www.onetokencareers.com/job.html?id=agent-edge-cloud-research-intern',
    'https://vcn87topi3ol.feishu.cn/share/base/form/shrcns2qI4hF1CILMqRZ9rbpjZb',
  ],
  [
    'https://www.aidebuddy.com/careers.html',
    'https://zcnoy330hkrt.feishu.cn/share/base/form/shrcnxCSwzn5c8hYJ3fA9fk2Ekg',
  ],
])

function manualInstruction(url: URL) {
  if (url.origin === 'https://hr.zleap.com' && url.pathname === '/')
    return '官网邮件投递。按岗位说明写邮件主题，并准备作品集或项目链接。'
  if (url.origin === 'https://www.goku-tech.com' && url.pathname === '/careers.html')
    return '官网邮件投递。邮件主题需写职位、中文姓名、简历来源、学校和专业。'
  if (url.origin === 'https://zhiman.cn' && url.pathname === '/zh/careers/')
    return '官网邮件投递。填写首选工作地和最早到岗时间，并按要求附作品。'
  if (url.origin === 'https://career.cuhk.edu.cn' && url.pathname === '/job/view/id/468454')
    return '企业公告提供校招邮箱。请按专业、学历、姓名和意向岗位命名简历附件。'
  if (url.origin === 'https://www.wellcee.com' && url.pathname === '/cn/join-us/17764095566644221/17804531970576650')
    return '官网邮件投递。邮件注明应聘岗位，并按官网要求补充项目或 Demo。'
  if (url.origin === 'https://scinetic.cn' && url.pathname === '/zh/join/scientific-agents/')
    return '官网邮件投递。注明实习时长和每周到岗天数。'
  if (url.origin === 'https://www.modaleap.cn' && url.pathname.startsWith('/join/'))
    return '按官网说明填写到岗时间，并准备简历和作品或项目链接。'
  return '请在招聘原页查看投递说明。'
}

export function resolveApplicationRoute(jobUrl?: string): ApplicationRoute {
  const sourceUrl = safeCatalogHref(jobUrl || null)
  if (!sourceUrl) return { method: 'manual', reason: '当前岗位缺少可打开的招聘链接。' }

  const channel = emailChannel(sourceUrl)
  if (channel) return {
    method: 'email', recipient: channel.recipient, sourceUrl,
    ...(channel.subjectTemplate?.includes('{earliestStartDate}') ? { requiresEarliestStartDate: true } : {}),
  }

  const directForm = directForms.get(sourceUrl)
  if (directForm) return {
    method: 'manual', sourceUrl, href: directForm,
    reason: '企业使用独立投递表，请按原页说明填写并上传附件。',
  }

  try {
    const destination = officialDestination(sourceUrl)
    return { method: 'form', system: destination.system, formUrl: destination.url, sourceUrl }
  } catch {
    return { method: 'manual', sourceUrl, href: sourceUrl, reason: manualInstruction(new URL(sourceUrl)) }
  }
}

