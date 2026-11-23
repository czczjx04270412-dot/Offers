import { test, expect } from '@playwright/test'
import path from 'node:path'

const session = (index: number) => ({
  session_id: `sess_${index.toString(16).padStart(32, '0')}`,
  status: 'complete',
  created_at: '2026-11-10T08:00:00Z',
  company: '合成测试公司',
  job_title: `测试岗位 ${index}`,
  overall_score: 4.2,
})

test.beforeEach(async ({ page }) => {
  await page.route('**/mock-interview/api/sessions?*', (route) =>
    route.fulfill({ json: { items: [], has_more: false } }),
  )
  await page.route('**/mock-interview/api/health', (route) =>
    route.fulfill({ status: 503, json: { error: 'unavailable' } }),
  )
  await page.route('**/api/catalog/v1/jobs?**', (route) =>
    route.fulfill({ json: { items: [], total: 0, page: 1, pageSize: 20 } }),
  )
  await page.addInitScript(() => {
    window.addEventListener('message', (event) => {
      if (
        event.source !== window ||
        event.data?.channel !== 'knowvia-jobs-request' ||
        event.data.command !== 'PING'
      )
        return
      window.postMessage(
        {
          channel: 'knowvia-jobs-response',
          version: 1,
          id: event.data.id,
          ok: true,
          data: { installed: true, browser_running: true, version: '0.4.6-local' },
        },
        location.origin,
      )
    })
  })
})

test('工作台内容区只展示记录及查看入口', async ({ page }) => {
  for (const url of [
    '/workspace',
    '/workspace/resumes',
    '/workspace/interviews',
    '/workspace/applications',
  ]) {
    await page.goto(url)
    const main = page.getByRole('main')
    await expect(
      main.locator(
        'a[href="/resume"], a[href^="/resume/"], a[href="/interview"], a[href="/applications"]',
      ),
    ).toHaveCount(0)
    await expect(
      main.getByRole('button', { name: /上传简历|优化简历|开始模拟面试|查找岗位|继续编辑/ }),
    ).toHaveCount(0)
  }
})

test('十三条面试记录按十条分页，可返回前页', async ({ page }) => {
  await page.route('**/mock-interview/api/sessions?*', (route) =>
    route.fulfill({
      json: { items: Array.from({ length: 13 }, (_, index) => session(index)), has_more: false },
    }),
  )
  await page.goto('/workspace/interviews')
  const history = page.getByRole('region', { name: '面试历史' })
  await expect(history.getByRole('listitem')).toHaveCount(10)
  await expect(history.getByRole('heading', { name: '测试岗位 10', exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: '下一页', exact: true }).click()
  await expect(history.getByRole('listitem')).toHaveCount(3)
  await expect(history.getByRole('heading', { name: '测试岗位 10', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '下一页', exact: true })).toBeDisabled()
  await page.getByRole('button', { name: '上一页', exact: true }).click()
  await expect(history.getByRole('listitem')).toHaveCount(10)
  await expect(history.getByRole('heading', { name: '测试岗位 0', exact: true })).toBeVisible()
})

test('邮箱页面不请求面试历史，进入记录页后才加载', async ({ page }) => {
  let historyRequests = 0
  await page.route('**/mock-interview/api/sessions?*', (route) => {
    historyRequests++
    return route.fulfill({ json: { items: [session(1)], has_more: false } })
  })
  await page.goto('/workspace/email')
  await expect(page.getByRole('heading', { name: '邮箱投递', exact: true })).toBeVisible()
  await page.getByRole('button', { name: '刷新数据', exact: true }).click()
  await expect(page.getByRole('button', { name: '刷新数据', exact: true })).toBeEnabled()
  expect(historyRequests).toBe(0)
  await page.getByRole('navigation', { name: '工作台分区' })
    .getByRole('link', { name: '模拟面试记录' }).click()
  await expect(page.getByRole('heading', { name: '测试岗位 1', exact: true })).toBeVisible()
  expect(historyRequests).toBe(1)
})

test('六个分区支持独立路径和手机导航，未接入功能显示实际状态', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  const paths = [
    ['/workspace', '我的工作台', '总览'],
    ['/workspace/applications', '投递跟进', '投递跟进'],
    ['/workspace/email', '邮箱投递', '邮箱投递'],
    ['/workspace/greetings', '招呼设置', '招呼设置'],
    ['/workspace/interviews', '模拟面试记录', '模拟面试记录'],
    ['/workspace/resumes', '简历优化记录', '简历优化记录'],
  ] as const
  for (const width of [1440, 1024, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 900 })
    await page.goto('/workspace')
    for (const [url, title, navigation] of paths) {
      await page
        .getByRole('navigation', { name: '工作台分区' })
        .getByRole('link', { name: navigation, exact: true })
        .click()
      await expect(page).toHaveURL(new RegExp(`${url}$`))
      await expect(page.getByRole('heading', { level: 1, name: title, exact: true })).toBeVisible()
      await expect(
        page
          .getByRole('navigation', { name: '主要功能' })
          .getByRole('link', { name: '我的工作台', exact: true }),
      ).toBeInViewport()
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      )
    }
  }
  await page.goto('/workspace/email')
  await expect(page.getByRole('heading', { name: '邮箱投递', exact: true })).toBeVisible()
  await expect(page.getByRole('region', { name: '邮箱绑定' })).toBeVisible()
  await expect(page.getByRole('button', { name: '发送', exact: true })).toHaveCount(0)
  await page.goto('/workspace')
  await expect(page.getByText('查看投递跟进', { exact: true })).toBeVisible()
  await expect(page.getByText('绑定邮箱与发送简历', { exact: true })).toBeVisible()
  expect(errors).toEqual([])
})

