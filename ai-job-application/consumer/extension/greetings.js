import { destinationState, jobDestination } from './navigation.js';
import { createGreetingTabs } from './greeting-tabs.js';
import { localUserScope } from './protocol.js';
import { parseBossDocument } from './detail.js';

function pageFailure(state) {
  if (state === 'job_closed')
    return { state: 'failed', reason: 'job_closed', message: '已读取岗位详情，BOSS 确认该职位已关闭。' };
  const review = {
    login: '招呼尚未发送。请在原标签页登录 BOSS，进入所选岗位后继续。',
    verification: '招呼尚未发送。请在原标签页按 BOSS 提示完成核对，回到所选岗位后继续。',
    home: 'BOSS 已返回首页，尚未回到目标岗位。请在原标签页打开所选岗位后继续。',
    other_job: '原标签页当前显示的页面与所选岗位不符。请在该标签页打开所选岗位后继续。',
  };
  if (review[state]) return { state: 'needs_review', pause: state === 'login' || state === 'verification', reason: state, message: review[state] };
  const messages = {
    unavailable: 'BOSS 显示该岗位当前不可用，职位关闭状态待核对。',
    redirected: 'BOSS 跳转到了其他页面，请核对岗位链接。',
    closed: '原岗位核对页已关闭或已失效，招呼尚未发送。请重新勾选该岗位。',
    loading: '等待 BOSS 加载岗位与登录信息超时，请打开岗位核对。',
  };
  return { state: 'failed', message: messages[state] || messages.loading };
}

