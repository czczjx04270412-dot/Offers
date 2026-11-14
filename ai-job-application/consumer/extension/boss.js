import { searchParameters, detailParameters } from './protocol.js';
import { readBossDetail, parseBossDocument } from './detail.js';
import { parseJobDocument } from './documents.js';

export async function readBossList(params) {
  let response;
  try {
    response = await fetch(`https://www.zhipin.com/wapi/zpgeek/search/joblist.json?${new URLSearchParams(params)}`, {
      credentials: 'include', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(20000),
    });
  } catch { throw new Error('BOSS 后台请求超时、跳转或连接中断，请检查平台登录和验证提示后恢复读取。'); }
  if (!response.ok) throw new Error(response.status === 429
    ? 'BOSS 提示请求过于频繁（HTTP 429），已暂停读取，请勿连续重试。'
    : `BOSS 列表请求未成功（HTTP ${response.status}），已暂停读取，请查看 BOSS 页面提示。`);
  let data;
  try { data = await response.json(); }
  catch { throw new Error('BOSS 未返回岗位数据，请检查登录或验证提示后恢复读取。'); }
  if (data?.code !== 0) {
    if (data?.code === 37 && typeof data.message === 'string' && /环境.*异常/.test(data.message)) {
      throw new Error(`BOSS 提示当前访问环境异常（HTTP ${response.status}，业务码 37），后台读取已暂停，请打开 BOSS 查看提示后恢复，勿连续重试。`);
    }
    const code = Number.isSafeInteger(data?.code) ? `，业务码 ${data.code}` : '，缺少有效业务码';
    throw new Error(`BOSS 列表请求未成功（HTTP ${response.status}${code}），已暂停读取，请查看 BOSS 页面提示。`);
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
    if (data.error) throw new Error(data.error);
    return data;
  }
  if (message.command !== 'PREPARE' && message.command !== 'FETCH_PAGE') throw new Error('不支持此 BOSS 读取操作。');
  const params = searchParameters(message.payload);
  if (message.command === 'PREPARE') return { ready: true };
  return readBossList(params);
}
