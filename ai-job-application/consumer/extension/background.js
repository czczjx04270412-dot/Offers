import { createFollowup } from './followup.js';
import { authorizedSender, ORIGINS } from './protocol.js';
import { handleBossRead } from './boss.js';
import { BOSS, bossTabs, searchTab, selectSearchTab } from './connection.js';
import { readBossApplications } from './chat-platform.js';
import { createUpdater } from './updates.js';
import { createJobNavigation, destinationState, jobDestination } from './navigation.js';
import { handleLiepin } from './liepin.js';
import { handleShixiseng } from './shixiseng.js';
import { createOfficialAutofill } from './autofill.js';
import { createGreetingSender } from './greetings.js';

const inFlight = new Set();
const busyUntil = new Map();
const pausedReaders = new Set();
const openingJobs = new Set();
let readerTabId;
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const navigation = createJobNavigation(chrome, { settle: async owner => {
  const deadline = Date.now() + 20000;
  while (inFlight.has(owner)) {
    if (Date.now() >= deadline) throw new Error('后台读取尚在结束，后续读取已暂停。请稍后重试这个岗位。');
    await pause(100);
  }
} });
const officialAutofill = createOfficialAutofill(chrome);
const greetings = createGreetingSender(chrome);
const followup = createFollowup(chrome);
chrome.alarms.create('knowvia-followup', { periodInMinutes: 2 });
const officialCapabilities = { official_autofill: true, official_agent_session: true, official_retry: true, official_background_agent: true, official_chat_control: true,
  official_agent_flow: true, official_agent_navigation: true, official_page_follow: true, official_autofill_systems: ['moka', 'feishu', 'beisen'] };
