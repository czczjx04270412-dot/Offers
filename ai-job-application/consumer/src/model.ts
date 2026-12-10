import { classifyCompany } from './companies';
import { isJobPlatform, platformJobLink, type JobPlatform } from './platforms';
import { agentDevelopmentEvidence, bossAgentDevelopmentMatch, isAgentDevelopmentSearch } from './jobKeywords';
import { normalizeJobTime } from './jobTime';

export interface Filters {
  keyword: string; city: string; education: string; industry: string; company_type: string; job_type: string;
  graduate_year: string; experience: string; salary_min: string; salary_max: string; salary_unit: string; sort: string;
}
export interface Job {
  platform?: JobPlatform;
  id: string; title: string; company: string; salary: string; city: string; education: string; experience: string;
  industry: string; company_type: string; graduate_year: string; job_type: string; deadline: string;
  url: string; description: string; company_tags: string[]; company_source?: string; company_focus?: string;
  detail_security_id: string; detail_state: 'unread' | 'reading' | 'complete' | 'partial' | 'error'; detail_error?: string;
  source_page?: number;
  published_at?: string; updated_at?: string;
}
export const initialFilters: Filters = {
  keyword: '', city: '全国', education: '', industry: '', company_type: '', job_type: '', graduate_year: '',
  experience: '', salary_min: '', salary_max: '', salary_unit: '月', sort: 'salary_desc',
};
type SalaryPeriod = '月' | '天' | '年' | '小时';
const salaryWorkdaysPerMonth = 22;
const salaryHoursPerDay = 8;
const salaryMonthlyFactors: Record<SalaryPeriod, number> = { 月: 1, 天: salaryWorkdaysPerMonth, 年: 1 / 12, 小时: salaryWorkdaysPerMonth * salaryHoursPerDay };
export const salaryConversionDescription = `跨单位筛选与排序按每月 ${salaryWorkdaysPerMonth} 天、每天 ${salaryHoursPerDay} 小时、每年 12 个月估算，不计额外薪数与奖金；展示保留招聘平台原文，实际收入以招聘方约定为准。`;
export const salarySortDescription = `按薪资上限从高到低排列，上限相同时比较下限。${salaryConversionDescription}面议或无法比较的薪资排在最后。`;

export function parseSalary(value: string): { min: number; max: number; unit: SalaryPeriod } | null {
  // Parse a separate copy: the salary shown to the user must remain the source text.
  const normalized = value.normalize('NFKC').replace(/,/g, '').trim()
    .replace(/(?:[·•・*×]|\s+)\s*\d+\s*薪$/, '').trim();
  const match = normalized.match(/^(?:人民币|[¥￥])?\s*(\d+(?:\.\d+)?)\s*([kK千万]?)\s*(?:元)?\s*(?:[-~–—至到]\s*(\d+(?:\.\d+)?)\s*([kK千万]?)\s*(?:元)?)?\s*(?:(?:\/|每)\s*(小时|时|天|日|月|年))?$/);
  if (!match) return null;
  const [, low, lowMagnitude, high, highMagnitude, period] = match;
  // BOSS's standard salary labels without a period use monthly pay, e.g. 8-12K.
  const scale: Record<string, number> = { k: 1000, K: 1000, 千: 1000, 万: 10000 };
  const min = Number(low) * (scale[lowMagnitude || highMagnitude] || 1);
  const max = high ? Number(high) * (scale[highMagnitude || lowMagnitude] || 1) : min;
  const unit = period === '日' ? '天' : period === '时' ? '小时' : (period || '月') as SalaryPeriod;
  return Number.isFinite(min) && Number.isFinite(max) && min >= 0 && max >= min ? { min, max, unit } : null;
}

