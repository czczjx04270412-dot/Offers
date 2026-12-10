import { expect, test, type Page } from '@playwright/test'
import path from 'node:path'
import { DEFAULT_RESUME_DATA } from '../../../ai-resume-optimization/src/types/resume'

const jobDescription = '参与原型设计和用户反馈整理。熟悉 Kubernetes 优先。'
async function setup(page: Page, concurrentBatch = false, scenario: 'normal' | 'verification' | 'old-unknown' | 'unsent' | 'retry-rounds' | 'conversation-review' | 'eight-jobs' | 'capacity' | 'closed-job' = 'normal') {
  await page.addInitScript(
    ({ base, description, concurrentBatch, scenario }) => {
      const key = 'zhitu_resumes_local-resume-preview'
      if (!localStorage.getItem(key))
        localStorage.setItem(
          key,
          JSON.stringify([
            {
              ...base,
              id: 'agent-resume',
              title: '我的简历',
              basic: { ...base.basic, name: '合成候选人', title: 'Agent 开发' },
              projects: [
                {
                  id: 'agent-project',
                  name: '知识库 Agent',
                  role: '开发',
                  date: '2026',
                  description: '使用 TypeScript 完成 Tool 接口开发。',
                  visible: true,
                },
              ],
              importNeedsReview: false,
              createdAt: '2026-11-16T00:00:00.000Z',
              updatedAt: '2026-11-16T00:00:00.000Z',
            },
            {
              ...base,
              id: 'product-resume',
              title: '我的简历',
              basic: { ...base.basic, name: '合成候选人', title: 'AI 产品' },
              projects: [
                {
                  id: 'product-project',
                  name: '报名系统',
                  role: '产品',
                  date: '2026',
                  description: '参与报名原型设计并整理测试反馈。',
                  visible: true,
                },
              ],
              importNeedsReview: false,
              createdAt: '2026-11-16T00:00:00.000Z',
              updatedAt: '2026-11-16T00:00:00.000Z',
            },
          ]),
        )
      const win = window as unknown as {
        greetingCommands: { command: string; payload: unknown }[]
        finishFirstGreeting?: () => void
      }
      win.greetingCommands = []
      window.addEventListener('message', (event) => {
        const request = event.data
        if (request?.channel !== 'knowvia-jobs-request') return
        win.greetingCommands.push(request)
        let data: unknown = {}
        if (request.command === 'PING')
          data = {
            installed: true,
            browser_running: true,
            greetings: true,
            greeting_concurrency: 2, greeting_batch_capacity: 2, greeting_retry: true,
            search_ready: true,
          }
        if (request.command === 'PREPARE') data = { ready: true }
        if (request.command === 'FETCH_PAGE')
          data = {
            hasMore: false,
            jobs: (scenario === 'eight-jobs' ? [1, 2, 3, 4, 5, 6, 7, 8] : scenario === 'retry-rounds' ? [1, 2, 3, 4] : concurrentBatch || scenario === 'conversation-review' ? [1, 2, 3] : [1, 2]).map((index) => ({
              encryptJobId: `greeting-${index}`,
              jobName: `产品实习${index}`,
              brandName: `合成企业${index}`,
              salaryDesc: '100-200元/天',
              cityName: '深圳',
              jobDegree: '本科',
              securityId: 'synthetic',
            })),
          }
        if (request.command === 'FETCH_DETAIL')
          data = { postDescription: description }
        if (request.command === 'SEND_GREETING')
          data = { state: 'sent', message: '招呼已发送，BOSS 已确认送达。' }
        if (scenario === 'conversation-review' && request.command === 'SEND_GREETING' && request.payload.job.jobId === 'greeting-1')
          data = { state: 'template_not_sent', contactConfirmed: true, diagnostic: 'conversation_unconfirmed', message: '未能核对聊天岗位。' }
        if (scenario === 'closed-job' && request.command === 'SEND_GREETING')
          data = request.payload.job.jobId === 'greeting-1'
            ? { state: 'failed', reason: 'job_closed', message: '已读取岗位详情，BOSS 确认该职位已关闭。' }
            : { state: 'failed', message: '未找到唯一的岗位沟通入口。' }
        if (scenario === 'capacity' && request.command === 'SEND_GREETING' && !(window as any).capacityAvailable)
          data = { state: 'queued' }
        if (scenario === 'verification' && request.command === 'SEND_GREETING' && request.payload.reviewTabId !== 321)
          data = { state: 'needs_review', reason: 'verification', pause: true, reviewTabId: 321, message: '招呼尚未发送。请在原标签页核对。' }
        if (scenario === 'old-unknown' && request.command === 'SEND_GREETING')
          data = { state: 'unknown', message: '沟通入口已打开，招呼结果待核对，请前往 BOSS 查看。' }
        if (scenario === 'unsent' && request.command === 'SEND_GREETING' && request.payload.reviewTabId !== 321)
          data = { state: 'template_not_sent', reviewTabId: 321, message: '聊天框中已有草稿。你的模板尚未发送。' }
        if (scenario === 'retry-rounds' && request.command === 'SEND_GREETING') {
          const jobId = request.payload.job.jobId
          const history = win.greetingCommands.filter(item => item.command === 'SEND_GREETING'
            && (item.payload as typeof request.payload).job.jobId === jobId)
          if (jobId === 'greeting-1' || jobId === 'greeting-2' && history.length <= 2)
            data = { state: 'template_not_sent', message: '之前的模板尚未发送。' }
          if (jobId === 'greeting-3') data = { state: 'unknown', message: '发送结果待核对。' }
        }
        if (concurrentBatch && request.command === 'SEND_GREETING' && request.payload.job.jobId === 'greeting-2')
          data = { state: 'failed', message: '该岗位已停止招聘。' }
        const reply = () => window.postMessage(
          {
            channel: 'knowvia-jobs-response',
            version: 1,
            id: request.id,
            ok: true,
            data,
          },
          location.origin,
        )
        if (scenario === 'eight-jobs' && request.command === 'SEND_GREETING' && !(window as any).allowRemaining)
          ((window as any).heldGreetings ??= []).push(reply)
        else if (concurrentBatch && request.command === 'SEND_GREETING' && request.payload.job.jobId === 'greeting-1')
          win.finishFirstGreeting = reply
        else reply()
      })
    },
    { base: structuredClone(DEFAULT_RESUME_DATA), description: jobDescription, concurrentBatch, scenario },
  )
  await page.route('**/api/applications/v1/**', (route) =>
    route.fulfill({
      json: { token: 'synthetic', bindings: [], snapshot: { records: [] } },
    }),
  )
}
async function search(page: Page) {
  await page.goto('/applications?source=boss')
  await page.getByLabel('岗位或公司关键词').fill('产品')
  await page.evaluate(() => { Math.random = () => 0 })
  await page.getByLabel('读取页数', { exact: true }).selectOption('1')
  await page.getByRole('button', { name: '搜索岗位', exact: true }).click()
  await expect(page.getByRole('table')).toContainText('产品实习1')
  await page
    .getByRole('button', { name: '停止读取', exact: true })
    .waitFor({ state: 'hidden' })
}
async function selectJob(page: Page) {
  await search(page)
  await page.getByRole('button', { name: '一键打招呼', exact: true }).click()
  await page
    .getByRole('table')
    .getByRole('checkbox', { name: '选择 合成企业1 · 产品实习1', exact: true })
    .check()
  await page.getByRole('button', { name: '一键打招呼', exact: true }).click()
}
async function aiProfile(page: Page) {
  await page.goto('/workspace/greetings')
  await page.getByLabel('选择招呼模板').selectOption('ai-product')
  await page
    .getByRole('combobox', { name: '绑定简历', exact: true })
    .selectOption('product-resume')
  await page.getByRole('radio', { name: 'AI 生成', exact: true }).check()
}
async function sends(page: Page) {
  return page.evaluate(() =>
    (
      window as unknown as {
        greetingCommands: {
          command: string
          payload: { operationId: string; reviewTabId?: number; retryUnsent?: boolean; job: { jobId: string }; text: string }
        }[]
      }
    ).greetingCommands.filter((item) => item.command === 'SEND_GREETING'),
  )
}
function generatedResult(input: any) {
  return {
    requestId: input.requestId,
    sourceSnapshotHash: input.sourceSnapshotHash,
    text: '您好，我对贵公司的{job_title}感兴趣。参与报名原型设计和反馈整理，期待交流。',
  }
}

