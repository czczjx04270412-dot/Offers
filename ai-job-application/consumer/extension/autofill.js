import { autofillRequest, experienceFacts, officialDestination, matchesOfficialDestination, isOfficialLogin, isOfficialJobEntry } from './autofill-contract.js';
import { fillOfficialApplication } from './autofill-form.js';
import { installApplicationObserver } from './application-observer.js';
import { createApplicationRunner } from './application-runner.js';
import { applicationPageInteraction } from './application-interaction.js';
import { observeMaterialSections, fillSelectedMaterial } from './application-material-offer.js';
import { canReconnectApplication } from './application-progress.js';
import { localUserScope, ORIGINS } from './protocol.js';

const KEY = 'knowvia-official-autofill';
const CONCURRENCY = 10;
const MAX_READ_RETRIES = 3;
const READ_WINDOW_MS = 15000;
const OBSERVATION_INTERVAL_MS = 15000;
const WRONG_DESTINATION = '官网已离开所选企业或岗位，请重新发起。';
const READ_EXHAUSTED = '已重试读取官网 3 次，仍未能确认申请表。请查看官网或重新填写。';
const RECEIPTS = 'knowvia-official-receipts:';
const CATALOG_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const watchesSubmission = (task, job) => Boolean(job.tabId && !job.receiptUnavailable &&
  ['filled', 'needs_attention'].includes(job.state) && (task.state !== 'cancelled' || job.pendingSubmission));
const WAITING_LOGIN = '请在企业官网完成登录或验证，完成后自动继续。';
const WAITING_PAGE = '请打开或切到这个岗位的官网页面，Agent 会从当前步骤继续。';
// A shared Moka login URL alone cannot identify a particular company and job.
function identifiesJob(address, target) {
  return target && (matchesOfficialDestination(address, target) || isOfficialJobEntry(address, target) ||
    ['feishu', 'beisen'].includes(target.system) && isOfficialLogin(address, target));
}
function canFollow(job) {
  return job.target && !job.pendingSubmission && !job.actionUnconfirmed && !job.receiptUnavailable &&
    !['submitted', 'cancelled', 'failed'].includes(job.state);
}
const verificationMessages = {
  consent_required: '请在官网确认隐私声明，再获取或提交验证码。',
  country_code_required: '请在官网确认手机号前的国家或地区区号。',
  send_not_ready: '官网的获取验证码尚未启用。请核对区号、手机号或官网提示。',
};
const contactMessages = {
  verified: '已在官网核对简历中的联系方式。',
  user_edit: '已保留你在官网填写或清除的联系方式。',
  country_required: '请在官网确认手机号前的国家或地区区号。',
  missing: '所选简历缺少当前登录方式需要的联系方式，请在官网填写。',
  unconfirmed: '官网尚未确认联系方式，请查看官网输入框。',
};
const TERMINAL = new Set(['filled', 'needs_attention', 'failed', 'cancelled', 'submitted']);
const recoverableField = /^(education\.(?:[0-9]|1[0-9])\.(?:school|major|degree|startDate|endDate))(?:\.(?:year|month))?$/;
const recoveryMessages = {
  manual: '辅助模型建议人工核对该字段，请前往官网处理。',
  unconfigured: '官网未保留该字段，尚未配置辅助模型。请前往官网核对。',
  unavailable: '辅助模型无法完成诊断，请前往官网核对该字段。',
  still_blocked: '已按建议重试，官网仍未通过该字段的核对。请前往官网处理。',
};
function currentGate(job) {
  const gate = job.agentGate;
  if (!gate || job.pendingSubmission) return;
  const phase = gate.evidence.phase;
  if (phase === 'start' && ['queued', 'needs_attention'].includes(job.state) ||
      phase === 'form' && ['waiting_form', 'filling', 'needs_attention'].includes(job.state) ||
      phase === 'navigation' && ['waiting_form', 'opening', 'needs_attention'].includes(job.state) ||
      phase === 'verification' && job.state === 'waiting_login' ||
      phase === 'technical' && job.state === 'needs_attention' && job.technicalBlocker ||
      phase === 'review' && job.state === 'filled') return gate;
}
function setGate(job, evidence, key) {
  if (job.agentGate?.evidence.phase === evidence.phase && job.agentGate.key === key) return;
  delete job.reconnecting;
  job.agentGate = { id: crypto.randomUUID(), evidence: job.liveAgent ? { ...evidence, live: true } : evidence, key };
}
function publicGate(job) {
  const gate = currentGate(job);
  return gate && { id: gate.id, evidence: gate.evidence, ...(gate.result && { result: gate.result }) };
}
const publicTask = (task, assistantVersion) => ({ taskId: task.taskId, state: task.state,
  ...(assistantVersion ? { assistantVersion } : {}),
  ...(task.backgroundAgent && { backgroundAgent: true }),
  ...(task.interactive ? { version: task.version || 1, progressDetails: true } : {}),
  watchingSubmission: task.jobs.some(job => watchesSubmission(task, job)),
  jobs: task.jobs.map(job => {
    const { jobId, title, company, state, message, fields, target, prompt, pendingSubmission, waitingForSlot,
      technicalBlocker, auxiliaryAttempted, attempt, readRetries, receiptSource } = job;
    const agent = publicGate(job);
    const contactVisible = state === 'waiting_login' && prompt?.stage === 'ready' &&
      job.contactDocument === job.promptDocument && Object.hasOwn(contactMessages, job.contactStatus);
    return { jobId, title, company, state, message, fields,
    ...(task.state === 'running' && !pendingSubmission && ['waiting_form','filling','filled','needs_attention'].includes(state) &&
      job.materialOffer && { materials: { id: job.materialOffer.id, kinds: job.materialOffer.kinds, results: job.materialOffer.results,
        requiredKinds: job.materialOffer.requiredKinds, absences: job.materialOffer.absences } }),
    ...(contactVisible && { contactStatus: job.contactStatus,
      ...(job.contactStatus === 'verified' && { contactVerifiedAt: job.contactVerifiedAt }) }),
    ...(job.lastObservedAt && { lastObservedAt: job.lastObservedAt }),
    ...(task.lastWorkerAt && { lastWorkerAt: task.lastWorkerAt }),
    ...(job.pageIssue && { pageIssue: job.pageIssue }),
    ...(job.reconnecting && { reconnecting: true }), ...(job.drafts && { drafts: job.drafts }),
    ...(prompt ? { prompt } : {}), ...(pendingSubmission ? { pendingSubmission: true } : {}),
    ...(waitingForSlot ? { waitingForSlot: true } : {}),
    ...(task.state === 'running' && state === 'needs_attention' && job.awaitingPage && { awaitingPage: true }),
    ...(technicalBlocker ? { technicalBlocker } : {}), ...(auxiliaryAttempted ? { auxiliaryAttempted: true } : {}),
    ...(agent ? { agent } : {}),
    ...(receiptSource ? { receiptSource } : {}),
    ...(attempt ? { attempt } : {}), ...(readRetries ? { readRetries } : {}),
    ...(target ? { system: target.system || 'moka' } : {}) }; }) });

// Injected only on the bound application or on its original job detail page.
export function officialSubmissionVisible(address, detail, positionTitle, submitted = false) {
  if (location.href !== address) return;
  const textOf = node => (node.innerText || '').trim().replace(/\s+/g, ' ').replace(/[。！!.]+$/, '');
  const visible = node => node.getClientRects().length && !node.closest('[hidden],[inert],[aria-hidden="true"]')
    && getComputedStyle(node).visibility !== 'hidden';
  if (detail) {
    const applied = /^(?:已投递|已申请|已提交申请|Already applied)$/i;
    if (positionTitle) {
      // Feishu can render the job title and its applied status as adjacent text elements.
      const normalizeTitle = title => title.normalize('NFKC').replace(/\s+/g, '');
      const expected = normalizeTitle(positionTitle);
      for (const header of document.querySelectorAll('.job-header')) {
        const title = header.querySelector('.job-title');
        if (!title || !visible(title) || normalizeTitle(textOf(title)) !== expected) continue;
        if ([...header.querySelectorAll('span,div,button,p,[role="status"],a:not([href]),a[aria-disabled="true"]')].some(node =>
          !node.contains(title) && !title.contains(node) && !node.closest('nav,aside,footer,[hidden]') &&
          visible(node) && applied.test(textOf(node)))) return true;
      }
      const titleSelector = 'h1,h2,h3,[role="heading"],div,span';
      for (const title of document.querySelectorAll(titleSelector)) {
        if (!title.textContent || title.childElementCount && title.querySelector(titleSelector) ||
          normalizeTitle(textOf(title)) !== expected || !visible(title) || title.closest('a,button,nav,aside,footer')) continue;
        let group = title.parentElement;
        for (let depth = 0; group && depth < 6 && !group.matches('main,body,html,[role="main"]'); depth++, group = group.parentElement) {
          if (depth >= 3 && !applied.test(textOf(group).replace(textOf(title), '').trim())) continue;
          if ([...group.querySelectorAll('span,div,button,[role="status"],[role="button"]')].some(node =>
            !title.contains(node) && !node.contains(title) && !node.closest('nav,aside,footer,p,li,a') &&
            node.childElementCount === 0 && visible(node) && applied.test(textOf(node)))) return true;
        }
      }
      return false;
    }
    return [...document.querySelectorAll('button,[role="button"],a[aria-disabled="true"]')]
      .some(node => visible(node) && applied.test(textOf(node)));
  }
  const notices = [...document.querySelectorAll('[role="status"],[role="alert"],[role="dialog"],h1,h2,h3')].filter(visible).map(textOf);
  if (notices.some(text => /^(?:投递成功|简历投递成功|申请提交成功|申请成功|已成功投递|您的申请已提交|申请已提交|Application submitted(?: successfully)?|Your application has been submitted)$/i.test(text))) return true;
  if (submitted && notices.some(text => /^(?:官网拒绝申请|申请提交失败|提交失败|投递失败|Application submission failed)(?:$|[，,:：。.!\s])/i.test(text))) return 'rejected';
  return false;
}

