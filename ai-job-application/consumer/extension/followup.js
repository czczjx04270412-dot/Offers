import { readShixisengFollowup } from './followup-shixiseng.js';
import { readBossApplications } from './chat-platform.js';
import { localUserScope } from './protocol.js';
import { readBossReplies } from './boss-replies.js';
import { projectBossFollowup } from './followup-boss.js';
export { readBossReplies } from './boss-replies.js';

export const followupPlatforms = {
  boss: { name: 'BOSS直聘', home: 'https://www.zhipin.com/web/geek/job', chat: 'https://www.zhipin.com/web/geek/chat', match: 'https://www.zhipin.com/*' },
  liepin: { name: '猎聘', home: 'https://www.liepin.com/', chat: 'https://www.liepin.com/', match: 'https://www.liepin.com/*' },
  shixiseng: { name: '实习僧', home: 'https://resume.shixiseng.com/my/delivered', chat: '', match: ['https://www.shixiseng.com/*', 'https://resume.shixiseng.com/*'] },
};

export function createFollowup(chrome) {
  const pending = new Map();
  const writes = new Map();
  const keyFor = (owner, platform) => `followup:v1:${owner}:${platform}`;
  async function load(key) { return (await chrome.storage.local.get(key))[key]; }
  async function save(key, value) { await chrome.storage.local.set({ [key]: value }); }
  function update(key, change) {
    const operation = (writes.get(key) || Promise.resolve()).catch(() => {}).then(async () => {
      const next = change(await load(key));
      await save(key, next);
      return next;
    });
    writes.set(key, operation);
    const clear = () => { if (writes.get(key) === operation) writes.delete(key); };
    void operation.then(clear, clear);
    return operation;
  }
  async function sync(key, binding, force = false) {
    if (pending.has(key)) return pending.get(key);
    const operation = (async () => {
      const config = followupPlatforms[binding.platform];
      const tabs = (await chrome.tabs.query({ url: config.match })).filter(tab => Boolean(tab.incognito) === binding.incognito);
      let tab = tabs.find(item => item.id === binding.tabId) || tabs.find(item => !item.pendingUrl && item.status === 'complete');
      if (!tab && binding.enabled && ['boss', 'shixiseng'].includes(binding.platform)) {
        const windows = await chrome.tabs.query({});
        const window = windows.find(item => Boolean(item.incognito) === binding.incognito);
        if (window) {
          tab = await chrome.tabs.create({ url: config.home, active: false, windowId: window.windowId });
          binding = { ...binding, tabId: tab.id };
          await save(key, binding);
          await new Promise(resolve => {
            const done = () => { clearTimeout(timer); chrome.tabs.onUpdated.removeListener(updated); resolve(); };
            const updated = (id, change) => { if (id === tab.id && change.status === 'complete') done(); };
            const timer = setTimeout(done, 12000);
            chrome.tabs.onUpdated.addListener(updated);
            void chrome.tabs.get(tab.id).then(current => { if (current.status === 'complete') done(); }).catch(done);
          });
        }
      }
      if (!tab) return { ...binding, state: 'disconnected', error: `请连接${config.name}，登录状态将在当前浏览器中复用。` };
      if (binding.platform === 'shixiseng') {
        const outputs = await chrome.scripting.executeScript({ target: { tabId: tab.id }, world: 'MAIN', func: readShixisengFollowup });
        const snapshot = outputs[0]?.result;
        if (!snapshot || snapshot.error) return { ...binding, snapshot: undefined, state: snapshot?.requiresLogin ? 'needs-login' : 'error', error: snapshot?.error || '实习僧未返回投递记录。' };
        return update(key, current => {
          const previous = current?.snapshot?.accountId === snapshot.accountId ? current.snapshot.records : [];
          snapshot.records = [...new Map([...previous, ...snapshot.records].map(row => [row.id, row])).values()];
          const enabled = current?.enabled !== false && binding.enabled !== false;
          return { ...binding, enabled, state: enabled ? 'connected' : 'disconnected', snapshot,
            error: '投递状态已同步，HR 回复标记与聊天链接仍待平台核验。' };
        });
      }
      if (binding.platform !== 'boss')
        return { ...binding, tabId: tab.id, state: 'unsupported', error: `${config.name}投递与回复数据源待核验，暂未开始自动读取。` };
      const read = async (func, args = []) => {
        try {
          const results = await chrome.scripting.executeScript({ target: { tabId: tab.id }, world: 'MAIN', func, args });
          return results[0]?.result;
        } catch (error) { return { error: error.message || 'BOSS 页面连接中断，请重试同步。' }; }
      };
      const [applications, messages] = await Promise.all([read(readBossApplications, [{ force }]), read(readBossReplies)]);
      return update(key, latest => projectBossFollowup({ ...binding, ...latest, tabId: tab.id }, applications, messages));
    })();
    pending.set(key, operation);
    try {
      const next = await operation;
      if (next.state !== 'connected') await update(key, current => current?.enabled === false ? { ...next, enabled: false, state: 'disconnected' } : next);
      return next;
    } finally { pending.delete(key); }
  }
  async function handle(command, sender, input) {
    const owner = localUserScope(sender, input?.userId);
    const config = followupPlatforms[input.platform];
    if (!config) throw new Error('不支持的跟进平台。');
    const key = keyFor(owner, input.platform);
    let binding = await load(key) || { platform: input.platform, incognito: Boolean(sender.tab.incognito), state: 'disconnected', seen: {} };
    if (command === 'CONNECT_FOLLOWUP') {
      const tabs = (await chrome.tabs.query({ url: config.match })).filter(tab => Boolean(tab.incognito) === binding.incognito);
      const tab = tabs[0] || await chrome.tabs.create({ url: config.home, active: true, windowId: sender.tab.windowId });
      binding = { ...binding, tabId: tab.id, enabled: true };
      await save(key, binding);
      return sync(key, binding, true);
    }
    if (command === 'DISCONNECT_FOLLOWUP') {
      const stopped = await update(key, current => ({ ...current, enabled: false, state: 'disconnected' }));
      return stopped;
    }
    if (command === 'ACK_FOLLOWUP') {
      return update(key, current => {
        if (input.accountId !== current?.snapshot?.accountId) throw new Error('平台账号已变化，请重新同步。');
        const record = current.snapshot.records.find(row => row.id === input.recordId);
        if (record?.replyVersion === input.replyVersion) {
          current.seen = { ...current.seen, [record.replyId || record.id]: record.replyVersion };
          record.hasNewReply = false;
        }
        return current;
      });
    }
    if (binding.enabled === false) return binding;
    const next = await sync(key, binding, input.force === true);
    return next;
  }
  async function tick() {
    const values = await chrome.storage.local.get(null);
    await Promise.allSettled(Object.entries(values).filter(([key, binding]) => key.startsWith('followup:v1:') && binding.enabled && binding.state !== 'needs-login' && ['boss', 'shixiseng'].includes(binding.platform))
      .map(([key, binding]) => sync(key, binding, true)));
  }
  async function appliedJobs(sender, userId, live) {
    const owner = localUserScope(sender, userId);
    const binding = await load(keyFor(owner, 'boss'));
    const savedKey = 'applied-jobs:v1:' + owner;
    if (!live && (binding?.enabled === false || binding?.state === 'needs-login')) return { jobIds: [] };
    const followed = binding?.state === 'connected' ? binding.snapshot : undefined;
    function merge(saved) {
      const newest = [live, followed, saved].filter(Boolean).sort((a, b) => b.syncedAt.localeCompare(a.syncedAt))[0];
      if (!newest) return { jobIds: [] };
      const accountId = newest.accountId;
      const ids = new Set(saved?.accountId === accountId ? saved.jobIds : []);
      for (const snapshot of [followed, live]) {
        if (snapshot?.accountId !== accountId) continue;
        for (const row of snapshot.records) {
          if (row.status === 'applied' && row.evidence === 'boss-deliver-list' && typeof row.jobId === 'string' && /^[\w-]{1,100}$/.test(row.jobId)) ids.add(row.jobId);
        }
      }
      return { accountId, jobIds: [...ids], syncedAt: newest.syncedAt };
    }
    return live ? await update(savedKey, merge) : merge(await load(savedKey));
  }
  return { handle, tick, appliedJobs, busy: () => pending.size > 0 };
}
