// Same read-only source used by BOSS's own “已投递” sidebar, including mobile activity.
export async function readBossApplications(options = { force: true }) {
  let requiresLogin = false;
  try {
    if (location.origin !== 'https://www.zhipin.com') throw new Error('BOSS 来源页面已变化，请重新连接。');
    const accountId = String(globalThis._PAGE?.userId || globalThis._PAGE?.uid || '');
    if (!/^[\w-]{1,100}$/.test(accountId)) { requiresLogin = true; throw new Error('无法确认当前 BOSS 账号，请完成登录后同步。'); }
    const key = '__knowviaApplicationReadV1';
    let state = globalThis[key];
    if (!state || state.accountId !== accountId) state = globalThis[key] = { accountId };
    if (!options.force && state.snapshot) return { ...state.snapshot, stale: Date.now() - state.at >= 30000 };
    if (state.pending) return await state.pending;
    const operation = (async () => {
      const response = await fetch('/wapi/zprelation/resume/geekDeliverList', {
        credentials: 'include', signal: AbortSignal.timeout(15000), headers: { Accept: 'application/json' },
      });
      if (!response.ok) { requiresLogin = [401, 403, 429].includes(response.status); throw new Error(`BOSS 投递记录读取失败（HTTP ${response.status}）。`); }
      const data = await response.json();
      if (data?.code !== 0) throw new Error(typeof data?.message === 'string' ? data.message : 'BOSS 投递记录暂不可读取。');
      const rows = data.zpData?.cardList || data.zpData?.jobList;
      if (!Array.isArray(rows)) throw new Error('BOSS 投递记录格式已变化，请在平台核对。');
      if (accountId !== String(globalThis._PAGE?.userId || globalThis._PAGE?.uid || ''))
        throw new Error('BOSS 账号已切换，请重新同步投递记录。');
      const records = rows.map(row => {
        if (!row || typeof row.encryptJobId !== 'string' || !/^[\w-]{1,100}$/.test(row.encryptJobId)
          || typeof row.jobName !== 'string' || typeof row.brandName !== 'string')
          throw new Error('BOSS 投递记录字段已变化，请在平台核对。');
        return {
          jobId: row.encryptJobId, title: row.jobName, company: row.brandName,
          status: 'applied', evidence: 'boss-deliver-list',
          appliedAt: typeof row.deliverTime === 'string' ? row.deliverTime : '',
          resumeName: typeof row.resumeName === 'string' ? row.resumeName : '',
          url: `https://www.zhipin.com/job_detail/${row.encryptJobId}.html`,
        };
      });
      const snapshot = { accountId, records, syncedAt: new Date().toISOString(),
        complete: data.zpData?.hasMore === false || data.zpData?.total === records.length };
      state.snapshot = snapshot;
      state.at = Date.now();
      return snapshot;
    })();
    state.pending = operation;
    try { return await operation; }
    catch (error) { state.snapshot = null; throw error; }
    finally { if (state.pending === operation) state.pending = null; }
  } catch (error) { delete globalThis.__knowviaApplicationReadV1; return { error: error instanceof Error ? error.message : '投递记录读取失败。', requiresLogin }; }
}