// Each invocation is injected in one document. The opening phase never submits a template.
export async function sendBossGreeting(input) {
  let contacted = input.phase === 'send' || Boolean(input.resumeTemplate);
  let contactConfirmed = false;
  let submitted = false;
  let stage = 'entry';
  const withContact = receipt => contactConfirmed ? { ...receipt, contactConfirmed: true } : receipt;
  const result = (state, message) => withContact({ state, message, stage });
  const jobPath = `/job_detail/${input.jobId}.html`;
  const chatPage = location.pathname === '/web/geek/chat' || location.pathname === '/web/geek/chat/';
  const operationKey = Symbol.for('knowvia.greeting.opened-conversation');
  const continuedPromptKey = Symbol.for('knowvia.greeting.continued-prompt');
  const verification = /请完成(?:安全)?验证|访问过于频繁|您的环境存在异常/;
  const visible = (node) =>
    node &&
    node.getBoundingClientRect().width > 0 &&
    node.getBoundingClientRect().height > 0 &&
    getComputedStyle(node).visibility !== 'hidden';
  function activeConversation() {
    const panels = [...document.querySelectorAll('.chat-conversation')].filter(visible);
    if (panels.length !== 1) return null;
    const panel = panels[0];
    const isHeader = node => visible(node) && !node.closest('.message, .message-list, .chat-record, .message-item, [contenteditable=true]');
    const headerSelector = 'header, .chat-header, .chat-job-info, .chat-job';
    const headerLinks = [...panel.querySelectorAll(`:is(${headerSelector}) a[href], a.chat-job[href], a.chat-job-info[href]`)]
      .filter(isHeader).map(link => new URL(link.href));
    const links = headerLinks.filter(url => url.pathname.startsWith('/job_detail/'));
    const jobCards = [panel, ...panel.querySelectorAll(`${headerSelector}, :is(${headerSelector}) [data-encrypt-job-id]`)]
      .filter(isHeader);
    const ids = jobCards.map(node => node.getAttribute('data-encrypt-job-id')).filter(Boolean);
    // The platform may immediately replace the chat URL with a parameterless one.
    // Navigation evidence belongs to this operation and never identifies the displayed job by itself.
    const routeJobs = input.routeJobId === undefined ? [] : [input.routeJobId];
    const initial = performance.getEntriesByType('navigation')[0]?.name;
    for (const href of [initial, location.href].filter(Boolean)) {
      const route = new URL(href);
      if (route.origin === location.origin && /^\/web\/geek\/chat\/?$/.test(route.pathname))
        routeJobs.push(...route.searchParams.getAll('jobId'));
    }
    if (routeJobs.some(id => id !== input.jobId)) return null;
    // Read only the active panel's own conversation model, never a roster row or a message card.
    const chatIds = headerLinks.filter(url => url.origin === location.origin && /^\/web\/geek\/chat\/?$/.test(url.pathname))
      .flatMap(url => url.searchParams.getAll('jobId'));
    const modelIds = [panel, ...panel.querySelectorAll('.toolbar-btn-content')].filter(isHeader)
      .map(node => node.__vue__?.conversation$?.encryptJobId).filter(Boolean);
    const activeIds = [...chatIds, ...modelIds];
    if (activeIds.some(id => id !== input.jobId) || ids.some(id => id !== input.jobId)
      || links.some(url => url.origin !== location.origin || url.pathname !== jobPath)) return null;
    return (links.length || ids.length || (routeJobs.length && activeIds.length)) ? panel : null;
  }
  const current = () => location.origin === 'https://www.zhipin.com'
    && String(globalThis._PAGE?.userId || globalThis._PAGE?.uid || '') === input.accountId
    && (location.pathname === jobPath || (chatPage && activeConversation()));
  const semanticAction = 'a, button, [role="button"]';
  const actionSelector = semanticAction + ', .btn';
  const communicationLabel = /^(?:立即|继续)沟通$/;
  const canActivate = node => !node.closest('.disable, .disabled, [disabled], [aria-disabled="true"], [inert]');
  function distinctActions(controls) {
    const semantic = controls.filter(node => node.matches(semanticAction));
    // A styled wrapper or label can repeat the text of the same control.
    // Preserve independent controls so an ambiguous target still cannot be clicked.
    return controls.filter(node => node.matches(semanticAction) || !semantic.some(control =>
      control.textContent.trim() === node.textContent.trim() && (node.contains(control) || control.contains(node))));
  }
  function greetingPrompt() {
    if (location.pathname !== jobPath || !current()) return null;
    const heading = /^已向\s*BOSS\s*发送消息$/i;
    const titles = [...document.querySelectorAll('h1,h2,h3,h4,div,p,span,strong,[role="heading"]')]
      .filter(node => heading.test(node.textContent.trim()) && visible(node)
        && ![...node.children].some(child => heading.test(child.textContent.trim())));
    if (titles.length !== 1) return null;
    for (let scope = titles[0].parentElement; scope && scope !== document.body; scope = scope.parentElement) {
      if (scope.querySelector('.job-banner, .job-detail-section, .chat-conversation')) return null;
      const controls = distinctActions([...scope.querySelectorAll(actionSelector)].filter(node =>
        visible(node) && /^(?:留在此页|继续沟通)$/.test(node.textContent.trim())));
      if (controls.filter(node => node.textContent.trim() === '留在此页').length !== 1) continue;
      const next = controls.filter(node => node.textContent.trim() === '继续沟通');
      const button = next.length === 1 && canActivate(next[0])
        ? next[0] : undefined;
      return { button };
    }
    return null;
  }
  const dialogs = () => [...document.querySelectorAll('.dialog-wrap.startchat-dialog')].filter(visible);
  const chatEditorSelector = '#chat-input, .chat-input[contenteditable="true"], .chat-input [contenteditable="true"], .chat-editor[contenteditable="true"], textarea.chat-input';
  function communicationActions() {
    const actions = [...document.querySelectorAll(actionSelector)]
      .filter(node => visible(node) && communicationLabel.test(node.textContent.trim())
        && !node.closest('[class*="recommend"], .chat-conversation, .startchat-dialog, [role="dialog"]'));
    const banner = actions.filter(node => node.closest('.job-banner'));
    return distinctActions(banner.length ? banner : actions);
  }
  function outgoingRows(container, nativeChat) {
    return [...container.querySelectorAll(nativeChat
      ? '.startchat-content .message-list > .message-item'
      : '.item-myself, .message-item.myself, .message-item.is-self, .chat-message-item.is-self')];
  }
  const statusSelector = nativeChat => nativeChat ? ':scope > .status' : '[class*="status"], .read-state';
  function messageDelivery(row, nativeChat) {
    const statuses = [...row.querySelectorAll(statusSelector(nativeChat))].map(node => node.textContent.trim());
    const failed = statuses.some(text => /^(?:发送)?失败$|重发/u.test(text));
    return { failed, sent: failed ? undefined : statuses.find(text => /^(?:已发送|已?送达|已读)$/u.test(text)) };
  }
  function hasSentMessage(container, nativeChat) {
    return Boolean(container && outgoingRows(container, nativeChat).some(row => visible(row) && messageDelivery(row, nativeChat).sent));
  }
  function findEditor() {
    const open = dialogs();
    if (open.length > 1) return null;
    const root = chatPage ? activeConversation() : open[0] || document;
    if (!root) return null;
    const selector = open.length && !chatPage ? '.startchat-content .edit-area textarea.input-area'
      : chatEditorSelector;
    const inputs = [...root.querySelectorAll(selector)].filter(node => visible(node) && !node.disabled && !node.readOnly);
    return inputs.length === 1 ? inputs[0] : null;
  }
  const waitFor = (check, timeout = 6000) =>
    new Promise((resolve) => {
      const initial = check();
      if (initial) {
        resolve(initial);
        return;
      }
      const observer = new MutationObserver(() => {
        const value = check();
        if (value) {
          observer.disconnect();
          clearTimeout(timer);
          resolve(value);
        }
      });
      const timer = setTimeout(() => {
        observer.disconnect();
        resolve(check() || null);
      }, timeout);
      observer.observe(document.documentElement, {
        childList: true,
        subtree: true,
        attributes: true,
        characterData: true,
      });
    });
  try {
    if (input.phase === 'continue') {
      if (window[operationKey] !== input.operationId || window[continuedPromptKey] === input.operationId)
        return { state: 'waiting' };
      if (verification.test(document.body?.innerText || '')) return { state: 'verification' };
      const button = greetingPrompt()?.button;
      if (!button) return { state: 'waiting' };
      window[continuedPromptKey] = input.operationId;
      button.click();
      return { state: 'continued' };
    }
    if (input.phase === 'contact-status') {
      const check = () => {
        if (location.pathname !== jobPath || !current() || verification.test(document.body?.innerText || '')) return false;
        const actions = communicationActions();
        return Boolean(greetingPrompt()) || (actions.length === 1 && actions[0].textContent.trim() === '继续沟通');
      };
      await waitFor(check, 2500);
      return { contacted: check() };
    }
    if (input.phase === 'probe') {
      if (input.verifyOpener) {
        try {
          if (window.opener?.location.origin !== location.origin || window.opener.location.pathname !== jobPath
            || window.opener[operationKey] !== input.operationId) return { state: 'unbound' };
        } catch { return { state: 'unbound' }; }
      }
      const text = document.body?.innerText || '';
      if (verification.test(text)) return { state: 'verification' };
      if (/已向\s*BOSS\s*发送消息/i.test(text)) {
        const prompt = greetingPrompt();
        if (prompt) {
          contactConfirmed = true;
          if (prompt.button && window[operationKey] === input.operationId && window[continuedPromptKey] !== input.operationId)
            return withContact({ state: 'continue_prompt' });
          return withContact({ state: 'waiting', diagnostic: 'default_greeting_prompt' });
        }
      }
      const bound = current();
      const native = chatPage ? [] : dialogs();
      contactConfirmed = Boolean(bound && (chatPage
        ? hasSentMessage(activeConversation(), false)
        : native.length === 1 && hasSentMessage(native[0], true)));
      const state = bound && findEditor() ? 'ready' : 'waiting';
      if (state === 'waiting') {
        if (String(globalThis._PAGE?.userId || globalThis._PAGE?.uid || '') !== input.accountId)
          return { state, diagnostic: 'account_unconfirmed' };
        if (!bound) {
          const panels = [...document.querySelectorAll('.chat-conversation')].filter(visible);
          const editorLoaded = chatPage && document.readyState === 'complete' && panels.length === 1
            && [...panels[0].querySelectorAll(chatEditorSelector)].some(node => visible(node) && !node.disabled && !node.readOnly)
            && !panels[0].closest('[aria-busy="true"]') && ![...panels[0].querySelectorAll('[aria-busy="true"], [role="progressbar"]')].some(visible);
          return { state: editorLoaded ? 'review' : state, diagnostic: 'conversation_unconfirmed' };
        }
        if (chatPage || native.length || [...document.querySelectorAll('.chat-box')].some(visible))
          return withContact({ state, diagnostic: 'input_unavailable' });
        return { state, diagnostic: 'conversation_not_open' };
      }
      return withContact({ state });
    }
    // A bound chat page is observed only; never select a contact from its roster.
    if (input.phase === 'open' && chatPage && input.resumeTemplate) return { state: 'opened' };
    if (chatPage && input.phase === 'send' && !current())
      return { state: 'template_not_sent', stage: 'editor', diagnostic: 'conversation_unconfirmed', message: '当前会话已变化，请前往 BOSS 核对。模板尚未发送。' };
    if (!current())
      return result('failed', 'BOSS 岗位或登录账号已变化，请重新连接。');
    if (input.phase === 'open') {
      if (input.resumeTemplate && greetingPrompt()) {
        window[operationKey] = input.operationId;
        return { state: 'opened', contactConfirmed: true };
      }
      if (input.resumeTemplate && (findEditor() || dialogs().length === 1)) return { state: 'opened' };
      const entry = await waitFor(() => {
        if (!current()) return { changed: true };
        const buttons = communicationActions();
        const existing = buttons.filter(node => node.textContent.trim() === '继续沟通');
        const start = buttons.filter(node => node.textContent.trim() === '立即沟通');
        if (existing.length) return { existing: true, button: existing.length === 1 && !start.length ? existing[0] : null };
        return start.length === 1 ? { button: start[0] } : false;
      }, 3500);
      if (!current()) return result('failed', 'BOSS 岗位或登录账号已变化，请重新连接。');
      contactConfirmed = Boolean(entry?.button && entry.existing);
      if (contactConfirmed && !input.resumeTemplate) return result('already_contacted', '该岗位已沟通过，已跳过重复招呼。');
      if (!entry?.button || !canActivate(entry.button)) return {
        ...result(input.resumeTemplate ? 'template_not_sent' : 'failed', '未找到唯一的岗位沟通入口。'),
        diagnostic: 'entry_unavailable',
      };
      if (dialogs().length) return result('failed', '岗位页面已有聊天弹窗，请核对后重新选择岗位。');
      contacted = true;
      window[operationKey] = input.operationId;
      entry.button.click();
      return withContact({ state: 'opened' });
    }
    stage = 'editor';
    const editor = findEditor();
    if (!editor || !current())
      return result(
        'template_not_sent',
        '岗位会话尚未就绪，模板尚未发送。',
      );
    const nativeChat = editor.closest('.dialog-wrap.startchat-dialog');
    const container = (chatPage && activeConversation()) || nativeChat || editor.closest('.chat-container, .chat-wrapper, .chat-box, [role="dialog"]');
    if (!container)
      return result('template_not_sent', '无法确认该岗位的聊天区域，你的模板尚未发送。');
    contactConfirmed = Boolean((nativeChat || chatPage) && hasSentMessage(container, nativeChat));
    stage = 'existing_draft';
    const draftText = () => ('value' in editor ? editor.value : editor.innerText).trim();
    const draftConflict = () => Boolean(draftText()) && !(input.resumeTemplate && draftText() === input.text);
    if (draftConflict())
      return result('template_not_sent', '聊天框中已有草稿。你的模板尚未发送，请前往 BOSS 核对。');

    const rows = () => outgoingRows(container, nativeChat);
    function messageText(row) {
      const content = nativeChat ? row.querySelector(':scope > .text') : row;
      if (!content) return '';
      const copy = content.cloneNode(true);
      copy.querySelectorAll(statusSelector(nativeChat)).forEach(node => node.remove());
      copy.querySelectorAll('br').forEach(node => node.replaceWith('\n'));
      return copy.textContent.trim();
    }
    function confirmation(row) {
      const { failed, sent } = messageDelivery(row, nativeChat);
      if (failed)
        return result('unknown', 'BOSS 提示模板消息发送失败，请在原会话核对。');
      return sent && result('sent', '你的模板已发送。BOSS 消息状态为“' + sent + '”。');
    }
    stage = 'history';
    if (nativeChat) {
      const history = container.querySelector('.startchat-content .message > .message-list');
      if (!history) return result('template_not_sent', '暂时无法核对会话记录，你的模板尚未发送。');
      // The native dialog can be ready even when BOSS supplies no default greeting.
      const initial = await waitFor(() => current() && rows().find(row => messageText(row)), 1500);
      if (!initial && (!history.isConnected || history.childElementCount))
        return result('template_not_sent', '暂时无法核对会话记录，你的模板尚未发送。');
      const delivery = initial && messageDelivery(initial, nativeChat);
      if (delivery?.failed)
        return result('template_not_sent', 'BOSS 提示首条消息发送失败，你的模板尚未发送。');
      if (delivery?.sent && visible(initial)) contactConfirmed = true;
    }
    const before = new Set(rows());
    const matching = [...before].find(row => messageText(row) === input.text);
    async function existingReceipt() {
      const receipt = await waitFor(() => {
        const row = current() && rows().find(item => messageText(item) === input.text);
        return row && confirmation(row);
      }, 7500);
      return receipt || result('unknown', '会话中已有相同模板，发送状态待核对。');
    }
    if (matching) return await existingReceipt();
    stage = 'fill';
    if (!current() || !editor.isConnected || !visible(editor) || draftConflict())
      return result('template_not_sent', '聊天框状态已变化，你的模板尚未发送。');
    if ('value' in editor) {
      const setter = Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        'value',
      )?.set;
      if (!setter)
        return result('template_not_sent', '聊天输入框暂未适配，你的模板尚未发送。');
      setter.call(editor, input.text);
    } else editor.innerText = input.text;
    editor.dispatchEvent(
      new InputEvent('input', {
        bubbles: true,
        inputType: 'insertText',
        data: input.text,
      }),
    );
    stage = 'send_button';
    const sendButton = await waitFor(() => {
      if (!current() || !editor.isConnected || !container.contains(editor)) return false;
      const buttons = [...(nativeChat ? editor.parentElement.querySelectorAll(':scope > .send-message')
        : container.querySelectorAll('button, [role="button"], .btn-send'))]
        .filter(node => visible(node) && node.textContent.trim() === '发送');
      const button = buttons.length === 1 ? buttons[0] : undefined;
      return button && !button.matches('.disable, .disabled, [disabled], [aria-disabled="true"]') ? button : false;
    }, 3000);
    const draft = 'value' in editor ? editor.value : editor.innerText;
    if (!sendButton || !current() || !editor.isConnected || findEditor() !== editor || draft.trim() !== input.text) {
      return result('template_not_sent', '模板尚未发送，请在 BOSS 核对输入框和发送按钮。');
    }
    if (rows().some(row => messageText(row) === input.text)) return await existingReceipt();
    stage = 'confirmation';
    submitted = true;
    sendButton.click();
    const receipt = await waitFor(() => {
      if (!current()) return false;
      const message = rows().find(row => !before.has(row) && messageText(row) === input.text);
      return message && confirmation(message);
    }, 7500);
    return (
      receipt ||
      result('unknown', '已点击发送模板，BOSS 尚未确认这条消息，请在原会话核对。')
    );
  } catch {
    return result(
      submitted ? 'unknown' : contacted ? 'template_not_sent' : 'failed',
      'BOSS 页面状态已变化，请前往平台核对。',
    );
  }
}