export function compareSalaryDescending(a: Pick<Job, 'salary'>, b: Pick<Job, 'salary'>) {
  const left = parseSalary(a.salary), right = parseSalary(b.salary);
  if (!left || !right) return left ? -1 : right ? 1 : 0;
  return right.max * salaryMonthlyFactors[right.unit] - left.max * salaryMonthlyFactors[left.unit]
    || right.min * salaryMonthlyFactors[right.unit] - left.min * salaryMonthlyFactors[left.unit];
}
export function jobLink(value: string) {
  return platformJobLink(value, 'boss');
}
const text = (value: unknown) => typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : '';
export function effectiveFilters(filters: Filters): Filters {
  return !filters.job_type && /实习|\bintern(?:ship)?\b/i.test(filters.keyword)
    ? { ...filters, job_type: '实习' } : filters;
}
export function legacyBossKeyword(filters: Filters) {
  // Old caches must resume with the exact keyword that produced their cursor.
  const keyword = filters.keyword.trim();
  return filters.job_type === '校招' && !/校招|校园招聘|应届/.test(keyword) ? `${keyword} 校招` : keyword;
}
function metadataText(value: unknown) {
  return text(value).replace(/来自\s*BOSS\s*直聘/gi, '').replace(/[\u200b-\u200d\u2060\ufeff]/g, '');
}
function graduationYears(...values: unknown[]) {
  const years = new Set<string>();
  const add = (value: string) => years.add(value.length === 2 ? `20${value}` : value);
  for (const value of values.flat()) {
    const source = metadataText(value).replace(/毕业(?:时间|年份|年度|届数)\s*[：:]\s*((?:20)?\d{2}(?:\s*[-~至、,，/和]\s*(?:20)?\d{2})*)\s*(?:年|届)/g, '$1届');
    for (const match of source.matchAll(/(?<!\d)((?:20)?\d{2}(?:\s*[-~至、,，/和]\s*(?:20)?\d{2})*)\s*(?:届|年\s*毕业)/g)) {
      const parts = match[1].match(/(?:20)?\d{2}/g)!;
      if (parts.length === 2 && /[-~至]/.test(match[1])) {
        const [first, last] = parts.map(part => Number(part.length === 2 ? `20${part}` : part));
        if (last >= first && last - first <= 5) { for (let year = first; year <= last; year++) add(String(year)); continue; }
      }
      parts.forEach(add);
    }
  }
  return [...years].sort().join('/');
}
function graduationRequirement(raw: Record<string, unknown>) {
  const year = metadataText(raw.graduateYear);
  return graduationYears(/^\d{2,4}\s*年?$/.test(year) ? `${year.replace(/\s*年?$/, '')}届` : year)
    || graduationYears(raw.jobLabels, raw.postDescription);
}
function deadlineDate(value: unknown) {
  const input = metadataText(value);
  if (/^(?:长期有效|长期招聘|招满即止|招满为止|额满即止)$/.test(input)) return input;
  const match = input.match(/^(20\d{2})\s*[-./年]\s*(\d{1,2})\s*[-./月]\s*(\d{1,2})(?:日)?(?=$|T|\s)/);
  if (!match) return '';
  const [, y, m, d] = match, date = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
  if (date.getUTCFullYear() !== Number(y) || date.getUTCMonth() !== Number(m) - 1 || date.getUTCDate() !== Number(d)) return '';
  return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
}
function descriptionDeadline(value: unknown) {
  const match = metadataText(value).match(/(?:招聘|报名|投递)?截止(?:日期|时间)\s*[：:]\s*(20\d{2}\s*[-./年]\s*\d{1,2}\s*[-./月]\s*\d{1,2}(?:日)?|长期有效|长期招聘|招满即止|招满为止|额满即止)/);
  return deadlineDate(match?.[1]);
}
export function normalizeJob(value: unknown): Job | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (raw.platform !== undefined && !isJobPlatform(raw.platform)) return null;
  const platform = raw.platform ?? 'boss';
  let link = platformJobLink(text(raw.jobUrl), platform) || platformJobLink(text(raw.url), platform);
  const key = text(raw.encryptJobId);
  if (!link && platform === 'boss' && /^[\w-]+$/.test(key)) {
    const url = new URL(`https://www.zhipin.com/job_detail/${key}.html`);
    for (const field of ['securityId', 'lid']) if (text(raw[field])) url.searchParams.set(field, text(raw[field]));
    link = url.href;
  }
  if (!link) return null;
  const company = text(raw.brandName);
  const classification = classifyCompany(company, text(raw.brandNatureName));
  const title = text(raw.jobName), experience = text(raw.jobExperience);
  // Explicit graduation requirements outrank a recruitment-year title. A title
  // like "【2027校招】" can supply the year before any detail request completes.
  const graduateYear = graduationRequirement(raw)
    || graduationYears(title.replace(/(?<!\d)((?:20)?\d{2}(?:\s*[-~至、,，/和]\s*(?:20)?\d{2})*)\s*(?:年)?\s*校招/g, '$1届'));
  const disclosedType = text(raw.jobTypeName);
  const campusTitle = /校招|校园招聘|应届/.test(title) && !/非校招|非应届|不招应届|不接受应届/.test(title);
  const graduateRequirement = /^(?:在校\s*[/／]\s*)?应届(?:生|毕业生)?$/.test(experience);
  const campusDescription = platform === 'boss' && /(?:^|[\n。；])\s*(?:面向(?:20\d{2}届)?应届(?:生|毕业生)|本岗位(?:为|属于)(?:校招|校园招聘))/.test(text(raw.postDescription));
  // Observed BOSS result value is 4; its search parameter is separately 1902.
  // An explicit non-intern type must not be overridden by e.g. “有实习经历优先”.
  const jobType = String(raw.jobType) === '4' ? '实习'
    : ['实习', '校招', '社招'].includes(disclosedType) ? disclosedType
    : raw.jobType == null && /实习/.test(title) ? '实习'
    : campusTitle || graduateRequirement || campusDescription ? '校招'
    : raw.jobType == null && /实习|在校/.test(`${title} ${experience}`) ? '实习'
    : '';
  const deadline = deadlineDate(raw.applicationDeadline) || descriptionDeadline(raw.postDescription);
  return {
    ...(platform !== 'boss' ? { platform } : {}),
    id: new URL(link).pathname, title, company, salary: text(raw.salaryDesc) || text(raw.salary),
    city: text(raw.cityName) + text(raw.areaDistrict), education: text(raw.jobDegree), experience,
    industry: text(raw.brandIndustry), company_type: classification.label, company_tags: classification.tags,
    company_source: classification.reference?.source, company_focus: classification.reference?.focus,
    graduate_year: graduateYear,
    job_type: jobType, deadline,
    published_at: normalizeJobTime(raw.published_at) || normalizeJobTime(raw.publishTime),
    updated_at: normalizeJobTime(raw.updated_at) || normalizeJobTime(raw.updateTime),
    url: link, description: text(raw.postDescription), detail_security_id: text(raw.securityId) || new URL(link).searchParams.get('securityId') || '',
    detail_state: (platform !== 'boss' && raw.detailRead === true)
      || (graduateYear && deadline && (platform !== 'boss' || text(raw.postDescription))) ? 'complete' : 'unread',
  };
}
export function applyJobDetails(job: Job, details: Record<string, unknown>): Job {
  const explicitType = details.jobTypeName || (String(details.jobType) === '4' ? '实习' : '');
  const previousType = details.jobType == null || job.job_type === '校招' || job.job_type === '社招' ? job.job_type : '';
  const parsed = normalizeJob({ platform: job.platform, url: job.url, jobName: job.title, jobExperience: job.experience,
    ...details, jobTypeName: explicitType || previousType })!;
  return { ...job, title: parsed.title || job.title, salary: parsed.salary || job.salary, description: parsed.description || job.description,
    published_at: parsed.published_at || job.published_at, updated_at: parsed.updated_at || job.updated_at,
    graduate_year: graduationRequirement(details) || job.graduate_year || parsed.graduate_year,
    deadline: parsed.deadline || job.deadline,
    job_type: parsed.job_type, detail_state: details.detailWarning ? 'partial' : 'complete', detail_error: text(details.detailWarning) || undefined };
}
const industryGroups: Record<string, string[]> = {
  互联网: ['互联网', '移动互联网', '互联网金融', '互联网生活服务', '在线教育', '计算机软件', '社交网络', '游戏', '软件与信息技术', '游戏研发与发行'],
  制造业: ['制造业', '机械设备/机电/重工', '仪器仪表/工业自动化', '汽车生产', '汽车零部件', '电子/半导体/集成电路', '工业制造', '机器人与智能制造', '电子与半导体', '消费电子'],
  金融: ['金融', '银行', '证券/期货', '基金', '保险', '投资/融资', '互联网金融'],
  医疗健康: ['医疗健康', '医疗设备/器械', '医疗/护理/卫生', '生物/制药', '医药', '医药与生命科学', '卫生'],
  教育培训: ['教育培训', '在线教育', '培训机构', '学前教育', '职业培训', '教育', '教育科研'],
  电子商务: ['电子商务'], 新能源: ['新能源', '新能源车', '汽车新能源'], 人工智能: ['人工智能'],
};
export const industryOptions = ['互联网', '人工智能', '制造业', '金融', '教育培训', '医疗健康', '电子商务', '新能源'];
export const jobDirections = ['产品经理', '软件开发', '数据分析', '运营', '设计', '市场', '财务', '人力资源'];
export function industryValues(industry: string): string[] { return industryGroups[industry] || [industry]; }
export interface JobFilterIssue {
  field: 'keyword' | 'education' | 'industry' | 'company_type' | 'graduate_year' | 'job_type' | 'experience' | 'salary';
  label: string;
  missing: boolean;
}
export function jobFilterIssues(job: Job, filters: Filters): JobFilterIssue[] {
  filters = effectiveFilters(filters);
  const issues: JobFilterIssue[] = [];
  // Sources can match mentions in qualifications. Agent development needs actual duties.
  const boss = !job.platform || job.platform === 'boss';
  if (boss && isAgentDevelopmentSearch(filters.keyword)) {
    const match = bossAgentDevelopmentMatch(job);
    if (match.state !== 'matched') {
      const awaitingDetail = job.detail_state !== 'complete';
      issues.push({ field: 'keyword', label: '岗位职责', missing: match.state === 'unconfirmed' && (awaitingDetail || !job.description.trim()) });
    }
  } else if (!boss && isAgentDevelopmentSearch(filters.keyword) && !agentDevelopmentEvidence(job, filters.keyword)) {
    issues.push({ field: 'keyword', label: '岗位职责', missing: !job.description });
  }
  if (filters.education && job.education.replace(/^(统招|全日制)/, '').replace(/及以上$/, '') !== filters.education)
    issues.push({ field: 'education', label: '学历', missing: !job.education });
  if (filters.industry && !industryValues(filters.industry).includes(job.industry))
    issues.push({ field: 'industry', label: '行业', missing: !job.industry });
  if (filters.company_type && !job.company_tags.includes(filters.company_type))
    issues.push({ field: 'company_type', label: '企业类别', missing: !job.company_tags.length });
  if (filters.graduate_year && !job.graduate_year.split('/').includes(filters.graduate_year))
    issues.push({ field: 'graduate_year', label: '毕业届数', missing: !job.graduate_year });
  if (filters.job_type && job.job_type !== filters.job_type)
    issues.push({ field: 'job_type', label: '招聘类型', missing: !job.job_type });
  if (filters.experience && job.experience !== filters.experience)
    issues.push({ field: 'experience', label: '经验', missing: !job.experience });
  if (filters.salary_min || filters.salary_max) {
    const range = parseSalary(job.salary);
    const targetFactor = salaryMonthlyFactors[filters.salary_unit as SalaryPeriod];
    // Compare overlapping ranges on the same basis as sorting. A monthly
    // preference must not silently exclude internships advertised per day.
    const factor = range ? salaryMonthlyFactors[range.unit] : 0;
    if (!range || !targetFactor || (filters.salary_min && range.max * factor < Number(filters.salary_min) * targetFactor)
      || (filters.salary_max && range.min * factor > Number(filters.salary_max) * targetFactor))
      issues.push({ field: 'salary', label: '薪资', missing: !range });
  }
  return issues;
}
export const matchesJob = (job: Job, filters: Filters) => jobFilterIssues(job, filters).length === 0;
export function sameQuery(a: Filters, b: Filters) {
  return Object.keys(initialFilters).filter(key => key !== 'sort').every(key => a[key as keyof Filters].trim() === b[key as keyof Filters].trim());
}
