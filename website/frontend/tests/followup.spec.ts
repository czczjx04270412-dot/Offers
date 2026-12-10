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

test('已投递标记按用户和平台账号保存，只采纳正式投递回执', async () => {
  const storage: Record<string, unknown> = {}
  const api = { storage: { local: {
    get: async (key: string) => ({ [key]: storage[key] }),
    set: async (values: Record<string, unknown>) => { Object.assign(storage, values) },
  } } }
  const service = createFollowup(api)
  const sender = { url: 'http://127.0.0.1:5197/applications', tab: { incognito: false } }
  const receipt = (jobId: string) => ({ jobId, status: 'applied', evidence: 'boss-deliver-list' })
  const snapshot = { accountId: 'account-a', syncedAt: '2026-11-20T01:00:00Z', records: [
    receipt('first'), { jobId: 'greeted', status: 'reply', evidence: 'boss-friend-list' },
    { status: 'applied', evidence: 'boss-deliver-list' },
  ] }
  await service.appliedJobs(sender, 'user-a', snapshot)
  const offline = () => service.appliedJobs(sender, 'user-a', undefined)
  expect((await offline()).jobIds).toEqual(['first'])
  expect((await service.appliedJobs(sender, 'user-b', undefined)).jobIds).toEqual([])
  await Promise.all(['next', 'another'].map(id => service.appliedJobs(sender, 'user-a', { ...snapshot, records: [receipt(id)] })))
  expect((await offline()).jobIds.sort()).toEqual(['another', 'first', 'next'])
  await service.appliedJobs(sender, 'user-a', { ...snapshot, accountId: 'account-b', syncedAt: '2026-11-20T02:00:00Z', records: [receipt('second-account')] })
  await service.appliedJobs(sender, 'user-a', snapshot)
  expect(await offline()).toMatchObject({ accountId: 'account-b', jobIds: ['second-account'] })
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
  await expect(nav.getByLabel('投递跟进有新回复')).toBeVisible()
  const dotPosition = await nav
    .getByRole('link', { name: '投递跟进', exact: true })
    .evaluate((link) => {
      const dot = link.querySelector('[aria-label="投递跟进有新回复"]')!
      const bounds = link.getBoundingClientRect()
      const marker = dot.getBoundingClientRect()
      return {
        top: marker.top - bounds.top,
        left: marker.left - bounds.left,
        color: getComputedStyle(dot).backgroundColor,
      }
    })
  expect(dotPosition).toEqual({ top: 5, left: 5, color: 'rgb(22, 156, 82)' })
  expect(
    await group
      .locator('summary')
      .getByText('有新回复')
      .evaluate((el) => getComputedStyle(el).color),
  ).toBe('rgb(22, 131, 71)')
  await group.locator('summary').click()
  await expect(group.getByRole('table')).toContainText('产品简历.pdf')
  await expect(group.getByRole('table')).toContainText('历史合成企业')
  await expect(group.locator('tbody tr').first().getByRole('cell').first()).toHaveText('合成企业')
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
  await expect(nav.getByLabel('投递跟进有新回复')).toHaveCount(0)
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

test.describe('邮箱投递展示', () => {
  test.use({ timezoneId: 'Asia/Shanghai' })
  test('邮箱跟进与历史页使用 QQ 登录入口并提示绑定账号', async ({ page }) => {
    const destination =
      'https://wx.mail.qq.com/login/loginpage?cancel_login=true'
    let viewed = false
    const record = {
      id: 'synthetic-email-job',
      company: '合成企业',
      title: '合成岗位',
      appliedAt: '2026-11-15T10:06:52.612410+00:00',
      resumeName: '合成简历.pdf',
      status: 'sent',
      replyVersion: 'reply-one',
      chatUrl: destination,
      mailboxAddress: 'synthetic@qq.com',
    }
    await page.addInitScript(() =>
      window.addEventListener('message', (event) => {
        const request = event.data
        if (request?.channel !== 'knowvia-jobs-request') return
        window.postMessage(
          {
            channel: 'knowvia-jobs-response',
            version: 1,
            id: request.id,
            ok: true,
            data:
              request.command === 'PING'
                ? { installed: true, followup: true }
                : { state: 'unsupported', error: '' },
          },
          location.origin,
        )
      }),
    )
    await page.route('**/api/applications/v1/status', (route) =>
      route.fulfill({ json: { ready: true, token: 'synthetic' } }),
    )
    await page.route('**/api/applications/v1/mailbox/**', (route) => {
      const action = new URL(route.request().url()).pathname.split('/').pop()
      if (action === 'session')
        return route.fulfill({
          json: { identityMode: 'local-browser', gmailConfigured: false },
        })
      if (action === 'bindings')
        return route.fulfill({
          json: {
            bindings: [
              {
                id: 'binding-one',
                provider: 'qq',
                address: 'synthetic@qq.com',
                state: 'connected',
              },
            ],
          },
        })
      if (action === 'ack') {
        viewed = true
        return route.fulfill({ json: { acknowledged: true } })
      }
      if (action === 'sync') return route.fulfill({ json: { accepted: true } })
      return route.fulfill({
        json: {
          state: 'connected',
          syncing: false,
          snapshot: {
            accountId: 'synthetic-owner',
            syncedAt: new Date().toISOString(),
            records: [{ ...record, hasNewReply: !viewed }],
          },
        },
      })
    })
    await page.context().route(destination, (route) =>
      route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: '<meta charset="utf-8"><h1>QQ邮箱登录</h1>',
      }),
    )
    for (const path of ['/workspace/applications', '/workspace/email']) {
      await page.goto(path)
      if (path.endsWith('applications'))
        await page.locator('details').last().locator('summary').click()
      const row = page.getByRole('row').filter({ hasText: '合成企业' })
      await expect(row.getByText('登录 synthetic@qq.com')).toBeVisible()
      const timestamp = row.locator('time')
      await expect(timestamp.locator('span')).toHaveText([
        '2026/11/15',
        '18:06',
      ])
      const positions = await timestamp
        .locator('span')
        .evaluateAll((elements) =>
          elements.map((element) => element.getBoundingClientRect().top),
        )
      expect(positions[1]).toBeGreaterThan(positions[0])
      await expect(timestamp).not.toContainText('T10:06')
      const link = row.getByRole('link', { name: '前往聊天' })
      await expect(link).toHaveAttribute('href', destination)
      const opened = page.waitForEvent('popup')
      await link.click()
      const popup = await opened
      await expect(popup).toHaveURL(destination)
      await expect(
        popup.getByRole('heading', { name: 'QQ邮箱登录' }),
      ).toBeVisible()
      await popup.close()
    }
  })
})