test('官网五处导航能进入工作台，手机端入口可操作', async ({ page }) => {
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: 900 })
    for (const url of ['/', '/resume', '/applications', '/interview', '/interview-assistant']) {
      await page.goto(url)
      const menu = page.getByRole('button', { name: '展开导航', exact: true })
      if (await menu.isVisible()) await menu.click()
      const entry = page
        .getByRole('navigation', { name: '主要功能' })
        .getByRole('link', { name: '我的工作台', exact: true })
      await expect(entry).toBeVisible()
      await entry.click()
      await expect(page).toHaveURL(/\/workspace$/)
    }
  }
})

test('手机端投递同步状态完整可见', async ({ page }) => {
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 1000 })
    await page.goto('/workspace/applications')
    await expect(page.getByRole('heading', { name: '投递跟进', exact: true })).toBeInViewport({
      ratio: 1,
    })
    await expect(page.locator('details')).toHaveCount(4)
  }
})

test('历史分页沿用原接口，失败可重试，重叠记录去重并打开原报告', async ({ page }) => {
  let secondPageAttempts = 0
  const offsets: string[] = []
  await page.route('**/mock-interview/api/sessions?*', (route) => {
    const offset = new URL(route.request().url()).searchParams.get('offset')!
    offsets.push(offset)
    if (offset === '0')
      return route.fulfill({
        json: { items: Array.from({ length: 50 }, (_, index) => session(index)), has_more: true },
      })
    secondPageAttempts++
    return secondPageAttempts === 1
      ? route.fulfill({ status: 503, json: { error: 'HISTORY_UNAVAILABLE' } })
      : route.fulfill({ json: { items: [session(49), session(50)], has_more: false } })
  })
  await page.goto('/workspace/interviews')
  await expect(page.getByText('已读取 50 条，每页 10 条', { exact: true })).toBeVisible()
  await expect(page.getByRole('region', { name: '面试历史' }).getByRole('listitem')).toHaveCount(10)
  for (let next = 2; next <= 6; next++)
    await page.getByRole('button', { name: '下一页', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('暂时无法读取面试记录')
  await expect(page.getByRole('heading', { name: '测试岗位 40', exact: true })).toBeVisible()
  await page.getByRole('button', { name: '重新读取', exact: true }).click()
  await expect(page.getByText('共 51 条，每页 10 条', { exact: true })).toBeVisible()
  await expect(page.getByRole('region', { name: '面试历史' }).getByRole('listitem')).toHaveCount(1)
  await expect(page.getByRole('heading', { name: '测试岗位 50', exact: true })).toBeVisible()
  expect(offsets).toEqual(['0', '50', '50'])
  const report = `/mock-interview/report/${session(50).session_id}`
  await expect(page.getByRole('link', { name: '查看报告', exact: true }).first()).toHaveAttribute(
    'href',
    report,
  )
  await page.route(`**${report}`, (route) =>
    route.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: '<h1>模拟面试报告（合成记录）</h1>',
    }),
  )
  await page.getByRole('link', { name: '查看报告', exact: true }).first().click()
  await expect(page.getByRole('heading', { name: '模拟面试报告（合成记录）' })).toBeVisible()
})

