import { expect, test } from '@playwright/test'
import { createFollowup } from '../../../ai-job-application/consumer/extension/followup.js'
import { readShixisengFollowup } from '../../../ai-job-application/consumer/extension/followup-shixiseng.js'

test('实习僧原生投递分页及进度解析，不将“被查看”误认为 HR 新回复', async ({
  page,
}) => {
  await page.route('https://resume.shixiseng.com/**', (route) =>
    route.fulfill({ body: '<p>合成投递页面</p>' }),
  )
  await page.goto('https://resume.shixiseng.com/my/delivered')
  await page.evaluate(() => {
    ;(window as any).$nuxt = {
      $store: {
        state: { isLogin: true, userInfo: { uuid: 'synthetic-account' } },
      },
      $proxyApi: {
        my: {
          getDeliverdList: async (params: any) => ({
            code: 100,
            total: params.stype === 'delivered' ? 11 : 0,
            msg:
              params.stype === 'delivered'
                ? Array.from(
                    { length: params.page === 1 ? 10 : 1 },
                    (_, i) => ({
                      uuid: `deliver-${params.page}-${i}`,
                      deliver_status: 'checked',
                      is_unread: true,
                      time: 1794528000,
                      intern: {
                        company_name: '合成企业',
                        intern_name: '合成岗位',
                      },
                    }),
                  )
                : [],
          }),
        },
      },
    }
  })
  const result = await page.evaluate(readShixisengFollowup)
  expect(result.records).toHaveLength(11)
  expect(
    result.records.every(
      (record: any) =>
        record.hasNewReply === false && record.status === 'checked',
    ),
  ).toBe(true)
  expect(result.complete).toBe(true)
})

test('平台提醒按回复版本消除，旧未读标记不会重亮，新版本重新提醒', async () => {
  const storage: Record<string, any> = {}
  let version = 'reply-one',
    accountId = 'account-one'
  const api: any = {
    storage: {
      local: {
        get: async (key: string | null) =>
          structuredClone(key ? { [key]: storage[key] } : storage),
        set: async (values: any) =>
          Object.assign(storage, structuredClone(values)),
      },
    },
    tabs: {
      query: async () => [{ id: 4, incognito: false, status: 'complete' }],
    },
    scripting: {
      executeScript: async ({ func }: any) => [
        {
          result:
            func.name === 'readBossApplications'
              ? {
                  accountId,
                  syncedAt: new Date().toISOString(),
                  complete: true,
                  records: [
                    {
                      jobId: 'job-one',
                      company: '合成企业',
                      title: '合成岗位',
                      status: 'applied',
                      appliedAt: '',
                      resumeName: '',
                    },
                  ],
                }
              : {
                  accountId,
                  replies: [
                    {
                      id: 'hr-one',
                      jobId: 'job-one',
                      version,
                      lastIsHr: true,
                      unread: true,
                    },
                  ],
                },
        },
      ],
    },
  }
  const service = createFollowup(api)
  const sender = {
    url: 'http://127.0.0.1:5197/workspace/applications',
    tab: { incognito: false },
  }
  const input = { userId: 'synthetic-user', platform: 'boss' }
  let binding = await service.handle('READ_FOLLOWUP', sender, input)
  expect(binding.snapshot.records[0].hasNewReply).toBe(true)
  await service.handle('ACK_FOLLOWUP', sender, {
    ...input,
    accountId,
    recordId: 'job-one',
    replyVersion: version,
  })
  binding = await service.handle('READ_FOLLOWUP', sender, input)
  expect(binding.snapshot.records[0].hasNewReply).toBe(false)
  version = 'reply-two'
  binding = await service.handle('READ_FOLLOWUP', sender, input)
  expect(binding.snapshot.records[0].hasNewReply).toBe(true)
  accountId = 'account-two'
  binding = await service.handle('READ_FOLLOWUP', sender, input)
  expect(binding.snapshot.accountId).toBe('account-two')
  expect(binding.snapshot.records[0].hasNewReply).toBe(true)
})