// Tab metadata and MessageSender.url can lag SPA navigation. Use the live
// top document to verify the route and, for writes, its server-owned draft.
async function verifyApplicationPage(browser, sender, sessionId, request, resumeExisting = false) {
  const pageError = request && !resumeExisting ? '请在对应的 Agent 投递任务页确认开始。' : '请在对应的 Agent 投递任务页处理。';
  if (typeof sessionId !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(sessionId))
    throw new Error(pageError);
  const [proof] = await browser.scripting.executeScript({
    target: { tabId: sender.tab.id, ...(sender.documentId ? { documentIds: [sender.documentId] } : { frameIds: [0] }) },
    func: async ({ path, origin, id, request, resumeExisting }) => {
      const onTaskPage = () => location.origin === origin && location.pathname === path;
      if (!onTaskPage()) return null;
      if (!request) return true;
      const result = await fetch('/api/agent/official-applications/' + id, {
        credentials: 'same-origin', redirect: 'error', cache: 'no-store',
        headers: { 'X-Knowvia-Account': request.ownerId }, signal: AbortSignal.timeout(6000),
      });
      if (!result.ok) return false;
      const draft = await result.json();
      if (!onTaskPage()) return null;
      const valid = draft.sessionId === id && draft.ownerId === request.ownerId &&
        (draft.progress === null || resumeExisting) && draft.operationId === request.operationId &&
        draft.resumeId === request.resumeId && draft.resumeRevision === request.revision &&
        Array.isArray(draft.jobs) && draft.jobs.length === request.jobs.length &&
        request.jobs.every((job, i) => ['jobId', 'company', 'title', 'jobUrl'].every(key => draft.jobs[i][key] === job[key]));
      return valid ? { progress: draft.progress } : false;
    },
    args: [{
      path: '/agent-learning/chat/' + sessionId, origin: new URL(sender.url || sender.tab.url).origin, id: sessionId, resumeExisting,
      request: request && { ownerId: request.ownerId, operationId: request.operationId,
        resumeId: request.resumeId, revision: request.revision, jobs: request.jobs },
    }],
  });
  if (proof?.result == null) throw new Error(pageError);
  if (proof.result !== true && typeof proof.result !== 'object') throw new Error('投递会话校验失败，请在原任务页重新读取。');
  return proof.result.progress;
}

