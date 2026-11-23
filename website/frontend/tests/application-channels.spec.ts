import { expect, test, type Page } from '@playwright/test'
import { DEFAULT_RESUME_DATA } from '../../../ai-resume-optimization/src/types/resume'
import {
  officialDestination,
  matchesOfficialDestination,
} from '../../../ai-job-application/consumer/extension/autofill-contract.js'
import { bridge } from '../../../ai-job-application/consumer/src/bridge'

const eagleId = '566b2d77-35be-4e21-a721-ebca59bce8eb'
const eagleUrl = `https://app.mokahr.com/campus-recruitment/hypergryph/26326?locale=zh-CN#/job/${eagleId}`
const resumeId = 'synthetic-email-resume'
const jobs = [
  {
    id: 'c40dc81a-a9e0-4066-ac6c-29d489587294',
    title: 'Discovery Biology Intern',
    company: '德琪医药有限公司（Antengene）',
    url: 'https://www.antengene.com/school.html',
  },
  {
    id: 'e23e57c7-c5af-4d2c-9187-cd38e5b216c3',
    title: '实习生',
    company: '武汉智汇元环保科技有限公司',
    url: 'https://zhy-ep.com/html/renli/zhaopin/',
  },
  {
    id: 'a55d2dcc-7b90-46fe-aa70-e1431dcd20d9',
    title: '分镜-宣发向（实习）',
    company: '上海鹰角网络科技有限公司',
    url: eagleUrl,
  },
]

test('非浏览器调用连接立即拒绝且不会留下未清理的超时任务', async () => {
  const originalTimeout = globalThis.setTimeout
  let timers = 0
  globalThis.setTimeout = ((...args: Parameters<typeof setTimeout>) => {
    timers++
    return originalTimeout(...args)
  }) as typeof setTimeout
  let message = ''
  try {
    try {
      await bridge('PING')
    } catch (error) {
      message = error instanceof Error ? error.message : ''
    }
    expect(message).toContain('官网页面')
    expect(timers).toBe(0)
  } finally {
    globalThis.setTimeout = originalTimeout
  }
})

test('鹰角两条实岗语言参数进入既有Moka，重复或未知query保持拒绝', () => {
  for (const id of [eagleId, 'e3c71634-ce09-46a9-a4aa-6b3d20736092']) {
    const target = officialDestination(eagleUrl.replace(eagleId, id))
    expect(target.system).toBe('moka')
    expect(target.url).toBe(
      `https://app.mokahr.com/campus_apply/hypergryph/26326#/job/${id}/apply?pure=1`,
    )
    expect(matchesOfficialDestination(target.url, target)).toBe(true)
  }
  for (const query of [
    'locale=zh-CN&locale=zh-CN',
    'locale=../../evil',
    'redirect=https://evil.test',
    'locale=zh-CN&next=https://evil.test',
  ])
    expect(() =>
      officialDestination(eagleUrl.replace('locale=zh-CN', query)),
    ).toThrow()
})

