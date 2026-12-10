const validAccount = (id) =>
  typeof id === 'string' && /^[\w-]{1,100}$/.test(id);
const chatUrl = 'https://www.zhipin.com/web/geek/chat';
const verifiedReply = (row) =>
  row.replySource === 'boss-message-info' && row.replyId && row.replyVersion;

// Merge independent, account-checked reads. A submission is one source of a
// followup row; a verified HR message is another and never implies submission.
export function projectBossFollowup(binding, applications, messages) {
  const sources = [applications, messages];
  const accountIds = new Set(
    sources.map((source) => source?.accountId).filter(validAccount),
  );
  if (sources.some((source) => source?.requiresLogin) || accountIds.size > 1)
    return {
      ...binding,
      snapshot: undefined,
      seen: {},
      state: 'needs-login',
      error: 'BOSS 登录状态或账号已变化，请重新连接。',
    };
  const hasApplications =
    !applications?.error &&
    Array.isArray(applications?.records) &&
    validAccount(applications.accountId);
  const hasMessages =
    !messages?.error &&
    Array.isArray(messages?.replies) &&
    validAccount(messages.accountId);
  const errors = [
    !hasApplications &&
      `投递记录未同步：${applications?.error || '平台未返回投递记录。'}`,
    !hasMessages && `回复未同步：${messages?.error || '平台未返回回复状态。'}`,
  ].filter(Boolean);
  if (!hasApplications && !hasMessages) {
    const observed = [...accountIds][0];
    const retain = !observed || observed === binding.snapshot?.accountId;
    return {
      ...binding,
      snapshot: retain ? binding.snapshot : undefined,
      seen: retain ? binding.seen : {},
      state: 'error',
      error: errors.join(' '),
    };
  }
  const accountId = hasMessages ? messages.accountId : applications.accountId;
  const prior =
    binding.snapshot?.accountId === accountId ? binding.snapshot.records : [];
  const seen =
    binding.snapshot?.accountId === accountId ? binding.seen || {} : {};
  const applicationsByJob = new Map(
    prior
      .filter((row) => row.status === 'applied')
      .map((row) => [row.jobId, row]),
  );
  for (const row of hasApplications ? applications.records : [])
    applicationsByJob.set(row.jobId, row);
  const records = [...applicationsByJob.values()].map((row) => ({
    ...row,
    id: row.jobId,
    platform: 'boss',
    chatUrl,
    chatLabel: '打开平台消息页',
    replyVersion: '',
    replyId: undefined,
    replySource: undefined,
    hasNewReply: false,
  }));
  // Only retain records backed by message metadata. Old roster-only records
  // are re-established by this reader rather than treated as proof of a reply.
  const confirmed = new Map(
    prior.filter(verifiedReply).map((row) => [row.replyId, row]),
  );
  for (const reply of hasMessages ? messages.replies : []) {
    if (reply.lastIsHr !== true || !reply.id || !reply.version) continue;
    const previous = confirmed.get(reply.id);
    confirmed.set(reply.id, {
      id: `reply-${reply.id}`,
      jobId: reply.jobId || previous?.jobId || '',
      company: reply.company || previous?.company || '平台未提供企业名称',
      title: reply.title || previous?.title || '平台未提供岗位',
      appliedAt: '',
      resumeName: '',
      platform: 'boss',
      status: 'reply',
      evidence: 'boss-message-info',
      chatUrl,
      chatLabel: '打开平台消息页',
      replyId: reply.id,
      replySource: 'boss-message-info',
      replyVersion: reply.version,
      hasNewReply:
        !previous ||
        previous.hasNewReply ||
        previous.replyVersion !== reply.version ||
        reply.unread === true,
    });
  }
  for (const reply of confirmed.values()) {
    const applied =
      reply.jobId &&
      records.find((row) => row.jobId === reply.jobId && !row.replyId);
    const record = applied || { ...reply };
    Object.assign(record, {
      replyId: reply.replyId,
      replySource: 'boss-message-info',
      replyVersion: reply.replyVersion,
      hasNewReply:
        Boolean(reply.hasNewReply) &&
        seen[reply.replyId] !== reply.replyVersion &&
        seen[reply.id] !== reply.replyVersion,
    });
    if (!applied) records.push(record);
  }
  records.sort(
    (left, right) => Number(right.hasNewReply) - Number(left.hasNewReply),
  );
  const enabled = binding.enabled !== false;
  return {
    ...binding,
    enabled,
    state: enabled ? 'connected' : 'disconnected',
    seen,
    error: errors.join(' '),
    snapshot: {
      accountId,
      records,
      syncedAt: new Date().toISOString(),
      complete: hasApplications && applications.complete === true,
    },
  };
}
