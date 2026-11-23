import { expect, test } from '@playwright/test'
import { httpReadFailure } from '../../../ai-job-application/consumer/extension/platform-access.js'
import { bossReadFailure } from '../../../ai-job-application/consumer/extension/boss-access.js'
import { handleLiepin } from '../../../ai-job-application/consumer/extension/liepin.js'
import { handleShixiseng } from '../../../ai-job-application/consumer/extension/shixiseng.js'
import { readBossApplications } from '../../../ai-job-application/consumer/extension/chat-platform.js'
import { readBossReplies } from '../../../ai-job-application/consumer/extension/followup.js'
import { readShixisengFollowup } from '../../../ai-job-application/consumer/extension/followup-shixiseng.js'

test('三个平台的HTTP错误提供操作说明，数字只存在于诊断字段', () => {
  for (const source of ['BOSS', '猎聘', '实习僧']) {
    for (const [status, state, instruction] of [[401, 'login_required', '请先登录'], [403, 'verification_required', '查看提示'],
      [429, 'rate_limited', '稍后再恢复'], [503, 'unavailable', '检查网络或平台提示']] as const) {
      const failure = httpReadFailure(source, status)
      expect(failure.access).toEqual({ state, httpStatus: status })
      expect(failure.message).toContain(source)
      expect(failure.message).toContain(instruction)
      expect(failure.message).not.toMatch(/HTTP|业务码|\d/)
    }
  }
})

test('实习僧投递同步把登录、访问受限和限频转为操作提示', async ({ page }) => {
  await page.route('https://www.shixiseng.com/**', route => route.fulfill({ contentType: 'text/html', body: '<h1>合成实习僧页面</h1>' }))
  await page.goto('https://www.shixiseng.com/')
  for (const status of [401, 403, 429, 500]) {
    await page.evaluate(status => {
      (window as any).$nuxt = {
        $store: { state: { isLogin: true, userInfo: { uuid: 'synthetic-user' } } },
        $proxyApi: { my: { getDeliverdList: async () => { throw Object.assign(new Error(`HTTP ${status}`), { response: { status } }) } } },
      }
    }, status)
    const result = await page.evaluate(readShixisengFollowup)
    expect(result.error).not.toMatch(/HTTP|业务码|\d/)
    expect(result.requiresLogin).toBe(status === 401)
    if (status === 401) expect(result.error).toContain('请登录实习僧')
  }
})

test('BOSS未知业务码不直接推断登录，明确登录和验证响应分别提示', () => {
  const unknown = bossReadFailure(200, { code: 32, message: 'private source message 200 403' })
  expect(unknown.access).toEqual({ state: 'unavailable', httpStatus: 200, businessCode: 32 })
  expect(unknown.message).toContain('检查网络或平台提示')
  expect(unknown.message).not.toMatch(/HTTP|业务码|private|\d/)
  expect(bossReadFailure(200, { code: 10, message: '请先登录' })).toMatchObject({
    message: expect.stringContaining('请先登录 BOSS'), access: { state: 'login_required' },
  })
  expect(bossReadFailure(200, { code: 37, message: '您的环境存在异常.' })).toMatchObject({
    message: expect.stringContaining('查看提示'), access: { state: 'verification_required' },
  })
})

test('猎聘与实习僧的列表和详情拒绝携带可操作状态，消息没有HTTP数字', async () => {
  const original = globalThis.fetch
  const originalChrome = (globalThis as any).chrome
  const sender = { tab: { id: 1, windowId: 1, incognito: false } }
  let responseStatus = 403
  const events = { addListener() {}, removeListener() {} }
  ;(globalThis as any).chrome = {
    tabs: {
      query: async () => [{ id: 2, status: 'complete', url: 'https://www.liepin.com/', incognito: false }],
      get: async () => ({ id: 2, status: 'complete', url: 'https://www.liepin.com/' }),
      onUpdated: events, onRemoved: events,
    },
    scripting: { executeScript: async () => [{ result: { status: responseStatus } }] },
  }
  const search = { keyword: 'Agent', city: '全国', degree: '', job_type: '', page: 1 }
  const adapters = [
    { read: handleLiepin, detail: { jobId: 'job/123', url: 'https://www.liepin.com/job/123.shtml' } },
    { read: handleShixiseng, detail: { jobId: 'inn_fixture01', url: 'https://www.shixiseng.com/intern/inn_fixture01' } },
  ]
  try {
    for (const adapter of adapters) {
      for (const [status, state] of [[401, 'login_required'], [403, 'verification_required'], [429, 'rate_limited']] as const) {
        responseStatus = status
        globalThis.fetch = async () => new Response('', { status })
        for (const [command, payload] of [['FETCH_PAGE', search], ['FETCH_DETAIL', adapter.detail]] as const) {
          await expect(adapter.read({ command, payload }, sender)).rejects.toMatchObject({
            message: expect.not.stringMatching(/HTTP|业务码|\d/), platformAccess: { state, httpStatus: status },
          })
        }
      }
    }
  } finally {
    globalThis.fetch = original
    if (originalChrome === undefined) delete (globalThis as any).chrome
    else (globalThis as any).chrome = originalChrome
  }
})

test('投递跟进中的HTTP和业务拒绝都显示平台处理说明', async ({ page }) => {
  await page.route('https://www.zhipin.com/web/geek/job', route => route.fulfill({ contentType: 'text/html', body: '<h1>合成平台页</h1>' }))
  let status = 403
  await page.route('https://www.zhipin.com/wapi/**', route => route.fulfill({ status,
    json: { code: 37, message: 'HTTP 200 业务码 37 private-source-message' } }))
  await page.goto('https://www.zhipin.com/web/geek/job')
  await page.evaluate(() => { (window as any)._PAGE = { userId: 'synthetic-user' } })
  for (const responseStatus of [403, 200]) {
    status = responseStatus
    const applications = await page.evaluate(readBossApplications)
    const replies = await page.evaluate(readBossReplies)
    for (const result of [applications, replies]) {
      expect(result.error).toContain('请打开 BOSS')
      expect(result.error).not.toMatch(/HTTP|业务码|private-source-message|\d/)
    }
  }
})