async function open(
  page: Page,
  selectedJobs = jobs.slice(0, 2),
  bridgeWorks = true,
) {
  const resume = {
    ...structuredClone(DEFAULT_RESUME_DATA),
    id: resumeId,
    title: '邮件投递合成简历',
    createdAt: '2026-11-11',
    updatedAt: '2026-11-11',
    basic: {
      ...structuredClone(DEFAULT_RESUME_DATA.basic),
      name: '合成人员',
      phone: '13800138000',
      email: 'synthetic@example.test',
    },
  }
  await page.addInitScript(
    ({ resume, bridgeWorks }) => {
      localStorage.setItem(
        'zhitu_resumes_local-resume-preview',
        JSON.stringify([resume]),
      )
      const win = window as any
      win.mailBridgeCommands = []
      window.addEventListener('message', (event) => {
        const request = event.data
        if (request?.channel !== 'knowvia-jobs-request') return
        win.mailBridgeCommands.push({
          command: request.command,
          jobs: request.payload?.jobs,
        })
        const data =
          request.command === 'PING'
            ? { official_autofill: bridgeWorks }
            : {
                taskId: request.payload.operationId || request.payload.taskId,
                state: 'finished',
                jobs: [
                  {
                    jobId: 'a55d2dcc-7b90-46fe-aa70-e1431dcd20d9',
                    company: '上海鹰角网络科技有限公司',
                    title: '分镜-宣发向（实习）',
                    state: 'needs_attention',
                    fields: [],
                    message: '官网合成任务完成。',
                  },
                ],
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
    },
    { resume, bridgeWorks },
  )
  const summaries = selectedJobs.map((job) => ({
    id: job.id,
    title: job.title,
    company: job.company,
    sourceId: 'synthetic',
    sourceKind: 'enterprise',
    employmentType: 'internship',
    recruitmentChannel: 'campus',
    locationRaw: '上海',
    cityCodes: [],
    educationRaw: '本科',
    minimumDegree: 'bachelor',
    salaryRaw: null,
    salary: null,
    publishedAt: null,
    deadlineAt: null,
    sourceUpdatedAt: null,
    recruitmentStatus: 'open',
    lastVerifiedAt: null,
  }))
  await page.route('**/api/catalog/v1/jobs**', (route) => {
    const url = new URL(route.request().url())
    if (url.pathname.endsWith('/jobs'))
      return route.fulfill({
        json: {
          items: summaries,
          total: summaries.length,
          page: 1,
          pageSize: 20,
        },
      })
    const index = selectedJobs.findIndex((job) => url.pathname.endsWith(job.id))
    return route.fulfill({
      json: {
        item: {
          ...summaries[index],
          responsibilities: null,
          requirements: null,
          applicationInstructions: null,
          detailUrl: selectedJobs[index].url,
          sourceUrl: selectedJobs[index].url,
          applyUrl: null,
          applicationMethod: 'unknown',
        },
      },
    })
  })
  await page.route('**/api/applications/v1/status', (route) =>
    route.fulfill({ json: { ready: true, token: 'synthetic-token' } }),
  )
  await page.route('**/api/applications/v1/mailbox/session', (route) =>
    route.fulfill({ json: { ready: true, identityMode: 'local-browser' } }),
  )
  await page.route('**/api/applications/v1/mailbox/bindings', (route) =>
    route.fulfill({
      json: {
        bindings: [
          {
            id: 'synthetic-binding',
            address: 'synthetic@qq.com',
            provider: 'qq',
            state: 'connected',
          },
        ],
      },
    }),
  )
  await page.goto('/applications?source=catalog')
  await page
    .getByRole('table')
    .getByRole('checkbox', { name: '全选本页岗位', exact: true })
    .check()
  await expect(
    page.getByRole('region', { name: '邮箱投递', exact: true }),
  ).toBeVisible()
  return page.getByRole('region', { name: '邮箱投递', exact: true })
}

async function configure(page: Page, filename = '当前合成简历.pdf') {
  const panel = page.getByRole('region', { name: '邮箱投递', exact: true })
  await panel
    .getByLabel('发件邮箱', { exact: true })
    .selectOption('synthetic-binding')
  await panel.getByLabel('本批简历附件', { exact: true }).setInputFiles({
    name: filename,
    mimeType: 'application/pdf',
    buffer: Buffer.from('%PDF-1.4 synthetic attachment'),
  })
  return panel
}

async function apply(page: Page) {
  await page.getByRole('button', { name: '一键投递', exact: true }).click()
}

test('选择官网岗位后一次投递整批邮箱，自动生成各企业邮件并阻止重复发送', async ({
  page,
}, testInfo) => {
  const sends: any[] = []
  await page.route('**/api/applications/v1/mailbox/send', (route) => {
    const request = route.request().postDataJSON()
    sends.push(request)
    return route.fulfill({
      json: {
        operationId: request.operationId,
        state: 'sent',
        message: '邮件服务器已接受发送。',
      },
    })
  })
  const panel = await open(page)
  await configure(page)
  await apply(page)
  await expect(panel).toContainText('已发送 2 个')
  expect(await page.evaluate(() => (window as any).mailBridgeCommands)).toEqual(
    [],
  )
  expect(sends).toHaveLength(2)
  expect(sends[0]).toMatchObject({
    bindingId: 'synthetic-binding',
    recipient: 'recruitment@antengene.com',
    company: jobs[0].company,
    title: jobs[0].title,
    subject: 'Application for Discovery Biology Intern - 合成人员',
    attachment: { filename: '当前合成简历.pdf' },
  })
  expect(sends[1]).toMatchObject({
    recipient: 'zhyhbkj@163.com',
    company: jobs[1].company,
    title: jobs[1].title,
    subject: '应聘实习生-合成人员',
  })
  expect(sends[1].body).toContain('合成人员')
  expect(Buffer.from(sends[0].attachment.base64, 'base64').toString()).toBe(
    '%PDF-1.4 synthetic attachment',
  )
  expect(sends[1].attachment).toEqual(sends[0].attachment)
  await expect(panel.getByRole('textbox')).toHaveCount(0)
  await expect(
    panel.getByRole('button', { name: '发送邮件', exact: true }),
  ).toHaveCount(0)
  await apply(page)
  await expect(
    page.getByRole('button', { name: '一键投递', exact: true }),
  ).toBeEnabled()
  expect(sends).toHaveLength(2)
  // Changing the selected subset must retain the receipts of previously sent jobs.
  const choices = page.getByRole('table').getByRole('checkbox')
  await choices.nth(2).uncheck()
  await apply(page)
  await expect(panel).toContainText('已发送 1 个')
  await choices.nth(2).check()
  await apply(page)
  await expect(panel).toContainText('已发送 2 个')
  expect(sends).toHaveLength(2)
  await page.screenshot({
    path: testInfo.outputPath('batch-email-desktop.png'),
    fullPage: true,
  })
  await page.setViewportSize({ width: 390, height: 844 })
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true)
})

test('整批发送前统一校验附件，缺失或格式错误不会启动投递', async ({ page }) => {
  let sends = 0
  await page.route('**/api/applications/v1/mailbox/send', (route) => {
    sends++
    return route.abort()
  })
  const panel = await open(page, jobs.slice(0, 1))
  await apply(page)
  await expect(page.getByText('请为本批岗位选择一次简历附件。')).toBeVisible()
  await configure(page, 'wrong.txt')
  await apply(page)
  await expect(
    page.getByText('请选择10MB以内的 PDF 或 Word 简历附件。'),
  ).toBeVisible()
  expect(sends).toBe(0)
  await configure(page)
  await page.route('**/api/applications/v1/mailbox/send', (route) =>
    route.fulfill({
      status: 503,
      json: { error: '邮件服务未连接，请启动 applications:api。' },
    }),
  )
  await apply(page)
  await expect(panel).toContainText('applications:api')
  await apply(page)
  await expect(
    page.getByRole('button', { name: '一键投递', exact: true }),
  ).toBeEnabled()
  expect(sends).toBe(0)
})

test('单封发送中断仍处理其他岗位，查询原操作后阻止重复发送', async ({
  page,
}) => {
  let operationId = ''
  let sends = 0
  await page.route('**/api/applications/v1/mailbox/send', (route) => {
    const request = route.request().postDataJSON()
    sends++
    if (request.recipient === 'recruitment@antengene.com') {
      operationId = request.operationId
      return route.abort()
    }
    return route.fulfill({
      json: {
        operationId: request.operationId,
        state: 'sent',
        message: '邮件服务器已接受发送。',
      },
    })
  })
  await page.route('**/api/applications/v1/mailbox/receipt', (route) =>
    route.fulfill({
      json: { operationId, state: 'sent', message: '邮件服务器已接受发送。' },
    }),
  )
  const panel = await open(page)
  await configure(page)
  await apply(page)
  await expect(panel).toContainText('已发送 1 个，失败 0 个，待确认 1 个')
  await apply(page)
  await expect(
    page.getByRole('button', { name: '一键投递', exact: true }),
  ).toBeEnabled()
  expect(sends).toBe(2)
  await panel.getByRole('button', { name: '查询发送结果' }).click()
  await expect(panel).toContainText('已发送 2 个')
  expect(sends).toBe(2)
})

test('批次主入口发送时锁定，重试只处理明确失败的岗位', async ({ page }) => {
  const requests: any[] = []
  let release: () => void = () => {}
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route('**/api/applications/v1/mailbox/send', async (route) => {
    const request = route.request().postDataJSON()
    requests.push(request)
    if (requests.length === 1) await held
    const failed = requests.length === 2
    return route.fulfill({
      json: {
        operationId: request.operationId,
        state: failed ? 'failed' : 'sent',
        message: failed ? '合成邮箱授权失败。' : '邮件服务器已接受发送。',
      },
    })
  })
  const panel = await open(page)
  await configure(page)
  await apply(page)
  await expect.poll(() => requests.length).toBe(1)
  await expect(
    page.getByRole('button', { name: '一键投递', exact: true }),
  ).toBeDisabled()
  release()
  await expect(panel).toContainText('已发送 1 个，失败 1 个')
  await panel.getByRole('button', { name: '重试失败投递' }).click()
  await expect(panel).toContainText('已发送 2 个')
  expect(requests).toHaveLength(3)
  expect(requests[2].recipient).toBe(requests[1].recipient)
  expect(new Set(requests.map((item) => item.operationId)).size).toBe(3)
})

test('批次发送中简历变更时停止剩余邮件，清除旧附件及旧资料', async ({
  page,
}) => {
  let sends = 0
  let release: () => void = () => {}
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route('**/api/applications/v1/mailbox/send', async (route) => {
    sends++
    const { operationId } = route.request().postDataJSON()
    await held
    return route.fulfill({
      json: { operationId, state: 'sent', message: '邮件服务器已接受发送。' },
    })
  })
  const panel = await open(page)
  await configure(page)
  await apply(page)
  await expect.poll(() => sends).toBe(1)
  await page.evaluate(async () => {
    const store = (await import('/src/shared/store/index.ts')).default
    store.dispatch({
      type: 'resume/setActiveResume',
      payload: 'synthetic-email-resume',
    })
    store.dispatch({
      type: 'resume/updateBasicInfo',
      payload: { name: '变更后的合成姓名' },
    })
  })
  release()
  await expect(
    page.getByRole('button', { name: '一键投递', exact: true }),
  ).toBeEnabled()
  await expect(panel.getByRole('article')).toHaveCount(0)
  await expect(panel).toContainText('简历或账号已变更')
  await expect(panel.getByLabel('本批简历附件')).toHaveValue('')
  expect(sends).toBe(1)
})

for (const bridgeWorks of [true, false]) {
  test(`邮箱和Moka混选保持各自通道，邮箱批量发送 ${bridgeWorks}`, async ({
    page,
  }) => {
    await page.route('**/api/applications/v1/mailbox/send', (route) =>
      route.fulfill({
        json: {
          operationId: route.request().postDataJSON().operationId,
          state: 'sent',
          message: '邮件服务器已接受发送。',
        },
      }),
    )
    const panel = await open(page, [jobs[0], jobs[2]], bridgeWorks)
    await configure(page)
    await apply(page)
    await expect(panel).toContainText('已发送 1 个')
    const commands = await page.evaluate(
      () => (window as any).mailBridgeCommands,
    )
    if (bridgeWorks) {
      expect(
        commands.find((item: any) => item.command === 'AUTOFILL_START').jobs,
      ).toHaveLength(1)
      expect(
        commands.find((item: any) => item.command === 'AUTOFILL_START').jobs[0]
          .jobUrl,
      ).toBe(eagleUrl)
    } else await expect(page.getByText(/官网填写启动失败/)).toBeVisible()
  })
}

test('本地邮件API代理可连接，同源无效邮件被参数校验拒绝', async ({ page }) => {
  await page.goto('/applications')
  const result = await page.evaluate(async () => {
    const service = await (await fetch('/api/applications/v1/status')).json()
    const response = await fetch('/api/applications/v1/email/send', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Knowvia-Mail-Token': service.token,
      },
      body: JSON.stringify({
        operationId: crypto.randomUUID(),
        job: { jobUrl: 'https://untrusted.example.test/' },
      }),
    })
    return { ready: service.ready, status: response.status }
  })
  expect(result).toEqual({ ready: true, status: 400 })
})

