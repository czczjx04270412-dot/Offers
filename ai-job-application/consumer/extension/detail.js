import { bossReadFailure } from './boss-access.js';

// Runs in the extension service worker with browser-managed login cookies.
export async function readBossDetail({ jobId, securityId, needsGraduation = true, needsDeadline = true }, parseHTML) {
  const origin = 'https://www.zhipin.com';
  const path = `/job_detail/${jobId}.html`;
  try {
    if (!securityId) return { error: '该岗位缺少详情访问参数，请重新搜索后补全。' };
    const response = await fetch(`${origin}/wapi/zpgeek/job/detail.json?${new URLSearchParams({ securityId })}`, {
      credentials: 'include', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(12000),
    });
    if (!response.ok) {
      const failure = bossReadFailure(response.status, undefined, '详情');
      return { error: failure.message, platformAccess: failure.access };
    }
    let data;
    try { data = await response.json(); }
    catch { return { error: '暂时无法读取 BOSS 岗位详情，请打开 BOSS 查看登录或验证提示后重试。',
      platformAccess: { state: 'unavailable', httpStatus: response.status } }; }
    if (data?.code !== 0) {
      const failure = bossReadFailure(response.status, data, '详情');
      return { error: failure.message, platformAccess: failure.access };
    }
    const job = data.zpData?.jobInfo;
    if (!job || job.encryptId !== jobId) return { error: '详情返回的岗位不一致，已停止补全。' };
    if (parseBossDocument({ jobId, statusText: String(job.jobStatusDesc || '') }).jobClosed)
      return { jobClosed: true };
    const fields = ['postDescription', 'jobType', 'jobTypeName', 'graduateYear', 'applicationDeadline'];
    const result = Object.fromEntries(fields.filter(key => ['string', 'number'].includes(typeof job[key]))
      .map(key => [key, job[key]]));
    if (Array.isArray(job.jobLabels)) result.jobLabels = job.jobLabels.filter(value => typeof value === 'string');
    // Only skip HTML when the requested metadata is already explicit and valid.
    const hasGraduation = /^(?:20\d{2}|\d{2})(?:届)?$/.test(String(result.graduateYear || '').trim());
    const deadline = String(result.applicationDeadline || '').trim();
    const date = deadline.match(/^(20\d{2})[-./年](\d{1,2})[-./月](\d{1,2})(?:日)?(?:$|T|\s)/);
    let hasDeadline = /^(?:长期有效|长期招聘|招满即止|招满为止|额满即止)$/.test(deadline);
    if (date) {
      const parsed = new Date(Date.UTC(Number(date[1]), Number(date[2]) - 1, Number(date[3])));
      hasDeadline = parsed.getUTCFullYear() === Number(date[1]) && parsed.getUTCMonth() + 1 === Number(date[2]) && parsed.getUTCDate() === Number(date[3]);
    }
    if ((!needsGraduation || hasGraduation) && (!needsDeadline || hasDeadline)) return result;
    const paused = (message, access) => ({ ...result, detailWarning: message, detailAccess: access });
    try {
      const page = await fetch(`${origin}${path}?${new URLSearchParams({ securityId })}`, {
        credentials: 'include', cache: 'no-store', redirect: 'manual', signal: AbortSignal.timeout(12000),
      });
      if ([401, 403, 429].includes(page.status)) {
        const failure = bossReadFailure(page.status, undefined, '补充信息页');
        return paused(failure.message, failure.access);
      }
      if (page.type === 'opaqueredirect' || new URL(page.url).origin !== origin || new URL(page.url).pathname !== path) {
        return paused('BOSS 补充信息页发生跳转，已暂停读取。请查看 BOSS 页面提示。',
          { state: 'unavailable' });
      }
      if (!page.ok) throw new Error('detail page unavailable');
      const html = await page.text();
      const metadata = await parseHTML({ html, jobId, needsGraduation, needsDeadline });
      if (metadata.error) return paused(metadata.error, metadata.platformAccess);
      Object.assign(result, metadata);
    } catch { result.detailWarning = '岗位正文已读取，届数与截止时间所在的详情页未能读取。'; }
    return result;
  } catch { return { error: '岗位详情读取超时或连接中断，请稍后重试。', platformAccess: { state: 'unavailable' } }; }
}