test('招呼报告明确关闭的原因并移出列表，普通发送失败与刷新后的缓存正确显示', async ({ page }) => {
  await setup(page, false, 'closed-job')
  await search(page)
  await page.getByRole('button', { name: '一键打招呼', exact: true }).click()
  await page.getByRole('checkbox', { name: '全选本页岗位' }).check()
  await page.getByRole('button', { name: '一键打招呼', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: '确认发送招呼', exact: true }).click()
  await expect(dialog.getByText('职位已关闭', { exact: true })).toBeVisible()
  await expect(dialog.getByText('已读取岗位详情，BOSS 确认该职位已关闭。 已从岗位列表移除。')).toBeVisible()
  await expect(dialog.getByText('未找到唯一的岗位沟通入口。')).toBeVisible()
  await dialog.getByRole('button', { name: '关闭预览' }).click()
  const table = page.getByRole('table')
  await expect(table).not.toContainText('产品实习1')
  await expect(table).toContainText('产品实习2')
  await expect(page.getByText('已确认 1 个职位关闭，已从岗位列表移除。')).toBeVisible()
  await page.reload()
  await expect(table).toContainText('产品实习2')
  await expect(table).not.toContainText('产品实习1')
  await page.route('**/api/catalog/v1/jobs?*', route => route.fulfill({ json: { items: [], total: 0, page: 1, pageSize: 20 } }))
  await page.goto('/applications')
  await expect(table).toContainText('产品实习2')
  await expect(table).not.toContainText('产品实习1')
})

test('模板明确未提交时自动补发，沿用原岗位页和操作编号', async ({ page }) => {
  await setup(page, false, 'unsent')
  await selectJob(page)
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: '确认发送招呼' }).click()
  await expect(dialog.getByText('模板已发送 1 个 · 已处理 1 / 1')).toBeVisible()
  const commands = await sends(page)
  expect(commands).toHaveLength(2)
  expect(commands[1].payload).toMatchObject({ operationId: commands[0].payload.operationId, reviewTabId: 321, retryUnsent: true })
  await expect(dialog.getByRole('button', { name: '补发未发送模板' })).toHaveCount(0)
})

test('会话岗位待核对时只尝试一次，下一岗位继续，默认招呼和模板分别计数', async ({ page }) => {
  await setup(page, false, 'conversation-review')
  await search(page)
  const start = page.getByRole('button', { name: '一键打招呼', exact: true })
  await start.click()
  await page.getByRole('button', { name: '一键勾选', exact: true }).click()
  await start.click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: '确认发送招呼' }).click()
  await expect(dialog.getByRole('button', { name: '关闭预览' })).toBeVisible()
  await expect(dialog).toContainText('已投递 3 个 · 待核对 1 个 · 自定义模板已发送 2 个 · 已处理 3 / 3')
  await expect(dialog).toContainText('已投递 · 模板未发送')
  expect((await sends(page)).map(item => item.payload.job.jobId).sort()).toEqual(['greeting-1', 'greeting-2', 'greeting-3'])
})

