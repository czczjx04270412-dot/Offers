import { searchParameters, detailParameters } from './protocol.js';
import { readBossDetail, parseBossDocument } from './detail.js';
import { parseJobDocument } from './documents.js';
import { bossReadError, bossReadFailure } from './boss-access.js';

export async function readBossList(params) {
  let response;
  try {
    response = await fetch('https://www.zhipin.com/wapi/zpgeek/search/joblist.json', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Requested-With': 'XMLHttpRequest' },
      body: new URLSearchParams(params).toString(),
      credentials: 'include', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(20000),
    });
  } catch { throw bossReadError({ message: 'BOSS 后台请求超时、跳转或连接中断，请检查平台登录和验证提示后恢复读取。', access: { state: 'unavailable' } }); }
  if (!response.ok) throw bossReadError(bossReadFailure(response.status));
  let data;
  try { data = await response.json(); }
  catch { throw bossReadError({ message: 'BOSS 未返回岗位数据，请检查登录或验证提示后恢复读取。', access: { state: 'unavailable', httpStatus: response.status } }); }
  if (data?.code !== 0) {
    throw bossReadError(bossReadFailure(response.status, data));
  }
  if (!Array.isArray(data.zpData?.jobList)) throw new Error('BOSS 岗位数据格式变化，已停止读取。');
  const fields = ['encryptJobId', 'jobName', 'brandName', 'salaryDesc', 'salary', 'cityName', 'areaDistrict',
    'jobDegree', 'jobExperience', 'brandIndustry', 'brandNatureName', 'jobType', 'jobTypeName',
    'graduateYear', 'applicationDeadline', 'publishTime', 'updateTime', 'postDescription', 'daysPerWeekDesc', 'leastMonthDesc', 'jobUrl', 'url', 'securityId', 'lid'];
  return {
    jobs: data.zpData.jobList.map(job => ({
      ...Object.fromEntries(fields.filter(key => ['string', 'number'].includes(typeof job?.[key])).map(key => [key, job[key]])),
      jobLabels: Array.isArray(job?.jobLabels) ? job.jobLabels.filter(value => typeof value === 'string') : [],
    })),
    hasMore: typeof data.zpData.hasMore === 'boolean' ? data.zpData.hasMore : null,
  };
}

export async function handleBossRead(message, sender) {
  if (message.command === 'FETCH_DETAIL' || message.command === 'READ_METADATA') {
    const params = detailParameters(message.payload);
    const data = await readBossDetail(params, input => parseJobDocument(sender.tab.id, parseBossDocument, input));
    if (data.error) throw Object.assign(new Error(data.error), data.platformAccess ? { platformAccess: data.platformAccess } : {});
    return data;
  }
  if (message.command !== 'PREPARE' && message.command !== 'FETCH_PAGE') throw new Error('不支持此 BOSS 读取操作。');
  const params = searchParameters(message.payload);
  if (message.command === 'PREPARE') return { ready: true };
  return readBossList(params);
}