test('同批次岗位重复准备保持发送ID，重复岗位及超出原有批量范围被拒绝', async ({
  page,
}) => {
  await open(page)
  const result = await page.evaluate(
    async (selectedJobs) => {
      const { requestJobAction } = await import(
        '/@fs/D:/knownai/ai-job-application/consumer/src/jobActions.ts'
      )
      const input = {
        version: 1 as const,
        operationId: '11111111-1111-4111-8111-111111111111',
        action: 'apply' as const,
        resumeVersionId: 'synthetic-email-resume',
        selection: {
          type: 'selected_jobs' as const,
          jobs: selectedJobs.map((job) => ({
            source: 'catalog' as const,
            jobId: job.id,
            title: job.title,
            company: job.company,
            jobUrl: job.url,
          })),
        },
      }
      const first = await requestJobAction(input)
      const second = await requestJobAction(input)
      const duplicate = await requestJobAction({
        ...input,
        selection: {
          ...input.selection,
          jobs: [input.selection.jobs[0], input.selection.jobs[0]],
        },
      })
      const oversized = await requestJobAction({
        ...input,
        selection: {
          ...input.selection,
          jobs: Array.from({ length: 51 }, (_, index) => ({
            ...input.selection.jobs[0],
            jobId: crypto.randomUUID(),
            title: `合成岗位${index}`,
          })),
        },
      })
      const greeting = await requestJobAction({
        ...input,
        action: 'greet',
        selection: {
          type: 'platform_jobs',
          jobs: Array.from({ length: 51 }, (_, index) => ({
            platform: 'boss' as const,
            jobId: `synthetic-${index}`,
            title: '合成岗位',
            company: '合成企业',
            jobUrl: 'https://www.zhipin.com/job_detail/synthetic.html',
          })),
        },
      })
      return {
        first:
          first.status === 'email_ready'
            ? first.emails.map((email) => email.operationId)
            : [],
        second:
          second.status === 'email_ready'
            ? second.emails.map((email) => email.operationId)
            : [],
        duplicate: duplicate.status,
        oversized: oversized.status,
        greeting: greeting.status === 'blocked' ? greeting.code : '',
      }
    },
    jobs.slice(0, 2),
  )
  expect(result.first).toHaveLength(2)
  expect(result.first).toEqual(result.second)
  expect(new Set(result.first).size).toBe(2)
  expect(result.duplicate).toBe('blocked')
  expect(result.oversized).toBe('blocked')
  expect(result.greeting).toBe('GREETING_TEMPLATE_REQUIRED')
})