export function createGreetingSender(browser) {
  const KEY = 'knowvia-greeting-receipts';
  const reviewKey = tabId => 'knowvia-greeting-review:' + tabId;
  const concurrency = 2;
  const pool = createGreetingTabs(browser, concurrency);
  const inFlight = new Set();
  let ownerTabId;
  let verifyingContacts = false;
  let writes = Promise.resolve();

  function updateReceipt(record, replace) {
    const operation = writes.then(async () => {
      const receipts = (await browser.storage.local.get(KEY))[KEY] || [];
      const index = receipts.findIndex(item => item.accountId === record.accountId && item.jobId === record.jobId);
      const previous = receipts[index];
      if (!replace && previous && previous.state !== 'failed') return previous;
      const saved = previous?.contactConfirmed === true && (!previous.owner || previous.owner === record.owner)
        ? { ...record, contactConfirmed: true } : record;
      if (index === -1) receipts.push(saved);
      else receipts[index] = saved;
      await browser.storage.local.set({ [KEY]: receipts });
    });
    writes = operation.catch(() => {});
    return operation;
  }

  async function closeOwnedJob(tab, url) {
    try {
      const current = await browser.tabs.get(tab.id);
      if (!current.active && !current.pendingUrl && new URL(current.url).origin === url.origin
        && new URL(current.url).pathname === url.pathname) await browser.tabs.remove(tab.id);
    } catch { /* The tab may already be closed. The receipt is independent of cleanup. */ }
  }

  // Session storage survives MV3 worker suspension. A page-supplied tab ID alone
  // never authorizes focusing a tab or running the sender in it.
  async function reviewTab(sender, input, jobId) {
    if (!Number.isInteger(input?.reviewTabId)) return;
    const key = reviewKey(input.reviewTabId);
    const record = (await browser.storage.session.get(key))[key];
    if (!record || record.owner !== sender.tab.id || record.operationId !== input.operationId || record.jobId !== jobId) return;
    const tab = await browser.tabs.get(input.reviewTabId).catch(() => undefined);
    if (tab && Boolean(tab.incognito) === Boolean(sender.tab.incognito)) return { ...tab, reviewAccounts: record.accounts };
  }

  // Older receipts have no tab ID. Only reuse a single exact job page that this
  // Knowvia tab opened, then verify its BOSS account and the still-open dialog.
  async function findUnsentTab(sender, jobId, url) {
    const receipts = (await browser.storage.local.get(KEY))[KEY] || [];
    const accounts = receipts.filter(item => item.jobId === jobId && item.state === 'template_not_sent').map(item => item.accountId);
    if (!accounts.length) return;
    const tabs = await browser.tabs.query({ windowId: sender.tab.windowId, url: url.origin + url.pathname + '*' });
    const matches = tabs.filter(tab => tab.openerTabId === sender.tab.id && !tab.pendingUrl &&
      tab.incognito === sender.tab.incognito && tab.url && new URL(tab.url).pathname === url.pathname);
    return { tab: matches.length === 1 ? matches[0] : undefined, accounts };
  }

  async function probeJob(target, jobId, livePath) {
    return (await browser.scripting.executeScript({
      target, world: 'MAIN', injectImmediately: true,
      func: parseBossDocument, args: [{ jobId, livePath }],
    }).catch(() => []))[0];
  }

  async function waitForJob(tab, url, jobId, resuming) {
    const deadline = Date.now() + 11000;
    while (Date.now() < deadline) {
      let current;
      try { current = await browser.tabs.get(tab.id); }
      catch { return { failure: pageFailure('closed') }; }
      const address = new URL(current.pendingUrl || current.url || 'about:blank');
      const boundChat = resuming && tab.reviewAccounts?.length && address.origin === url.origin
        && /^\/web\/geek\/chat\/?$/.test(address.pathname);
      const state = boundChat ? 'loading' : destinationState(current, url.pathname);
      if (resuming && state === 'redirected' && (current.pendingUrl || current.url)?.startsWith(url.origin + '/'))
        return { failure: pageFailure('other_job') };
      if (state !== 'loading') return { failure: pageFailure(state) };
      if (!current.pendingUrl && current.url?.startsWith(url.origin + '/')
        && (boundChat || address.pathname === url.pathname)) {
        const probe = await probeJob({ tabId: tab.id }, jobId, address.pathname);
        if (probe?.result?.jobClosed) return { failure: pageFailure('job_closed') };
        if (probe?.result?.state) return { failure: pageFailure(probe.result.state) };
        if (probe?.documentId && /^[\w-]{1,100}$/.test(probe.result?.accountId || '')) {
          return { documentId: probe.documentId, accountId: probe.result.accountId };
        }
      }
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    return { failure: pageFailure('loading') };
  }

  // A job can open a dialog, navigate its own document or open a child chat tab.
  // Only consider this operation's pages. The probe verifies the account and
  // the active job again before returning a document for template submission.
  async function waitForEditor(tab, url, input, previousTabIds, openedTabs, routeJobs) {
    const deadline = Date.now() + 60000;
    const chatPath = /^\/web\/geek\/chat\/?$/;
    let diagnostic = 'probe_unavailable';
    let reviewDocument, reviewSince;
    let contactConfirmed = false;
    const observed = outcome => ({ ...outcome, contactConfirmed });
    while (Date.now() < deadline) {
      const source = await browser.tabs.get(tab.id).catch(() => null);
      if (!source) return observed({ failure: pageFailure('closed') });
      const path = new URL(source.pendingUrl || source.url || 'about:blank');
      const state = destinationState(source, url.pathname);
      // Include a blank child while the site is still setting its destination.
      const children = (await browser.tabs.query({ windowId: tab.windowId })).filter(child => {
        if (child.id === source.id || child.incognito !== tab.incognito || previousTabIds.has(child.id)) return false;
        if (child.openerTabId === tab.id) { openedTabs.add(child.id); return true; }
        // Some browsers report the Knowvia tab as the popup opener. In that
        // case the chat document must prove it was opened by this job operation.
        const childUrl = new URL(child.pendingUrl || child.url || 'about:blank');
        return childUrl.origin === url.origin && chatPath.test(childUrl.pathname);
      });
      if (['login', 'verification'].includes(state) ||
        (!children.length && state !== 'loading' && !(path.origin === url.origin && chatPath.test(path.pathname))))
        return observed({ failure: pageFailure(state) });
      const candidates = [source, ...children];
      const ready = [];
      let continuation;
      let review;
      for (const candidate of candidates) {
        const address = new URL(candidate.pendingUrl || candidate.url || 'about:blank');
        if (address.origin !== url.origin) continue;
        const candidateState = destinationState(candidate, url.pathname);
        if (candidate.id !== source.id && ['login', 'verification'].includes(candidateState))
          return observed({ failure: pageFailure(candidateState), reviewTabId: candidate.id });
        if (candidate.pendingUrl || !(chatPath.test(address.pathname) || (candidate.id === tab.id && address.pathname === url.pathname))) continue;
        const [probe] = await browser.scripting.executeScript({
          target: { tabId: candidate.id }, world: 'MAIN', injectImmediately: true,
          func: sendBossGreeting, args: [{ ...input, phase: 'probe', ...(routeJobs.has(candidate.id) && { routeJobId: routeJobs.get(candidate.id) }),
            verifyOpener: candidate.id !== source.id && candidate.openerTabId !== tab.id }],
        }).catch(() => []);
        contactConfirmed ||= probe?.result?.contactConfirmed === true;
        if (candidate.id !== source.id && probe?.result?.state && probe.result.state !== 'unbound') openedTabs.add(candidate.id);
        if (probe?.result?.state === 'verification') return observed({ failure: pageFailure('verification'), reviewTabId: candidate.id });
        if (probe?.result?.state === 'ready' && probe.documentId)
          ready.push({ tabId: candidate.id, documentIds: [probe.documentId] });
        if (probe?.result?.state === 'review') review = probe.documentId;
        if (candidate.id === source.id && probe?.result?.state === 'continue_prompt' && probe.documentId) {
          continuation = { tabId: source.id, documentIds: [probe.documentId] };
          diagnostic = 'default_greeting_prompt';
        }
        if (probe?.result?.diagnostic) diagnostic = probe.result.diagnostic;
      }
      if (ready.length === 1) return observed({ target: ready[0] });
      if (ready.length > 1) { diagnostic = 'multiple_chat_targets'; break; }
      // The composer and its job header can render a few frames apart.
      if (review !== reviewDocument) { reviewDocument = review; reviewSince = Date.now(); }
      if (review && !continuation && Date.now() - reviewSince >= 1500
        && !children.some(child => child.pendingUrl || child.url === 'about:blank')) {
        diagnostic = 'conversation_unconfirmed';
        break;
      }
      if (continuation) {
        const [advanced] = await browser.scripting.executeScript({ target: continuation, world: 'MAIN', injectImmediately: true,
          func: sendBossGreeting, args: [{ ...input, phase: 'continue' }] }).catch(() => []);
        if (advanced?.result?.state === 'verification') return observed({ failure: pageFailure('verification'), reviewTabId: source.id });
      }
      await new Promise(resolve => setTimeout(resolve, 350));
    }
    if (openedTabs.size && diagnostic === 'conversation_not_open') diagnostic = 'chat_tab_not_ready';
    const messages = {
      conversation_not_open: 'BOSS 没有打开该岗位的聊天会话。',
      default_greeting_prompt: 'BOSS 已发送默认招呼，但未能从确认弹窗进入该岗位的聊天会话。',
      account_unconfirmed: '未能确认聊天页的 BOSS 登录账号。',
      conversation_unconfirmed: '未能核对聊天会话对应的岗位，请前往 BOSS 核对。',
      input_unavailable: '聊天会话已打开，但没有识别到唯一可用的输入框。',
      chat_tab_not_ready: 'BOSS 已打开新的标签页，但聊天会话未加载完成。',
      multiple_chat_targets: '找到多处可能的聊天会话，需要核对对应岗位。',
      probe_unavailable: '未能读取聊天页的状态。',
    };
    return observed({ failure: { state: 'template_not_sent', stage: 'editor', diagnostic, message: messages[diagnostic] + '模板尚未发送。' } });
  }

  async function verifyContact(tab, jobId, accountId, documentId) {
    const [probe] = await browser.scripting.executeScript({
      target: { tabId: tab.id, documentIds: [documentId] }, world: 'MAIN', injectImmediately: true,
      func: sendBossGreeting, args: [{ jobId, accountId, phase: 'contact-status' }],
    }).catch(() => []);
    return probe?.result?.contacted === true;
  }

  return {
    concurrency,
    async resultJobs(sender, userId, applied, currentAccountId) {
      const owner = localUserScope(sender, userId);
      const receipts = (await browser.storage.local.get(KEY))[KEY] || [];
      let accountId = currentAccountId || applied.accountId;
      if (!currentAccountId) {
        let lastSeen = Date.parse(applied.syncedAt) || 0;
        for (const receipt of receipts) {
          const at = Date.parse(receipt.updatedAt);
          if (receipt.owner !== owner || !receipt.accountId || !(at > lastSeen)) continue;
          accountId = receipt.accountId;
          lastSeen = at;
        }
      }
      const greetingJobIds = accountId ? receipts.filter(receipt => receipt.accountId === accountId
        && (!receipt.owner || receipt.owner === owner)
        && (receipt.contactConfirmed === true || receipt.state === 'sent' || receipt.state === 'already_contacted')).map(receipt => receipt.jobId) : [];
      return { accountId, jobIds: applied.accountId === accountId ? applied.jobIds : [], greetingJobIds };
    },
    busy: () => inFlight.size > 0 || verifyingContacts,
    async verifyContacts(sender, input) {
      if (inFlight.size || verifyingContacts) throw new Error('请等招呼发送或核对结束。');
      const owner = localUserScope(sender, input?.userId);
      if (!Array.isArray(input?.jobs)) throw new Error('缺少待核对的岗位。');
      const jobs = new Map(input.jobs.map(job => [job?.jobId, job?.jobUrl]));
      const summary = { checked: 0, confirmed: [], remaining: 0, pause: '' };
      verifyingContacts = true;
      try {
        const receipts = (await browser.storage.local.get(KEY))[KEY] || [];
        const pending = receipts.filter(record => ['unknown', 'template_not_sent'].includes(record.state)
          && record.contactConfirmed !== true
          && (!record.owner || record.owner === owner) && jobs.has(record.jobId));
        summary.remaining = pending.length;
        for (const record of pending) {
          let url;
          try { url = jobDestination({ url: jobs.get(record.jobId) }); } catch { continue; }
          if (url.pathname !== `/job_detail/${record.jobId}.html`) continue;
          const tab = await browser.tabs.create({ url: url.href, active: false, openerTabId: sender.tab.id, windowId: sender.tab.windowId });
          try {
            const { accountId, documentId, failure } = await waitForJob(tab, url, record.jobId, false);
            if (failure?.pause) { summary.pause = failure.message; break; }
            summary.checked++;
            if (accountId !== record.accountId || !documentId || !await verifyContact(tab, record.jobId, accountId, documentId)) continue;
            await updateReceipt({ ...record, owner, contactConfirmed: true, updatedAt: new Date().toISOString() }, true);
            summary.confirmed.push(record.jobId);
            summary.remaining--;
          } finally {
            // This tab was created by a read-only check. Keep a focused page for the user.
            const current = await browser.tabs.get(tab.id).catch(() => null);
            if (!summary.pause && current && !current.active && !current.pinned && current.openerTabId === sender.tab.id)
              await browser.tabs.remove(tab.id).catch(() => {});
          }
        }
        return summary;
      } finally { verifyingContacts = false; }
    },
    forget: tabId => Promise.all([browser.storage.session.remove(reviewKey(tabId)), pool.forget(tabId)]),
    finish: (sender, input) => {
      if (!/^[a-f0-9-]{36}$/i.test(input?.batchId || '')) throw new Error('无效的招呼批次。');
      return pool.finish(sender.tab.id, input.batchId);
    },
    async focus(sender, input) {
      const tab = await reviewTab(sender, input, input?.jobId);
      if (!tab) throw new Error(pageFailure('closed').message);
      if (!(tab.pendingUrl || tab.url)?.startsWith('https://www.zhipin.com/'))
        throw new Error('原核对页已离开 BOSS，请重新勾选该岗位。');
      await browser.tabs.update(tab.id, { active: true });
      await browser.windows.update(tab.windowId, { focused: true });
      return { focused: true };
    },
    async send(sender, input) {
      if (!input || typeof input.operationId !== 'string' || !/^[a-f0-9-]{36}$/i.test(input.operationId)
        || input.job?.platform !== 'boss' || typeof input.text !== 'string' || !input.text.trim() || input.text.length > 500) {
        return { state: 'failed', message: '招呼请求无效，请重新准备。' };
      }
      let url;
      try { url = jobDestination({ url: input.job.jobUrl }); }
      catch { return { state: 'failed', message: '岗位链接无效，请重新搜索。' }; }
      const jobId = input.job.jobId;
      if (url.pathname !== `/job_detail/${jobId}.html`)
        return { state: 'failed', message: '岗位身份不一致，请重新选择。' };
      if (inFlight.has(jobId))
        return { state: 'unknown', message: '该岗位已有发送任务，请核对本次回执。' };
      if (verifyingContacts || inFlight.size >= concurrency || (inFlight.size && ownerTabId !== sender.tab.id))
        return { state: 'queued' };

      const owner = input.userId === undefined ? undefined : localUserScope(sender, input.userId);
      ownerTabId = sender.tab.id;
      inFlight.add(jobId);
      const pooled = typeof input.batchId === 'string' && /^[a-f0-9-]{36}$/i.test(input.batchId);
      let tab, leasedTabId, reviewId, reserved = false, created = false, keepForReview = false;
      let contactConfirmed = false;
      const withContact = receipt => contactConfirmed ? { ...receipt, contactConfirmed: true } : receipt;
      const openedTabs = new Set();
      const routeJobs = new Map();
      let onChatNavigation;
      try {
        const retrying = input.retryUnsent === true;
        let retryAccount;
        if (retrying) {
          const receipts = (await browser.storage.local.get(KEY))[KEY] || [];
          const priorAttempt = pooled && owner && receipts.find(item => item.owner === owner
            && item.jobId === jobId && item.operationId === input.operationId);
          if (priorAttempt?.state !== 'template_not_sent')
            return { state: 'unknown', message: '未能确认上次模板未发送，请在 BOSS 核对聊天记录。' };
          retryAccount = priorAttempt.accountId;
        }
        let resuming = input.reviewTabId !== undefined;
        if (resuming && Number.isInteger(input.reviewTabId) && !await browser.tabs.get(input.reviewTabId).catch(() => null)) {
          const receipts = (await browser.storage.local.get(KEY))[KEY] || [];
          if (receipts.some(item => item.jobId === jobId && item.operationId === input.operationId && item.state === 'template_not_sent'))
            resuming = false;
        }
        const prior = !resuming && await findUnsentTab(sender, jobId, url);
        tab = resuming ? await reviewTab(sender, input, jobId) : prior?.tab;
        if (pooled) {
          if (resuming && !tab) return pageFailure('closed');
          tab = await pool.acquire(sender, url, input.batchId, tab);
          if (!tab) return { state: 'queued' };
          leasedTabId = tab.id;
        } else if (!resuming && !tab) {
          tab = await browser.tabs.create({ url: url.href, active: false, openerTabId: ownerTabId, windowId: sender.tab.windowId });
          created = true;
        }
        if (!tab) return pageFailure('closed');
        reviewId = tab.id;
        const { accountId, documentId, failure } = await waitForJob(tab, url, jobId, resuming);
        if (failure) {
          if (failure.state === 'needs_review') {
            keepForReview = true;
            if (!resuming) await browser.storage.session.set({
              [reviewKey(tab.id)]: { owner: sender.tab.id, operationId: input.operationId, jobId, ...(prior && { accounts: prior.accounts }) },
            });
            return { ...failure, reviewTabId: tab.id };
          }
          if (created) await closeOwnedJob(tab, url);
          return failure;
        }
        const reviewAccounts = retrying ? [retryAccount] : prior?.accounts || tab.reviewAccounts;
        if (reviewAccounts && !reviewAccounts.includes(accountId)) {
          if (created) await closeOwnedJob(tab, url);
          return { state: 'failed', message: '当前 BOSS 账号与未发送记录不一致，请核对账号。' };
        }
        const record = { accountId, owner, jobId, operationId: input.operationId, state: 'template_not_sent', stage: 'opening', updatedAt: new Date().toISOString() };
        const previous = await updateReceipt(record, false);
        contactConfirmed = previous?.contactConfirmed === true && (!previous.owner || previous.owner === owner);
        const resumeTemplate = previous?.state === 'template_not_sent'
          && (retrying ? previous.owner === owner && previous.operationId === input.operationId
            : Boolean(reviewAccounts) || (resuming && previous.operationId === input.operationId));
        if (resumeTemplate) await updateReceipt(record, true);
        else if (previous) {
          if (previous.state === 'unknown' && (contactConfirmed || await verifyContact(tab, jobId, accountId, documentId))) {
            if (!contactConfirmed) await updateReceipt({ ...previous, owner, contactConfirmed: true, updatedAt: record.updatedAt }, true);
            if (created) await closeOwnedJob(tab, url);
            return { state: 'unknown', contactConfirmed: true, message: 'BOSS 已确认该岗位有过沟通，模板发送状态待核对。' };
          }
          if (created) await closeOwnedJob(tab, url);
          if (previous.state === 'template_not_sent')
            return withContact({ state: 'template_not_sent', diagnostic: previous.diagnostic, message: '该岗位先前已打开沟通，你的模板尚未发送。请核对聊天记录后补发。' });
          return ['sent', 'already_contacted'].includes(previous.state)
            ? { state: 'already_contacted', message: '该岗位已有招呼记录，已跳过重复发送。' }
            : { state: 'unknown', message: '该岗位上次结果待确认，请在 BOSS 核对，避免重复发送。' };
        }
        const identity = { jobId, accountId, resumeTemplate, operationId: input.operationId };
        const previousTabIds = new Set((await browser.tabs.query({ windowId: tab.windowId })).map(item => item.id));
        onChatNavigation = (id, change, candidate) => {
          if (!change.url || candidate.windowId !== tab.windowId
            || (id !== tab.id && (candidate.openerTabId !== tab.id || previousTabIds.has(id)))) return;
          const address = new URL(change.url);
          if (address.origin !== url.origin || !/^\/web\/geek\/chat\/?$/.test(address.pathname)) { routeJobs.delete(id); return; }
          const ids = address.searchParams.getAll('jobId');
          if (ids.length) routeJobs.set(id, ids.every(value => value === jobId) && routeJobs.get(id) !== null ? jobId : null);
        };
        browser.tabs.onUpdated.addListener(onChatNavigation);
        // Opening may replace the document before executeScript returns. No template
        // can be submitted by this phase, so it is safe to look for the resulting UI.
        let response = (await browser.scripting.executeScript({
          target: { tabId: tab.id, documentIds: [documentId] }, world: 'MAIN', injectImmediately: true,
          func: sendBossGreeting, args: [{ ...identity, phase: 'open' }],
        }).catch(() => []))[0]?.result;
        contactConfirmed ||= response?.contactConfirmed === true;
        if (response?.diagnostic === 'entry_unavailable') {
          const probe = await probeJob({ tabId: tab.id, documentIds: [documentId] }, jobId, url.pathname);
          if (probe?.result?.jobClosed) response = pageFailure('job_closed');
          else if (probe?.result?.state === 'verification') response = pageFailure('verification');
        }
        if (!response || response.state === 'opened') {
          const editor = await waitForEditor(tab, url, identity, previousTabIds, openedTabs, routeJobs);
          contactConfirmed ||= editor.contactConfirmed;
          reviewId = editor.reviewTabId ?? editor.target?.tabId ?? tab.id;
          response = editor.failure;
          if (editor.target) {
            await updateReceipt(withContact({ ...record, state: 'unknown', stage: 'submitting' }), true);
            reserved = true;
            response = (await browser.scripting.executeScript({
              target: editor.target, world: 'MAIN', injectImmediately: true,
              func: sendBossGreeting, args: [{ ...identity, phase: 'send', ...(routeJobs.has(editor.target.tabId) && { routeJobId: routeJobs.get(editor.target.tabId) }),
                text: input.text.trim().replace(/\r\n?/g, '\n') }],
            }))[0]?.result;
          }
        }
        if (!response || !['sent', 'already_contacted', 'failed', 'unknown', 'template_not_sent', 'needs_review'].includes(response.state))
          throw new Error('BOSS 未返回发送确认。');
        contactConfirmed ||= response.contactConfirmed === true;
        response = withContact(response);
        await updateReceipt(withContact({ ...record, state: response.state === 'needs_review' ? 'template_not_sent' : response.state,
          ...(response.diagnostic ? { diagnostic: response.diagnostic } : {}),
          stage: response.stage || response.reason || 'entry', updatedAt: new Date().toISOString() }), true);
        if (['unknown', 'template_not_sent', 'needs_review'].includes(response.state)) {
          if (pooled && !response.pause && (response.state === 'unknown' || (response.state === 'template_not_sent' && response.stage === 'editor'))) return response;
          keepForReview = true;
          await browser.storage.session.set({
            [reviewKey(reviewId)]: { owner: sender.tab.id, operationId: input.operationId, jobId, accounts: [accountId] },
          });
          return { ...response, reviewTabId: reviewId };
        }
        if (created) await closeOwnedJob(tab, url);
        return response;
      } catch {
        if (reserved) {
          const current = await browser.tabs.get(tab.id).catch(() => undefined);
          const state = current && destinationState(current, url.pathname);
          keepForReview = !pooled || state === 'login' || state === 'verification';
          return withContact({
            state: 'unknown',
            ...(state === 'login' || state === 'verification' ? { pause: true } : {}),
            message: '招呼结果待确认，请在 BOSS 核对，避免重复发送。',
          });
        }
        if (tab && created) await closeOwnedJob(tab, url);
        return { state: 'failed', message: '未能打开或核对 BOSS 岗位，尚未发送招呼。' };
      } finally {
        if (onChatNavigation) browser.tabs.onUpdated.removeListener(onChatNavigation);
        try {
          for (const id of openedTabs) {
            if (keepForReview && id === reviewId) continue;
            const child = await browser.tabs.get(id).catch(() => null);
            if (!child || child.openerTabId !== tab.id || child.windowId !== tab.windowId || child.active || child.pinned || child.pendingUrl) continue;
            if (child.url === 'about:blank' || /^https:\/\/www\.zhipin\.com\/web\/geek\/chat(?:[/?#]|$)/.test(child.url || ''))
              await browser.tabs.remove(id).catch(() => {});
          }
          if (leasedTabId !== undefined) await pool.release(leasedTabId, keepForReview && reviewId === leasedTabId);
        }
        finally {
          inFlight.delete(jobId);
          if (!inFlight.size) ownerTabId = undefined;
        }
      }
    },
  };
}
