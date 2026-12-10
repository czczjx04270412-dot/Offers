// Only the local Knowvia development/test origins can use this bridge.
(() => {
  const origins = ['http://127.0.0.1:5186', 'http://localhost:5186', 'http://127.0.0.1:5197'];
  if (window !== window.top || !origins.includes(location.origin)) return;
  // A reloaded extension reconnects existing website tabs without refreshing them.
  // Remove the old, invalidated listener before installing the replacement.
  const replaced = 'knowvia-jobs-bridge-replaced';
  document.dispatchEvent(new Event(replaced));
  const commands = new Set(['PING', 'OPEN_BOSS', 'OPEN_LIEPIN', 'OPEN_SHIXISENG', 'PREPARE', 'FETCH_PAGE', 'FETCH_DETAIL', 'READ_METADATA',
    'SEND_GREETING', 'FOCUS_GREETING', 'FINISH_GREETING_BATCH', 'VERIFY_BOSS_CONTACTS',
    'READ_BOSS_APPLICATIONS', 'READ_FOLLOWUP', 'CONNECT_FOLLOWUP', 'DISCONNECT_FOLLOWUP', 'ACK_FOLLOWUP', 'OPEN_JOB', 'JOB_OPEN_STATUS', 'FOCUS_JOB',
    'AUTOFILL_START', 'AUTOFILL_STATUS', 'AUTOFILL_CANCEL', 'AUTOFILL_FOCUS', 'AUTOFILL_APPLIED', 'AUTOFILL_RESPOND']);
  const receive = async event => {
    const message = event.data;
    if (event.source !== window || event.origin !== location.origin || message?.channel !== 'knowvia-jobs-request'
      || message.version !== 1 || typeof message.id !== 'string' || message.id.length > 80 || !commands.has(message.command)) return;
    let response;
    try { response = await chrome.runtime.sendMessage(message); }
    catch { response = { ok: false, error: '浏览器助手正在重新连接，请稍后再试。' }; }
    window.postMessage({ channel: 'knowvia-jobs-response', version: 1, id: message.id, ...response }, location.origin);
  };
  window.addEventListener('message', receive);
  const progress = (message, sender) => {
    if (sender.id === chrome.runtime.id && message?.channel === 'knowvia-application-progress' &&
      typeof message.taskId === 'string') {
      window.dispatchEvent(new CustomEvent('knowvia-application-progress', { detail: { taskId: message.taskId } }));
    }
  };
  chrome.runtime.onMessage.addListener(progress);
  document.addEventListener(replaced, () => {
    window.removeEventListener('message', receive);
    try { chrome.runtime.onMessage.removeListener(progress); } catch { /* Previous extension context was reloaded. */ }
  }, { once: true });
  window.postMessage({ channel: 'knowvia-jobs-ready', version: 1 }, location.origin);
})();