test('两条一组首轮各重试一次，全部处理后只对模板未发送额外补发两轮', async ({ page }) => {
  await setup(page, false, 'retry-rounds')
  await search(page)
  const start = page.getByRole('button', { name: '一键打招呼', exact: true })
  await start.click()
  await page.getByRole('button', { name: '一键勾选', exact: true }).click()
  await start.click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: '确认发送招呼' }).click()
  await expect(dialog.getByRole('button', { name: '关闭预览' })).toBeVisible()
  await expect(dialog.getByText('模板已发送 2 个 · 已处理 4 / 4')).toBeVisible()
  await expect(dialog.getByText('模板未发送', { exact: true })).toHaveCount(1)
  await expect(dialog.getByText('待核对', { exact: true })).toHaveCount(1)
  await expect(dialog.getByRole('button', { name: '补发未发送模板' })).toHaveCount(0)
  const commands = await sends(page)
  const ids = commands.map(item => item.payload.job.jobId)
  expect(ids.slice(0, 4).sort()).toEqual(['greeting-1', 'greeting-1', 'greeting-2', 'greeting-2'])
  expect(ids.slice(4, 6).sort()).toEqual(['greeting-3', 'greeting-4'])
  expect(ids.slice(6, 8).sort()).toEqual(['greeting-1', 'greeting-2'])
  expect(ids.slice(8)).toEqual(['greeting-1'])
  for (const id of ['greeting-1', 'greeting-2']) {
    const attempts = commands.filter(item => item.payload.job.jobId === id)
    expect(new Set(attempts.map(item => item.payload.operationId)).size).toBe(1)
    expect(attempts.slice(1).every(item => item.payload.retryUnsent)).toBe(true)
  }
})

test('待验证岗位不计入已处理，核对和继续使用同一标签页与操作编号', async ({ page }) => {
  await setup(page, false, 'verification')
  await selectJob(page)
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: '确认发送招呼' }).click()
  await expect(dialog.getByText('待平台验证', { exact: true })).toBeVisible()
  await expect(dialog.getByText('已发送 0 个 · 已处理 0 / 1')).toBeVisible()
  const [first] = await sends(page)
  await dialog.getByRole('button', { name: '前往 BOSS 核对' }).click()
  await expect.poll(() => page.evaluate(() => {
    const { greetingCommands } = window as unknown as { greetingCommands: { command: string; payload: unknown }[] }
    return greetingCommands.filter(r => r.command === 'FOCUS_GREETING').map(r => r.payload)
  })).toEqual([{ operationId: first.payload.operationId, reviewTabId: 321, jobId: 'greeting-1' }])
  expect(await sends(page)).toHaveLength(1)
  await dialog.getByRole('button', { name: '继续发送剩余岗位' }).click()
  await expect(dialog.getByText('已发送 1 个 · 已处理 1 / 1')).toBeVisible()
  const [, resumed] = await sends(page)
  expect(resumed.payload).toMatchObject({ operationId: first.payload.operationId, reviewTabId: 321 })
})

test('旧的待核对记录可以复制岗位模板，复制不重发', async ({ page }) => {
  await setup(page, false, 'old-unknown')
  await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: async (text: string) => { sessionStorage.setItem('fixture-clipboard', text) } },
  }))
  await selectJob(page)
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('招呼内容').fill('您好，想了解{company}的{job_title}。')
  await dialog.getByRole('button', { name: '确认发送招呼' }).click()
  await expect(dialog.getByText('待核对', { exact: true })).toBeVisible()
  await dialog.getByRole('button', { name: '复制本岗位模板' }).click()
  await expect(dialog.getByText(/已复制「产品实习1」/)).toBeVisible()
  expect(await page.evaluate(() => sessionStorage.getItem('fixture-clipboard'))).toBe('您好，想了解合成企业1的产品实习1。')
  expect(await sends(page)).toHaveLength(1)
  await expect(dialog.getByRole('button', { name: '继续发送剩余岗位' })).toHaveCount(0)
})