test('新邮箱回复在已打开的两处页面自动显示，静默刷新不闪同步状态', async ({
  page,
}) => {
  await page.clock.install()
  await page.addInitScript(() => {
    const originalFetch = window.fetch.bind(window)
    window.fetch = (input, options) => {
      if (String(input).endsWith('/api/applications/v1/mailbox/events')) {
        const stream = new ReadableStream({
          start(controller) {
            ;(window as any).mailEventController = controller
            controller.enqueue(
              new TextEncoder().encode('data: {"version": 0}\n\n'),
            )
            options?.signal?.addEventListener('abort', () =>
              controller.error(new DOMException('Aborted', 'AbortError')),
            )
          },
        })
        return Promise.resolve(
          new Response(stream, {
            headers: { 'Content-Type': 'text/event-stream' },
          }),
        )
      }
      return originalFetch(input, options)
    }
  })
  let available = false
  let syncRequests = 0
  let reads = 0
  let holdRead = false
  let release: () => void = () => {}
  let held = Promise.resolve()
  await page.addInitScript(() =>
    window.addEventListener('message', (event) => {
      const request = event.data
      if (request?.channel === 'knowvia-jobs-request')
        window.postMessage(
          {
            channel: 'knowvia-jobs-response',
            version: 1,
            id: request.id,
            ok: true,
            data:
              request.command === 'PING'
                ? { installed: true, followup: true }
                : { state: 'unsupported' },
          },
          location.origin,
        )
    }),
  )
  await page.route('**/mock-interview/api/sessions**', (route) =>
    route.fulfill({ json: { items: [], has_more: false } }),
  )
  await page.route('**/api/applications/v1/status', (route) =>
    route.fulfill({ json: { ready: true, token: 'synthetic' } }),
  )
  await page.route('**/api/applications/v1/mailbox/**', async (route) => {
    const action = new URL(route.request().url()).pathname.split('/').pop()
    if (action === 'session')
      return route.fulfill({
        json: { identityMode: 'local-browser', gmailConfigured: false },
      })
    if (action === 'bindings')
      return route.fulfill({
        json: {
          bindings: [
            {
              id: 'binding-one',
              provider: 'qq',
              address: 'synthetic@qq.com',
              state: 'connected',
            },
          ],
        },
      })
    if (action === 'sync') {
      syncRequests++
      return route.fulfill({ json: { accepted: true } })
    }
    if (action === 'followup') {
      reads++
      if (holdRead) await held
      return route.fulfill({
        json: {
          state: 'connected',
          syncing: false,
          snapshot: {
            accountId: 'synthetic-owner',
            syncedAt: new Date().toISOString(),
            records: [
              {
                id: 'synthetic-job',
                company: '新回复合成企业',
                title: '合成岗位',
                appliedAt: '2026-11-16',
                resumeName: '简历.pdf',
                status: 'sent',
                hasNewReply: available,
                replyVersion: available ? 'new-reply' : '',
                chatUrl:
                  'https://wx.mail.qq.com/login/loginpage?cancel_login=true',
              },
            ],
          },
        },
      })
    }
    return route.fulfill({ json: {} })
  })
  for (const path of ['/workspace/applications', '/workspace/email']) {
    available = false
    const sidebarDot = page
      .getByRole('navigation', { name: '工作台分区' })
      .getByLabel('投递跟进有新回复')
    const beforeSync = syncRequests
    await page.goto(path)
    const applications = path.endsWith('applications')
    const group = page.locator('details').last()
    if (applications) {
      await expect(group.locator('summary')).toContainText('1 条记录')
      await expect(group.getByLabel('邮箱有新回复')).toHaveCount(0)
    } else
      await expect(
        page.getByRole('row').filter({ hasText: '新回复合成企业' }),
      ).toBeVisible()
    await expect.poll(() => syncRequests).toBeGreaterThan(beforeSync)
    await expect(sidebarDot).toHaveCount(0)
    const previousReads = reads
    held = new Promise<void>((resolve) => {
      release = resolve
    })
    holdRead = true
    available = true
    await page.evaluate(() => {
      ;(window as any).mailEventController.enqueue(
        new TextEncoder().encode('data: {"version": 1}\n\n'),
      )
    })
    await expect.poll(() => reads).toBeGreaterThan(previousReads)
    if (applications)
      await expect(group.locator('summary')).not.toContainText('正在同步')
    holdRead = false
    release()
    if (applications) {
      await expect(group.getByLabel('邮箱有新回复')).toBeVisible()
      await expect(sidebarDot).toBeVisible()
      const navigation = page.getByRole('navigation', { name: '工作台分区' })
      await navigation
        .getByRole('link', { name: '投递简历模板', exact: true })
        .click()
      await expect(
        page.getByRole('heading', { name: '投递简历模板', exact: true }),
      ).toBeVisible()
      await expect(sidebarDot).toBeVisible()
      await navigation
        .getByRole('link', { name: '投递跟进', exact: true })
        .click()
    } else
      await expect(
        page
          .getByRole('row')
          .filter({ hasText: '新回复合成企业' })
          .getByText('有新回复'),
      ).toBeVisible()
    await expect(sidebarDot).toBeVisible()
    const previousSyncs = syncRequests
    await page.getByRole('button', { name: '刷新数据' }).click()
    await expect.poll(() => syncRequests).toBeGreaterThan(previousSyncs)
  }
})