const updater = createUpdater(chrome.runtime, () => !greetings.busy() && !followup.busy() && !officialAutofill.busy() && !inFlight.size && !openingJobs.size && !navigation.pending() && ![...busyUntil.values()].some(time => time > Date.now()));
chrome.tabs.onRemoved.addListener(id => { navigation.forget(id); pausedReaders.delete(id); busyUntil.delete(id); });
chrome.tabs.onRemoved.addListener(id => { void officialAutofill.forget(id).catch(() => {}); });
chrome.tabs.onRemoved.addListener(id => { void greetings.forget(id).catch(() => {}); });
chrome.tabs.onActivated.addListener(({ tabId }) => { void officialAutofill.followActivePage(tabId).catch(() => {}); });
chrome.tabs.onUpdated.addListener((id, change, tab) => {
  if (change.status === 'loading') void officialAutofill.ownerNavigating(id, change.url || tab?.pendingUrl || tab?.url).catch(() => {});
  if (change.status === 'complete' || change.url) {
    if (tab.active) void officialAutofill.followActivePage(id).catch(() => {});
    void officialAutofill.tick().catch(() => {});
  }
});
chrome.alarms.create('knowvia-official-autofill', { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === 'knowvia-followup') void followup.tick();
  if (alarm.name === 'knowvia-official-autofill') void officialAutofill.tick().catch(() => {});
});
async function reconnectWebsites() {
  const tabs = await chrome.tabs.query({ url: ['http://127.0.0.1/*', 'http://localhost/*'] });
  await Promise.allSettled(tabs.filter(tab => { try { return ORIGINS.has(new URL(tab.url).origin); } catch { return false; } })
    .map(tab => chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] })));
}
chrome.runtime.onInstalled.addListener(() => { void reconnectWebsites(); });
chrome.runtime.onStartup.addListener(() => { void followup.tick(); });
async function ready(tabId) {
  for (let attempt = 0; attempt < 50; attempt++) {
    const tab = await chrome.tabs.get(tabId);
    if (tab.status === 'complete' && !tab.pendingUrl && tab.url && tab.url !== 'about:blank') return tab;
    await pause(200);
  }
  throw new Error('BOSS 页面尚未加载完成，请在该标签页检查后重试。');
}
async function readApplications(message, sender) {
  const { forResults, userId, force, cachedOnly } = message.payload || {};
  const localResults = async (live, accountId = live?.accountId) =>
    greetings.resultJobs(sender, userId, await followup.appliedJobs(sender, userId, live), accountId);
  if (forResults === true && cachedOnly === true) return localResults();
  const tabs = await bossTabs(sender);
  const tab = tabs.find(item => item.windowId === sender.tab.windowId && item.status === 'complete') || tabs[0];
  if (!tab && forResults === true) return localResults();
  if (!tab) throw new Error('请连接 BOSS 并完成登录后同步。');
  let result;
  try {
    const loaded = await ready(tab.id);
    if (forResults === true && destinationState(loaded, '') === 'verification') return localResults();
    const results = await chrome.scripting.executeScript({ target: { tabId: tab.id }, world: 'MAIN', func: readBossApplications, args: [{ force: force === true }] });
    result = results[0]?.result;
  } catch (error) {
    if (forResults === true) return localResults();
    throw error;
  }
  if (forResults === true) return result?.error ? localResults(undefined, result.accountId) : localResults(result);
  if (!result || result.error) throw new Error(result?.error || 'BOSS 未返回投递记录。');
  return result;
}
async function handle(message, sender) {
  if (message.command === 'PING') {
    if (message.payload?.busy) busyUntil.set(sender.tab.id, Date.now() + 45000);
    else busyUntil.delete(sender.tab.id);
    if (typeof message.payload?.resumeTask === 'string') return { ...officialCapabilities, installed: true,
      job_navigation: true, canResumeHere: await officialAutofill.canResumeHere(message.payload.resumeTask, sender.tab.id) };
  }
  if (['READ_FOLLOWUP', 'CONNECT_FOLLOWUP', 'DISCONNECT_FOLLOWUP', 'ACK_FOLLOWUP'].includes(message.command)) return followup.handle(message.command, sender, message.payload);
  if (message.command === 'OPEN_SHIXISENG' || message.payload?.platform === 'shixiseng') {
    const result = await handleShixiseng(message, sender);
    return message.command === 'PING' ? { ...result, installed: true, version: chrome.runtime.getManifest().version,
      updating: await updater.check(), platforms: ['boss', 'liepin', 'shixiseng'] } : result;
  }
  if (message.command === 'OPEN_LIEPIN' || message.payload?.platform === 'liepin') {
    const result = await handleLiepin(message, sender);
    return message.command === 'PING' ? { ...result, installed: true, version: chrome.runtime.getManifest().version,
      updating: await updater.check(), job_navigation: true, ...officialCapabilities, platforms: ['boss', 'liepin', 'shixiseng'] } : result;
  }
  if (message.command === 'PING') {
    return { installed: true, browser_running: (await bossTabs(sender)).length > 0,
      version: chrome.runtime.getManifest().version, updating: await updater.check(), rendered_metadata: false, background_read: true,
      search_ready: true, greetings: true, greeting_concurrency: greetings.concurrency, greeting_batch_capacity: greetings.concurrency,
      greeting_retry: true, followup: true, application_history: true, job_navigation: true, ...officialCapabilities, platforms: ['boss', 'liepin', 'shixiseng'] };
  }
  if (message.command === 'READ_BOSS_APPLICATIONS') return readApplications(message, sender);
  if (message.command === 'OPEN_BOSS') {
    const tabs = await bossTabs(sender);
    const verification = message.payload?.verification === true;
    const nearby = tabs.filter(item => item.windowId === sender.tab.windowId);
    const tab = verification
      ? nearby.find(item => destinationState(item, '') === 'verification') || selectSearchTab(nearby, sender.tab)
      : await searchTab(sender) || nearby[0] || tabs[0];
    if (tab) await chrome.tabs.update(tab.id, { active: true });
    else await chrome.tabs.create({ url: `${BOSS}/web/geek/job`, active: true, windowId: sender.tab.windowId, openerTabId: sender.tab.id });
    return { message: verification ? '请在 BOSS 完成验证，再返回恢复读取。' : '已在当前浏览器打开 BOSS。完成登录后返回官网搜索即可。' };
  }
  return handleBossRead(message, sender);
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message?.channel === 'knowvia-official-observation' && sender.id === chrome.runtime.id && sender.tab && sender.frameId === 0) {
    officialAutofill.pageChanged(sender, message).then(() => reply(true), () => reply(false));
    return true;
  }
  if (!authorizedSender(sender, chrome.runtime.id) || message?.channel !== 'knowvia-jobs-request' || message.version !== 1) return false;
  if (message.payload?.platform !== undefined && !['boss', 'liepin', 'shixiseng'].includes(message.payload.platform)) {
    reply({ ok: false, error: '不支持的招聘平台。' });
    return false;
  }
  if (['AUTOFILL_START', 'AUTOFILL_STATUS', 'AUTOFILL_CANCEL', 'AUTOFILL_FOCUS', 'AUTOFILL_APPLIED', 'AUTOFILL_RESPOND'].includes(message.command)) {
    officialAutofill.handle(message.command, sender, message.payload)
      .then(data => reply({ ok: true, data }), error => reply({ ok: false, error: error.message || '官网填写任务失败，请重试。' }));
    return true;
  }
  const key = sender.tab.id;
  if (message.command === 'VERIFY_BOSS_CONTACTS') {
    if (openingJobs.size || inFlight.size || (busyUntil.get(readerTabId) || 0) > Date.now()) {
      reply({ ok: false, error: '请等岗位读取结束后再核对。' });
      return false;
    }
    greetings.verifyContacts(sender, message.payload)
      .then(data => reply({ ok: true, data }), error => reply({ ok: false, error: error.message || '无法核对 BOSS 沟通状态。' }))
      .finally(() => updater.flush());
    return true;
  }
  if (message.command === 'FINISH_GREETING_BATCH') {
    greetings.finish(sender, message.payload)
      .then(() => reply({ ok: true, data: {} }), error => reply({ ok: false, error: error.message }));
    return true;
  }
  if (message.command === 'FOCUS_GREETING') {
    greetings.focus(sender, message.payload)
      .then(data => reply({ ok: true, data }), error => reply({ ok: false, error: error.message || '无法打开原岗位核对页。' }));
    return true;
  }
  if (message.command === 'SEND_GREETING') {
    if (openingJobs.size || inFlight.size || (busyUntil.get(readerTabId) || 0) > Date.now()) {
      reply({ ok: true, data: { state: 'queued' } });
      return false;
    }
    greetings.send(sender, message.payload)
      .then(data => reply({ ok: true, data }), () => reply({ ok: false, error: '浏览器助手未能确认发送结果。' }))
      .finally(() => updater.flush());
    return true;
  }
  if (['OPEN_JOB', 'JOB_OPEN_STATUS', 'FOCUS_JOB'].includes(message.command)) {
    const run = async () => {
      if (message.command === 'JOB_OPEN_STATUS') return navigation.status(sender, message.payload);
      if (message.command === 'FOCUS_JOB') return navigation.focus(sender, message.payload);
      jobDestination(message.payload);
      if (openingJobs.size || greetings.busy()) throw new Error('正在打开岗位或发送招呼，请稍候。');
      if (readerTabId !== key && (inFlight.has(readerTabId) || (busyUntil.get(readerTabId) || 0) > Date.now()))
        throw new Error('另一个 Knowvia 页面正在读取岗位，请先停止该任务或等待完成。');
      openingJobs.add(key); pausedReaders.add(key); busyUntil.delete(key);
      try { return await navigation.open(sender, message.payload); }
      finally { openingJobs.delete(key); updater.flush(); }
    };
    run().then(data => reply({ ok: true, data })).catch(error => reply({ ok: false, error: error.message || '岗位未能打开，请重试。' }));
    return true;
  }
  const exclusive = !['PING', 'READ_BOSS_APPLICATIONS', 'READ_FOLLOWUP', 'CONNECT_FOLLOWUP', 'DISCONNECT_FOLLOWUP', 'ACK_FOLLOWUP'].includes(message.command);
  if (exclusive && openingJobs.size) { reply({ ok: false, error: '正在打开岗位，后台读取已暂停。' }); return false; }
  if (pausedReaders.has(key) && ['FETCH_PAGE', 'FETCH_DETAIL', 'READ_METADATA'].includes(message.command)) {
    reply({ ok: false, error: '查看岗位期间后台读取已暂停，请在官网明确恢复读取。' }); return false;
  }
  const readerBusy = inFlight.has(readerTabId) || (busyUntil.get(readerTabId) || 0) > Date.now();
  if (exclusive && readerBusy && readerTabId !== key) {
    reply({ ok: false, error: '另一个 Knowvia 页面正在读取岗位，请先停止该任务或等待完成。' });
    return false;
  }
  if (exclusive && (inFlight.size || greetings.busy())) { reply({ ok: false, error: '上一次平台操作尚未结束，请稍后重试。' }); return false; }
  if (exclusive) {
    if (message.command === 'PREPARE') pausedReaders.delete(key);
    inFlight.add(key);
    if (['PREPARE', 'FETCH_PAGE', 'FETCH_DETAIL', 'READ_METADATA'].includes(message.command)) {
      readerTabId = key;
      busyUntil.set(key, Date.now() + 45000);
    }
  }
  const operation = handle(message, sender);
  operation.then(data => reply({ ok: true, data }))
    .catch(error => reply({ ok: false, error: error.message || '扩展操作失败，请重新连接。',
      ...(error.platformAccess ? { platformAccess: error.platformAccess } : {}) }))
    .finally(() => {
      if (exclusive) inFlight.delete(key);
      updater.flush();
    });
  return true;
});
