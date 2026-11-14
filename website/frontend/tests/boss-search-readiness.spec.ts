import { expect, test } from '@playwright/test'
import { handleBossRead, readBossList } from '../../../ai-job-application/consumer/extension/boss.js'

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

test('BOSS业务码37和HTTP429只请求一次并暂停，错误信息不带账户数据', async () => {
  const original = globalThis.fetch
  let requests = 0
  try {
    globalThis.fetch = async () => {
      requests++
      return requests === 1 ? Response.json({ code: 37, message: '您的环境存在异常.', account: 'must-not-leak' })
        : new Response('limited', { status: 429 })
    }
    const params = { query: 'Agent', city: '100010000', page: '1', pageSize: '30' }
    await expect(readBossList(params)).rejects.toThrow('业务码 37')
    expect(requests).toBe(1)
    await expect(readBossList(params)).rejects.toThrow('HTTP 429')
    expect(requests).toBe(2)
  } finally { globalThis.fetch = original }
})