for (const [status, message] of [
  [401, '请先登录模拟面试'],
  [403, '当前环境尚未开放'],
  [503, '暂时无法读取面试记录'],
] as const) {
  test(`历史接口 ${status} 显示错误，恢复后展示真实空状态`, async ({ page }) => {
    let failed = true
    await page.route('**/mock-interview/api/sessions?*', (route) =>
      route.fulfill({
        status: failed ? status : 200,
        json: failed ? { error: 'unavailable' } : { items: [], has_more: false },
      }),
    )
    await page.goto('/workspace/interviews')
    await expect(page.getByRole('alert')).toContainText(message)
    await expect(page.getByText('还没有面试记录', { exact: true })).toHaveCount(0)
    failed = false
    await page.getByRole('button', { name: '重新读取', exact: true }).click()
    await expect(page.getByText('还没有面试记录', { exact: true })).toBeVisible()
  })
}

test('异常历史响应不会生成报告链接，加载状态与空状态分别展示', async ({ page }) => {
  let finish!: () => void
  const wait = new Promise<void>((resolve) => {
    finish = resolve
  })
  await page.route('**/mock-interview/api/sessions?*', async (route) => {
    await wait
    await route.fulfill({
      json: { items: [{ ...session(0), session_id: '../another-user' }], has_more: false },
    })
  })
  await page.goto('/workspace/interviews')
  await expect(page.getByText('正在读取面试记录…', { exact: true })).toBeVisible()
  await expect(page.getByText('还没有面试记录', { exact: true })).toHaveCount(0)
  finish()
  await expect(page.getByRole('alert')).toContainText('面试记录格式异常')
  await expect(page.getByRole('link', { name: '查看报告', exact: true })).toHaveCount(0)
})