test('邮箱服务重启后重新握手一次，持续拒绝时停止重试', async ({ page }) => {
  let token = 'before-restart'
  let statusCalls = 0
  let requests = 0
  let denied = false
  await page.route('**/api/applications/v1/status', (route) => {
    statusCalls++
    return route.fulfill({ json: { ready: true, token } })
  })
  await page.route('**/api/applications/v1/mailbox/session', (route) =>
    route.fulfill({
      json: { identityMode: 'local-browser', gmailConfigured: false },
    }),
  )
  await page.route('**/api/applications/v1/mailbox/bindings', (route) => {
    requests++
    if (denied || route.request().headers()['x-knowvia-mail-token'] !== token)
      return route.fulfill({
        status: 401,
        json: { error: '邮箱服务请求验证失败。' },
      })
    return route.fulfill({ json: { bindings: [] } })
  })
  await page.goto('/')
  const read = () =>
    page.evaluate(async () => {
      const { mailRequest } = await import(
        '/@fs/D:/knownai/ai-job-application/consumer/src/mailbox.ts'
      )
      try {
        return await mailRequest('/bindings')
      } catch (error) {
        return { error: error instanceof Error ? error.message : '' }
      }
    })
  expect(await read()).toEqual({ bindings: [] })
  token = 'after-restart'
  expect(await read()).toEqual({ bindings: [] })
  expect(requests).toBe(3)
  expect(statusCalls).toBe(2)
  denied = true
  expect(await read()).toEqual({ error: '邮箱服务请求验证失败。' })
  expect(requests).toBe(5)
  expect(statusCalls).toBe(3)
})
