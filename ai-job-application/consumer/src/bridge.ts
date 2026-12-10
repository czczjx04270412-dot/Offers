// Reuse the connection handshake: cached/database rows do not start another poller.
export interface PlatformAccessFailure {
  state: 'login_required' | 'verification_required' | 'rate_limited' | 'unavailable';
  httpStatus?: number;
  businessCode?: number;
}
let jobNavigationSupported = false;
const navigationListeners = new Set<() => void>();
export const getJobNavigationSupport = () => jobNavigationSupported;
export const subscribeJobNavigationSupport = (listener: () => void) => {
  navigationListeners.add(listener);
  return () => { navigationListeners.delete(listener); };
};
function setJobNavigationSupport(supported: boolean) {
  if (jobNavigationSupported === supported) return;
  jobNavigationSupported = supported;
  navigationListeners.forEach(listener => listener());
}

function request<T>(command: 'PING' | 'OPEN_BOSS' | 'OPEN_LIEPIN' | 'OPEN_SHIXISENG' | 'PREPARE' | 'FETCH_PAGE' | 'FETCH_DETAIL' | 'READ_METADATA'
  | 'SEND_GREETING' | 'FOCUS_GREETING' | 'FINISH_GREETING_BATCH' | 'VERIFY_BOSS_CONTACTS'
  | 'READ_BOSS_APPLICATIONS' | 'READ_FOLLOWUP' | 'CONNECT_FOLLOWUP' | 'DISCONNECT_FOLLOWUP' | 'ACK_FOLLOWUP'
  | 'OPEN_JOB' | 'JOB_OPEN_STATUS' | 'FOCUS_JOB'
  | 'AUTOFILL_START' | 'AUTOFILL_STATUS' | 'AUTOFILL_CANCEL' | 'AUTOFILL_FOCUS' | 'AUTOFILL_APPLIED' | 'AUTOFILL_RESPOND', payload?: unknown): Promise<T> {
  if (typeof window === 'undefined' || typeof location === 'undefined')
    return Promise.reject(new Error('浏览器连接需要在官网页面中使用。'));
  return new Promise((resolve, reject) => {
    const id = crypto.randomUUID();
    const cleanup = () => { clearTimeout(timer); clearTimeout(retry); window.removeEventListener('message', receive) };
    const receive = (event: MessageEvent) => {
      if (event.source === window && event.origin === location.origin && event.data?.channel === 'knowvia-jobs-ready' && event.data.version === 1) {
        // A ready event rescues a handshake lost before content-script installation.
        // Other requests are never replayed (including sends and selections).
        if (command === 'PING') post();
        return;
      }
      if (event.source !== window || event.origin !== location.origin || event.data?.channel !== 'knowvia-jobs-response'
        || event.data.version !== 1 || event.data.id !== id) return;
      // Pre-0.4 content scripts cannot remove their listener on extension reload.
      // Ignore that invalidated context's reply so the freshly injected bridge can
      // answer the same request without forcing a website refresh or losing rows.
      if (!event.data.ok && typeof event.data.error === 'string'
        && /扩展连接已断开|助手正在重新连接/.test(event.data.error)) return;
      cleanup();
      if (command === 'PING') setJobNavigationSupport(Boolean(event.data.ok && event.data.data?.job_navigation === true && !event.data.data?.updating));
      if (event.data.ok) resolve(event.data.data as T);
      else {
        const failure = event.data.platformAccess;
        const platformAccess: PlatformAccessFailure | undefined = failure && ['login_required', 'verification_required', 'rate_limited', 'unavailable'].includes(failure.state)
          ? { state: failure.state,
            ...(Number.isSafeInteger(failure.httpStatus) && failure.httpStatus >= 100 && failure.httpStatus <= 599 ? { httpStatus: failure.httpStatus } : {}),
            ...(Number.isSafeInteger(failure.businessCode) ? { businessCode: failure.businessCode } : {}) } : undefined;
        const message = typeof event.data.error === 'string' ? event.data.error : '扩展连接异常，请刷新后重试。';
        // Older helpers include diagnostics in parentheses. Keep their readable
        // instructions while the installed helper updates, without inferring login.
        const userMessage = message.replace(/[（(](?:HTTP\s*\d{3}|业务码\s*[-\w]+)(?:[，,]\s*(?:HTTP\s*\d{3}|业务码\s*[-\w]+))*[）)]/gi, '');
        reject(Object.assign(new Error(userMessage),
          platformAccess ? { platformAccess } : {}));
      }
    };
    const timer = setTimeout(() => { cleanup(); if (command === 'PING') setJobNavigationSupport(false); reject(new Error(command === 'PING'
      ? '浏览器助手暂未响应，请确认助手已启用；恢复连接后会自动重新读取。'
      : command.startsWith('AUTOFILL_') ? '官网填写助手连接超时，请检查扩展并重试。'
      : (payload as { platform?: string } | undefined)?.platform === 'shixiseng' ? '实习僧后台读取超时，请检查网络或平台提示后重试。'
      : (payload as { platform?: string } | undefined)?.platform === 'liepin' ? '猎聘后台读取超时，请检查网络或平台提示后重试。'
      : 'BOSS 后台读取超时，请检查网络或平台提示后重试。')) }, command === 'PING' ? 5000 : command === 'VERIFY_BOSS_CONTACTS' ? 180000 : command === 'SEND_GREETING' ? 110000 : 35000);
    const post = () => window.postMessage({ channel: 'knowvia-jobs-request', version: 1, id, command, payload }, location.origin);
    // One bounded retry covers a bridge installed after the initial request.
    // Successful handshakes resolve immediately; this adds no fixed wait.
    const retry = command === 'PING' ? setTimeout(post, 800) : undefined;
    window.addEventListener('message', receive);
    post();
  });
}

export interface BrowserConnection {
  checking: boolean
  connected: boolean
  browserRunning: boolean
}
let connection: BrowserConnection = { checking: true, connected: false, browserRunning: false }
const connectionListeners = new Set<() => void>()
export const getBrowserConnection = () => connection
export const subscribeBrowserConnection = (listener: () => void) => {
  connectionListeners.add(listener)
  return () => { connectionListeners.delete(listener) }
}
function publishConnection(next: BrowserConnection) {
  connection = next
  connectionListeners.forEach(listener => listener())
}
let pendingPing: Promise<unknown> | null = null
export function bridge<T>(command: Parameters<typeof request>[0], payload?: unknown): Promise<T> {
  if (command !== 'PING' || (payload && typeof payload === 'object' && 'resumeTask' in payload))
    return request<T>(command, payload)
  // Layout and record pages share one connection check; platform/busy PINGs remain distinct.
  if (payload === undefined && pendingPing) return pendingPing as Promise<T>
  publishConnection({ ...connection, checking: true })
  const operation = request<T>(command, payload).then(result => {
    const support = result as { installed?: boolean; browser_running?: boolean }
    publishConnection({ checking: false, connected: support?.installed === true, browserRunning: support?.browser_running === true })
    return result
  }, error => {
    publishConnection({ checking: false, connected: false, browserRunning: false })
    throw error
  })
  if (payload === undefined) {
    pendingPing = operation
    const clear = () => { if (pendingPing === operation) pendingPing = null }
    void operation.then(clear, clear)
  }
  return operation
}
