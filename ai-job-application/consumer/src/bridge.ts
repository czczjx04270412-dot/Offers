export function bridge<T>(command: 'PING' | 'OPEN_BOSS' | 'PREPARE' | 'FETCH_PAGE' | 'FETCH_DETAIL' | 'READ_METADATA', payload?: unknown): Promise<T> {
  return new Promise((resolve, reject) => {
    const id = crypto.randomUUID();
    const cleanup = () => { clearTimeout(timer); window.removeEventListener('message', receive) };
    const receive = (event: MessageEvent) => {
      if (event.source !== window || event.origin !== location.origin || event.data?.channel !== 'knowvia-jobs-response'
        || event.data.version !== 1 || event.data.id !== id) return;
      // Pre-0.4 content scripts cannot remove their listener on extension reload.
      // Ignore that invalidated context's reply so the freshly injected bridge can
      // answer the same request without forcing a website refresh or losing rows.
      if (!event.data.ok && typeof event.data.error === 'string'
        && /扩展连接已断开|助手正在重新连接/.test(event.data.error)) return;
      cleanup();
      if (event.data.ok) resolve(event.data.data as T);
      else reject(new Error(typeof event.data.error === 'string' ? event.data.error : '扩展连接异常，请刷新后重试。'));
    };
    const timer = setTimeout(() => { cleanup(); reject(new Error(command === 'PING'
      ? '请先在当前 Chrome 或 Edge 浏览器安装 Knowvia 岗位读取助手，再刷新本页。'
      : '浏览器连接超时，请检查 BOSS 标签页后重试。')) }, command === 'PING' ? 1200 : 35000);
    window.addEventListener('message', receive);
    window.postMessage({ channel: 'knowvia-jobs-request', version: 1, id, command, payload }, location.origin);
  });
}