test('方向模板各自绑定简历，重名可修改，并支持重新上传与保存文件名', async ({
  page,
}, testInfo) => {
  await setup(page)
  await page.goto('/workspace/greetings')
  await expect(page.getByText('HR 自动回复', { exact: true })).toHaveCount(0)
  await page
    .getByRole('combobox', { name: '绑定简历', exact: true })
    .selectOption('agent-resume')
  await page
    .getByRole('textbox', { name: '简历名称', exact: true })
    .fill('Agent 开发简历')
  await page.getByRole('button', { name: '保存简历名称', exact: true }).click()
  await page.getByRole('button', { name: '保存设置', exact: true }).click()
  await page.getByLabel('选择招呼模板').selectOption('ai-product')
  await page
    .getByRole('combobox', { name: '绑定简历', exact: true })
    .selectOption('product-resume')
  await page
    .getByRole('textbox', { name: '简历名称', exact: true })
    .fill('AI 产品简历')
  await page.getByRole('button', { name: '保存简历名称', exact: true }).click()
  await page.getByRole('button', { name: '保存设置', exact: true }).click()
  await page.reload()
  await expect(
    page.getByRole('combobox', { name: '绑定简历', exact: true }),
  ).toHaveValue('product-resume')
  await page.getByLabel('选择招呼模板').selectOption('agent-development')
  await expect(
    page.getByRole('combobox', { name: '绑定简历', exact: true }),
  ).toHaveValue('agent-resume')
  await expect(
    page.getByRole('textbox', { name: '简历名称', exact: true }),
  ).toHaveValue('Agent 开发简历')
  await page
    .getByLabel('上传或重新上传简历', { exact: true })
    .setInputFiles(
      path.join(import.meta.dirname, 'fixtures/original-resume.docx'),
    )
  const imported = page.getByRole('dialog', { name: '核对上传的简历' })
  await expect(imported).toContainText('林小橙')
  await expect(
    imported.getByRole('textbox', { name: '上传简历名称' }),
  ).toHaveValue('original-resume')
  await imported
    .getByRole('textbox', { name: '上传简历名称' })
    .fill('Agent 新版简历')
  await imported
    .getByRole('button', { name: '使用这份简历', exact: true })
    .click()
  await expect(imported).toBeHidden()
  await expect(
    page.getByRole('textbox', { name: '简历名称', exact: true }),
  ).toHaveValue('Agent 新版简历')
  await page.getByRole('button', { name: '保存设置', exact: true }).click()
  await page.reload()
  await expect(
    page.getByRole('textbox', { name: '简历名称', exact: true }),
  ).toHaveValue('Agent 新版简历')
  for (const width of [1440, 320]) {
    await page.setViewportSize({ width, height: 1000 })
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true)
    const resumeLayout = await page
      .getByRole('region', { name: '模板绑定简历', exact: true })
      .evaluate((node) => ({
        width: node.clientWidth,
        contentWidth: node.scrollWidth,
      }))
    expect(resumeLayout.contentWidth).toBeLessThanOrEqual(resumeLayout.width)
    await page.screenshot({
      path: testInfo.outputPath(`named-greetings-${width}.png`),
      fullPage: true,
    })
  }
})

test('AI 招呼可修改保存，并在一键打招呼中复用编辑稿', async ({
  page,
}, testInfo) => {
  await setup(page)
  let generations = 0
  await page.route('**/api/resume/greeting', (route) => {
    generations++
    const input = route.request().postDataJSON()
    expect(input.templateName).toBe('AI 产品')
    expect(input.mode).toBe('template')
    expect(input.wordCount).toBe(60)
    expect(input).not.toHaveProperty('instructions')
    expect(input.resumeDocument.identity.headline).toBe('AI 产品')
    return route.fulfill({ json: generatedResult(input) })
  })
  await aiProfile(page)
  const output = page.getByRole('textbox', { name: '招呼模板', exact: true })
  await expect(output).toHaveValue(/参与报名原型设计/u)
  await expect(
    page.getByRole('textbox', { name: '补充要求', exact: true }),
  ).toHaveCount(0)
  const edited = (await output.inputValue()) + '期待交流。'
  await output.fill(edited)
  await page.getByRole('button', { name: '保存设置', exact: true }).click()
  await page.screenshot({
    path: testInfo.outputPath('editable-greeting-preview.png'),
    fullPage: true,
  })
  const desktop = page.viewportSize()!
  await page.setViewportSize({ width: 320, height: 1000 })
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true)
  await page.screenshot({
    path: testInfo.outputPath('editable-greeting-mobile.png'),
    fullPage: true,
  })
  await page.setViewportSize(desktop)
  await selectJob(page)
  const dialog = page.getByRole('dialog')
  await expect(
    dialog.getByRole('textbox', { name: '招呼内容', exact: true }),
  ).toHaveValue(edited)
  expect(await sends(page)).toHaveLength(0)
  expect(generations).toBe(1)
  await dialog
    .getByRole('textbox', { name: '招呼内容', exact: true })
    .fill((edited + '谢谢。').replace('{job_title}', '产品实习1'))
  await dialog
    .getByRole('button', { name: '确认发送招呼', exact: true })
    .click()
  await expect(dialog.getByRole('status')).toContainText('BOSS 已确认送达')
  expect((await sends(page))[0].payload.text).toBe(
    (edited + '谢谢。').replace('{job_title}', '产品实习1'),
  )
  await page.goto('/workspace/greetings')
  await page
    .getByRole('textbox', { name: '模板名称', exact: true })
    .fill('AI 产品新版')
  await expect(
    page.getByRole('textbox', { name: '招呼模板', exact: true }),
  ).toHaveValue(edited)
  await page.getByRole('button', { name: '保存设置', exact: true }).click()
  await expect(
    page.getByText('招呼设置已保存。', { exact: true }),
  ).toBeVisible()
  const savedTemplate = await page.evaluate(() => {
    const settings = JSON.parse(
      localStorage.getItem('knowvia-greeting-settings:local-resume-preview')!,
    )
    return settings.templates.find(
      (item: { id: string }) => item.id === settings.activeTemplateId,
    )
  })
  expect(savedTemplate.generatedFrom.wordCount).toBe(60)
  expect(savedTemplate.template).toBe(edited)
  expect(savedTemplate).not.toHaveProperty('instructions')
})

