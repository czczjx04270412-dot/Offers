const lastListRequestKey = 'knowvia:boss:last-list-request-at';

export async function sendBossListRequest<T>(
  current: () => boolean, wait: (ms: number) => Promise<void>, send: () => Promise<T>,
): Promise<T> {
  async function dispatch() {
    if (!current()) throw new Error('已停止读取。');
    // An exponential interval has a typical wait without a configured upper cutoff.
    const delayMs = Math.ceil(-Math.log1p(-Math.random()) * 3000);
    await wait(delayMs);
    if (!current()) throw new Error('已停止读取。');
    return send();
  }

  // A second tab must not start another list read while the first is waiting or sending.
  if (!navigator.locks) return dispatch();
  return navigator.locks.request(lastListRequestKey, { ifAvailable: true }, lock => {
    if (!lock) throw new Error('另一个页面正在读取 BOSS 岗位，请稍后再试。');
    return dispatch();
  });
}
