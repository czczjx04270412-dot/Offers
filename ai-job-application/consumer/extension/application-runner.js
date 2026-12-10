import { savedJobProgress } from './application-progress.js';
import { applicationFieldInputs } from './application-fields.js';

// Use the original first-party browser session. Model requests keep working when
// React unmounts; the worker never reads a cookie or exposes one to a job site.
async function request(browser, task, path, method, body) {
  const [response] = await browser.scripting.executeScript({
    target: { tabId: task.ownerTabId, frameIds: [0] },
    func: async (origin, sessionId, account, path, method, body) => {
      if (location.origin !== origin) return null;
      const res = await fetch('/api/agent/official-applications/' + encodeURIComponent(sessionId) + path, {
        method, headers: { 'Content-Type': 'application/json', 'X-Knowvia-Account': account },
        credentials: 'same-origin', redirect: 'error', cache: 'no-store',
        signal: AbortSignal.timeout(18000), body: JSON.stringify(body),
      });
      if (!res.ok) {
        const code = (await res.json().catch(() => ({}))).code;
        return { status: res.status, stale: ['stale_fields', 'stale_decision', 'stale_blocker'].includes(code) };
      }
      const data = await res.json();
      return { status: res.status, data: path === '/progress' ? data.progress?.version : data };
    },
    args: [task.ownerOrigin, task.sessionId, task.ownerId, path, method, body],
  });
  if (!response?.result || response.result.status >= 400)
    throw Object.assign(new Error('官网任务与后台尚未同步。'), { stale: response?.result?.stale === true });
  return response.result.data;
}

export function createApplicationRunner(browser, accept, wake) {
  const batches = new Map();
  const requests = new Map();
  const cooldowns = new Map();
  function update(task, status) {
    if (!task.backgroundAgent) return;
    let batch = batches.get(task.taskId);
    if (!batch) {
      batch = { saved: 0, syncing: false, failures: 0 };
      batches.set(task.taskId, batch);
    }
    batch.latest = { task, status };
    void sync(batch);
  }
  function retry(key, ms) {
    if (cooldowns.has(key)) return;
    const until = Date.now() + Math.min(60000, Math.max(400, ms || 1200));
    cooldowns.set(key, until);
    setTimeout(() => {
      if (cooldowns.get(key) !== until) return;
      cooldowns.delete(key);
      if ([...batches.keys()].some(id => key === id || key.startsWith(id + '/'))) void wake().catch(() => {});
    }, until - Date.now());
  }
  async function sync(batch) {
    const { task, status } = batch.latest;
    if (batch.syncing || cooldowns.has(task.taskId)) return;
    if (batch.saved < status.version) {
      batch.syncing = true;
      try {
        const version = await request(browser, task, '/progress', 'PUT', {
          version: status.version, state: status.state, assistantVersion: status.assistantVersion,
          jobs: status.jobs.map(job => ({ jobId: job.jobId, state: job.state, details: savedJobProgress(job) })),
        });
        if (!Number.isSafeInteger(version) || version < status.version) throw new Error('进度未确认');
        batch.saved = version;
        batch.failures = 0;
      } catch {
        retry(task.taskId, 1000 * 2 ** Math.min(++batch.failures, 6));
        return;
      } finally { batch.syncing = false; }
      if (batch.latest.status.version !== status.version) { void sync(batch); return; }
    }
    if (batch.saved !== status.version || status.state !== 'running') return;
    for (const job of status.jobs) {
      const gate = job.agent;
      const blocker = job.technicalBlocker;
      const card = job.prompt;
      const prefix = '/jobs/' + encodeURIComponent(job.jobId);
      if (gate && !gate.result) {
        launch(gate.id, () => request(browser, task, prefix + '/decision', 'POST', { decisionId: gate.id }),
          data => ({ action: 'agent_decision', promptId: gate.id, result: data }));
      } else if (blocker && !blocker.outcome && gate?.result?.action === 'use_auxiliary') {
        launch(gate.id + '/auxiliary', () => request(browser, task, prefix + '/technical-recovery', 'POST', {
          field: blocker.field, reason: blocker.reason,
        }), data => ({ action: 'recover', promptId: gate.id, blocker, ...data }));
      } else if (card?.kind === 'field' && job.state === 'needs_attention' && !blocker && !job.pendingSubmission &&
        !job.waitingForSlot && task.profile && job.drafts?.promptId !== card.id) {
        const input = applicationFieldInputs(task.profile, card);
        if (!input.questions.length || !input.facts.length) continue;
        launch(card.id, () => request(browser, task, prefix + '/field-matches', 'POST', {
          promptId: card.id, resumeId: task.resumeId, resumeRevision: task.revision, ...input,
        }), data => data.matches?.length ? { action: 'fill_matches', promptId: card.id, answers: data.matches }
          : { action: 'drafts', promptId: card.id, answers: data.drafts || [] });
      }
      function launch(id, invoke, action) {
        const key = task.taskId + '/' + job.jobId + '/' + id;
        if (requests.has(key) || cooldowns.has(key)) return;
        requests.set(key, true);
        void (async () => {
          let received = false;
          try {
            const result = await invoke();
            received = true;
            if (result?.pending || result?.outcome === 'pending') {
              retry(key, result.retryAfterMs);
              if (result.reconnecting) await accept(task.taskId, job.jobId, { action: 'reconnecting', promptId: id });
            } else {
              await accept(task.taskId, job.jobId, action(result));
            }
          } catch (error) {
            retry(key, 1800);
            if (!received && !error?.stale && (id === gate?.id || id === card?.id))
              await accept(task.taskId, job.jobId, { action: 'reconnecting', promptId: id }).catch(() => {});
          } finally { requests.delete(key); }
        })();
      }
    }
  }
  return { update, syncFailed: taskId => Boolean(batches.get(taskId)?.failures),
    retain(ids) { for (const id of batches.keys()) if (!ids.has(id)) batches.delete(id); } };
}
