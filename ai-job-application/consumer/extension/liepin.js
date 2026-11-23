import { parseLiepinDocument } from './liepin-page.js';
import { parseJobDocument } from './documents.js';
import { httpReadFailure, platformReadFailure, platformReadError } from './platform-access.js';
import { liepinConnectionTab, liepinSessionRequest } from './liepin-connection.js';

const origin = 'https://www.liepin.com';
let filterOptions;

export function liepinParameters(input, detail = false) {
  if (detail) {
    const url = new URL(input?.url || 'about:blank');
    const path = /^\/(job|a)\/(\d{1,20})\.shtml$/.exec(url.pathname);
    if (url.origin !== origin || url.username || url.password || !path || input.jobId !== `${path[1]}/${path[2]}`) {
      throw new Error('猎聘岗位详情地址无效，请重新搜索。');
    }
    return { jobId: input.jobId, url: url.href };
  }
  if (!input || typeof input.keyword !== 'string' || !input.keyword.trim() || input.keyword.length > 100
    || typeof input.city !== 'string' || !/^[\u4e00-\u9fff]{2,20}$/.test(input.city)
    || !['', '大专', '本科', '硕士', '博士'].includes(input.degree)
    || !['', '实习', '校招', '社招'].includes(input.job_type)
    || !Number.isInteger(input.page) || input.page < 1 || input.page > 500) {
    throw new Error('猎聘搜索参数无效，请重新搜索。');
  }
  return { keyword: input.keyword.trim(), city: input.city, degree: input.degree, job_type: input.job_type, page: input.page };
}

export function liepinData(response) {
  if (response?.flag === 1 && response.data && typeof response.data === 'object') return response.data;
  const code = typeof response?.code === 'number' || typeof response?.code === 'string' ? String(response.code) : '';
  const diagnostic = code && Number.isSafeInteger(Number(code)) ? { businessCode: Number(code) } : {};
  if (['-1401', '-1701', '5002'].includes(code)) {
    throw platformReadError(platformReadFailure('猎聘', { state: 'login_required', ...diagnostic }));
  }
  throw platformReadError(platformReadFailure('猎聘', { state: 'unavailable', ...diagnostic }));
}

export function liepinSearchForm(params, options) {
  const findCode = (items, name) => {
    for (const item of Array.isArray(items) ? items : []) {
      if (item?.name === name && ['string', 'number'].includes(typeof item.code)) return String(item.code);
      const nested = findCode(item?.children, name);
      if (nested) return nested;
    }
    return '';
  };
  const city = params.city === '全国' ? '410' : findCode(options?.dqs, params.city) || findCode(options?.hotCities, params.city);
  const degree = params.degree ? findCode(options?.educations, params.degree) : '';
  const experienceName = params.job_type === '实习' ? '实习生' : params.job_type === '校招' ? '应届生' : '';
  const experience = experienceName ? findCode(options?.workExperiences, experienceName) : '';
  if (!city || (params.degree && !degree) || (experienceName && !experience)) {
    throw new Error('猎聘未提供所选城市、学历或招聘类型的编码，请调整条件后重新搜索。');
  }
  return {
    city: '410', dq: city, key: params.keyword, currentPage: params.page - 1, pageSize: 40,
    pubTime: '', suggestTag: '', workYearCode: experience, eduLevel: degree,
    compId: '', compName: '', compTag: '', industry: '', salaryCode: '', salaryLow: '', salaryHigh: '',
    jobKind: '', compScale: '', compKind: '', compStage: '',
  };
}

export function liepinJobs(data, params) {
  const pagination = data?.pagination;
  const pageSize = Number(pagination?.pageSize);
  const currentPage = Number(pagination?.currentPage);
  const totalPage = Number(pagination?.totalPage);
  if (!Array.isArray(data?.data?.jobCardList) || pagination?.currentPage == null || pagination?.totalPage == null
    || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100
    || !Number.isInteger(currentPage) || currentPage !== params.page - 1
    || !Number.isInteger(totalPage) || totalPage < 0) {
    throw new Error('猎聘搜索结果或分页格式发生变化，已保留已有岗位，未继续翻页。');
  }
  const text = value => typeof value === 'string' ? value.trim() : '';
  const jobs = data.data.jobCardList.map(item => {
    const job = item?.job || {};
    const company = item?.comp || {};
    const tags = [job.campusJobKind, job.internMonth, job.requireStudent, job.requireWorkYears,
      ...(Array.isArray(job.jobCardTags) ? job.jobCardTags : [])].filter(Boolean).join(' ');
    return {
      platform: 'liepin', jobUrl: text(job.link) || text(job.pcLink), jobName: text(job.title),
      brandName: text(company.compName), salaryDesc: text(job.salary), cityName: text(job.dq),
      jobDegree: text(job.requireEduLevel), jobExperience: text(job.requireWorkYears),
      brandIndustry: text(company.compIndustry), brandNatureName: '',
      jobTypeName: /实习|在校/.test(tags) ? '实习' : /校招|校园|应届/.test(tags) || String(job.jobKind) === '7' ? '校招' : '',
    };
  });
  return { jobs, hasMore: jobs.length > 0 && currentPage + 1 < totalPage };
}

async function liepinRequest(sender, kind, body) {
  const response = await liepinSessionRequest(sender, { kind, body });
  if (response.status !== 200) throw platformReadError(httpReadFailure('猎聘', response.status));
  return liepinData(response.body);
}

export async function handleLiepin(message, sender) {
  if (message.command === 'PING') return { browser_running: false, background_read: true, search_ready: true, rendered_metadata: false };
  if (message.command === 'OPEN_LIEPIN') {
    await liepinConnectionTab(sender, true);
    return { message: '请在猎聘完成登录。登录后可关闭平台标签页，返回官网后台搜索。' };
  }
  if (message.command === 'FETCH_DETAIL') {
    const params = liepinParameters(message.payload, true);
    const response = await liepinSessionRequest(sender, { kind: 'detail', url: params.url });
    if (response.status !== 200) throw platformReadError(httpReadFailure('猎聘', response.status, '岗位详情'));
    const data = await parseJobDocument(sender.tab.id, parseLiepinDocument, { html: response.body, url: params.url });
    if (data.error) throw Object.assign(new Error(data.error), data.platformAccess ? { platformAccess: data.platformAccess } : {});
    return data;
  }
  if (!['PREPARE', 'FETCH_PAGE'].includes(message.command)) throw new Error('不支持此猎聘操作。');
  const params = liepinParameters(message.payload);
  if (message.command === 'PREPARE') { filterOptions = undefined; return { ready: true }; }
  if (!filterOptions && (params.city !== '全国' || params.degree || ['实习', '校招'].includes(params.job_type))) {
    filterOptions = await liepinRequest(sender, 'conditions', { selectedDqCode: '410' });
  }
  const mainSearchPcConditionForm = liepinSearchForm(params, filterOptions);
  const data = await liepinRequest(sender, 'search', {
    mainSearchPcConditionForm,
    passThroughForm: { scene: params.page === 1 ? 'init' : 'page', skId: '', fkId: '',
      ckId: crypto.randomUUID().replace(/-/g, ''), suggest: null },
  });
  return liepinJobs(data, params);
}