test('旧单模板迁移后保留内容和绑定，AI 先展示可编辑预览', async ({ page }) => {
  await setup(page)
  await page.addInitScript(() =>
    localStorage.setItem(
      'knowvia-greeting-settings:local-resume-preview',
      JSON.stringify({
        method: 'ai',
        template: '您好，我对{job_title}很感兴趣。',
        instructions: '突出原型实践',
        resumeId: 'product-resume',
        autoSend: true,
      }),
    ),
  )
  await page.route('**/api/resume/greeting', (route) =>
    route.fulfill({ json: generatedResult(route.request().postDataJSON()) }),
  )
  await page.goto('/workspace/greetings')
  await expect(
    page.getByRole('textbox', { name: '模板名称', exact: true }),
  ).toHaveValue('原有模板')
  await expect(
    page.getByRole('combobox', { name: '绑定简历', exact: true }),
  ).toHaveValue('product-resume')
  await selectJob(page)
  await expect(
    page
      .getByRole('dialog')
      .getByRole('textbox', { name: '招呼内容', exact: true }),
  ).toBeEditable()
  expect(await sends(page)).toHaveLength(0)
})

test('旧固定模板曾启用自动发送，打开预览仍须明确确认', async ({ page }) => {
  await setup(page)
  await page.addInitScript(() => {
    localStorage.setItem('knowvia-greeting-settings:local-resume-preview', JSON.stringify({
      version: 3,
      activeTemplateId: 'old-auto',
      autoSend: true,
      templates: [{
        id: 'old-auto', name: '旧固定模板', method: 'template', resumeId: '',
        template: '您好，想了解{job_title}的工作机会。', wordCount: 60,
      }],
    }))
  })
  await page.goto('/workspace/greetings')
  await expect(page.getByRole('radio', { name: '固定模板' })).toBeChecked()
  await expect(page.getByRole('checkbox', { name: '自动发送' })).toHaveCount(0)
  await selectJob(page)
  const dialog = page.getByRole('dialog', { name: 'BOSS 一键打招呼' })
  await expect(dialog.getByRole('textbox', { name: '招呼内容' })).toBeEditable()
  expect(await sends(page)).toHaveLength(0)
  await dialog.getByRole('button', { name: '关闭预览' }).click()
  await expect(dialog).toBeHidden()
  expect(await sends(page)).toHaveLength(0)
  await page.getByRole('button', { name: '一键打招呼', exact: true }).click()
  await dialog.getByRole('button', { name: '确认发送招呼' }).click()
  await expect(dialog.getByText('模板已发送 1 个 · 已处理 1 / 1')).toBeVisible()
  expect(await sends(page)).toHaveLength(1)
})

for (const pause of [false, true]) test(pause ? '停止排队后等待两个在途岗位，并可继续未发送岗位' : '一键勾选本页，一次确认两条一组，剩余岗位自动接续', async ({ page }) => {
  await setup(page, false, 'eight-jobs')
  await search(page)
  const start = page.getByRole('button', { name: '一键打招呼', exact: true })
  await start.click()
  await page.getByRole('button', { name: '一键勾选', exact: true }).click()
  await expect(page.getByRole('checkbox', { name: '全选本页岗位' })).toBeChecked()
  await expect(page.getByText('已选 8 个岗位', { exact: true })).toBeVisible()
  await start.click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: '确认发送招呼' }).click()
  await expect(dialog.getByText('发送中', { exact: true })).toHaveCount(2)
  await expect(dialog.getByText('准备中', { exact: true })).toHaveCount(0)
  await expect(dialog.getByText('待发送', { exact: true })).toHaveCount(6)
  await expect.poll(async () => (await sends(page)).length).toBe(2)
  if (pause) await dialog.getByRole('button', { name: '停止后续发送' }).click()
  await page.evaluate(() => {
    (window as any).allowRemaining = true
    for (const reply of (window as any).heldGreetings) reply()
  })
  if (pause) {
    await expect(dialog.getByText('模板已发送 2 个 · 已处理 2 / 8')).toBeVisible()
    expect(await sends(page)).toHaveLength(2)
    await dialog.getByRole('button', { name: '继续发送剩余岗位' }).click()
  }
  await expect(dialog.getByText('模板已发送 8 个 · 已处理 8 / 8')).toBeVisible()
  expect(await sends(page)).toHaveLength(8)
  expect(new Set((await sends(page)).map(item => item.payload.job.jobId)).size).toBe(8)
})

test('一次确认处理全部岗位，单条失败后继续，先到回执实时显示', async ({ page }, testInfo) => {
  await setup(page, true)
  await search(page)
  const start = page.getByRole('button', { name: '一键打招呼', exact: true })
  await start.click()
  for (const index of [1, 2, 3])
    await page.getByRole('checkbox', { name: `选择 合成企业${index} · 产品实习${index}`, exact: true }).check()
  await start.click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('textbox')).toHaveCount(1)
  await dialog.getByLabel('招呼内容').fill('您好，想了解{company}的{job_title}。')
  await dialog.getByRole('button', { name: '确认发送招呼', exact: true }).click()
  const row = (index: number) => dialog.getByRole('listitem').filter({ hasText: `合成企业${index} · 产品实习${index}` })
  await expect(row(2)).toContainText('发送失败')
  await expect(row(1)).toContainText('发送中')
  await expect(row(3)).toContainText('待发送')
  expect(await sends(page)).toHaveLength(2)
  await page.evaluate(() => (window as unknown as { finishFirstGreeting: () => void }).finishFirstGreeting())
  await expect(row(1)).toContainText('已发送')
  await expect(row(3)).toContainText('已发送')
  expect((await sends(page)).map(item => item.payload.text)).toEqual([
    '您好，想了解合成企业1的产品实习1。', '您好，想了解合成企业2的产品实习2。', '您好，想了解合成企业3的产品实习3。',
  ])
  await expect(dialog.getByText('已发送 2 个 · 已处理 3 / 3')).toBeVisible()
  await expect(dialog.getByRole('button', { name: '继续发送剩余岗位' })).toHaveCount(0)
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(dialog.getByLabel('招呼内容')).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('shared-greeting-template.png') })
})