// Session storage survives service-worker suspension and is not exposed to web pages.
export function createOfficialAutofill(browser, { now = Date.now } = {}) {
  const assistantVersion = browser.runtime?.getManifest?.().version;
  const statusOf = task => ({ ...publicTask(task, assistantVersion), ...(runner.syncFailed(task.taskId) && { syncFailed: true }) });
  let queue = Promise.resolve();
  let scheduledTick;
  let tickRequested = false;
  let reconcileTimer;
  const filling = new Set();
  let running = false;
  let initialized = false;
  const interrupted = new Set();
  const notificationKeys = new Map();
  const runner = createApplicationRunner(browser, acceptBackgroundResult, () => tick());
  const serial = action => {
    const result = queue.then(action);
    queue = result.catch(() => {});
    return result;
  };
  const read = async () => {
    const tasks = (await browser.storage.session.get(KEY))[KEY] || [];
    running = tasks.some(task => task.state === 'running' && now() < task.expiresAt);
    initialized = true;
    return tasks;
  };
  const write = async tasks => {
    for (const task of tasks.filter(task => task.interactive)) {
      // Version the facts the workbench can persist, including changes within the same job state.
      const progress = JSON.stringify([task.state, assistantVersion, task.lastWorkerAt, ...task.jobs.map(job =>
        [job.state, job.prompt?.kind ?? null, Boolean(job.pendingSubmission), Boolean(job.waitingForSlot),
          job.technicalBlocker?.field ?? null, job.technicalBlocker?.outcome ?? null, Boolean(job.auxiliaryAttempted),
          job.attempt || 0, job.readRetries || 0, publicGate(job), job.receiptSource ?? null,
          job.lastObservedAt, job.pageIssue, Boolean(job.reconnecting), job.contactStatus, job.contactVerifiedAt, !!job.awaitingPage])]);
      if (progress !== task.lastProgress) { task.version = (task.version || 0) + 1; task.lastProgress = progress; }
    }
    running = tasks.some(task => task.state === 'running');
    await browser.storage.session.set({ [KEY]: tasks });
    const ids = new Set(tasks.map(task => task.taskId));
    runner.retain(ids);
    // A renderer can complete navigation before tabs.create returns; wake even
    // if the last browser notification arrived before the binding was saved.
    const active = tasks.filter(task => task.backgroundAgent && (task.state === 'running' ||
      task.jobs.some(job => job.pendingSubmission && watchesSubmission(task, job))));
    if (active.length && !reconcileTimer) {
      const transitioning = active.some(task => task.state === 'running' && task.jobs.some(job =>
        ['opening', 'waiting_form', 'filling'].includes(job.state) || job.state === 'waiting_login' && !job.prompt));
      reconcileTimer = setTimeout(() => {
        reconcileTimer = undefined; void tick().catch(() => {});
      }, transitioning ? 1000 : 4000);
    } else if (!active.length && reconcileTimer) {
      clearTimeout(reconcileTimer); reconcileTimer = undefined;
    }
    for (const id of notificationKeys.keys()) if (!ids.has(id)) notificationKeys.delete(id);
    for (const task of tasks.filter(item => item.backgroundAgent)) {
      runner.update(task, statusOf(task));
      const key = JSON.stringify([task.version, ...task.jobs.map(job =>
        [job.prompt?.id, job.drafts?.promptId, job.reconnecting, job.message, job.materialOffer?.id, job.materialOffer?.kinds,
          job.materialOffer?.requiredKinds, job.materialOffer?.absences, job.materialOffer?.results])]);
      if (notificationKeys.get(task.taskId) === key) continue;
      notificationKeys.set(task.taskId, key);
      void browser.tabs.sendMessage(task.ownerTabId, { channel: 'knowvia-application-progress', taskId: task.taskId },
        { frameId: 0 }).catch(() => {});
    }
  };
  async function stopDocument(task, job) {
    if (!job.tabId) return;
    await browser.scripting.executeScript({ target: { tabId: job.tabId, ...(job.documentId ? { documentIds: [job.documentId] } : {}) },
      func: taskId => { globalThis.__knowviaAutofillCancelled = taskId; }, args: [task.taskId] }).catch(() => {});
  }
  async function cancelTask(task, message) {
    task.state = 'cancelled';
    delete task.profile;
    for (const job of task.jobs) {
      delete job.prompt;
      delete job.waitingForSlot;
      delete job.technicalBlocker;
      delete job.recheckingBlocker;
      delete job.agentGate;
      if (!TERMINAL.has(job.state)) {
        job.state = 'cancelled'; job.message = message;
        await stopDocument(task, job);
      }
    }
  }
  async function interruptTask(task) {
    if (task.state !== 'running') return;
    interrupted.add(task.taskId);
    await Promise.allSettled(task.jobs.filter(job => !TERMINAL.has(job.state)).map(job => stopDocument(task, job)));
  }
  async function interruptOwner(tabId) {
    const tasks = await read();
    await Promise.allSettled(tasks.filter(task => task.ownerTabId === tabId).map(interruptTask));
  }
  async function ownerNavigating(tabId, address) {
    const tasks = await read();
    let origin;
    try { origin = new URL(address).origin; } catch { /* unavailable navigation */ }
    await Promise.allSettled(tasks.filter(task => task.ownerTabId === tabId &&
      (!task.interactive || origin !== task.ownerOrigin)).map(interruptTask));
  }
  async function ownerAlive(task) {
    try {
      const tab = await browser.tabs.get(task.ownerTabId);
      return new URL(tab.url).origin === task.ownerOrigin && ORIGINS.has(task.ownerOrigin) && Boolean(tab.incognito) === task.incognito;
    } catch { return false; }
  }
  function finishTask(task) {
    if (task.state === 'running' && task.jobs.every(job => TERMINAL.has(job.state)
      && !(task.backgroundAgent && job.state === 'filled')
      && !(task.interactive && job.state === 'needs_attention') && !(currentGate(job) && !job.agentGate.result))) {
      task.state = 'finished';
      delete task.profile;
    }
  }
  function failJob(job, error) {
    const retry = job.recheckingBlocker;
    delete job.waitingForSlot;
    delete job.technicalBlocker;
    delete job.recheckingBlocker;
    delete job.agentGate;
    if (retry) {
      job.state = 'needs_attention';
      job.technicalBlocker = { ...retry, outcome: 'still_blocked' };
      job.message = recoveryMessages.still_blocked;
      return;
    }
    job.state = 'failed';
    job.pageIssue = error?.message === WRONG_DESTINATION ? 'wrong_destination' :
      error?.message?.startsWith('No tab with id') ? 'page_closed' : 'read_error';
    job.message = '官网填写未完成，请检查标签页或重新发起。';
    // Browser errors may contain URLs or page values; expose fixed messages only.
    if (error?.message?.startsWith('No tab with id')) job.message = '官网标签页已关闭。';
    else if ([WRONG_DESTINATION, READ_EXHAUSTED].includes(error?.message))
      job.message = error.message;
  }
  function retryRead(job) {
    if ((job.readRetries || 0) >= MAX_READ_RETRIES) {
      failJob(job, new Error(READ_EXHAUSTED));
      return;
    }
    job.readRetries = (job.readRetries || 0) + 1;
    job.nextReadAt = now() + job.readRetries * 1000;
    job.state = job.tabId ? 'waiting_form' : 'opening';
    job.message = `官网暂未读到申请表，正在安排第 ${job.readRetries}/${MAX_READ_RETRIES} 次重试。`;
    delete job.formWaitingSince;
    delete job.navigationWaitingSince;
  }
  function requestNavigation(task, job, reason, receiptRead) {
    if (!task.agentEnabled) return retryRead(job);
    const readRetries = job.readRetries || 0;
    const evidence = { phase: 'navigation', reason, readRetries, ...(receiptRead && { receiptRead }) };
    delete job.approvedDocument;
    clearCard(job);
    setGate(job, evidence, JSON.stringify(evidence));
    job.state = 'waiting_form';
    job.message = '主模型正在判断如何继续读取官网。';
  }
  function applyFillResult(task, job, result) {
    if (result?.state === 'page_changed') {
      delete job.approvedDocument; delete job.agentGate; clearCard(job);
      job.state = 'waiting_form'; job.message = '官网内容已更新，正在重新读取。'; return;
    }
    if (result?.state === 'waiting_login' || result?.state === 'waiting_form') {
      job.state = result.state;
      job.message = result.state === 'waiting_login' ? WAITING_LOGIN : '正在等待官网表单加载。';
      if (result.state === 'waiting_login') {
        delete job.formWaitingSince;
      }
      else {
        if (!job.formWaitingSince) {
          job.formWaitingSince = now();
          if (task.backgroundAgent) setTimeout(() => void tick().catch(() => {}), READ_WINDOW_MS);
        }
        if (now() - job.formWaitingSince >= READ_WINDOW_MS) requestNavigation(task, job, 'form_unrecognized');
      }
      return;
    }
    if (result?.state === 'cancelled') {
      job.state = 'cancelled';
      job.message = '填写已停止。';
      return;
    }
    if (!['filled', 'needs_attention'].includes(result?.state) || !Array.isArray(result.fields))
      throw new Error('官网表单返回了无效结果。');
    job.fields = result.fields;
    delete job.agentGate;
    job.state = result.state;
    job.message = job.state === 'filled' ? '已填写并回读核验，请在官网查看。' : '已填写可确定字段，部分项目需要处理。';
    delete job.technicalBlocker;
    const retry = job.recheckingBlocker;
    delete job.recheckingBlocker;
    if (job.state === 'filled' && task.agentEnabled) setGate(job, {
      phase: 'review', verified: Math.min(99, result.fields.filter(field => ['filled', 'existing'].includes(field.status)).length),
    }, job.documentId);
    if (job.state !== 'needs_attention') return;
    const fields = result.fields;
    const checked = retry && fields.filter(item => recoverableField.exec(item.field)?.[1] === retry.field);
    if (checked && (!checked.length || checked.some(item => !['filled', 'existing'].includes(item.status)))) {
      job.technicalBlocker = { ...retry, outcome: 'still_blocked' };
    } else {
      for (const item of fields) {
        const field = item.technical === 'field_readback' && recoverableField.exec(item.field)?.[1];
        if (!field) continue;
        const prior = job.recoveries?.[field];
        const outcome = prior && (prior === 'retry_form' ? 'still_blocked' : prior);
        job.technicalBlocker = { field, reason: 'field_readback', ...(outcome ? { outcome } : {}) };
        break;
      }
    }
    if (job.technicalBlocker) {
      job.message = recoveryMessages[job.technicalBlocker.outcome] || '官网未保留教育字段，正在处理回读错误。';
      if (task.agentEnabled && !job.technicalBlocker.outcome)
        setGate(job, { phase: 'technical' }, job.technicalBlocker.field);
    }
  }
  function startFill(task, job) {
    const { tabId, documentId } = job;
    filling.add(tabId);
    const perform = async () => {
      let result, error;
      try {
        const results = await browser.scripting.executeScript({ target: { tabId, documentIds: [documentId] },
          func: fillOfficialApplication, args: [{ taskId: task.taskId, jobId: job.jobId, editRevision: job.editRevision,
            structureKey: job.structureKey, target: job.target, profile: task.profile, expiresAt: task.expiresAt }] });
        result = results.find(item => item.documentId === documentId)?.result;
      } catch (failure) {
        error = failure;
      }
      return serial(async () => {
        const tasks = await read();
        const current = tasks.find(item => item.taskId === task.taskId && item.ownerTabId === task.ownerTabId);
        const entry = current?.jobs.find(item => item.jobId === job.jobId && item.tabId === tabId && item.documentId === documentId);
        if (current?.state !== 'running' || !entry || entry.editRevision !== job.editRevision || TERMINAL.has(entry.state) || interrupted.has(task.taskId)) return false;
        if (now() >= current.expiresAt) {
          await cancelTask(current, '任务已过期或发起页面已关闭。');
        } else {
          try {
            if (error) throw error;
            applyFillResult(current, entry, result);
          } catch { requestNavigation(current, entry, 'read_error'); }
          finishTask(current);
        }
        await write(tasks);
        return TERMINAL.has(entry.state);
      });
    };
    void perform().then(complete => {
      filling.delete(tabId);
      if (complete || task.backgroundAgent) void tick().catch(() => {});
    }, () => filling.delete(tabId));
  }
  async function reviewNativeFields(task, job, documentId, address) {
    job.state = 'needs_attention';
    job.message = '正在核对官网表单的必填项。';
    await inspectCard(task, job);
    if (job.prompt || job.state !== 'needs_attention' || job.observerDocument !== documentId) return;
    const [review] = await browser.scripting.executeScript({ target: { tabId: job.tabId, documentIds: [documentId] },
      func: applicationPageInteraction, args: [{ taskId: task.taskId, jobId: job.jobId, address, phase: 'native_review' }] }).catch(() => []);
    const verified = review?.result?.verified;
    if (review?.documentId === documentId && Number.isInteger(verified) && verified > 0) {
      job.state = 'filled'; job.documentId = documentId;
      job.message = '已核对官网必填项，正在准备提交确认。';
      setGate(job, { phase: 'review', verified: Math.min(99, verified) }, documentId);
    } else {
      job.message = '可在官网补充或调整表单，也可以从当前页面继续填写。';
    }
  }
  async function observe(task, job, hasSlot) {
    try {
      if (interrupted.has(task.taskId)) return;
      if (job.nextReadAt > now()) return;
      delete job.nextReadAt;
      if (task.backgroundAgent && job.tabId) {
        const tab = await browser.tabs.get(job.tabId);
        const url = tab.pendingUrl || tab.url;
        if (job.observedAddress && url !== job.observedAddress) {
          delete job.agentGate; delete job.approvedDocument; clearCard(job);
          delete job.observerDocument; delete job.editRevision;
        }
        job.observedAddress = url;
        if (tab.status === 'complete' && !tab.pendingUrl &&
          (allowedPage(job, url, 'login') || isOfficialJobEntry(url, job.target))) await bindObserver(task, job, url);
      }
      const gate = currentGate(job);
      const navigation = gate?.evidence.phase === 'navigation' ? gate : undefined;
      if (navigation && !navigation.result) return;
      const retryDetail = navigation?.evidence.reason === 'job_detail' &&
        navigation.result?.action === (task.backgroundAgent ? 'enter_form' : 'retry_read');
      if (navigation) delete job.agentGate;
      if (!job.tabId) {
        if (task.backgroundAgent && gate?.result?.action !== 'open_job') {
          setGate(job, { phase: 'start' }, 'start'); return;
        }
        if (!hasSlot(job)) return;
        const opened = await browser.tabs.create({ url: job.target.url, active: false,
          openerTabId: task.ownerTabId, windowId: task.windowId });
        job.tabId = opened.id;
        job.state = 'opening';
        job.message = '正在打开官网申请表。';
        return;
      }
      const tab = await browser.tabs.get(job.tabId);
      if (Boolean(tab.incognito) !== task.incognito) throw new Error('浏览器窗口身份已改变。');
      const address = tab.pendingUrl || tab.url || '';
      if (isOfficialLogin(address, job.target)) {
        delete job.waitingForSlot;
        if (job.state !== 'waiting_login' || !job.message) job.message = WAITING_LOGIN;
        job.state = 'waiting_login';
        delete job.navigationWaitingSince;
        delete job.formWaitingSince;
        return;
      }
      if ((!address && job.state === 'opening') || address === 'about:blank' || tab.pendingUrl || tab.status !== 'complete') {
        job.navigationWaitingSince ??= now();
        if (now() - job.navigationWaitingSince >= READ_WINDOW_MS) requestNavigation(task, job, 'loading_timeout');
        else if (retryDetail) job.agentGate = navigation;
        return;
      }
      delete job.navigationWaitingSince;
      if (task.interactive && job.state === 'waiting_login' && matchesOfficialDestination(address, job.target)) {
        await inspectCard(task, job);
        if (job.prompt) { delete job.waitingForSlot; return; }
      }
      if (!matchesOfficialDestination(address, job.target)) {
        if (isOfficialJobEntry(address, job.target)) {
          const receiptRead = job.target.system === 'feishu' ? await readOfficialReceipt(job, address, true, job.title) : undefined;
          if (receiptRead === 'confirmed') return 'job_detail';
          if (task.agentEnabled && !retryDetail) return requestNavigation(task, job, 'job_detail', receiptRead);
          if (!task.agentEnabled && (job.readRetries || 0) >= MAX_READ_RETRIES) return retryRead(job);
          if (!hasSlot(job)) {
            if (retryDetail) job.agentGate = navigation;
            job.waitingForSlot = true; job.message = '等待官网填写名额。'; return;
          }
          delete job.waitingForSlot;
          if (!task.agentEnabled) retryRead(job);
          job.state = 'opening'; job.message = '正在进入该岗位的官网申请表。';
          if (task.backgroundAgent && retryDetail) {
            const [entry] = await browser.scripting.executeScript({ target: { tabId: job.tabId, documentIds: [job.observerDocument] },
              func: applicationPageInteraction, args: [{ taskId: task.taskId, jobId: job.jobId, address, phase: 'entry', entryAddress: job.target.url }] });
            if (!entry?.result) return requestNavigation(task, job, 'job_detail', receiptRead);
            // Allow the employer's handler to navigate or open a dialog before inspecting the same detail again.
            job.nextReadAt = now() + 1800;
            setTimeout(() => void tick().catch(() => {}), 1800);
          } else await browser.tabs.update(job.tabId, { url: job.target.url });
          return;
        }
        // An incomplete same-origin redirect can briefly have no job identifier.
        // Never pass profile fields until the live document proves its exact target.
        if (new URL(address).origin === job.target.origin) {
          let namedJob;
          try { namedJob = officialDestination(address); } catch { /* Intermediate URL. */ }
          if (!namedJob) return requestNavigation(task, job, 'intermediate_redirect');
        }
        throw new Error(WRONG_DESTINATION);
      }
      if (!hasSlot(job)) { job.waitingForSlot = true; job.message = '等待官网填写名额。'; return; }
      const probe = (await browser.scripting.executeScript({ target: { tabId: job.tabId },
        func: matchesOfficialDestination, args: [null, job.target] }))[0];
      if (!probe?.result || !probe.documentId) throw new Error('document');
      if (task.agentEnabled && job.approvedDocument !== probe.documentId) {
        if (job.agentGate?.evidence.phase === 'form' && job.agentGate.key === probe.documentId) return;
        const [inspection] = await browser.scripting.executeScript({ target: { tabId: job.tabId, documentIds: [probe.documentId] },
          func: fillOfficialApplication, args: [{ taskId: task.taskId, target: job.target, expiresAt: task.expiresAt, inspectOnly: true }] });
        if (inspection?.documentId !== probe.documentId) throw new Error('document');
        if (inspection.result?.state === 'inspection') {
          clearCard(job);
          delete job.waitingForSlot;
          job.state = 'waiting_form';
          job.message = '主模型正在判断官网表单的下一步。';
          const resumeSections = inspection.result.experienceSections?.filter(kind =>
            task.profile?.experiences?.some(record => record.kind === kind));
          setGate(job, { ...inspection.result.evidence, ...(job.section && { section: job.section }),
            ...(resumeSections?.length && { resumeSections }) }, probe.documentId);
        } else if (task.backgroundAgent && inspection.result?.state === 'waiting_form' && job.observerDocument === probe.documentId) {
          delete job.waitingForSlot;
          if (job.nativeFieldsDocument === probe.documentId) {
            await reviewNativeFields(task, job, probe.documentId, address);
            return;
          }
          const [structure] = await browser.scripting.executeScript({ target: { tabId: job.tabId, documentIds: [probe.documentId] },
            func: applicationPageInteraction, args: [{ taskId: task.taskId, jobId: job.jobId, address, phase: 'inspect' }] });
          if (structure?.result?.editableFields) requestNavigation(task, job, 'form_unrecognized');
          else applyFillResult(task, job, inspection.result);
        } else {
          job.documentId = probe.documentId;
          applyFillResult(task, job, inspection.result);
        }
        return;
      }
      // A retry in the same document keeps its last waiting state visible.
      if (job.state === 'opening' || job.waitingForSlot || job.documentId !== probe.documentId) {
        delete job.waitingForSlot;
        job.state = 'filling';
        job.message = '正在填写官网申请表。';
      }
      job.documentId = probe.documentId;
      return true;
    } catch (error) {
      if (task.backgroundAgent && canFollow(job) && (error?.message === WRONG_DESTINATION || error?.message?.startsWith('No tab with id'))) {
        await moveToPage(task, job);
      } else if (error?.message === WRONG_DESTINATION || error?.message?.startsWith('No tab with id') ||
        error?.message === '浏览器窗口身份已改变。') failJob(job, error);
      else requestNavigation(task, job, 'read_error');
    }
  }
  async function tickTasks(tasks) {
    const runnable = [];
    const waiting = [];
    const occupied = new Set(filling);
    const hasSlot = job => {
      const key = job.tabId ?? job;
      if (occupied.has(key)) return true;
      if (occupied.size >= CONCURRENCY) return false;
      occupied.add(key);
      return true;
    };
    for (const task of tasks) {
      if (task.state !== 'running') continue;
      if (interrupted.has(task.taskId) || now() >= task.expiresAt || !await ownerAlive(task)) {
        await cancelTask(task, interrupted.has(task.taskId) ? '填写已停止。' : '任务已过期或发起页面已关闭。');
        continue;
      }
      if (task.backgroundAgent && (!task.lastWorkerAt || now() - task.lastWorkerAt >= OBSERVATION_INTERVAL_MS))
        task.lastWorkerAt = now();
      for (const job of task.jobs) {
        if (job.awaitingPage || TERMINAL.has(job.state)) continue;
        if (!job.tabId) waiting.push({ task, job });
        else {
          if (!task.interactive || (job.state !== 'waiting_login' && !job.waitingForSlot)) occupied.add(job.tabId);
          if (!filling.has(job.tabId)) runnable.push({ task, job });
        }
      }
    }
    runnable.push(...waiting.slice(0, Math.max(0, CONCURRENCY - occupied.size)));
    const ready = await Promise.all(runnable.map(({ task, job }) => observe(task, job, hasSlot)));
    for (const task of tasks) {
      if (task.state === 'running') {
        if (interrupted.has(task.taskId)) await cancelTask(task, '填写已停止。');
        else if (now() < task.expiresAt) {
          const existing = runnable.flatMap((entry, index) =>
            entry.task === task && ready[index] === 'job_detail' ? [entry.job] : []);
          await recordOfficialSubmissions(task, existing, 'job_detail');
        }
      }
      finishTask(task);
    }
    await write(tasks.filter(task => now() < task.expiresAt));
    for (const [index, { task, job }] of runnable.entries()) {
      if (ready[index] === true && filling.size < CONCURRENCY && task.state === 'running' && !interrupted.has(task.taskId) && now() < task.expiresAt) startFill(task, job);
    }
  }
  async function readOfficialReceipt(job, address, detail, positionTitle) {
    const [probe] = await browser.scripting.executeScript({
      target: { tabId: job.tabId }, func: officialSubmissionVisible, args: [address, detail, positionTitle ?? '', !!job.pendingSubmission],
    }).catch(() => []);
    if (typeof probe?.result === 'boolean' || probe?.result === 'rejected') {
      if (!job.lastObservedAt || now() - job.lastObservedAt >= OBSERVATION_INTERVAL_MS) job.lastObservedAt = now();
      if (probe.result === 'rejected') { job.pageIssue = 'submission_rejected'; return 'not_visible'; }
      if (probe.result === true) { delete job.pageIssue; return 'confirmed'; }
    }
    return probe?.result === false ? 'not_visible' : 'unavailable';
  }
  async function recordOfficialSubmissions(task, jobs, receiptSource) {
    if (!jobs.length) return;
    const ids = jobs.map(job => job.jobId).filter(id => CATALOG_ID.test(id));
    if (ids.length) {
      const key = RECEIPTS + localUserScope({ url: task.ownerOrigin, tab: { incognito: task.incognito } }, task.ownerId);
      const saved = (await browser.storage.local.get(key))[key] || [];
      await browser.storage.local.set({ [key]: [...new Set([...saved, ...ids])].slice(-10_000) });
    }
    for (const job of jobs) {
      job.state = 'submitted';
      delete job.pendingSubmission;
      delete job.technicalBlocker;
      delete job.recheckingBlocker;
      delete job.waitingForSlot;
      delete job.agentGate;
      clearCard(job);
      if (receiptSource) job.receiptSource = receiptSource;
      job.message = receiptSource === 'job_detail' ? '官网显示该岗位已有投递记录。' : '官网已确认该岗位投递成功。';
    }
  }
  async function refreshSubmissions(tasks) {
    for (const task of tasks) {
      const watching = task.jobs.filter(job => watchesSubmission(task, job));
      if (now() >= task.expiresAt || !watching.length || !await ownerAlive(task)) continue;
      const submitted = await Promise.all(watching.map(async job => {
        const tab = await browser.tabs.get(job.tabId).catch(() => null);
        if (!tab || Boolean(tab.incognito) !== task.incognito) return null;
        if (tab.pendingUrl || tab.status !== 'complete' || !tab.url) return null;
        const form = matchesOfficialDestination(tab.url, job.target);
        const detail = !form && isOfficialJobEntry(tab.url, job.target);
        if (!form && !detail) {
          await checkDetailAfterRedirect(task, job, tab);
          return null;
        }
        const feishuDetail = detail && job.target.system === 'feishu';
        const previousApplication = feishuDetail && currentGate(job)?.evidence.phase === 'navigation';
        if (!previousApplication && await readOfficialReceipt(job, tab.url, detail) === 'confirmed') return { job };
        if (!feishuDetail || await readOfficialReceipt(job, tab.url, true, job.title) !== 'confirmed') return null;
        return { job, previousApplication };
      }));
      const jobs = submitted.filter(Boolean);
      if (task.state !== 'cancelled' && interrupted.has(task.taskId)) continue;
      await recordOfficialSubmissions(task, jobs.filter(item => !item.previousApplication).map(item => item.job));
      await recordOfficialSubmissions(task, jobs.filter(item => item.previousApplication).map(item => item.job), 'job_detail');
    }
  }
  async function checkDetailAfterRedirect(task, job, tab) {
    const gate = currentGate(job);
    if (task.state === 'cancelled' || interrupted.has(task.taskId) || job.pendingSubmission ||
      job.target.system !== 'feishu' || job.detailCheckedAfterRedirect ||
      gate?.evidence.phase !== 'navigation' || gate.evidence.reason !== 'intermediate_redirect' ||
      gate.result?.action !== 'manual') return;
    const address = new URL(tab.url);
    if (address.origin !== job.target.origin || address.username || address.password ||
      address.pathname.replace(/\/$/, '') === `/${job.target.site}/login`) return;
    try { officialDestination(address.href); return; } catch { /* Same-site intermediate page. */ }
    const detail = `${job.target.origin}/${job.target.site}/position/${job.target.jobId}/detail`;
    const latest = await browser.tabs.get(job.tabId).catch(() => null);
    if (latest?.url !== tab.url || latest.pendingUrl || interrupted.has(task.taskId)) return;
    job.detailCheckedAfterRedirect = true;
    await browser.tabs.update(job.tabId, { url: detail }).catch(() => {});
  }
  async function advance(tasks) {
    await refreshSubmissions(tasks);
    await tickTasks(tasks);
    const active = tasks.filter(task => task.backgroundAgent && task.state === 'running' && now() < task.expiresAt);
    if (active.length) {
      await Promise.all(active.flatMap(task => task.jobs.filter(job => ['waiting_login', 'filled', 'needs_attention'].includes(job.state))
        .map(async job => {
          try { await inspectCard(task, job); }
          catch { job.pageIssue = 'read_error'; clearCard(job); }
        })));
      await write(tasks.filter(task => now() < task.expiresAt));
    }
  }
  function allowedPage(job, address, phase) {
    if (matchesOfficialDestination(address, job.target)) return true;
    if (phase !== 'login' || !isOfficialLogin(address, job.target)) return false;
    // Moka shares one origin across companies. Generic account pages require manual login.
    if (job.target.system && job.target.system !== 'moka') return true;
    const url = new URL(address);
    if (url.pathname.replace(/\/$/, '') !== job.target.pathname) return false;
    try {
      const route = decodeURIComponent(url.hash + url.search);
      const references = [...route.matchAll(/(?:\/job\/|[?&]jobId=)([\w-]+)/gi)];
      return references.every(match => match[1].toLowerCase() === job.target.jobId);
    } catch { return false; }
  }
  async function bindObserver(task, job, address) {
    const [probe] = await browser.scripting.executeScript({ target: { tabId: job.tabId, frameIds: [0] },
      func: installApplicationObserver, args: [{ taskId: task.taskId, jobId: job.jobId, address }] }).catch(() => []);
    if (!probe?.documentId || !Number.isSafeInteger(probe.result?.editRevision)) throw new Error('document');
    if (!job.lastObservedAt || now() - job.lastObservedAt >= OBSERVATION_INTERVAL_MS) job.lastObservedAt = now();
    delete job.pageIssue;
    const changedPlan = job.structureKey !== probe.result.structureKey &&
      ['form','review','navigation'].includes(currentGate(job)?.evidence.phase);
    if (job.observerDocument && (job.observerDocument !== probe.documentId || job.editRevision !== probe.result.editRevision || changedPlan)) {
      clearCard(job); delete job.approvedDocument;
      if (job.state !== 'waiting_login' || job.observerDocument !== probe.documentId) delete job.agentGate;
      if (['filled', 'needs_attention'].includes(job.state) && !job.pendingSubmission) {
        job.state = 'waiting_form'; job.waitingForSlot = true; delete job.technicalBlocker;
      }
    }
    job.observerDocument = probe.documentId;
    job.editRevision = probe.result.editRevision;
    job.structureKey = probe.result.structureKey;
    job.section = probe.result.section;
    await observeMaterialSections(browser, task, job, address, probe.documentId, job.structureKey);
  }
  function clearContact(job) {
    if (job.message === contactMessages[job.contactStatus]) job.message = WAITING_LOGIN;
    delete job.contactStatus; delete job.contactVerifiedAt; delete job.contactDocument;
  }
  async function inspectCard(task, job) {
    if (!job.tabId || job.pendingSubmission || task.state === 'cancelled') return clearCard(job);
    const phase = { waiting_login: 'login', needs_attention: 'fields', filled: 'submit' }[job.state];
    if (!phase) return clearCard(job);
    const tab = await browser.tabs.get(job.tabId).catch(() => null);
    if (!tab || tab.pendingUrl || tab.status !== 'complete') return clearCard(job);
    if (task.backgroundAgent && job.state === 'needs_attention' && canFollow(job) &&
      job.agentGate?.evidence.phase === 'navigation' && job.agentGate.result?.action === 'manual' &&
      job.observedAddress && tab.url !== job.observedAddress && identifiesJob(tab.url, job.target)) {
      delete job.agentGate; delete job.nextReadAt;
      job.readRetries = 0;
      job.state = 'opening'; job.message = '已回到所选岗位，正在重新读取官网。';
      return clearCard(job);
    }
    if (!allowedPage(job, tab.url, phase)) {
      if (task.backgroundAgent && !job.pendingSubmission && ['filled','needs_attention'].includes(job.state) &&
        (isOfficialLogin(tab.url, job.target) || isOfficialJobEntry(tab.url, job.target)) &&
        !(tab.url === job.observedAddress && currentGate(job)?.result?.action === 'manual')) {
        job.state = 'opening'; delete job.agentGate; delete job.approvedDocument;
      }
      return clearCard(job);
    }
    const savedPreparation = currentGate(job)?.result;
    const bindLogin = phase === 'login' && (Boolean(job.contactScope) ||
      savedPreparation?.source === 'main' && savedPreparation.action === 'prepare_verification');
    if (task.backgroundAgent || bindLogin) {
      await bindObserver(task, job, tab.url);
      if (job.state === 'waiting_form') return clearCard(job);
    }
    const gate = currentGate(job);
    if (task.backgroundAgent && phase === 'submit' && gate?.result?.action !== 'prepare_confirmation') return clearCard(job);
    if (gate && (gate.result?.action === 'manual' ||
      gate.evidence.phase === 'review' && gate.result?.action !== 'prepare_confirmation') && phase !== 'login') return clearCard(job);
    const [probe] = await browser.scripting.executeScript({ target: { tabId: job.tabId,
      ...((task.backgroundAgent || bindLogin) && { documentIds: [job.observerDocument] }) },
      func: applicationPageInteraction, args: [{ taskId: task.taskId, jobId: job.jobId, address: tab.url, phase,
        discoverFields: Boolean(job.nativeFieldsDocument && job.nativeFieldsDocument === job.observerDocument) }] }).catch(() => []);
    if (!probe?.documentId || !probe.result?.kind) {
      if (phase === 'login') clearContact(job);
      return clearCard(job);
    }
    if (phase === 'login' && task.agentEnabled) {
      const { channel, countryCode, needsConsent, stage } = probe.result;
      const evidence = { phase: 'verification', ...(channel && { channel }), ...(countryCode && { countryCode }),
        ...(needsConsent && { needsConsent }), ...(task.backgroundAgent && stage && { stage }) };
      const gateKey = task.backgroundAgent ? JSON.stringify([probe.documentId, evidence]) :
        channel ? probe.documentId + ':' + channel : probe.documentId;
      const scope = JSON.stringify([probe.documentId, tab.url, channel]);
      // Older workers stored the model's permission only in the verification gate.
      // Its original key binds the decision to this document and channel.
      if (stage === 'ready' && channel && gate?.evidence.phase === 'verification' && gate.evidence.channel === channel &&
        (!gate.evidence.stage || gate.evidence.stage === 'ready') && gate.result?.source === 'main' &&
        gate.result.action === 'prepare_verification' && (job.promptAddress === tab.url || job.observedAddress === tab.url)) {
        if (task.backgroundAgent ? gate.key?.startsWith('[' + JSON.stringify(probe.documentId) + ',') :
            gate.key === probe.documentId + ':' + channel)
          job.contactScope = scope;
      }
      if ((task.backgroundAgent && job.contactAuthorized || job.contactScope === scope) && stage === 'ready') {
        if (job.agentGate?.evidence.phase === 'verification') delete job.agentGate;
        if (interrupted.has(task.taskId) || now() >= task.expiresAt || probe.documentId !== job.observerDocument) return clearCard(job);
        if (!channel) clearContact(job);
        else {
          const [result] = await browser.scripting.executeScript({ target: { tabId: job.tabId, documentIds: [probe.documentId] },
            func: applicationPageInteraction, args: [{ taskId: task.taskId, jobId: job.jobId, address: tab.url,
              phase, expected: probe.result, action: 'prepare_contact',
              ...(channel === 'phone' ? { phone: task.profile?.phone } : { email: task.profile?.email }) }] }).catch(() => []);
          const outcome = result?.documentId === probe.documentId && Object.hasOwn(contactMessages, result.result)
            ? result.result : 'unconfirmed';
          const changed = job.contactStatus !== outcome || job.contactDocument !== probe.documentId;
          if (outcome !== 'verified') delete job.contactVerifiedAt;
          else if (changed) job.contactVerifiedAt = now();
          if (changed || job.message === WAITING_LOGIN) job.message = contactMessages[outcome];
          job.contactStatus = outcome;
          job.contactDocument = probe.documentId;
        }
      } else {
        clearContact(job);
        setGate(job, evidence, gateKey);
        if (task.backgroundAgent && stage && stage !== 'ready') job.message = probe.result.label;
      }
    }
    const key = JSON.stringify([probe.documentId, tab.url, probe.result]);
    if (job.promptKey !== key) {
      delete job.drafts;
      job.prompt = { ...probe.result, id: crypto.randomUUID(), origin: job.target.origin };
      job.promptKey = key; job.promptDocument = probe.documentId; job.promptAddress = tab.url;
    }
  }
  function clearCard(job) {
    delete job.drafts; delete job.prompt; delete job.promptKey; delete job.promptDocument; delete job.promptAddress;
  }
  async function acceptBackgroundResult(taskId, jobId, input) {
    let changed = false;
    await serial(async () => {
      const tasks = await read();
      const task = tasks.find(item => item.taskId === taskId && item.backgroundAgent);
      const job = task?.jobs.find(item => item.jobId === jobId);
      if (!job || task.state !== 'running' || interrupted.has(taskId) || now() >= task.expiresAt || !await ownerAlive(task)) return;
      if (job.tabId && job.observerDocument) {
        const tab = await browser.tabs.get(job.tabId).catch(() => null);
        if (!tab || tab.pendingUrl || tab.url !== job.observedAddress) { changed = true; return; }
        await bindObserver(task, job, tab.url);
        if (job.state === 'waiting_login') await inspectCard(task, job);
      }
      const forField = ['drafts', 'fill_matches'].includes(input.action) || (input.action === 'reconnecting' && job.prompt?.id === input.promptId);
      const expectedId = forField ? job.prompt?.id : currentGate(job)?.id;
      if (input.promptId !== expectedId) { await write(tasks); changed = true; return; }
      if (input.action === 'reconnecting') {
        if (!job.reconnecting) { job.reconnecting = true; job.message = '正在重连主模型，已保留当前岗位进度。'; await write(tasks); }
        return;
      }
      if (input.action === 'drafts') {
        delete job.reconnecting;
        if (job.message === '正在重连主模型，已保留当前岗位进度。') job.message = '请核对官网待填字段。';
        job.drafts = { promptId: input.promptId, answers: input.answers };
        await write(tasks); return;
      }
      delete job.reconnecting;
      await respond(tasks, task, { ...input, jobId, fromRunner: true });
      changed = true;
    });
    if (changed) await tick();
  }

  // A notification carries no values or commands. Re-inspect the bound document
  // with the extension before using the new observation for any action.
  function pageChanged(sender, input) {
    return serial(async () => {
      const tasks = await read();
      const task = tasks.find(item => item.backgroundAgent && item.taskId === input.taskId && item.state === 'running');
      const job = task?.jobs.find(item => item.jobId === input.jobId && item.tabId === sender.tab?.id);
      if (!job || !sender.documentId || sender.frameId !== 0 || sender.documentId !== job.observerDocument ||
        sender.url !== job.observedAddress || Boolean(sender.tab.incognito) !== task.incognito ||
        !['user_edited', 'page_changed'].includes(input.reason) || interrupted.has(task.taskId) || now() >= task.expiresAt ||
        !(allowedPage(job, sender.url, 'login') || isOfficialJobEntry(sender.url, job.target)) ||
        ['submitted', 'cancelled', 'failed'].includes(job.state)) return;
      const wasNavigation = job.agentGate?.evidence.phase === 'navigation';
      if (!job.pendingSubmission && wasNavigation) {
        delete job.agentGate; delete job.nextReadAt;
        if (job.state === 'needs_attention') job.state = 'waiting_form';
      }
      if (!job.pendingSubmission && matchesOfficialDestination(sender.url, job.target) &&
        (job.state === 'filled' || job.state === 'needs_attention' || job.state === 'waiting_form' && job.agentGate?.evidence.phase === 'form' ||
          input.reason === 'user_edited' && job.state === 'filling')) {
        clearCard(job); delete job.agentGate; delete job.approvedDocument; delete job.technicalBlocker;
        job.state = 'waiting_form'; job.waitingForSlot = true;
      }
      await advance(tasks);
    });
  }
  async function applyAgentDecision(tasks, task, job, input) {
    const gate = currentGate(job);
    if (!task.agentEnabled || gate?.id !== input.promptId || !gate) throw new Error('岗位步骤已变化，请重新读取进度。');
    if (gate.result) return;
    const result = input.result;
    const actions = { start: 'open_job', form: gate.evidence.supported ? 'fill' : 'manual', verification: 'await_user',
      technical: 'use_auxiliary', review: 'prepare_confirmation',
      navigation: (job.readRetries || 0) < MAX_READ_RETRIES ? 'retry_read' : 'manual' };
    const navigation = gate.evidence.phase === 'navigation' && task.backgroundAgent && (job.readRetries || 0) < MAX_READ_RETRIES;
    const inspecting = navigation && !gate.evidence.page && result?.action === 'inspect_page';
    const entering = navigation && gate.evidence.reason === 'job_detail' && gate.evidence.page?.hasApplicationEntry &&
      !gate.evidence.page.hasDialog && !gate.evidence.page.hasLogin && !gate.evidence.page.editableFields &&
      gate.evidence.receiptRead !== 'unavailable' && result?.action === 'enter_form';
    const readingFields = navigation && gate.evidence.reason === 'form_unrecognized' && gate.evidence.page?.editableFields > 0 &&
      !gate.evidence.page.hasDialog && !gate.evidence.page.hasLogin && result?.action === 'read_fields';
    if (!['main', 'rules'].includes(result?.source) || task.backgroundAgent && result.source !== 'main' ||
      (result.action !== 'manual' && result.action !== actions[gate.evidence.phase] && !inspecting && !entering && !readingFields &&
        !(result.action === 'prepare_verification' && gate.evidence.phase === 'verification' && gate.evidence.channel)) ||
      (result.action === 'use_auxiliary' && result.source !== 'main')) throw new Error('主模型动作与当前岗位步骤不匹配。');
    delete job.reconnecting;
    if (inspecting) {
      const tab = await browser.tabs.get(job.tabId);
      const address = tab.url;
      if (tab.pendingUrl || !address || address !== job.observedAddress) return;
      let page;
      if (allowedPage(job, address, 'login') || isOfficialJobEntry(address, job.target)) {
        const [readback] = await browser.scripting.executeScript({ target: { tabId: job.tabId, documentIds: [job.observerDocument] },
          func: applicationPageInteraction, args: [{ taskId: task.taskId, jobId: job.jobId, address, phase: 'inspect', entryAddress: job.target.url }] });
        page = readback?.result;
      }
      if (page) {
        const evidence = { ...gate.evidence, page };
        setGate(job, evidence, JSON.stringify(evidence));
      } else {
        retryRead(job); delete job.agentGate;
      }
      await write(tasks); return;
    }
    gate.result = { action: result.action, source: result.source };
    if (task.backgroundAgent && gate.evidence.phase === 'start' && result.action === 'open_job' && result.source === 'main')
      job.contactAuthorized = true;
    if (readingFields && matchesOfficialDestination(job.observedAddress, job.target)) {
      job.nativeFieldsDocument = job.observerDocument;
      await reviewNativeFields(task, job, job.observerDocument, job.observedAddress);
    }
    if (entering) job.readRetries = (job.readRetries || 0) + 1;
    if (result.action === 'manual') {
      if (['form', 'start'].includes(gate.evidence.phase)) job.state = 'needs_attention';
      if (gate.evidence.phase === 'technical') job.technicalBlocker.outcome = 'manual';
      job.message = '需要在官网核对当前步骤。';
      if (gate.evidence.phase === 'navigation') {
        job.state = 'needs_attention';
        job.message = gate.evidence.reason === 'job_detail'
          ? '官网返回同一岗位详情，暂时无法确认投递状态。请在官网核对。'
          : gate.evidence.reason === 'intermediate_redirect' ? '官网跳转后未能匹配所选岗位。回到该岗位的申请页后会继续。'
          : '暂时无法确认官网表单。请在官网核对。';
      }
      clearCard(job);
    }
    if (result.action === 'fill') job.approvedDocument = gate.key;
    if (result.action === 'retry_read') {
      retryRead(job);
      if (task.backgroundAgent && job.nextReadAt) setTimeout(() => void tick().catch(() => {}), Math.max(0, job.nextReadAt - now()));
    }
    if (result.action === 'prepare_verification' && result.source === 'main') {
      await inspectCard(task, job);
    } else if (result.action === 'prepare_verification') {
      const { prompt, promptAddress: address, promptDocument: documentId } = job;
      if (prompt?.kind === 'verification' && documentId && allowedPage(job, address, 'login')) {
        const [prepared] = await browser.scripting.executeScript({ target: { tabId: job.tabId, documentIds: [documentId] },
          func: applicationPageInteraction, args: [{ taskId: task.taskId, jobId: job.jobId, address, phase: 'login', expected: prompt,
            action: 'prepare_verification', phone: task.profile?.phone, email: task.profile?.email }] }).catch(() => []);
        if (prepared?.result === true) job.message = '已准备官网登录信息。';
        else if (Object.hasOwn(verificationMessages, prepared?.result)) job.message = verificationMessages[prepared.result];
        await inspectCard(task, job);
      }
    }
    await write(tasks);
  }
  async function applyRecovery(tasks, task, job, input) {
    const blocker = job.technicalBlocker;
    if (job.recoveries && Object.hasOwn(job.recoveries, input.blocker?.field)) return;
    if (task.state !== 'running' || interrupted.has(task.taskId) || job.state !== 'needs_attention' ||
      job.pendingSubmission || !blocker || blocker.field !== input.blocker?.field || blocker.reason !== input.blocker?.reason ||
      (task.agentEnabled && currentGate(job)?.result?.action !== 'use_auxiliary'))
      throw new Error('技术卡点已变化，请重新读取岗位。');
    const { outcome, attempted } = input;
    if (typeof attempted !== 'boolean' || (outcome !== 'retry_form' && !Object.hasOwn(recoveryMessages, outcome)) ||
      (outcome === 'retry_form' && !attempted)) throw new Error('辅助结果无效。');
    job.recoveries ??= {};
    job.recoveries[blocker.field] = outcome;
    if (attempted) job.auxiliaryAttempted = true;
    if (outcome === 'retry_form') {
      job.recheckingBlocker = blocker;
      delete job.technicalBlocker;
      clearCard(job);
      job.state = 'waiting_form'; job.waitingForSlot = true;
      job.message = '辅助模型建议重新核对，等待原岗位的填写名额。';
    } else {
      blocker.outcome = outcome;
      job.message = recoveryMessages[outcome];
    }
    await write(tasks);
  }
  async function respond(tasks, task, input) {
    const job = task.jobs.find(item => item.jobId === input.jobId);
    if (!task.interactive || !job || task.state === 'cancelled' || now() >= task.expiresAt || !await ownerAlive(task))
      throw new Error('此投递任务已结束。');
    if (input.action === 'fill_material' || input.action === 'omit_material') {
      if (input.fromRunner || filling.has(job.tabId) || interrupted.has(task.taskId)) throw new Error('请等当前字段核验完成后再填写资料。');
      await refreshSubmissions([task]);
      if (await fillSelectedMaterial(browser, task, job, input)) {
        clearCard(job); delete job.agentGate; delete job.approvedDocument;
        job.state = 'waiting_form'; job.waitingForSlot = true;
      }
      await write(tasks);
      return;
    }
    if (['continue_job', 'refill_job', 'skip_job'].includes(input.action)) {
      if (!task.backgroundAgent || input.promptId !== job.jobId) throw new Error('岗位或任务已变化，请重新读取。');
      await refreshSubmissions([task]);
      await write(tasks);
      if (task.state !== 'running' || ['submitted', 'failed', 'cancelled'].includes(job.state) || job.pendingSubmission || job.receiptUnavailable)
        throw new Error('该岗位当前无法执行这项操作，请核对官网进度。');
      if (input.action === 'skip_job') {
        await stopDocument(task, job);
        clearCard(job); delete job.agentGate; delete job.technicalBlocker; delete job.reconnecting;
        job.state = 'cancelled'; job.message = '已跳过此岗位。'; finishTask(task); await write(tasks); return;
      }
      if (job.awaitingPage) {
        delete job.awaitingPage;
        job.state = 'queued'; job.message = '正在重新打开这个岗位的官网。';
        await write(tasks);
        return;
      }
      const gate = currentGate(job);
      if (input.resumeFacts && input.action === 'continue_job') {
        const { resumeId, revision } = input.resumeFacts;
        if (resumeId !== task.resumeId || revision !== task.revision || !task.profile) throw new Error('投递任务的简历版本已变化。');
        Object.assign(task.profile, experienceFacts(input.resumeFacts));
      }
      if (input.experienceMatch && input.action === 'continue_job') {
        const { siteName, sourceName } = input.experienceMatch;
        if (job.state !== 'needs_attention' || !job.fields.some(field => field.siteName === siteName) ||
          !task.profile.experiences?.some(row => row.kind !== 'project' && row.name === sourceName)) throw new Error('官网或简历经历已变化，请重新核对。');
        const matches = (task.profile.experienceMatches ?? []).filter(match => match.jobId !== job.jobId || match.siteName !== siteName);
        task.profile.experienceMatches = [...matches, { jobId: job.jobId, siteName, sourceName }];
      }
      const review = job.state === 'needs_attention' && !job.prompt && !job.actionUnconfirmed &&
        (!gate || gate.result?.action === 'manual' || gate.result?.action === 'read_fields' || job.technicalBlocker?.outcome) &&
        (!job.technicalBlocker || job.technicalBlocker.outcome);
      const refill = input.action === 'refill_job' && job.state !== 'waiting_login' || review;
      if (refill && filling.has(job.tabId)) throw new Error('官网正在写入这一轮的字段，请等回读完成后再重新填写。');
      if (refill) {
        clearCard(job); delete job.approvedDocument; delete job.technicalBlocker; delete job.nativeFieldsDocument;
        delete job.agentGate; delete job.nextReadAt; delete job.formWaitingSince; delete job.navigationWaitingSince;
        job.readRetries = 0; job.state = job.tabId ? 'waiting_form' : 'queued';
        job.message = '正在重新读取岗位和当前表单。';
        job.waitingForSlot = Boolean(job.tabId);
      }
      if (job.state === 'waiting_login' || job.state === 'needs_attention' || job.state === 'filled')
        await inspectCard(task, job);
      await write(tasks);
      return;
    }
    if (task.backgroundAgent && ['agent_decision', 'recover', 'fill_matches'].includes(input.action) && !input.fromRunner)
      throw new Error('该操作由后台 Agent 处理。');
    if (input.action === 'recover') return applyRecovery(tasks, task, job, input);
    if (input.action === 'agent_decision') return applyAgentDecision(tasks, task, job, input);
    if (job.consumedPrompt === input.promptId && job.consumedAction === input.action) {
      if (job.actionUnconfirmed) throw new Error('上次操作结果待核对，请刷新进度。');
      return;
    }
    if (input.action === 'submit') await refreshSubmissions(tasks);
    await inspectCard(task, job);
    const card = job.prompt;
    const phase = { verification: 'login', field: 'fields', confirm_submit: 'submit' }[card?.kind];
    if (!card || card.id !== input.promptId || !phase) throw new Error('任务卡已变化，请刷新进度。');
    if (!(card.kind === 'verification' && ['request_code', 'verify'].includes(input.action) ||
          card.kind === 'field' && ['answer', 'answer_fields', 'fill_matches'].includes(input.action) || card.kind === 'confirm_submit' && input.action === 'submit'))
      throw new Error('操作与当前任务卡不匹配。');
    const address = job.promptAddress, documentId = job.promptDocument;
    job.consumedPrompt = card.id; job.consumedAction = input.action;
    job.actionUnconfirmed = true;
    if (input.action === 'submit') job.pendingSubmission = true;
    clearCard(job);
    await write(tasks); // Claim before crossing the browser boundary, including final submission.
    const [result] = await browser.scripting.executeScript({ target: { tabId: job.tabId, documentIds: [documentId] },
      func: applicationPageInteraction, args: [{ taskId: task.taskId, address, phase, jobId: job.jobId, expected: card,
        action: input.action, value: input.value, answers: input.answers,
        discoverFields: Boolean(job.nativeFieldsDocument && job.nativeFieldsDocument === documentId),
        ...(input.action === 'request_code' ? { phone: task.profile?.phone, email: task.profile?.email } : {}) }] }).catch(() => []);
    if (result?.result !== true) {
      if (Object.hasOwn(verificationMessages, result?.result)) {
        delete job.consumedPrompt;
        delete job.consumedAction;
        delete job.actionUnconfirmed;
        job.message = verificationMessages[result.result];
        await inspectCard(task, job);
        await write(tasks);
        return;
      }
      if (result?.result === false) delete job.pendingSubmission;
      job.message = job.pendingSubmission ? '提交结果待官网核对。' : '官网页面有变化，请检查后重新处理。';
      await write(tasks);
      throw new Error(job.message);
    }
    if (card.kind === 'field') {
      delete job.technicalBlocker;
      job.state = 'waiting_form'; job.waitingForSlot = true; task.state = 'running';
    }
    delete job.actionUnconfirmed;
    job.message = { request_code: '已请求验证码，请查看收件渠道。', verify: '已填写验证码，等待官网确认。',
      answer: '已补充资料，等待重新核对表单。', answer_fields: '已补充资料，等待重新核对表单。',
      fill_matches: '已按简历补填，等待重新核对表单。',
      submit: '已点击提交，等待官网回执。' }[input.action];
    await write(tasks);
  }
  const tick = () => {
    tickRequested = true;
    scheduledTick ??= serial(async () => {
      tickRequested = false;
      await advance(await read());
    }).finally(() => {
      scheduledTick = undefined;
      if (tickRequested) void tick().catch(() => {});
    });
    return scheduledTick;
  };
  void read().catch(() => {});
  function lookup(tasks, sender, input) {
    const task = tasks.find(item => item.taskId === input?.taskId && item.ownerTabId === sender.tab.id
      && item.ownerOrigin === new URL(sender.url || sender.tab.url).origin);
    if (!task) throw new Error('填写任务已结束或属于其他页面，请重新发起。');
    return task;
  }
  function newJob(job) {
    try { return { ...job, target: officialDestination(job.jobUrl), state: 'queued', message: '等待打开官网申请表。', fields: [] }; }
    catch (error) { return { ...job, state: 'failed', message: error.message, fields: [] }; }
  }
  async function moveToPage(task, job, tab) {
    if (job.observerDocument && job.tabId) {
      await browser.scripting.executeScript({ target: { tabId: job.tabId, documentIds: [job.observerDocument] },
        func: (taskId, jobId) => {
          const observer = globalThis.__knowviaApplicationObserver;
          if (observer?.taskId === taskId && observer.jobId === jobId) observer.dispose();
        }, args: [task.taskId, job.jobId] }).catch(() => {});
    }
    const i = task.jobs.indexOf(job);
    const next = { ...newJob(task.selection[i]), liveAgent: true, attempt: job.attempt,
      auxiliaryAttempted: job.auxiliaryAttempted, recoveries: job.recoveries };
    if (tab) {
      next.tabId = tab.id;
      next.state = isOfficialLogin(tab.url, next.target) ? 'waiting_login' : 'opening';
      next.message = next.state === 'waiting_login' ? WAITING_LOGIN : '已接上当前岗位页面，Agent 正在重新读取。';
    } else {
      next.state = 'needs_attention'; next.awaitingPage = true; next.message = WAITING_PAGE;
    }
    task.jobs[i] = next;
  }

  function candidates(tasks, tab) {
    if (!tab?.id || tab.pendingUrl || !tab.url) return [];
    const matches = [];
    for (const task of tasks) {
      if (!task.backgroundAgent || task.state !== 'running' || task.windowId !== tab.windowId ||
          task.incognito !== Boolean(tab.incognito) || interrupted.has(task.taskId) || now() >= task.expiresAt) continue;
      for (const job of task.jobs) {
        if (canFollow(job) && identifiesJob(tab.url, job.target)) matches.push({ task, job });
      }
    }
    return matches;
  }

  async function followActivePage(tabId) {
    return serial(async () => {
      const tab = await browser.tabs.get(tabId).catch(() => null);
      if (!tab?.active || tab.status !== 'complete' || tab.pendingUrl || !tab.url?.startsWith('https://')) return;
      const tasks = await read();
      const matches = candidates(tasks, tab);
      if (matches.length !== 1) return;
      const [{ task, job }] = matches;
      if (job.tabId === tabId || !await ownerAlive(task)) return;
      for (const owner of tasks) {
        const prior = owner.jobs.find(row => row.tabId === tabId);
        if (!prior) continue;
        if (owner !== task || !canFollow(prior)) return;
        await moveToPage(owner, prior);
      }
      await moveToPage(task, job, tab);
      await write(tasks);
      void tick().catch(() => {});
    });
  }
  function newTask(sessionId, request, sender) {
    return { taskId: request.operationId, ownerId: request.ownerId, resumeId: request.resumeId,
      interactive: true, agentEnabled: request.agentEnabled, backgroundAgent: request.backgroundAgent, sessionId, selection: request.jobs, revision: request.revision, profile: request.profile,
      ownerTabId: sender.tab.id, ownerOrigin: new URL(sender.url || sender.tab.url).origin,
      incognito: Boolean(sender.tab.incognito), windowId: sender.tab.windowId,
      expiresAt: now() + 24 * 60 * 60 * 1000, state: 'running', jobs: request.jobs.map(item => ({ ...newJob(item), liveAgent: request.backgroundAgent })) };
  }
  // Restore each job independently. A missing page remains eligible for later tab events.
  async function resumeMonitoring(tasks, sessionId, request, sender) {
    if (tasks.some(task => task.ownerTabId === sender.tab.id && task.state === 'running'))
      throw new Error('此标签页正在监听另一批岗位，请先核对任务。');
    const progress = await verifyApplicationPage(browser, sender, sessionId, request, true);
    if (!canReconnectApplication(progress) || !Number.isSafeInteger(progress.version) || progress.version < 1 ||
        progress.jobs.length !== request.jobs.length || !progress.jobs.every((job, index) => job.jobId === request.jobs[index].jobId))
      throw new Error('当前进度无法恢复监听，请重新读取岗位和官网回执。');
    const task = newTask(sessionId, request, sender);
    const key = RECEIPTS + localUserScope(sender, request.ownerId);
    const receipts = new Set((await browser.storage.local.get(key))[key] ?? []);
    const tabs = await browser.tabs.query({ windowId: task.windowId });
    for (const [index, job] of task.jobs.entries()) {
      const saved = progress.jobs[index];
      job.attempt = saved.details?.attempt;
      job.auxiliaryAttempted = saved.details?.attempts?.includes('auxiliary_attempted');
      const blocker = saved.details?.blocker;
      if (blocker?.field && blocker.outcome) job.recoveries = { [blocker.field]: blocker.outcome };
      if (['submitted','failed','cancelled'].includes(saved.state) || receipts.has(job.jobId)) {
        job.state = receipts.has(job.jobId) ? 'submitted' : saved.state;
        job.receiptSource = saved.details?.receiptSource;
        job.message = { submitted: '官网已有该岗位的投递回执。', failed: '上次填写失败。', cancelled: '填写已停止。' }[job.state];
        continue;
      }
      if (!job.target) throw new Error('无法核对原岗位的官网地址。');
      const eligible = tabs.filter(tab => !tasks.some(other => other.jobs.some(row => row.tabId === tab.id)) &&
        identifiesJob(tab.url, job.target) && candidates([...tasks, task], tab).length === 1);
      const opened = eligible.filter(tab => tab.openerTabId === task.ownerTabId);
      const selected = eligible.find(tab => tab.active) ?? (opened.length === 1 ? opened[0] : eligible.length === 1 ? eligible[0] : undefined);
      if (!selected && !eligible.length && (saved.state === 'queued' ||
          saved.details?.awaitingPage && !saved.details.lastObservedAt && !saved.details.receipt &&
          !saved.details.attempts?.includes('submit_attempted'))) continue;
      await moveToPage(task, job, selected);
    }
    task.version = progress.version;
    finishTask(task);
    tasks.push(task);
    await write(tasks);
    void tick().catch(() => {});
    return statusOf(task);
  }
  async function retryJobs(tasks, sessionId, request, sender, previous, progress, ids) {
    if (!progress || progress.state === 'cancelled' || !Number.isSafeInteger(progress.version) || progress.version <= 0 ||
      progress.jobs?.length !== request.jobs.length ||
      progress.jobs.some((job, index) => job.jobId !== request.jobs[index].jobId))
      throw new Error('未找到可重试的官网进度，请重新读取任务。');
    const selection = new Set(ids);
    const retryable = job => job.state === 'failed' && !job.details?.receipt && !job.details?.attempts?.includes('submit_attempted');
    if (progress.jobs.some(job => selection.has(job.jobId) && !retryable(job)))
      throw new Error('只有填写失败、尚未提交的岗位可以重新填写。');
    if (!previous && (tasks.some(task => task.ownerTabId === sender.tab.id && task.state === 'running') ||
      progress.jobs.some(job => !['failed', 'cancelled', 'submitted'].includes(job.state) || job.details?.receipt === 'unknown')))
      throw new Error('批次仍有需要恢复的岗位，请先在原标签页核对进度。');
    const receiptKey = RECEIPTS + localUserScope({ url: sender.url || sender.tab.url, tab: sender.tab }, request.ownerId);
    if (((await browser.storage.local.get(receiptKey))[receiptKey] || []).some(id => selection.has(id)))
      throw new Error('所选岗位已有投递回执，请先核对官网申请记录。');

    const task = previous ?? newTask(sessionId, request, sender);
    if (!previous) {
      task.jobs.forEach((job, index) => {
        const saved = progress.jobs[index];
        job.state = saved.state;
        job.attempt = saved.details?.attempt;
        job.readRetries = saved.details?.readRetries;
        job.auxiliaryAttempted = saved.details?.attempts?.includes('auxiliary_attempted');
        job.receiptSource = saved.details?.receiptSource;
        job.message = { failed: '上次填写失败，可以重新填写。', cancelled: '填写已停止。',
          submitted: job.receiptSource === 'job_detail' ? '官网显示该岗位已有投递记录。' : '官网已确认该岗位投递成功。' }[saved.state];
      });
    }
    if (task.state === 'cancelled' || interrupted.has(task.taskId)) throw new Error('任务已停止，请重新选择岗位。');
    const changes = task.jobs.flatMap((job, index) => {
      if (!selection.has(job.jobId)) return [];
      const attempt = progress.jobs[index].details?.attempt ?? 0;
      if ((job.attempt ?? 0) > attempt) return []; // Same retry acknowledgement was lost.
      if (job.state !== 'failed' || job.pendingSubmission || (job.attempt ?? 0) !== attempt)
        throw new Error('岗位状态已改变，请重新读取任务。');
      return [{ index, job: { ...newJob(request.jobs[index]), liveAgent: task.backgroundAgent, attempt: attempt + 1,
        recoveries: job.recoveries, auxiliaryAttempted: job.auxiliaryAttempted } }];
    });
    if (!changes.length) return statusOf(task);
    task.agentEnabled ||= request.agentEnabled;
    for (const { index, job } of changes) task.jobs[index] = job;
    task.state = 'running';
    task.profile = request.profile;
    task.version = Math.max(task.version || 0, progress.version);
    if (!previous) tasks.push(task);
    await write(tasks);
    void tick().catch(() => {});
    return statusOf(task);
  }
  return {
    busy: () => !initialized || Boolean(scheduledTick) || filling.size > 0 || running,
    async canResumeHere(operationId, ownerTabId) {
      const active = (await read()).filter(task => task.state === 'running' && now() < task.expiresAt);
      return !active.some(task => task.taskId === operationId ? task.ownerTabId !== ownerTabId : task.ownerTabId === ownerTabId);
    },
    tick,
    pageChanged, followActivePage,
    interruptOwner,
    ownerNavigating,
    handle(command, sender, input) {
      let request, retryProgress;
      // A cancellation must reach the isolated script while its awaited fill is still running.
      const prepare = async () => {
        if (command === 'AUTOFILL_START') {
          request = autofillRequest(input);
          request.agentEnabled = input.agentEnabled === true;
          request.backgroundAgent = request.agentEnabled && input.backgroundAgent === true;
          const ids = input.retryJobIds;
          if (input.resumeMonitoring === true && (ids !== undefined || !request.backgroundAgent))
            throw new Error('恢复监听需要原投递会话和后台 Agent。');
          if (ids !== undefined && (!Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length ||
            ids.some(id => !request.jobs.some(job => job.jobId === id)))) throw new Error('请选择本批次中失败的岗位。');
          const tasks = await read();
          const origin = new URL(sender.url || sender.tab.url).origin;
          if (tasks.some(task => task.interactive && task.taskId === request.operationId && task.ownerTabId !== sender.tab.id))
            throw new Error('请返回发起此投递的浏览器标签页。');
          const existing = tasks.some(task => task.taskId === request.operationId && task.sessionId === input.sessionId &&
            task.ownerTabId === sender.tab.id && task.ownerOrigin === origin && now() < task.expiresAt);
          retryProgress = await verifyApplicationPage(browser, sender, input.sessionId, request, existing || ids !== undefined || input.resumeMonitoring === true);
          if (!existing && ids === undefined && input.resumeMonitoring !== true) await interruptOwner(sender.tab.id);
        }
        if (command === 'AUTOFILL_CANCEL') {
          const task = lookup(await read(), sender, input);
          await interruptTask(task);
        }
      };
      return prepare().then(() => serial(async () => {
        if (command === 'AUTOFILL_APPLIED') {
          const key = RECEIPTS + localUserScope(sender, input?.userId);
          await advance(await read());
          return { jobIds: (await browser.storage.local.get(key))[key] || [] };
        }
        const tasks = (await read()).filter(task => now() < task.expiresAt);
        if (command === 'AUTOFILL_START') {
          if (tasks.some(task => task.interactive && task.taskId === request.operationId && task.ownerTabId !== sender.tab.id))
            throw new Error('请返回发起此投递的浏览器标签页。');
          const previous = tasks.find(task => task.taskId === request.operationId && task.ownerTabId === sender.tab.id
            && task.ownerOrigin === new URL(sender.url || sender.tab.url).origin);
          if (previous) {
            if (!previous.interactive || previous.sessionId !== input.sessionId || previous.ownerId !== request.ownerId ||
                previous.resumeId !== request.resumeId || previous.revision !== request.revision ||
                previous.selection?.length !== request.jobs.length ||
                !request.jobs.every((job, index) => ['jobId', 'company', 'title', 'jobUrl']
                  .every(key => previous.selection[index][key] === job[key]))) throw new Error('本操作已绑定另一组岗位或简历。');
          }
          if (input.retryJobIds !== undefined) return retryJobs(tasks, input.sessionId, request, sender, previous, retryProgress, input.retryJobIds);
          if (previous) return statusOf(previous);
          if (input.resumeMonitoring === true) return resumeMonitoring(tasks, input.sessionId, request, sender);
          for (const task of tasks.filter(item => item.ownerTabId === sender.tab.id && item.state === 'running'))
            await cancelTask(task, '已由新的填写任务替代。');
          const task = newTask(input.sessionId, request, sender);
          finishTask(task);
          tasks.push(task);
          await write(tasks);
          // Start only after persistence, so navigation events cannot race task creation.
          void tick().catch(() => {});
          return statusOf(task);
        }
        const task = lookup(tasks, sender, input);
        if (task.sessionId && ['AUTOFILL_STATUS', 'AUTOFILL_FOCUS'].includes(command))
          await verifyApplicationPage(browser, sender, task.sessionId);
        if (command === 'AUTOFILL_CANCEL') { await cancelTask(task, '填写已取消。'); await write(tasks); }
        else if (command === 'AUTOFILL_FOCUS') {
          const job = task.jobs.find(item => item.jobId === input.jobId);
          if (!job?.tabId) throw new Error('官网标签页尚未打开。');
          const tab = await browser.tabs.update(job.tabId, { active: true }).catch(() => { throw new Error('官网标签页已关闭。'); });
          if (browser.windows && Number.isInteger(tab?.windowId)) await browser.windows.update(tab.windowId, { focused: true }).catch(() => {});
        } else if (command === 'AUTOFILL_RESPOND') {
          await verifyApplicationPage(browser, sender, task.sessionId, {
            ownerId: task.ownerId, operationId: task.taskId, resumeId: task.resumeId, revision: task.revision, jobs: task.selection,
          }, true);
          await respond(tasks, task, { ...input, fromRunner: false });
          if (task.backgroundAgent) void tick().catch(() => {});
        } else if (command === 'AUTOFILL_STATUS' && !task.backgroundAgent) {
          await advance(tasks);
          if (task.interactive) {
            await Promise.all(task.jobs.map(job => inspectCard(task, job)));
            await write(tasks);
          }
        }
        else if (command !== 'AUTOFILL_STATUS') throw new Error('填写命令无效。');
        return statusOf(task);
      }));
    },
    forget(tabId) {
      return interruptOwner(tabId).then(() => serial(async () => {
        const tasks = await read();
        for (const task of tasks) {
          if (task.ownerTabId === tabId) await cancelTask(task, '发起页面已关闭。');
          else for (const job of task.jobs.filter(job => job.tabId === tabId)) {
            if (task.backgroundAgent && task.state === 'running' && canFollow(job)) {
              await moveToPage(task, job);
              continue;
            }
            job.receiptUnavailable = true;
            if (!['submitted', 'cancelled'].includes(job.state)) job.pageIssue = 'page_closed';
            delete job.waitingForSlot;
            delete job.technicalBlocker;
            delete job.recheckingBlocker;
            if (!TERMINAL.has(job.state)) {
              job.state = 'failed'; job.message = '官网标签页已关闭。';
            }
          }
          finishTask(task);
        }
        await write(tasks.filter(task => task.ownerTabId !== tabId && now() < task.expiresAt));
      }));
    },
  };
}
