import { expect, test } from '@playwright/test'
import { handleBossRead, readBossList } from '../../../ai-job-application/consumer/extension/boss.js'
import { bossReadFailure } from '../../../ai-job-application/consumer/extension/boss-access.js'

test('平台失败按明确响应分类，错误结构只保留安全状态字段', () => {
  expect(bossReadFailure(401).access.state).toBe('login_required')
  expect(bossReadFailure(200, { code: 10, message: '请先登录', cookie: 'must-not-leak' }).access.state).toBe('login_required')
  const verification = bossReadFailure(200, { code: 37, message: '您的环境存在异常.', account: 'must-not-leak' })
  expect(verification.access).toEqual({ state: 'verification_required', httpStatus: 200, businessCode: 37 })
  expect(verification.message).toContain('查看提示')
  expect(verification.message).not.toMatch(/HTTP|业务码|200|37/)
  expect(JSON.stringify(verification)).not.toContain('must-not-leak')
  expect(bossReadFailure(429).access.state).toBe('rate_limited')
  expect(bossReadFailure(200, { code: 99, message: 'some internal account info' }).access.state).toBe('unavailable')
  expect(bossReadFailure(200, { code: 37, message: 'synthetic denial' }).access.state).toBe('unavailable')
})

test('BOSS后台准备校验输入，不依赖平台标签或发起网络请求', async () => {
  const query = { keyword: 'Agent开发', city: '100010000', page: 1 }
  await expect(handleBossRead({ command: 'PREPARE', payload: query }, { tab: { id: 1 } })).resolves.toEqual({ ready: true })
  await expect(handleBossRead({ command: 'PREPARE', payload: { ...query, city: 'invalid' } }, { tab: { id: 1 } })).rejects.toThrow('搜索参数无效')
})

test('BOSS后台列表只返回岗位白名单，正常空结果可结束', async () => {
  const original = globalThis.fetch
  let requests = 0
  try {
    globalThis.fetch = async (_url, init) => {
      requests++
      expect(init).toMatchObject({ credentials: 'include', redirect: 'error' })
      return Response.json({ code: 0, zpData: { hasMore: false, jobList: requests === 1 ? [
        { encryptJobId: 'synthetic', jobName: 'Agent开发', privateAccount: 'must-not-leak' },
      ] : [] } })
    }
    const params = { query: 'Agent', city: '100010000', page: '1', pageSize: '30' }
    expect(await readBossList(params)).toEqual({ jobs: [{ encryptJobId: 'synthetic', jobName: 'Agent开发', jobLabels: [] }], hasMore: false })
    expect(await readBossList(params)).toEqual({ jobs: [], hasMore: false })
    expect(requests).toBe(2)
  } finally { globalThis.fetch = original }
})

test('BOSS拒绝和限频只请求一次并暂停，操作提示与数字诊断分别返回', async () => {
  const original = globalThis.fetch
  let requests = 0
  try {
    globalThis.fetch = async () => {
      requests++
      return requests === 1 ? Response.json({ code: 37, message: '您的环境存在异常.', account: 'must-not-leak' })
        : new Response('limited', { status: 429 })
    }
    const params = { query: 'Agent', city: '100010000', page: '1', pageSize: '30' }
    await expect(readBossList(params)).rejects.toMatchObject({ message: expect.stringContaining('查看提示'),
      platformAccess: { state: 'verification_required', httpStatus: 200, businessCode: 37 } })
    expect(requests).toBe(1)
    await expect(readBossList(params)).rejects.toMatchObject({ message: expect.stringContaining('请求较频繁'),
      platformAccess: { state: 'rate_limited', httpStatus: 429 } })
    expect(requests).toBe(2)
  } finally { globalThis.fetch = original }
})