for (const stop of [false, true]) test(stop ? '停止后排队岗位不会补发' : '发送位暂满时排队，腾出位置后自动发送', async ({ page }) => {
  await setup(page, false, 'capacity')
  await selectJob(page)
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: '确认发送招呼' }).click()
  await expect.poll(async () => (await sends(page)).length).toBeGreaterThan(0)
  await expect(dialog.getByText('待发送', { exact: true })).toBeVisible()
  if (stop) await dialog.getByRole('button', { name: '停止后续发送' }).click()
  await page.evaluate(() => { (window as any).capacityAvailable = true })
  if (stop) {
    await expect(dialog.getByRole('button', { name: '继续发送剩余岗位' })).toBeVisible()
    await expect(dialog.getByText('模板已发送 0 个 · 已处理 0 / 1')).toBeVisible()
    return
  }
  await expect(dialog.getByText('模板已发送 1 个 · 已处理 1 / 1')).toBeVisible()
  const requests = await sends(page)
  expect(requests.length).toBeGreaterThan(1)
  expect(new Set(requests.map(item => item.payload.operationId)).size).toBe(1)
})

test('准备窗口可取消 AI 生成，取消后保留岗位选择', async ({ page }) => {
  await setup(page)
  let release!: () => void
  const waiting = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route('**/api/resume/greeting', async (route) => {
    const input = route.request().postDataJSON()
    await waiting
    await route.fulfill({ json: generatedResult(input) }).catch(() => {})
  })
  await page.addInitScript(() =>
    localStorage.setItem(
      'knowvia-greeting-settings:local-resume-preview',
      JSON.stringify({
        method: 'ai',
        template: '',
        instructions: '',
        resumeId: 'product-resume',
        autoSend: false,
      }),
    ),
  )
  await selectJob(page)
  await expect(page.getByRole('dialog').getByRole('status')).toContainText(
    '正在准备招呼内容',
  )
  await page.getByRole('button', { name: '取消准备', exact: true }).click()
  await expect(
    page.getByText('招呼准备已取消。', { exact: true }),
  ).toBeVisible()
  release()
  expect(await sends(page)).toHaveLength(0)
  await expect(page.getByText('已选 1 个岗位', { exact: true })).toBeVisible()
})

test('字数滑块60至260每档20字，拖动结束才生成并保留新结果', async ({
  page,
}) => {
  await setup(page)
  let release!: () => void
  const slow = new Promise<void>((resolve) => {
    release = resolve
  })
  const requests: number[] = []
  await page.route('**/api/resume/greeting', async (route) => {
    const input = route.request().postDataJSON()
    requests.push(input.wordCount)
    if (input.wordCount === 60) await slow
    const result = generatedResult(input)
    result.text += `${input.wordCount}字档`
    await route.fulfill({ json: result }).catch(() => {})
  })
  await aiProfile(page)
  await expect.poll(() => requests).toEqual([60])
  const limit = page.getByRole('slider', { name: '生成字数上限', exact: true })
  await expect(limit).toHaveAttribute('min', '60')
  await expect(limit).toHaveAttribute('max', '260')
  await expect(limit).toHaveAttribute('step', '20')
  const bounds = await limit.boundingBox()
  expect(bounds!.width).toBeLessThanOrEqual(320)
  await page.mouse.move(bounds!.x + 8, bounds!.y + bounds!.height / 2)
  await page.mouse.down()
  await page.mouse.move(
    bounds!.x + bounds!.width / 2,
    bounds!.y + bounds!.height / 2,
    { steps: 5 },
  )
  await expect(limit).toHaveValue('160')
  expect(requests).toEqual([60])
  await page.mouse.up()
  const content = page.getByRole('textbox', { name: '招呼模板', exact: true })
  await expect(content).toHaveValue(/160字档/u)
  release()
  await page.waitForLoadState('networkidle')
  await expect(content).toHaveValue(/160字档/u)
  expect(requests).toEqual([60, 160])
  await limit.press('ArrowRight')
  await expect(limit).toHaveValue('180')
  await expect(content).toHaveValue(/180字档/u)
  expect(requests).toEqual([60, 160, 180])
  await page.getByRole('button', { name: '保存设置', exact: true }).click()
  await expect(
    page.getByText('招呼设置已保存。', { exact: true }),
  ).toBeVisible()
  await page.reload()
  await expect(limit).toHaveValue('180')
  await expect(content).toHaveValue(/180字档/u)
  expect(requests).toEqual([60, 160, 180])
})

