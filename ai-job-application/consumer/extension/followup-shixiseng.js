// Read-only methods and fields verified in the native /my/delivered page.
// A platform progress unread flag is not proof of a new HR conversation reply.
export async function readShixisengFollowup() {
  try {
    if (!['https://www.shixiseng.com', 'https://resume.shixiseng.com'].includes(location.origin))
      throw new Error('实习僧来源页面已改变。');
    const app = globalThis.$nuxt;
    const accountId = String(app?.$store?.state.userInfo?.uuid || '');
    if (!app?.$store?.state.isLogin || !/^[\w-]{1,128}$/.test(accountId))
      return { error: '请登录实习僧后同步投递。', requiresLogin: true };
    const reader = app.$proxyApi?.my;
    if (typeof reader?.getDeliverdList !== 'function')
      throw new Error('实习僧投递组件尚未就绪，请连接“我的投递”页面。');
    const statuses = ['delivered', 'checked', 'undeter', 'written', 'notify', 'reject', 'employed'];
    let complete = true;
    const groups = await Promise.all(statuses.map(async stype => {
      const rows = [];
      let pages = 1;
      for (let page = 1; page <= pages; page++) {
        const data = await reader.getDeliverdList({ page, stype, intern_type: '' });
        if (data?.code !== 100 || !Array.isArray(data.msg) || !Number.isInteger(data.total))
          throw new Error('实习僧投递接口未返回有效记录，请检查登录状态。');
        pages = Math.min(5, Math.ceil(data.total / 10));
        if (data.total > 50) complete = false;
        rows.push(...data.msg);
      }
      return rows;
    }));
    if (accountId !== String(app.$store.state.userInfo?.uuid || ''))
      return { error: '实习僧账号已切换，请重新连接。', requiresLogin: true };
    const records = groups.flat().map(row => {
      if (!/^[\w-]{1,128}$/.test(row.uuid) || !row.intern || typeof row.intern.company_name !== 'string'
        || typeof row.intern.intern_name !== 'string' || !statuses.includes(row.deliver_status))
        throw new Error('实习僧投递字段发生变化，已暂停同步。');
      return { id: row.uuid, platform: 'shixiseng', company: row.intern.company_name,
        title: row.intern.intern_name, appliedAt: Number.isFinite(row.time) && row.time > 0 ? new Date(row.time * 1000).toISOString() : '',
        resumeName: '', status: row.deliver_status, evidence: 'shixiseng-deliver-list',
        replyVersion: '', hasNewReply: false, chatUrl: '' };
    });
    return { accountId, records: [...new Map(records.map(row => [row.id, row])).values()], syncedAt: new Date().toISOString(), complete };
  } catch (error) {
    const status = Number(error.response?.status ?? error.code);
    const instructions = { 401: '请登录实习僧后同步投递。',
      403: '实习僧暂时限制了访问，请打开平台查看登录或验证提示后重试。',
      429: '实习僧提示请求较频繁，请稍后再同步投递。' };
    return { error: Number.isInteger(status) ? instructions[status] || '实习僧投递同步暂不可用，请检查网络或平台提示后重试。'
      : error.message || '实习僧投递同步失败。', requiresLogin: status === 401 };
  }
}