// Inspect only the requested job page or the status text from its verified detail response.
export function parseBossDocument({ html, jobId, needsGraduation = true, needsDeadline = true, livePath, statusText, navigation }) {
  const origin = 'https://www.zhipin.com';
  const path = `/job_detail/${jobId}.html`;
  const closed = /^(?:(?:该|此|当前|本)?(?:职位|岗位)\s*)?已(?:经)?(?:关闭|下线|下架|停止招聘|结束招聘)[。！!]?(?:[，,、 ]*(?:暂(?:时)?无法沟通|暂不可沟通|不可沟通|无法投递)[。！!]?)?$/u;
  if (typeof statusText === 'string') return { jobClosed: closed.test(statusText.trim()) };
  const live = typeof livePath === 'string';
  if (live && (location.origin !== origin || location.pathname !== livePath)) return {};
  const result = {};
  const doc = live ? document : new DOMParser().parseFromString(html, 'text/html');
  const text = (live ? doc.body?.innerText : doc.body?.textContent) || '';
  const challenge = /请(?:先)?完成(?:安全)?验证|访问过于频繁|(?:您的)?(?:访问)?环境(?:存在)?异常/;
  const noticeText = node => (live ? node.innerText : node.textContent)?.trim() || '';
  const isNotice = node => !node.closest('footer, nav, .job-sec-text, [hidden], [aria-hidden="true"], [style*="display:none" i], [style*="display: none" i]')
    && (!live || (node.getClientRects().length && getComputedStyle(node).visibility !== 'hidden'));
  const notices = doc.querySelectorAll('h1, h2, h3, [role="heading"], [role="alert"], [role="dialog"], dialog[open], .dialog-wrap, body > p, main > p');
  const standalone = !doc.querySelector('footer, nav, .job-detail-section, .job-sec-text') &&
    /^(?:安全验证|访问异常|请(?:先)?完成(?:安全)?验证(?:后(?:继续|访问|重试)[^。！!]*)?|访问过于频繁|您的环境存在异常)[。！!]?$/u.test(text.trim());
  if (standalone || [...notices].some(node => isNotice(node) && (/^(?:安全验证|访问异常)$/.test(noticeText(node)) || challenge.test(noticeText(node))))) {
    if (live) return { state: 'verification' };
    return { error: 'BOSS 补充信息页提示验证或访问环境异常，已暂停读取，请查看 BOSS 页面提示。',
      platformAccess: { state: 'verification_required' } };
  }
  if (!live || livePath === path) {
    const statuses = doc.querySelectorAll('.job-closed, .job-invalid, .job-offline, .job-banner :is(.job-status, .job-status-text, .op-btn), .job-banner .op-btn :is(a, button, span, p), .job-detail-section > :is(.job-status, .job-status-text), :is(body, main, #main, #wrap) > :is(.job-status, .job-status-text, h1, h2, p, [role="alert"])');
    const explicit = [...statuses].some(node => {
      if (node.closest('[hidden], [aria-hidden="true"], .job-sec-text, [class*="recommend"]')) return false;
      if (live && (!node.getClientRects().length || getComputedStyle(node).visibility === 'hidden')) return false;
      const notice = (live ? node.innerText : node.textContent)?.trim() || '';
      const scoped = node.closest('.job-closed, .job-invalid, .job-offline, .job-status, .job-status-text, .job-banner .op-btn');
      return (scoped || /职位|岗位/u.test(notice)) && closed.test(notice);
    });
    if (explicit || /职位|岗位/u.test(text) && closed.test(text.trim())) return { jobClosed: true };
    const unavailable = /^(?:该)?职位(?:不存在|已失效)[。！!]?$/u;
    if (live && (unavailable.test(text.trim()) || [...notices].some(node => isNotice(node) && unavailable.test(noticeText(node))))) return { state: 'unavailable' };
  }
  if (live) {
    if (navigation) return { state: doc.querySelector('.job-detail-section, .job-sec-text')?.textContent.trim() ? 'ready' : 'loading' };
    // A server-rendered link may be visible before its event handler is attached.
    const nav = performance.getEntriesByType('navigation')[0];
    if (document.readyState !== 'complete' && !nav?.domContentLoadedEventEnd) return {};
    return { accountId: String(globalThis._PAGE?.userId || globalThis._PAGE?.uid || '') };
  }
  if (!doc.querySelector('h1')) return { detailWarning: '岗位正文已读取，补充详情未能读取。' };
  // BOSS puts campus requirements outside postDescription. Scope to this
  // job's metadata, not recommendation cards or unrelated page dates.
  const school = doc.querySelector('.job-detail-section .school-job-sec');
  if (school) {
    // BOSS can insert its source watermark inside metadata labels.
    // Remove that fixed platform text before recognizing the field names.
    const schoolText = school.textContent.replace(/来自\s*BOSS\s*直聘/gi, '').replace(/[\u200b-\u200d\u2060\ufeff]/g, '');
    const graduation = schoolText.match(/毕业(?:时间|年份|年度|届数)\s*[：:]\s*[^\n\r]+?(?:年|届)/)?.[0];
    if (needsGraduation && graduation) result.graduateYear = graduation;
    if (needsDeadline) result.applicationDeadline = schoolText.match(/(?:招聘|报名|投递)?截止(?:日期|时间)\s*[：:]\s*(20\d{2}\s*[-./年]\s*\d{1,2}\s*[-./月]\s*\d{1,2}(?:日)?|长期有效|长期招聘|招满即止|招满为止|额满即止)/)?.[1] || result.applicationDeadline || '';
  }
  for (const script of doc.querySelectorAll('script[type="application/ld+json"]')) {
    let parsed;
    try { parsed = JSON.parse(script.textContent); } catch { continue; }
    const nodes = (Array.isArray(parsed) ? parsed : [parsed]).flatMap(item => item?.['@graph'] || [item]);
    for (const node of nodes) {
      const identity = node?.url || node?.['@id'];
      try { if (new URL(identity).origin !== origin || new URL(identity).pathname !== path) continue; }
      catch { continue; }
      if (node['@type'] === 'JobPosting') {
        if (needsDeadline && typeof node.validThrough === 'string') result.applicationDeadline ||= node.validThrough;
        if (typeof node.datePosted === 'string') result.publishTime ||= node.datePosted;
        if (typeof node.dateModified === 'string') result.updateTime ||= node.dateModified;
      }
    }
  }
  return result;
}