test('旧命名模板迁移默认文案，保留自定义内容并移除补充要求', async ({
  page,
}) => {
  await setup(page)
  await page.addInitScript(() => {
    if (localStorage.getItem('greeting-migrated-fixture')) return
    localStorage.setItem('greeting-migrated-fixture', 'seeded')
    localStorage.setItem(
      'knowvia-greeting-settings:local-resume-preview',
      JSON.stringify({
        version: 2,
        activeTemplateId: 'old',
        autoSend: false,
        templates: [
          {
            id: 'old',
            name: '原有开发模板',
            method: 'template',
            resumeId: 'agent-resume',
            instructions: '原有要求',
            template:
              '您好，我对{company}的{job_title}岗位很感兴趣，希望有机会进一步沟通。',
          },
          {
            id: 'custom',
            name: '自定义模板',
            method: 'template',
            resumeId: 'product-resume',
            instructions: '原有要求',
            template: '您好，希望了解{job_title}的工作机会。',
          },
        ],
      }),
    )
  })
  await page.goto('/workspace/greetings')
  await expect(
    page.getByRole('textbox', { name: '招呼模板', exact: true }),
  ).toHaveValue(
    '您好，我对贵公司的{job_title}岗位很感兴趣，希望有机会进一步沟通。',
  )
  await page.getByLabel('选择招呼模板').selectOption('custom')
  await expect(
    page.getByRole('textbox', { name: '招呼模板', exact: true }),
  ).toHaveValue('您好，希望了解{job_title}的工作机会。')
  await page.getByRole('button', { name: '保存设置', exact: true }).click()
  await expect(
    page.getByText('招呼设置已保存。', { exact: true }),
  ).toBeVisible()
  const saved = await page.evaluate(
    () =>
      localStorage.getItem('knowvia-greeting-settings:local-resume-preview')!,
  )
  expect(JSON.parse(saved).version).toBe(3)
  expect(saved).not.toContain('instructions')
})

test('AI服务失败显示错误，重新生成可以恢复并展示可编辑内容', async ({
  page,
}) => {
  await setup(page)
  let calls = 0
  await page.route('**/api/resume/greeting', (route) => {
    calls++
    return calls === 1
      ? route.fulfill({
          status: 503,
          json: { error: { message: '合成模型暂时不可用' } },
        })
      : route.fulfill({ json: generatedResult(route.request().postDataJSON()) })
  })
  await aiProfile(page)
  await expect(page.getByRole('alert')).toContainText('合成模型暂时不可用')
  await page.getByRole('button', { name: '重新生成', exact: true }).click()
  await expect(
    page.getByRole('textbox', { name: '招呼模板', exact: true }),
  ).toHaveValue(/参与报名原型设计/u)
  await expect(page.getByRole('alert')).toHaveCount(0)
  expect(calls).toBe(2)
})

test('已有字数设置适配新范围后保留模板名称、正文和简历绑定', async ({
  page,
}) => {
  await setup(page)
  await page.addInitScript(() => {
    if (localStorage.getItem('old-word-count-fixture')) return
    localStorage.setItem('old-word-count-fixture', 'seeded')
    localStorage.setItem(
      'knowvia-greeting-settings:local-resume-preview',
      JSON.stringify({
        version: 3,
        activeTemplateId: 'saved',
        autoSend: false,
        templates: [
          {
            id: 'saved',
            name: '已保存的产品模板',
            method: 'template',
            resumeId: 'product-resume',
            template: '您好，希望了解{job_title}的工作机会。',
            wordCount: 500,
            generatedFrom: {
              wordCount: 500,
              resumeRevision: 'old',
              sourceSnapshotHash: 'old',
            },
          },
        ],
      }),
    )
  })
  await page.goto('/workspace/greetings')
  await expect(
    page.getByRole('textbox', { name: '模板名称', exact: true }),
  ).toHaveValue('已保存的产品模板')
  await expect(
    page.getByRole('textbox', { name: '招呼模板', exact: true }),
  ).toHaveValue('您好，希望了解{job_title}的工作机会。')
  await expect(
    page.getByRole('combobox', { name: '绑定简历', exact: true }),
  ).toHaveValue('product-resume')
  await page.getByRole('button', { name: '保存设置', exact: true }).click()
  await expect(
    page.getByText('招呼设置已保存。', { exact: true }),
  ).toBeVisible()
  const settings = await page.evaluate(() =>
    JSON.parse(
      localStorage.getItem('knowvia-greeting-settings:local-resume-preview')!,
    ),
  )
  expect(settings.templates[0].wordCount).toBe(260)
  expect(settings.templates[0].generatedFrom).toBeUndefined()
})

test('删除按钮位于新建右侧，删除即时保存，删空后可重新创建', async ({
  page,
}, testInfo) => {
  await setup(page)
  await page.goto('/workspace/greetings')
  const add = page.getByRole('button', { name: '新建模板', exact: true })
  const remove = page.getByRole('button', { name: '删除模板', exact: true })
  const addBounds = await add.boundingBox()
  const removeBounds = await remove.boundingBox()
  expect(removeBounds!.x).toBeGreaterThan(addBounds!.x)
  await add.click()
  await page
    .getByRole('textbox', { name: '模板名称', exact: true })
    .fill('待删除模板')
  await page.getByRole('button', { name: '保存设置', exact: true }).click()
  await expect(
    page.getByText('招呼设置已保存。', { exact: true }),
  ).toBeVisible()
  await page.setViewportSize({ width: 320, height: 1000 })
  expect((await remove.boundingBox())!.x).toBeGreaterThan(
    (await add.boundingBox())!.x,
  )
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true)
  await page.screenshot({
    path: testInfo.outputPath('delete-template-mobile.png'),
    fullPage: true,
  })
  await remove.click()
  await expect(
    page.getByText('已删除“待删除模板”。', { exact: true }),
  ).toBeVisible()
  await page.reload()
  const picker = page.getByLabel('选择招呼模板')
  await expect(picker.locator('option')).toHaveCount(2)
  await expect(picker.locator('option')).not.toContainText(['待删除模板'])
  await remove.click()
  await remove.click()
  await expect(
    page.getByText('暂无招呼模板，点击“新建模板”添加。', { exact: true }),
  ).toBeVisible()
  await expect(remove).toBeDisabled()
  await page.reload()
  await expect(picker).toBeDisabled()
  await expect(
    page.getByRole('textbox', { name: '模板名称', exact: true }),
  ).toHaveCount(0)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await selectJob(page)
  await expect(page.getByLabel('本次招呼模板')).toBeDisabled()
  await expect(
    page.getByText('请选择要使用的招呼模板。', { exact: true }),
  ).toBeVisible()
  expect(await sends(page)).toHaveLength(0)
  await page.goto('/workspace/greetings')
  await add.click()
  await page
    .getByRole('textbox', { name: '模板名称', exact: true })
    .fill('重新建立的模板')
  await page.getByRole('button', { name: '保存设置', exact: true }).click()
  await expect(
    page.getByText('招呼设置已保存。', { exact: true }),
  ).toBeVisible()
  await page.reload()
  await expect(picker.locator('option')).toHaveCount(1)
  await expect(
    page.getByRole('textbox', { name: '模板名称', exact: true }),
  ).toHaveValue('重新建立的模板')
})

