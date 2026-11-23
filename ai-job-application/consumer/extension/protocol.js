export const ORIGINS = new Set(['http://127.0.0.1:5186', 'http://localhost:5186', 'http://127.0.0.1:5197']);

export function localUserScope(sender, userId) {
  if (typeof userId !== 'string' || !/^[\w-]{1,100}$/.test(userId)) throw new Error('工作台用户身份无效。');
  return `${new URL(sender.url).origin}:${userId}:${Boolean(sender.tab.incognito)}`;
}
export function authorizedSender(sender, extensionId) {
  try {
    return sender.id === extensionId && Number.isInteger(sender.tab?.id) && sender.frameId === 0
      && ORIGINS.has(new URL(sender.url).origin) && ORIGINS.has(new URL(sender.tab.url).origin);
  } catch { return false; }
}
export function searchParameters(input) {
  if (!input || typeof input.keyword !== 'string' || !input.keyword.trim() || input.keyword.length > 100
    || !/^\d{9}$/.test(input.city) || !Number.isInteger(input.page) || input.page < 1 || input.page > 500)
    throw new Error('搜索参数无效，请重新搜索。');
  const params = { query: input.keyword.trim(), city: input.city, page: String(input.page), pageSize: '30' };
  if (['202', '203', '204', '205'].includes(input.degree)) params.degree = input.degree;
  if (input.job_type === '实习') params.jobType = '1902';
  return params;
}

export function detailParameters(input) {
  if (!input || typeof input.jobId !== 'string' || !/^[\w-]{1,100}$/.test(input.jobId)
    || typeof input.securityId !== 'string' || input.securityId.length > 2000)
    throw new Error('岗位详情参数无效，请重新搜索。');
  const params = { jobId: input.jobId, securityId: input.securityId };
  for (const key of ['needsGraduation', 'needsDeadline']) {
    if (typeof input[key] === 'boolean') params[key] = input[key];
  }
  return params;
}
