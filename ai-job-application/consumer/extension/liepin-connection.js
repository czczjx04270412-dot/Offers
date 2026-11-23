import { platformReadError } from './platform-access.js';

const origin = 'https://www.liepin.com';
const personalOrigin = 'https://c.liepin.com';
const sessionUrls = [`${personalOrigin}/*`, `${origin}/*`];

function readyTab(tabId) {
  return new Promise((resolve, reject) => {
    function finish(error, tab) {
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(updated);
      chrome.tabs.onRemoved.removeListener(removed);
      if (error) reject(error);
      else resolve(tab);
    }
    function inspect(tab) {
      if (tab.pendingUrl || !tab.url || tab.url === 'about:blank') return;
      if (![origin, personalOrigin].includes(new URL(tab.url).origin)) {
        finish(new Error('猎聘连接页已跳转，请在猎聘完成平台提示后恢复读取。'));
        return;
      }
      finish(null, tab);
    }
    function updated(id, change, tab) { if (id === tabId) inspect(tab); }
    function removed(id) { if (id === tabId) finish(new Error('猎聘连接页已关闭，请恢复读取。')); }
    const timer = setTimeout(() => finish(new Error('猎聘连接页未能正常加载，请打开猎聘查看平台提示后恢复读取。')), 12000);
    chrome.tabs.onUpdated.addListener(updated);
    chrome.tabs.onRemoved.addListener(removed);
    chrome.tabs.get(tabId).then(inspect, () => removed(tabId));
  });
}

// Run only fixed read endpoints in the site's own session. No navigation or UI writes.
export async function readLiepinRequest(input) {
  if (!['https://c.liepin.com', 'https://www.liepin.com'].includes(location.origin)) return { error: '猎聘连接页已变化，请恢复读取。' };
  const verification = () => ({ error: '猎聘要求完成安全验证，请在猎聘页面处理后恢复读取。',
    platformAccess: { state: 'verification_required' } });
  if (document.title.trim() === '猎聘安全中心') return verification();
  const endpoints = {
    conditions: 'https://api-c.liepin.com/api/com.liepin.searchfront4c.pc-search-job-cond-init',
    search: 'https://api-c.liepin.com/api/com.liepin.searchfront4c.pc-search-job',
  };
  const detail = input.kind === 'detail';
  let url = endpoints[input.kind];
  if (detail) {
    const target = new URL(input.url);
    if (target.origin !== 'https://www.liepin.com' || target.username || target.password
      || !/^\/(job|a)\/\d{1,20}\.shtml$/.test(target.pathname)) return { error: '猎聘岗位详情地址无效，请重新搜索。' };
    url = target.href;
  }
  if (!url) return { error: '不支持此猎聘读取操作。' };
  const json = input.kind === 'search';
  const headers = detail ? {} : {
    'Content-Type': json ? 'application/json;charset=UTF-8' : 'application/x-www-form-urlencoded',
    'X-Client-Type': 'web', 'X-Fscp-Version': '1.1',
    'X-Fscp-Std-Info': JSON.stringify({ client_id: '40108' }), 'X-Requested-With': 'XMLHttpRequest',
    'X-Fscp-Trace-Id': crypto.randomUUID(),
  };
  try {
    const response = await fetch(url, {
      method: detail ? 'GET' : 'POST', credentials: 'include', cache: 'no-store', redirect: 'error',
      signal: AbortSignal.timeout(15000), headers,
      ...(detail ? {} : { body: json ? JSON.stringify({ data: input.body }) : new URLSearchParams(input.body).toString() }),
    });
    if (!response.ok) return { status: response.status };
    const text = await response.text();
    if (!detail) {
      try { return { status: response.status, body: JSON.parse(text) }; }
      catch { /* Non-JSON responses may be the platform's security page. */ }
    }
    if (new DOMParser().parseFromString(text, 'text/html').title.trim() === '猎聘安全中心') return verification();
    if (detail) return { status: response.status, body: text };
    return { error: '猎聘返回的数据格式异常，请查看平台提示后恢复读取。' };
  } catch { return { error: '猎聘请求超时、跳转或连接中断，请查看平台提示后恢复读取。' }; }
}

export async function liepinConnectionTab(sender, active = false) {
  const tabs = await chrome.tabs.query({ url: sessionUrls, windowId: sender.tab.windowId });
  const candidates = tabs.filter(tab => Boolean(tab.incognito) === Boolean(sender.tab.incognito));
  let tab = candidates.find(tab => tab.url?.startsWith(`${personalOrigin}/`) && !tab.pendingUrl)
    || candidates.find(tab => tab.status === 'complete' && !tab.pendingUrl) || candidates[0];
  if (!tab) {
    tab = await chrome.tabs.create({ active, windowId: sender.tab.windowId, openerTabId: sender.tab.id });
    await chrome.tabs.update(tab.id, { url: `${personalOrigin}/` });
  } else if (active) tab = await chrome.tabs.update(tab.id, { active: true });
  return tab;
}

export async function liepinSessionRequest(sender, input) {
  const tab = await liepinConnectionTab(sender);
  await readyTab(tab.id);
  let results;
  try {
    results = await chrome.scripting.executeScript({
      target: { tabId: tab.id }, world: 'MAIN', injectImmediately: true,
      func: readLiepinRequest, args: [input],
    });
  } catch { throw new Error('猎聘连接页已关闭或跳转，请恢复读取。'); }
  const result = results[0]?.result;
  if (result?.error && result.platformAccess) {
    throw platformReadError({ message: result.error, access: result.platformAccess });
  }
  if (!result || result.error) throw new Error(result?.error || '猎聘连接已中断，请恢复读取。');
  return result;
}
