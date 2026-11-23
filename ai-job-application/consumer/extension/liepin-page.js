// Static parsing in the existing Knowvia tab's isolated world.
export function parseLiepinDocument({ html, url }) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const body = doc.body.textContent || '';
  if (/请完成(?:安全)?验证|访问过于频繁|访问异常|操作过于频繁|拖动滑块/.test(body)) {
    return { error: '猎聘要求验证或限制访问，已暂停后台读取，请打开猎聘处理后恢复。', platformAccess: { state: 'verification_required' } };
  }
  const section = doc.querySelector('[data-selector="job-intro-content"], .job-description, .job-description-content, .content.content-word');
  if (!section || !doc.querySelector('.job-title-box, h1')) return { error: '猎聘未返回完整岗位详情，请检查登录或验证提示后恢复读取。' };
  if (/登录后查看|登录查看完整/.test(section.textContent)) return { error: '请先登录猎聘，完成后返回这里恢复读取。', platformAccess: { state: 'login_required' } };
  for (const node of section.querySelectorAll('br')) node.replaceWith('\n');
  for (const node of section.querySelectorAll('p,div,li')) node.append('\n');
  for (const node of section.querySelectorAll('script,style')) node.remove();
  const postDescription = section.textContent.trim();
  if (!postDescription) return { error: '猎聘岗位正文为空，已保留已有结果，请稍后恢复读取。' };
  const dates = {};
  const expected = new URL(url);
  for (const script of doc.querySelectorAll('script[type="application/ld+json"]')) {
    let parsed;
    try { parsed = JSON.parse(script.textContent); } catch { continue; }
    const nodes = (Array.isArray(parsed) ? parsed : [parsed]).flatMap(node => node?.['@graph'] || [node]);
    for (const node of nodes) {
      if (node?.['@type'] !== 'JobPosting') continue;
      const identity = node.url || node['@id'];
      if (identity) {
        try {
          const candidate = new URL(identity, expected.origin);
          if (candidate.origin !== expected.origin || candidate.pathname !== expected.pathname) continue;
        } catch { continue; }
      }
      if (typeof node.datePosted === 'string') dates.publishTime ||= node.datePosted;
      if (typeof node.dateModified === 'string') dates.updateTime ||= node.dateModified;
      if (typeof node.validThrough === 'string') dates.applicationDeadline ||= node.validThrough;
    }
  }
  return { postDescription, ...dates };
}