test('工作台总览精简优化记录并预览简历，记录页保留对比与采纳状态', async ({ page }, testInfo) => {
  let optimizationCalls = 0
  await page.route('**/api/resume/optimize', (route) => {
    optimizationCalls++
    const input = route.request().postDataJSON()
    const project = input.resume.projects[0]
    return route.fulfill({
      json: {
        changes: [
          {
            section: 'projects',
            itemId: project.id,
            before: project.description,
            after: '梳理报名需求，完成原型设计并整理测试反馈。',
            reason: '突出岗位相关工作。',
          },
        ],
        questions: [],
      },
    })
  })
  await page.route('**/api/resume/match', (route) => {
    const input = route.request().postDataJSON()
    return route.fulfill({
      json: {
        requestId: input.requestId,
        sourceSnapshotHash: input.sourceSnapshotHash,
        optimizedSnapshotHash: input.optimizedSnapshotHash,
        requirements: [],
      },
    })
  })
  await page.goto('/resume')
  await page
    .locator('input[type=file]')
    .setInputFiles(path.join(import.meta.dirname, 'fixtures/original-resume.docx'))
  await page.getByRole('button', { name: '使用极简模板', exact: true }).click()
  await expect(page.getByTestId('resume-preview')).toContainText('林小橙')
  const resumeUrl = page.url()
  await page.getByRole('button', { name: 'AI 简历优化', exact: true }).click()
  await page.getByLabel('岗位要求').fill('参与需求分析、原型设计和用户反馈整理，具备团队协作能力。')
  await page.getByRole('button', { name: /开始优化/ }).click()
  await expect(page.getByRole('heading', { name: '简历优化结果', exact: true })).toBeVisible()
  await page
    .getByRole('navigation', { name: '主要功能' })
    .getByRole('link', { name: '我的工作台' })
    .click()
  const recentOptimizations = page.getByRole('region', {
    name: '简历优化记录',
    exact: true,
  })
  await expect(recentOptimizations.getByRole('listitem')).toHaveCount(1)
  await expect(recentOptimizations.getByText('待确认', { exact: true })).toHaveCount(0)
  await expect(recentOptimizations.getByText('查看对比', { exact: true })).toHaveCount(0)
  await expect(recentOptimizations).not.toContainText('参与需求分析')
  const optimizedAt = await page.evaluate(async () => {
    const { default: store } = await import('/src/shared/store/index.ts')
    const { resume, optimization } = store.getState()
    return optimization.sessions[resume.resumes[0].id].completed.optimized.updatedAt
  })
  await expect(recentOptimizations.locator('time')).toHaveAttribute('datetime', optimizedAt)
  for (const width of [1440, 320]) {
    await page.setViewportSize({ width, height: 1050 })
    await recentOptimizations.getByRole('button', { name: '查看简历', exact: true }).click()
    const preview = page.getByRole('dialog')
    await expect(preview.getByTestId('resume-preview')).toContainText('梳理报名需求')
    await expect(page).toHaveURL(/\/workspace$/)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await expect
      .poll(() => preview.evaluate((dialog) => dialog.contains(document.activeElement)))
      .toBe(true)
    await page.screenshot({
      path: testInfo.outputPath(`overview-optimized-resume-${width}.png`),
      fullPage: true,
    })
    await page.keyboard.press('Escape')
    await expect(preview).toBeHidden()
  }
  await page.setViewportSize({ width: 1440, height: 1050 })
  await page.screenshot({
    path: testInfo.outputPath('overview-optimization-summary.png'),
    fullPage: true,
  })
  expect(optimizationCalls).toBe(1)
  await page
    .getByRole('navigation', { name: '工作台分区' })
    .getByRole('link', { name: '简历优化记录', exact: true })
    .click()
  await expect(page.getByText('待确认', { exact: true })).toBeVisible()
  await page.getByText('查看对比', { exact: true }).click()
  await expect(page).toHaveURL(/\/workspace\/resumes$/)
  await expect(page.getByRole('region', { name: '优化前', exact: true })).toContainText(
    '梳理报名流程',
  )
  await expect(page.getByRole('region', { name: '优化后', exact: true })).toContainText(
    '梳理报名需求',
  )
  await expect(page.getByRole('button', { name: '确认并调整样式', exact: true })).toHaveCount(0)
  expect(optimizationCalls).toBe(1)
  await page.screenshot({
    path: testInfo.outputPath('optimization-comparison-desktop.png'),
    fullPage: true,
  })
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 1000 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await expect(page.getByRole('region', { name: '优化后', exact: true })).toContainText(
      '梳理报名需求',
    )
    await page.screenshot({
      path: testInfo.outputPath(`optimization-comparison-${width}.png`),
      fullPage: true,
    })
  }
  await page.setViewportSize({ width: 1440, height: 1050 })
  await page.goBack()
  await page.goBack()
  await page.getByRole('button', { name: '确认并调整样式', exact: true }).click()
  await expect(page).toHaveURL(resumeUrl)
  await page
    .getByRole('navigation', { name: '主要功能' })
    .getByRole('link', { name: '我的工作台' })
    .click()
  await page
    .getByRole('navigation', { name: '工作台分区' })
    .getByRole('link', { name: '简历优化记录', exact: true })
    .click()
  await expect(page.getByText('已采纳', { exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: '继续编辑', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '下一页', exact: true })).toHaveCount(0)
  expect(optimizationCalls).toBe(1)

  const projectRoot = path.resolve(import.meta.dirname, '../../..')
  await page.evaluate(
    async ({ resumeModuleUrl, optimizationModuleUrl }) => {
      const { default: store } = await import('/src/shared/store/index.ts')
      const { createResume } = await import(resumeModuleUrl)
      const { setOptimizationJob, setOptimizationResult } = await import(optimizationModuleUrl)
      const source = store.getState().resume.resumes[0]
      const session = store.getState().optimization.sessions[source.id]
      for (let index = 1; index <= 10; index++) {
        const id = crypto.randomUUID()
        store.dispatch(
          createResume({
            id,
            title: `合成优化记录 ${index}`,
            templateId: source.templateId,
            prefill: source,
          }),
        )
        store.dispatch(setOptimizationJob({ id, text: session.jobDescription }))
        store.dispatch(
          setOptimizationResult({
            id,
            completed: {
              ...session.completed,
              original: { ...session.completed.original, id },
              optimized: { ...session.completed.optimized, id },
            },
          }),
        )
      }
    },
    {
      resumeModuleUrl: `/@fs/${path.join(projectRoot, 'ai-resume-optimization/src/store/resumeStore.ts').replaceAll('\\', '/')}`,
      optimizationModuleUrl: `/@fs/${path.join(projectRoot, 'ai-resume-optimization/src/store/optimizationStore.ts').replaceAll('\\', '/')}`,
    },
  )
  const results = page.getByRole('region', { name: '优化结果', exact: true })
  await expect(results.getByRole('listitem')).toHaveCount(10)
  await page.getByRole('button', { name: '下一页', exact: true }).click()
  await expect(results.getByRole('listitem')).toHaveCount(1)
  await expect(page.getByRole('heading', { name: '合成优化记录 10', exact: true })).toBeVisible()
  await page.getByRole('button', { name: '上一页', exact: true }).click()
  await expect(results.getByRole('listitem')).toHaveCount(10)
})