test('四类折叠跟进、绿色提醒、点击跳转消除及刷新重入', async ({
  page,
}, testInfo) => {
  await page.addInitScript(() => {
    const fixture = ((window as any).followupFixture = {
      seen: false,
      version: 'one',
    })
    localStorage.setItem(
      'knowvia-applications-v1:local-resume-preview:boss:synthetic',
      JSON.stringify({
        accountId: 'synthetic',
        syncedAt: '2026-11-12T00:00:00Z',
        complete: false,
        records: [
          {
            jobId: 'legacy-job',
            company: '历史合成企业',
            title: '历史岗位',
            appliedAt: '',
            resumeName: '',
            status: 'applied',
            evidence: 'boss-deliver-list',
            url: 'https://www.zhipin.com/job_detail/legacy-job.html',
          },
        ],
      }),
    )
    window.addEventListener('message', (event) => {
      const request = event.data
      if (request?.channel !== 'knowvia-jobs-request') return
      const record = {
        id: 'job-one',
        company: '合成企业',
        title: '产品实习生',
        appliedAt: '2026-11-13',
        resumeName: '产品简历.pdf',
        status: 'applied',
        replyVersion: fixture.version,
        hasNewReply: !fixture.seen,
        chatUrl: 'https://www.zhipin.com/web/geek/chat',
      }
      if (request.command === 'ACK_FOLLOWUP') fixture.seen = true
      const data =
        request.command === 'PING'
          ? { installed: true, browser_running: true, followup: true }
          : {
              state:
                request.payload?.platform === 'boss'
                  ? 'connected'
                  : 'unsupported',
              error: request.payload?.platform === 'boss' ? '' : '数据源待核验',
              snapshot:
                request.payload?.platform === 'boss'
                  ? {
                      accountId: 'synthetic',
                      syncedAt: new Date().toISOString(),
                      records: [record],
                    }
                  : undefined,
            }
      window.postMessage(
        {
          channel: 'knowvia-jobs-response',
          version: 1,
          id: request.id,
          ok: true,
          data,
        },
        location.origin,
      )
    })
  })
  await page.route('**/api/applications/v1/status', (route) =>
    route.fulfill({ json: { ready: true, token: 'synthetic' } }),
  )
  await page.route('**/api/applications/v1/mailbox/**', (route) =>
    route.fulfill({
      json: {
        ready: true,
        identityMode: 'local-browser',
        gmailConfigured: false,
        state: 'disconnected',
        bindings: [],
      },
    }),
  )
  await page.goto('/workspace/applications')
  await expect(
    page.getByRole('heading', { name: '投递跟进', exact: true }),
  ).toBeVisible()
  await expect(page.locator('details')).toHaveCount(4)
  const nav = page.getByRole('navigation', { name: '工作台分区' })
  await expect(nav.getByRole('link', { name: 'HR 消息' })).toHaveCount(0)
  const links = await nav.getByRole('link').allTextContents()
  expect(links.indexOf('邮箱投递')).toBe(links.indexOf('模拟面试记录') + 1)
  const group = page.locator('details').first()
  await expect(
    group.locator('summary').getByText('有新回复', { exact: true }),
  ).toBeVisible()
  await expect(group.getByLabel('BOSS直聘有新回复')).toBeVisible()
  expect(
    await group
      .locator('summary')
      .getByText('有新回复')
      .evaluate((el) => getComputedStyle(el).color),
  ).toBe('rgb(22, 131, 71)')
  await group.locator('summary').click()
  await expect(group.getByRole('table')).toContainText('产品简历.pdf')
  await expect(group.getByRole('table')).toContainText('历史合成企业')
  await page.route('https://www.zhipin.com/**', (route) =>
    route.fulfill({ body: '合成聊天目的页' }),
  )
  const popupPromise = page.waitForEvent('popup')
  await group
    .getByRole('row')
    .filter({ hasText: '产品实习生' })
    .getByRole('link', { name: '前往聊天' })
    .click()
  const popup = await popupPromise
  await expect(popup).toHaveURL('https://www.zhipin.com/web/geek/chat')
  await popup.close()
  await expect(group.getByLabel('BOSS直聘有新回复')).toHaveCount(0)
  await group.locator('summary').click()
  await expect(group.locator('summary').getByText('有新回复')).toHaveCount(0)
  await group.locator('summary').click()
  await group.getByRole('button', { name: '同步记录' }).click()
  await expect(group.getByLabel('BOSS直聘有新回复')).toHaveCount(0)
  await page.evaluate(() => {
    ;(window as any).followupFixture.version = 'two'
    ;(window as any).followupFixture.seen = false
  })
  await group.getByRole('button', { name: '同步记录' }).click()
  await expect(group.getByLabel('BOSS直聘有新回复')).toBeVisible()
  await page.screenshot({
    path: testInfo.outputPath('followup-desktop.png'),
    fullPage: true,
  })
  await page.setViewportSize({ width: 390, height: 1000 })
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true)
  await page.screenshot({
    path: testInfo.outputPath('followup-mobile.png'),
    fullPage: true,
  })
})

