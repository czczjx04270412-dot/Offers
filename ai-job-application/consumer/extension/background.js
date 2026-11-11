import { authorizedSender, ORIGINS, searchParameters, detailParameters } from './protocol.js';
import { readBossDetail } from './detail.js';
import { BOSS, bossTabs, searchTab } from './connection.js';
import { createUpdater } from './updates.js';
import { readRenderedMetadata } from './rendered.js';

const inFlight = new Set();
const busyUntil = new Map();
let readerTabId;
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const updater = createUpdater(chrome.runtime, () => !inFlight.size && ![...busyUntil.values()].some(time => time > Date.now()));
async function reconnectWebsites() {
  const tabs = await chrome.tabs.query({ url: ['http://127.0.0.1/*', 'http://localhost/*'] });
  await Promise.allSettled(tabs.filter(tab => { try { return ORIGINS.has(new URL(tab.url).origin); } catch { return false; } })
    .map(tab => chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] })));
}
chrome.runtime.onInstalled.addListener(() => { void reconnectWebsites(); });
async function ready(tabId) {
  for (let attempt = 0; attempt < 50; attempt++) {
    const tab = await chrome.tabs.get(tabId);
    if (tab.status === 'complete' && tab.url && tab.url !== 'about:blank') return tab;
    await pause(200);
  }
  throw new Error('BOSS 页面尚未加载完成，请在该标签页检查后重试。');
}
async function renderedMetadata(params, sourceTab) {
  const url = `${BOSS}/job_detail/${params.jobId}.html?${new URLSearchParams({ securityId: params.securityId })}`;
  const tab = await chrome.tabs.create({ url: 'about:blank', active: false, windowId: sourceTab.windowId, openerTabId: sourceTab.id });
  try {
    await chrome.tabs.update(tab.id, { url });
    await ready(tab.id);
    await pause(500);
    for (let attempt = 0; attempt < 8; attempt++) {
      const results = await chrome.scripting.executeScript({ target: { tabId: tab.id }, world: 'MAIN',
        args: [{ ...params, allowMissingMetadata: attempt === 7 }], func: readRenderedMetadata });
      const payload = results[0]?.result;
      if (payload?.error) throw new Error(payload.error);
      if (payload && !payload.pending) return payload;
      await pause(250);
    }
    return { detailWarning: '渲染后的岗位信息尚未就绪，缺失信息未完成核验。' };
  } finally {
    // This ID was created above. Never close or navigate the user's source tab.
    await chrome.tabs.remove(tab.id).catch(() => {});
  }
}
async function handle(message, sender) {
  if (message.command === 'PING') {
    if (message.payload?.busy) busyUntil.set(sender.tab.id, Date.now() + 45000);
    else busyUntil.delete(sender.tab.id);
    return { installed: true, browser_running: (await bossTabs(sender)).length > 0,
      version: chrome.runtime.getManifest().version, updating: await updater.check(), rendered_metadata: true,
      search_ready: Boolean(await searchTab(sender)) };
  }
  if (message.command === 'OPEN_BOSS') {
    const tabs = await bossTabs(sender);
    const tab = await searchTab(sender) || tabs.find(item => item.windowId === sender.tab.windowId) || tabs[0];
    if (tab) await chrome.tabs.update(tab.id, { active: true });
    else await chrome.tabs.create({ url: `${BOSS}/web/geek/job`, active: true, windowId: sender.tab.windowId, openerTabId: sender.tab.id });
    return { message: '已在当前浏览器打开 BOSS。完成登录后返回官网搜索即可。' };
  }
  if (!['PREPARE', 'FETCH_PAGE', 'FETCH_DETAIL', 'READ_METADATA'].includes(message.command)) throw new Error('不支持此操作，请更新岗位读取助手。');
  const params = ['FETCH_DETAIL', 'READ_METADATA'].includes(message.command) ? detailParameters(message.payload) : searchParameters(message.payload);
  let tab = await searchTab(sender, message.command === 'PREPARE');
  if (!tab) throw new Error('BOSS 搜索标签页已关闭或离开搜索页面，读取已暂停。请返回 BOSS 搜索页后重新搜索；若页面要求登录或验证，请先完成。');
  if (message.command === 'READ_METADATA') return renderedMetadata(params, tab);
  if (message.command === 'FETCH_DETAIL') {
    tab = await ready(tab.id);
    if (new URL(tab.url).origin !== BOSS) throw new Error('BOSS 标签页已改变，请重新连接。');
    const results = await chrome.scripting.executeScript({ target: { tabId: tab.id }, world: 'MAIN', args: [params], func: readBossDetail });
    const payload = results[0]?.result;
    if (!payload || payload.error) throw new Error(payload?.error || '岗位详情未返回，请稍后重试。');
    return payload;
  }
  if (message.command === 'PREPARE') {
    const query = new URLSearchParams(params);
    query.delete('page'); query.delete('pageSize');
    await chrome.tabs.update(tab.id, { url: `${BOSS}/web/geek/job?${query}` });
    await ready(tab.id);
    await pause(1500);
    return { ready: true };
  }
  tab = await ready(tab.id);
  if (!tab.url?.startsWith(`${BOSS}/web/geek/job`)) throw new Error('BOSS 搜索页已改变，请重新搜索；若提示登录或验证，请先完成。');
  const results = await chrome.scripting.executeScript({
    target: { tabId: tab.id }, world: 'MAIN', args: [params],
    func: async params => {
      // Fixed read-only endpoint. Credentials remain in this browser; never return cookies or tokens.
      const body = document.body?.innerText || '';
      if (/请完成验证|请先完成安全验证|访问异常|账号异常/.test(body)) return { error: 'BOSS 需要人工验证，请在 BOSS 标签页完成后重新搜索。' };
      try {
        const response = await fetch(`/wapi/zpgeek/search/joblist.json?${new URLSearchParams(params)}`, {
          credentials: 'include', signal: AbortSignal.timeout(20000),
        });
        if (!response.ok) return { error: response.status === 429
          ? 'BOSS 提示请求过于频繁（HTTP 429），已暂停读取，请勿连续重试。'
          : `BOSS 列表请求未成功（HTTP ${response.status}），已暂停读取，请查看 BOSS 页面提示。` };
        const data = await response.json();
        if (data?.code !== 0) {
          if (data?.code === 37 && typeof data.message === 'string' && /环境.*异常/.test(data.message)) {
            return { error: `BOSS 提示当前访问环境异常（HTTP ${response.status}，业务码 37），列表读取已暂停，请查看 BOSS 页面提示，勿连续重试。` };
          }
          const code = Number.isSafeInteger(data?.code) ? `，业务码 ${data.code}` : '，缺少有效业务码';
          return { error: `BOSS 列表请求未成功（HTTP ${response.status}${code}），已暂停读取，请查看 BOSS 页面提示。` };
        }
        if (!Array.isArray(data.zpData?.jobList)) return { error: 'BOSS 岗位数据格式变化，已停止读取。' };
        // Do not relay unrelated account/HR information back to the product.
        const fields = ['encryptJobId', 'jobName', 'brandName', 'salaryDesc', 'salary', 'cityName', 'areaDistrict',
          'jobDegree', 'jobExperience', 'brandIndustry', 'brandNatureName', 'jobType', 'jobTypeName',
          'graduateYear', 'applicationDeadline', 'publishTime', 'postDescription', 'daysPerWeekDesc', 'leastMonthDesc', 'jobUrl', 'url', 'securityId', 'lid'];
        return { jobs: data.zpData.jobList.map(job => ({ ...Object.fromEntries(fields.filter(key =>
          ['string', 'number'].includes(typeof job[key])).map(key => [key, job[key]])),
          jobLabels: Array.isArray(job.jobLabels) ? job.jobLabels.filter(value => typeof value === 'string') : [] })),
          hasMore: typeof data.zpData.hasMore === 'boolean' ? data.zpData.hasMore : null };
      } catch { return { error: 'BOSS 请求超时或连接中断，请检查 BOSS 标签页后重试。' }; }
    },
  });
  const payload = results[0]?.result;
  if (!payload || payload.error) throw new Error(payload?.error || 'BOSS 页面未返回岗位数据。');
  return payload;
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (!authorizedSender(sender, chrome.runtime.id) || message?.channel !== 'knowvia-jobs-request' || message.version !== 1) return false;
  const key = sender.tab.id;
  const exclusive = message.command !== 'PING';
  const readerBusy = inFlight.has(readerTabId) || (busyUntil.get(readerTabId) || 0) > Date.now();
  if (exclusive && readerBusy && readerTabId !== key) {
    reply({ ok: false, error: '另一个 Knowvia 页面正在读取 BOSS，请先停止该任务或等待完成。' });
    return false;
  }
  if (exclusive && inFlight.size) { reply({ ok: false, error: '上一次 BOSS 操作尚未结束，请稍后重试。' }); return false; }
  if (exclusive) {
    inFlight.add(key);
    if (['PREPARE', 'FETCH_PAGE', 'FETCH_DETAIL', 'READ_METADATA'].includes(message.command)) {
      readerTabId = key;
      busyUntil.set(key, Date.now() + 45000);
    }
  }
  handle(message, sender).then(data => reply({ ok: true, data }))
    .catch(error => reply({ ok: false, error: error.message || '扩展操作失败，请重新连接。' }))
    .finally(() => { if (exclusive) inFlight.delete(key); updater.flush(); });
  return true;
});