test('删除正在生成的模板会取消请求，迟到结果不会恢复模板', async ({ page }) => {
  await setup(page)
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  let received = false
  await page.route('**/api/resume/greeting', async (route) => {
    received = true
    await gate
    await route
      .fulfill({ json: generatedResult(route.request().postDataJSON()) })
      .catch(() => {})
  })
  await aiProfile(page)
  await expect.poll(() => received).toBe(true)
  await page.getByRole('button', { name: '删除模板', exact: true }).click()
  await expect(
    page.getByRole('textbox', { name: '模板名称', exact: true }),
  ).toHaveValue('Agent 开发')
  release()
  await page.waitForLoadState('networkidle')
  await expect(
    page.getByRole('textbox', { name: '招呼模板', exact: true }),
  ).toHaveValue(
    '您好，我对贵公司的{job_title}岗位很感兴趣，希望有机会进一步沟通。',
  )
  await page.reload()
  await expect(page.getByLabel('选择招呼模板').locator('option')).toHaveCount(1)
  await expect(
    page.getByRole('textbox', { name: '模板名称', exact: true }),
  ).toHaveValue('Agent 开发')
})

test('保存期间删除模板，迟到的保存不会恢复已删除项', async ({ page }) => {
  await setup(page)
  await page.goto('/workspace/greetings')
  await page
    .getByRole('combobox', { name: '绑定简历', exact: true })
    .selectOption('agent-resume')
  await page.getByRole('button', { name: '保存设置', exact: true }).click()
  await expect(
    page.getByText('招呼设置已保存。', { exact: true }),
  ).toBeVisible()
  await page
    .getByRole('region', { name: '招呼设置', exact: true })
    .evaluate((form) => {
      const win = window as unknown as { templateSaveFinished: boolean }
      win.templateSaveFinished = false
      const original = IDBDatabase.prototype.transaction
      IDBDatabase.prototype.transaction = function (...args) {
        const transaction = original.apply(this, args)
        if (
          this.name === 'knowvia-resume-workspaces' &&
          args[1] === 'readwrite'
        ) {
          transaction.addEventListener('complete', () => {
            win.templateSaveFinished = true
          })
        }
        return transaction
      }
      const save = form.querySelector<HTMLButtonElement>(
        'button[type="submit"]',
      )!
      save.click()
      const remove = [...form.querySelectorAll('button')].find(
        (button) => button.textContent?.trim() === '删除模板',
      )!
      remove.click()
    })
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { templateSaveFinished: boolean })
            .templateSaveFinished,
      ),
    )
    .toBe(true)
  await expect(
    page.getByText('已删除“Agent 开发”。', { exact: true }),
  ).toBeVisible()
  await page.reload()
  await expect(page.getByLabel('选择招呼模板').locator('option')).toHaveCount(1)
  await expect(
    page.getByRole('textbox', { name: '模板名称', exact: true }),
  ).toHaveValue('AI 产品')
})

test('删除读取最新保存列表，并保留其他模板的未保存编辑', async ({ page }) => {
  await setup(page)
  await page.goto('/workspace/greetings')
  await page.getByRole('button', { name: '保存设置', exact: true }).click()
  await expect(
    page.getByText('招呼设置已保存。', { exact: true }),
  ).toBeVisible()
  await page
    .getByRole('textbox', { name: '模板名称', exact: true })
    .fill('开发草稿')
  await page.getByLabel('选择招呼模板').selectOption('ai-product')
  await page.evaluate(() => {
    const key = 'knowvia-greeting-settings:local-resume-preview'
    const saved = JSON.parse(localStorage.getItem(key)!)
    saved.templates.push({
      ...saved.templates[0],
      id: 'another-tab',
      name: '另一页面新增模板',
    })
    localStorage.setItem(key, JSON.stringify(saved))
  })
  await page.getByRole('button', { name: '删除模板', exact: true }).click()
  await expect(
    page.getByRole('textbox', { name: '模板名称', exact: true }),
  ).toHaveValue('开发草稿')
  await expect(page.getByLabel('选择招呼模板').locator('option')).toHaveCount(2)
  await page.getByRole('button', { name: '保存设置', exact: true }).click()
  await expect(
    page.getByText('招呼设置已保存。', { exact: true }),
  ).toBeVisible()
  await page.reload()
  await expect(
    page.getByRole('textbox', { name: '模板名称', exact: true }),
  ).toHaveValue('开发草稿')
  await expect(page.getByLabel('选择招呼模板').locator('option')).toHaveText([
    '开发草稿',
    '另一页面新增模板',
  ])
})