test('邮箱页管理绑定和记录，投递统一进入官网企业入口', async ({ page }) => {
  const sends: any[] = []
  let bound = false
  await page.route('**/api/applications/v1/status', (route) =>
    route.fulfill({ json: { ready: true, token: 'synthetic' } }),
  )
  await page.route('**/api/applications/v1/mailbox/**', (route) => {
    const action = new URL(route.request().url()).pathname.split('/').pop()
    if (action === 'bind') {
      bound = true
      return route.fulfill({ json: { id: 'binding-one' } })
    }
    if (action === 'bindings')
      return route.fulfill({
        json: {
          bindings: bound
            ? [
                {
                  id: 'binding-one',
                  provider: 'qq',
                  address: 'synthetic@qq.com',
                  state: 'connected',
                },
              ]
            : [],
        },
      })
    if (action === 'send') {
      const data = route.request().postDataJSON()
      sends.push(data)
      return route.fulfill({
        json: {
          operationId: data.operationId,
          state: 'sent',
          message: '邮件服务器已接受发送。',
        },
      })
    }
    return route.fulfill({
      json: {
        ready: true,
        identityMode: 'local-browser',
        gmailConfigured: false,
      },
    })
  })
  await page.addInitScript(() =>
    window.addEventListener('message', (event) => {
      if (event.data?.channel === 'knowvia-jobs-request')
        window.postMessage(
          {
            channel: 'knowvia-jobs-response',
            version: 1,
            id: event.data.id,
            ok: true,
            data: { installed: true },
          },
          location.origin,
        )
    }),
  )
  await page.goto('/workspace/email')
  await page.getByLabel('邮箱地址', { exact: true }).fill('synthetic@qq.com')
  await page
    .getByLabel('客户端授权码', { exact: true })
    .fill('synthetic-secret')
  await page.getByRole('button', { name: '验证并绑定' }).click()
  await expect(page.getByLabel('客户端授权码', { exact: true })).toHaveValue('')
  await expect(
    page
      .getByRole('region', { name: '邮箱绑定' })
      .getByText('synthetic@qq.com', { exact: true }),
  ).toBeVisible()
  await expect(page.getByRole('region', { name: '发送简历邮件' })).toHaveCount(
    0,
  )
  await expect(page.getByLabel('收件邮箱')).toHaveCount(0)
  await expect(
    page.getByRole('link', { name: '前往官网企业投递' }),
  ).toHaveAttribute('href', '/applications?source=catalog')
  expect(sends).toHaveLength(0)
  expect(
    await page.evaluate(
      () => JSON.stringify(localStorage) + JSON.stringify(sessionStorage),
    ),
  ).not.toContain('synthetic-secret')
})
