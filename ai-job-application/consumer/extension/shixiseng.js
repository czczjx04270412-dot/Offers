import { parseShixisengDocument } from './shixiseng-page.js';
import { parseJobDocument } from './documents.js';
import { httpReadFailure, platformReadError } from './platform-access.js';

const origin = 'https://www.shixiseng.com';

export function shixisengParameters(input, detail = false) {
  if (detail) {
    const url = new URL(input?.url || 'about:blank');
    const match = /^\/intern\/(inn_[a-z0-9]{6,64})$/.exec(url.pathname);
    if (url.origin !== origin || url.username || url.password || !match || input.jobId !== match[1]) {
      throw new Error('实习僧岗位详情地址无效，请重新搜索。');
    }
    return { jobId: input.jobId, url: url.href };
  }
  if (!input || typeof input.keyword !== 'string' || !input.keyword.trim() || input.keyword.length > 100
    || typeof input.city !== 'string' || !/^[\u4e00-\u9fff]{2,20}$/.test(input.city)
    || !['', '大专', '本科', '硕士', '博士'].includes(input.degree)
    || !['', '实习', '校招', '社招'].includes(input.job_type)
    || !Number.isInteger(input.page) || input.page < 1 || input.page > 500) {
    throw new Error('实习僧搜索参数无效，请重新搜索。');
  }
  if (input.job_type === '社招') throw new Error('实习僧当前提供实习和校招搜索，请调整招聘类型。');
  return { keyword: input.keyword.trim(), city: input.city, degree: input.degree, job_type: input.job_type, page: input.page };
}

export function shixisengJobs(response, params) {
  if (response?.code !== 100 || !Array.isArray(response.msg?.data)) {
    throw new Error('实习僧未返回有效搜索结果，请检查登录或验证提示后恢复读取。');
  }
  const result = response.msg;
  if (!Number.isSafeInteger(result.total) || result.total < 0 || !Number.isSafeInteger(result.pageNumber)
    || result.pageNumber < 1 || result.pageNumber > 100) throw new Error('实习僧分页格式发生变化，已保留已读结果。');
  const plain = value => {
    if (typeof value !== 'string') return '';
    const decoded = value.replace(/&#x([a-f0-9]{1,6});?/gi, (_, code) => {
      const point = Number.parseInt(code, 16);
      return point <= 0x10ffff ? String.fromCodePoint(point) : '';
    }).trim();
    return /[\uE000-\uF8FF]/.test(decoded) ? '' : decoded;
  };
  const jobs = result.data.map(item => {
    const id = plain(item?.uuid);
    if (!/^inn_[a-z0-9]{6,64}$/.test(id)) return null;
    const minimum = Number(item.minsalary), maximum = Number(item.maxsalary);
    const validSalary = params.job_type !== '校招' && Number.isFinite(minimum) && Number.isFinite(maximum)
      && minimum > 0 && maximum >= minimum;
    return {
      platform: 'shixiseng', jobUrl: `${origin}/intern/${id}?pcm=pc_SearchList`,
      jobName: plain(item.name) || '未知', brandName: plain(item.cname),
      salaryDesc: validSalary ? `${minimum}${maximum === minimum ? '' : `-${maximum}`}元/天` : '',
      cityName: plain(item.city), jobDegree: plain(item.degree), jobExperience: '',
      brandIndustry: plain(item.industry), brandNatureName: '', jobTypeName: params.job_type === '校招' ? '校招' : '实习',
    };
  }).filter(Boolean);
  return { jobs, hasMore: result.data.length > 0 && params.page * result.pageNumber < result.total };
}

async function getResponse(url) {
  let response;
  try {
    response = await fetch(url, { credentials: 'include', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(15000) });
  } catch { throw new Error('实习僧后台请求未成功，请检查网络、登录或验证提示后恢复读取。'); }
  if (!response.ok) throw platformReadError(httpReadFailure('实习僧', response.status));
  return response;
}

export async function handleShixiseng(message, sender) {
  if (message.command === 'PING') return { browser_running: false, background_read: true, search_ready: true, rendered_metadata: false };
  if (message.command === 'OPEN_SHIXISENG') {
    const tabs = await chrome.tabs.query({ url: `${origin}/*`, windowId: sender.tab.windowId });
    const existing = tabs.find(tab => Boolean(tab.incognito) === Boolean(sender.tab.incognito));
    if (existing) await chrome.tabs.update(existing.id, { active: true });
    else await chrome.tabs.create({ url: `${origin}/interns?type=intern`, active: true, windowId: sender.tab.windowId, openerTabId: sender.tab.id });
    return { message: '请在实习僧完成登录。登录后可关闭平台标签页，返回官网后台搜索。' };
  }
  if (message.command === 'FETCH_DETAIL') {
    const params = shixisengParameters(message.payload, true);
    const response = await getResponse(params.url);
    const data = await parseJobDocument(sender.tab.id, parseShixisengDocument, { html: await response.text() });
    if (data.error) throw Object.assign(new Error(data.error), data.platformAccess ? { platformAccess: data.platformAccess } : {});
    return data;
  }
  if (!['PREPARE', 'FETCH_PAGE'].includes(message.command)) throw new Error('不支持此实习僧操作。');
  const params = shixisengParameters(message.payload);
  if (message.command === 'PREPARE') return { ready: true };
  const query = params.job_type === '校招'
    ? { page: String(params.page), keyword: params.keyword, city: params.city, intern_type: 'xz' }
    : { page: String(params.page), keyword: params.keyword, city: params.city, degree: params.degree, type: 'intern_company', salary: '-0' };
  const response = await getResponse(`${origin}/app/interns/search/v2?${new URLSearchParams(query)}`);
  let data;
  try { data = await response.json(); }
  catch { throw new Error('实习僧未返回岗位数据，请检查登录或验证提示后恢复读取。'); }
  return shixisengJobs(data, params);
}