test('邮箱事件流解析分段通知、断线重连，离开后停止监听', async ({ page }) => {
  await page.clock.install()
  await page.route('**/api/applications/v1/status', (route) =>
    route.fulfill({ json: { ready: true, token: 'synthetic-stream-token' } }),
  )
  await page.route('**/api/applications/v1/mailbox/session', (route) =>
    route.fulfill({ json: { identityMode: 'local-browser' } }),
  )
  await page.goto('/')
  await page.evaluate(async () => {
    const state = ((window as any).streamTest = {
      connections: 0,
      updates: 0,
      hasAuthHeader: false,
      url: '',
    })
    const originalFetch = window.fetch.bind(window)
    window.fetch = (input, options) => {
      if (String(input).endsWith('/api/applications/v1/mailbox/events')) {
        state.connections++
        state.url = String(input)
        state.hasAuthHeader =
          new Headers(options?.headers).get('X-Knowvia-Mail-Token') ===
          'synthetic-stream-token'
        const body = new ReadableStream({
          start(controller) {
            state.controller = controller
            controller.enqueue(
              new TextEncoder().encode('data: {"version": 0}\n\n'),
            )
            options?.signal?.addEventListener('abort', () =>
              controller.error(new DOMException('Aborted', 'AbortError')),
            )
          },
        })
        return Promise.resolve(
          new Response(body, {
            headers: { 'Content-Type': 'text/event-stream' },
          }),
        )
      }
      return originalFetch(input, options)
    }
    const { subscribeMailboxUpdates } = await import(
      '/@fs/D:/knownai/ai-job-application/consumer/src/mailbox.ts'
    )
    state.unsubscribe = subscribeMailboxUpdates(() => {
      state.updates++
    })
  })
  const stats = () =>
    page.evaluate(() => {
      const s = (window as any).streamTest
      return {
        connections: s.connections,
        updates: s.updates,
        hasAuthHeader: s.hasAuthHeader,
        url: s.url,
      }
    })
  await expect.poll(stats).toMatchObject({
    connections: 1,
    updates: 1,
    hasAuthHeader: true,
    url: '/api/applications/v1/mailbox/events',
  })
  await page.evaluate(() => {
    const c = (window as any).streamTest.controller
    c.enqueue(new TextEncoder().encode('da'))
    c.enqueue(new TextEncoder().encode('ta: {"version": 1}\r'))
    c.enqueue(new TextEncoder().encode('\n\r\n: heartbeat\n\n'))
  })
  await expect.poll(stats).toMatchObject({ connections: 1, updates: 2 })
  await page.evaluate(() => (window as any).streamTest.controller.close())
  await page.clock.runFor(1001)
  await expect.poll(stats).toMatchObject({ connections: 2, updates: 3 })
  await page.evaluate(() => (window as any).streamTest.unsubscribe())
  await page.clock.runFor(15000)
  expect(await stats()).toMatchObject({ connections: 2, updates: 3 })
})
