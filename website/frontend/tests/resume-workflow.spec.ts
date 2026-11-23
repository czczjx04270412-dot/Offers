import { test, expect, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { once } from 'node:events'
import { createRequire } from 'node:module'
import { readResumePdf } from './read-resume-pdf'
import { Document, HeadingLevel, Packer, Paragraph, TextRun } from 'docx'

const fixture = (name: string) => path.join(import.meta.dirname, 'fixtures', name)
const originalDescription = '梳理报名流程，完成原型设计并记录测试反馈。'
const jobDescription = '参与需求分析、原型设计和用户反馈整理，具备团队协作能力。'

async function importResume(page: Page) {
  await page.goto('/')
  await page.getByRole('link', { name: 'AI\u7b80\u5386\u4f18\u5316', exact: true }).click()
  await page.locator('input[type=file]').setInputFiles(fixture('original-resume.docx'))
  await expect(page.getByRole('heading', { name: '选择简历样式', exact: true })).toBeVisible()
  await page.getByRole('button', { name: '使用极简模板', exact: true }).click()
  await expect(page.getByTestId('resume-preview')).toContainText('林小橙')
}

async function startOptimization(page: Page) {
  await page.getByRole('button', { name: 'AI 简历优化', exact: true }).click()
  const review = page.getByTestId('optimization-page')
  await expect(page).toHaveURL(/\/optimize$/)
  await review.getByLabel('岗位要求').fill(jobDescription)
  await review.getByRole('button', { name: /开始优化/ }).click()
}

const matchDialog = (page: Page) => page.getByRole('dialog', { name: '岗位匹配分析', exact: true })
async function dismissMatchDialog(page: Page) {
  await matchDialog(page).getByRole('button', { name: '取消优化', exact: true }).click()
  await expect(matchDialog(page)).toBeHidden()
}

async function withResumePdfService<T>(page: Page, run: () => Promise<T>) {
  const load = createRequire(import.meta.url)
  const { createLearningApp } = load('../../../agent-learning/server/dist/app.js')
  const { LearningStorage } = load('../../../agent-learning/server/dist/storage.js')
  const storage = new LearningStorage(':memory:')
  const server = createLearningApp({ storage }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const endpoint = '/api/agent/resume/pdf'
  const routePdf: Parameters<Page['route']>[1] = async route => {
    const response = await route.fetch({ url: `http://127.0.0.1:${server.address().port}${endpoint}`,
      headers: { ...route.request().headers(), origin: 'http://127.0.0.1:5197' } })
    await route.fulfill({ response })
  }
  await page.route('**' + endpoint, routePdf)
  try {
    return await run()
  } finally {
    try {
      if (!page.isClosed()) await page.unroute('**' + endpoint, routePdf)
    } finally {
      server.closeAllConnections()
      await new Promise<void>(resolve => server.close(resolve))
      storage.close()
    }
  }
}

const pdfDialog = (page: Page) => page.getByRole('dialog', { name: '导出 PDF 预览', exact: true })

async function exportPdf(page: Page) {
  return withResumePdfService(page, async () => {
    let downloads = 0
    const recordDownload = () => { downloads++ }
    page.on('download', recordDownload)
    try {
      const ready = page.waitForResponse(response => response.url().endsWith('/api/agent/resume/pdf'))
      await page.getByRole('button', { name: '导出 PDF', exact: true }).click()
      const response = await ready
      expect(response.ok()).toBe(true)
      const pages = Number(response.headers()['x-resume-pages'])
      await expect(pdfDialog(page).getByRole('img', { name: `第 ${pages} 页，共 ${pages} 页` })).toBeVisible()
      expect(downloads).toBe(0)
      const pending = page.waitForEvent('download')
      await pdfDialog(page).getByRole('button', { name: '下载 PDF', exact: true }).click()
      const download = await pending
      const bytes = await readFile((await download.path())!)
      expect(bytes.equals(await response.body())).toBe(true)
      const result = await readResumePdf(download)
      expect(result.pages).toBe(pages)
      return result.text
    } finally {
      page.off('download', recordDownload)
    }
  })
}

test.beforeEach(async ({ page }) => {
  // Career integration has its own isolated real-service suite.
  await page.route('**/api/agent/session', route => route.fulfill({ json: { ready: true } }))
  await page.route('**/api/agent/career/tasks', route => route.fulfill({ status: 503, json: { message: '合成测试中的岗位适配服务暂不可用' } }))
  await page.route('**/api/resume/match', route => {
    const input = route.request().postDataJSON()
    return route.fulfill({ json: { requestId: input.requestId, sourceSnapshotHash: input.sourceSnapshotHash, optimizedSnapshotHash: input.optimizedSnapshotHash, requirements: [] } })
  })
  page.on('dialog', dialog => { void dialog.accept() })
})

test('简历各步骤保留四个顶部导航入口，窄屏也可访问', async ({ page }) => {
  await page.route('**/api/catalog/v1/jobs?**', route => route.fulfill({ json: { items: [], total: 0, page: 1, pageSize: 20 } }))
  await page.goto('/resume')
  const navigation = page.getByRole('navigation', { name: '主要功能' })
  const entries = [
    ['AI简历优化', '/resume'], ['AI辅助面试', '/interview-assistant'],
    ['AI模拟面试', '/interview'], ['AI网申投递', '/applications'],
  ] as const
  for (const width of [1440, 1024, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 900 })
    await expect(navigation).toBeVisible()
    for (const [name, href] of entries) await expect(navigation.getByRole('link', { name, exact: true })).toHaveAttribute('href', href)
    await expect(navigation.getByRole('link', { name: 'AI简历优化', exact: true })).toHaveAttribute('aria-current', 'page')
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  }
  await page.setViewportSize({ width: 1440, height: 1050 })
  await page.locator('input[type=file]').setInputFiles(fixture('original-resume.docx'))
  await expect(page.getByRole('heading', { name: '选择简历样式', exact: true })).toBeVisible()
  await expect(navigation).toBeVisible()
  await page.getByRole('button', { name: '使用极简模板', exact: true }).click()
  await expect(page.getByTestId('resume-preview')).toBeVisible()
  await expect(navigation).toBeVisible()
  await page.getByRole('button', { name: 'AI 简历优化', exact: true }).click()
  await expect(page.getByTestId('optimization-page')).toBeVisible()
  await expect(navigation).toBeVisible()
  await navigation.getByRole('link', { name: 'AI网申投递', exact: true }).click()
  await expect(page).toHaveURL(/\/applications$/)
})

test('上传内容用于八套模板，原件下载字节保持一致', async ({ page }, testInfo) => {
  await importResume(page)
  for (const name of ['极简', '经典', '现代两栏', '编辑风', '创意', '优雅', '左右栏', '时间线']) {
    await page.getByRole('button', { name: '更换模板', exact: true }).click()
    await page.getByRole('dialog').getByRole('button', { name: `使用${name}模板`, exact: true }).click()
    await expect(page.getByTestId('resume-preview')).toContainText('校园活动报名平台')
    await expect(page.getByTestId('resume-preview')).not.toContainText('张三')
  }
  await page.locator('select').selectOption('Microsoft YaHei')
  await expect(page.getByTestId('resume-preview')).toHaveCSS('font-family', /Microsoft YaHei/)
  await page.getByRole('button', { name: '原始简历', exact: true }).click()
  const downloadPromise = page.waitForEvent('download')
  await page.getByRole('dialog').getByRole('button', { name: '下载原件', exact: true }).click()
  const download = await downloadPromise
  const output = testInfo.outputPath('original.docx')
  await download.saveAs(output)
  expect(await readFile(output)).toEqual(await readFile(fixture('original-resume.docx')))
})

test('岗位优化结果回填、可继续编辑并撤回，刷新仅保留原件', async ({ page }) => {
  const after = '围绕校园活动报名流程，梳理需求并完成原型设计，记录测试反馈。'
  await page.route('**/api/resume/optimize', async route => {
    const input = route.request().postDataJSON()
    expect(input.resume.basic.name).toBe('林小橙')
    expect(input.jobDescription).toBe(jobDescription)
    const project = input.resume.projects[0]
    await route.fulfill({ json: { changes: [{ section: 'projects', itemId: project.id, before: project.description, after, reason: '突出岗位相关工作。' }], questions: [] } })
  })
  await importResume(page)
  await startOptimization(page)
  const review = page.getByTestId('optimization-page')
  await dismissMatchDialog(page)
  await expect(review).toHaveAccessibleName('简历优化页面')
  await expect(review.getByTestId('resume-preview')).toContainText(after)
  await expect(review.getByTestId('resume-preview')).toContainText('林小橙')
  await expect(review.getByLabel('岗位要求')).toHaveCount(0)
  await review.getByRole('tab', { name: '修改对比（1）', exact: true }).click()
  await expect(review.getByRole('region', { name: '优化前', exact: true })).toContainText(originalDescription)
  await expect(review.getByRole('region', { name: '优化后', exact: true })).toContainText(after)
  await expect(review.getByTestId('optimization-comparison')).toContainText('突出岗位相关工作。')
  await review.getByRole('button', { name: '确认并调整样式', exact: true }).click()
  await expect(review).toHaveCount(0)
  await expect(page.getByTestId('resume-preview')).toContainText(after)
  const editor = page.locator('[class*="_edit_"]').first()
  await expect(editor.locator('textarea')).toHaveValue(after)
  await page.getByRole('button', { name: /撤回本次优化/ }).click()
  await expect(editor.locator('textarea')).toHaveValue(originalDescription)
  await startOptimization(page)
  await expect(review.getByRole('tab', { name: '优化后简历', exact: true })).toHaveAttribute('aria-selected', 'true')
  await dismissMatchDialog(page)
  await review.getByRole('button', { name: '确认并调整样式', exact: true }).click()
  await expect(review).toHaveCount(0)
  await expect(editor.locator('textarea')).toHaveValue(after)
  const manual = after + '\n用户继续补充的真实内容。'
  await editor.locator('textarea').fill(manual)
  await page.getByRole('button', { name: /撤回本次优化/ }).click()
  await expect(editor.locator('textarea')).toHaveValue(manual)
  const persistent = await page.evaluate(() => Object.values(localStorage).join(''))
  expect(persistent).not.toContain(after)
  expect(persistent).not.toContain(manual)
  await page.reload()
  await expect(page.getByRole('heading', { name: '简历优化', exact: true })).toBeVisible()
  await expect(page.getByText(/选择已上传的原件/)).toBeVisible()
})

test('加载中取消会返回编辑器，迟到的优化结果不会覆盖简历', async ({ page }) => {
  let releaseResponse!: () => void
  let received = false
  const gate = new Promise<void>(resolve => { releaseResponse = resolve })
  await page.route('**/api/resume/optimize', async route => {
    const input = route.request().postDataJSON()
    received = true
    await gate
    const project = input.resume.projects[0]
    try {
      await route.fulfill({ json: { changes: [{ section: 'projects', itemId: project.id, before: project.description, after: '取消后迟到的结果', reason: '取消边界测试。' }] } })
    } catch { /* 请求已被客户端取消时，浏览器可直接丢弃响应。 */ }
  })
  await importResume(page)
  await page.getByText('项目经历', { exact: true }).first().click()
  await startOptimization(page)
  await expect.poll(() => received).toBe(true)
  const review = page.getByTestId('optimization-page')
  await review.getByRole('button', { name: /取消优化/ }).click()
  await expect(review).not.toBeVisible()
  releaseResponse()
  await page.waitForLoadState('networkidle')
  await expect(page.locator('[class*="_edit_"]').first().locator('textarea')).toHaveValue(originalDescription)
  await expect(page.getByTestId('resume-preview')).not.toContainText('取消后迟到的结果')
})

test('优化稿可再次优化，第二次失败后可重试并撤回到上一稿', async ({ page }) => {
  const firstDraft = '围绕报名流程梳理需求，完成原型设计并记录测试反馈。'
  const secondDraft = '根据报名需求设计流程原型，整理流程验证中的反馈。'
  const requests: Array<{ requestId: string; sourceSnapshotHash: string }> = []
  await page.route('**/api/resume/optimize', async route => {
    const input = route.request().postDataJSON()
    requests.push(input)
    const project = input.resume.projects[0]
    if (requests.length === 2) {
      expect(project.description).toBe(firstDraft)
      await route.fulfill({ status: 502, json: { error: { code: 'PROVIDER_UNAVAILABLE',
        message: '暂时无法连接 DeepSeek，当前简历已保留，可以再次点击开始优化。',
      } } })
      return
    }
    expect(project.description).toBe(requests.length === 1 ? originalDescription : firstDraft)
    await route.fulfill({ json: { changes: [{ section: 'projects', itemId: project.id, before: project.description,
      after: requests.length === 1 ? firstDraft : secondDraft, reason: '明确职责与交付。',
    }], questions: [] } })
  })
  await importResume(page)
  await startOptimization(page)
  const review = page.getByTestId('optimization-page')
  await expect(review.getByTestId('resume-preview')).toContainText(firstDraft)
  await dismissMatchDialog(page)
  await review.getByRole('button', { name: '确认并调整样式', exact: true }).click()
  await expect(review).toHaveCount(0)
  await startOptimization(page)
  await expect(review).toContainText('暂时无法连接 DeepSeek')
  await expect(page.getByRole('main').getByTestId('resume-preview')).toContainText(firstDraft)
  await expect(review.getByRole('button', { name: /开始优化/ })).toBeEnabled()
  await review.getByRole('button', { name: /开始优化/ }).click()
  await expect(review.getByTestId('resume-preview')).toContainText(secondDraft)
  await dismissMatchDialog(page)
  expect(new Set(requests.map(request => request.requestId)).size).toBe(3)
  expect(requests[1]!.sourceSnapshotHash).not.toBe(requests[0]!.sourceSnapshotHash)
  expect(requests[2]!.sourceSnapshotHash).toBe(requests[1]!.sourceSnapshotHash)
  await review.getByRole('tab', { name: '修改对比（1）', exact: true }).click()
  await expect(review.getByRole('region', { name: '优化前', exact: true })).toContainText(firstDraft)
  await expect(review.getByRole('region', { name: '优化后', exact: true })).toContainText(secondDraft)
  await review.getByRole('button', { name: '确认并调整样式', exact: true }).click()
  await expect(review).toHaveCount(0)
  await page.getByRole('button', { name: /撤回本次优化/ }).click()
  await expect(page.getByTestId('resume-preview')).toContainText(firstDraft)
})

test('服务端结构化结果可回填教育和自定义模块，并单独显示事实追问', async ({ page }) => {
  await importResume(page)
  const editor = page.locator('[class*="_edit_"]').first()
  await page.getByText('教育背景', { exact: true }).first().click()
  await editor.getByPlaceholder('核对导入的教育经历，也可补充相关说明').fill('完成数据库课程设计并整理测试记录。')
  await page.getByRole('button', { name: /添加模块/ }).click()
  await page.getByLabel('模块名称', { exact: true }).fill('校园实践')
  await page.getByRole('button', { name: '创建模块', exact: true }).click()
  await editor.getByLabel('模块内容', { exact: true }).fill('参与校园分享活动，制作报名说明。')
  await page.route('**/api/resume/optimize', async route => {
    const input = route.request().postDataJSON()
    const sections = input.resumeDocument.sections as Array<{ title: string; sectionType: string; blocks: Array<{ blockId: string; body: string }> }>
    const education = sections.find(section => section.sectionType === 'EDUCATION')!.blocks[0]
    const custom = sections.find(section => section.title === '校园实践')!.blocks[0]
    expect(input.sourceSnapshotHash).toMatch(/^sha256:[a-f0-9]{64}$/)
    expect(input.resume.basic.photo).toBe('')
    await route.fulfill({ json: { status: 'COMPLETED', clientRequestId: input.requestId, modelId: 'deepseek-flash', result: {
      kind: 'RESUME_OPTIMIZATION', sourceSnapshotHash: input.sourceSnapshotHash,
      suggestions: [education, custom].map((block, index) => ({ targetBlockId: block.blockId, targetField: 'BODY', beforeText: block.body,
        afterText: index ? '在校园分享活动中制作报名说明，支持活动招募。' : '围绕数据库课程设计，完成开发并整理测试记录。', rationale: '明确个人动作。', factGap: false })),
      factGaps: [{ description: '请补充实际测试人数。' }],
    } } })
  })
  await startOptimization(page)
  const review = page.getByTestId('optimization-page')
  await expect(review).toContainText('已更新 2 个模块')
  await expect(review.getByTestId('resume-preview')).toContainText('围绕数据库课程设计，完成开发并整理测试记录。')
  await expect(review.getByTestId('resume-preview')).toContainText('在校园分享活动中制作报名说明，支持活动招募。')
  await expect(matchDialog(page).getByRole('button', { name: '前往优化' })).toBeDisabled()
  await dismissMatchDialog(page)
  await expect(review.getByRole('button', { name: '调整岗位要求', exact: true })).toHaveCount(0)
  await review.getByRole('tab', { name: '修改对比（2）', exact: true }).click()
  await expect(review.getByTestId('optimization-comparison').locator('article')).toHaveCount(2)
  await expect(review.getByTestId('optimization-comparison')).toContainText('校园实践')
  await review.getByRole('button', { name: '确认并调整样式', exact: true }).click()
  await expect(review).toHaveCount(0)
  const preview = page.getByTestId('resume-preview')
  await expect(preview).toContainText('围绕数据库课程设计，完成开发并整理测试记录。')
  await expect(preview).toContainText('在校园分享活动中制作报名说明，支持活动招募。')
  await page.getByRole('button', { name: /撤回本次优化/ }).click()
  await expect(preview).toContainText('完成数据库课程设计并整理测试记录。')
  await expect(preview).toContainText('参与校园分享活动，制作报名说明。')
})

test('没有可应用修改时展示原简历和岗位适配入口，可返回编辑后重新优化', async ({ page }) => {
  let requests = 0
  await page.route('**/api/resume/optimize', route => route.fulfill({ json: {
    changes: [], questions: requests++ ? [] : ['请补充本人负责的工作。'],
  } }))
  await importResume(page)
  await startOptimization(page)
  const review = page.getByTestId('optimization-page')
  await expect(review).toContainText('本次没有可直接应用的修改')
  await expect(review.getByTestId('resume-preview')).toContainText(originalDescription)
  await expect(review.getByRole('tab', { name: '修改对比（0）', exact: true })).toHaveAttribute('aria-disabled', 'true')
  await dismissMatchDialog(page)
  await expect(review.getByRole('button', { name: '调整岗位要求', exact: true })).toHaveCount(0)
  await review.getByRole('button', { name: '确认并调整样式', exact: true }).click()
  await expect(review).toHaveCount(0)
  await page.getByRole('button', { name: 'AI 简历优化', exact: true }).click()
  await expect(review.getByLabel('岗位要求')).toHaveValue(jobDescription)
  await review.getByRole('button', { name: /开始优化/ }).click()
  await expect(review).toContainText('本次没有可直接应用的修改')
  await expect(review.locator('details')).toHaveCount(0)
  await dismissMatchDialog(page)
  await review.getByRole('button', { name: '确认并调整样式', exact: true }).click()
  await expect(review).toHaveCount(0)
  await expect(page.getByTestId('resume-preview')).toContainText(originalDescription)
  await expect(page.getByRole('button', { name: /撤回本次优化/ })).toHaveCount(0)
})

test('逐段检查统计区分段落数与模块数，岗位适配入口突出且支持继续编辑', async ({ page }, testInfo) => {
  const before = '- 梳理报名需求。\n- 完成流程原型。\n- 整理测试记录。'
  const after = '- 围绕报名场景梳理需求。\n- 根据需求完成流程原型。\n- 整理测试记录。'
  await page.route('**/api/resume/optimize', async route => {
    const input = route.request().postDataJSON()
    await route.fulfill({ headers: { 'X-Resume-Reviewed-Units': '5', 'X-Resume-Changed-Units': '2', 'X-Resume-Retained-Units': '3', 'X-Resume-Protected-Units': '1',
      'X-Resume-Substantive-Units': '1', 'X-Resume-Minor-Units': '1', 'X-Resume-Unmet-Units': '1' },
      json: { changes: [{ section: 'projects', itemId: input.resume.projects[0].id, before, after, reason: '明确场景和交付。' }],
        questions: ['可补充已确认的测试结论，说明验证对象和结果。', '如有实际使用反馈，可补充采用情况。'] } })
  })
  await importResume(page)
  await page.getByText('项目经历', { exact: true }).first().click()
  await page.locator('[class*="_edit_"]').first().locator('textarea').fill(before)
  await startOptimization(page)
  const review = page.getByTestId('optimization-page')
  await expect(review).toContainText('已检查 5 段，实质优化 1 段，措辞调整 1 段')
  await expect(review).toContainText('保留 3 段')
  await expect(review.getByRole('alert')).toContainText('有 1 段暂时保留原文，可通过岗位适配引导进一步核对经历。')
  await expect(review.getByRole('tab', { name: '修改对比（1）', exact: true })).toBeVisible()
  await dismissMatchDialog(page)
  await expect(review).not.toContainText('fixedPlans')
  await expect(review.getByRole('button', { name: '调整岗位要求', exact: true })).toHaveCount(0)
  await expect(review.getByRole('button', { name: '确认并调整样式', exact: true })).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('review-summary-advice-desktop.png') })
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(review.getByRole('button', { name: '确认并调整样式', exact: true })).toBeInViewport()
  await page.screenshot({ path: testInfo.outputPath('review-summary-advice-mobile.png') })
})

test('优化结果和修改对比保留表格排版，手机端可阅读并继续编辑', async ({ page }, testInfo) => {
  await page.route('**/api/resume/optimize', async route => {
    const input = route.request().postDataJSON()
    const before = input.resume.skillContent
    expect(before).toContain('Workflow 调试')
    await route.fulfill({ json: { changes: [{ section: 'skills', before,
      after: before.replace('Workflow 调试', 'Workflow 调试与问题排查'), reason: '保留技能分类和表格，明确调试能力。',
    }], questions: [] } })
  })
  await page.goto('/resume')
  await page.locator('input[type=file]').setInputFiles(fixture('table-resume.docx'))
  await page.getByRole('button', { name: '使用极简模板', exact: true }).click()
  await startOptimization(page)
  const review = page.getByTestId('optimization-page')
  const preview = review.getByTestId('resume-preview')
  await dismissMatchDialog(page)
  await expect(preview.locator('table th')).toHaveCount(4)
  await expect(preview).toContainText('Workflow 调试与问题排查')
  await page.screenshot({ path: testInfo.outputPath('optimization-result-desktop.png') })
  await review.getByRole('tab', { name: '修改对比（1）', exact: true }).click()
  const comparison = review.getByTestId('optimization-comparison')
  await expect(comparison.getByRole('region', { name: '优化前', exact: true }).locator('th')).toHaveCount(4)
  await expect(comparison.getByRole('region', { name: '优化后', exact: true }).locator('th')).toHaveCount(4)
  for (const name of ['优化前', '优化后']) {
    const changedRow = comparison.getByRole('region', { name, exact: true }).locator('tr[data-resume-diff="modified"]')
    await expect(changedRow).toHaveCount(1)
    await expect(changedRow).toContainText('Workflow 调试')
    await expect(changedRow.locator('td').first()).toHaveCSS('background-color', 'rgb(234, 243, 255)')
  }
  await page.screenshot({ path: testInfo.outputPath('optimization-comparison-desktop.png') })
  await page.setViewportSize({ width: 390, height: 844 })
  const beforeBounds = (await comparison.getByRole('region', { name: '优化前', exact: true }).boundingBox())!
  const afterBounds = (await comparison.getByRole('region', { name: '优化后', exact: true }).boundingBox())!
  expect(afterBounds.y).toBeGreaterThan(beforeBounds.y)
  const reviewBounds = (await review.boundingBox())!
  expect(reviewBounds.x).toBeGreaterThanOrEqual(0)
  expect(reviewBounds.x + reviewBounds.width).toBeLessThanOrEqual(390)
  await page.screenshot({ path: testInfo.outputPath('optimization-comparison-mobile.png') })
  await review.getByRole('tab', { name: '优化后简历', exact: true }).click()
  await expect(preview).toContainText('Workflow 调试与问题排查')
  await expect(review.getByRole('button', { name: '确认并调整样式', exact: true })).toBeInViewport()
  await page.screenshot({ path: testInfo.outputPath('optimization-result-mobile.png') })
  await review.getByRole('button', { name: '确认并调整样式', exact: true }).click()
  await expect(review).toHaveCount(0)
  await expect(page.getByTestId('resume-preview')).toContainText('Workflow 调试与问题排查')
})

test('对比中原文改写两侧淡蓝、新增段落淡橙，正文保持清晰', async ({ page }, testInfo) => {
  const before = '- **需求分析**：梳理报名流程并整理用户反馈。\n- **原型设计**：完成报名表单原型。\n- **文档交付**：整理接口文档和使用说明。'
  const after = '- **需求分析**：梳理报名流程并整理用户反馈。\n- **测试验证**：使用真实样例检查报名流程。\n- **原型设计**：围绕报名流程设计表单原型并记录交互规则。\n- **文档交付**：整理接口文档和使用说明。'
  await page.route('**/api/resume/optimize', async route => {
    const input = route.request().postDataJSON()
    await route.fulfill({ json: { changes: [{ section: 'projects', itemId: input.resume.projects[0].id,
      before: input.resume.projects[0].description, after, reason: '合成修改和新增段落，用于验证对比显示。',
    }], questions: [] } })
  })
  await importResume(page)
  await page.getByText('项目经历', { exact: true }).first().click()
  await page.locator('[class*="_edit_"]').first().locator('textarea').fill(before)
  await startOptimization(page)
  const review = page.getByTestId('optimization-page')
  await dismissMatchDialog(page)
  await review.getByRole('tab', { name: '修改对比（1）', exact: true }).click()
  const comparison = review.getByTestId('optimization-comparison')
  const original = comparison.getByRole('region', { name: '优化前', exact: true })
  const optimized = comparison.getByRole('region', { name: '优化后', exact: true })
  const originalModified = original.locator('[data-resume-diff="modified"]')
  const optimizedModified = optimized.locator('[data-resume-diff="modified"]')
  const added = optimized.locator('[data-resume-diff="added"]')
  await expect(originalModified).toHaveCount(1)
  await expect(optimizedModified).toHaveCount(1)
  await expect(originalModified).toContainText('原型设计')
  await expect(optimizedModified).toContainText('原型设计')
  await expect(added).toHaveCount(1)
  await expect(added).toContainText('测试验证')
  await expect(original.locator('[data-resume-diff="added"]')).toHaveCount(0)
  for (const block of [originalModified, optimizedModified]) await expect(block).toHaveCSS('background-color', 'rgb(234, 243, 255)')
  await expect(added).toHaveCSS('background-color', 'rgb(255, 240, 217)')
  for (const block of [originalModified, optimizedModified, added]) {
    await expect(block).toHaveCSS('color', 'rgb(34, 34, 34)')
    await expect(block).toHaveCSS('opacity', '1')
    await expect(block).toHaveCSS('filter', 'none')
    await expect(block).toHaveCSS('text-shadow', 'none')
  }
  for (const side of [original, optimized]) {
    await expect(side.locator('li').filter({ hasText: '需求分析' })).not.toHaveAttribute('data-resume-diff')
    await expect(side.locator('li').filter({ hasText: '文档交付' })).not.toHaveAttribute('data-resume-diff')
  }
  await expect(page.getByRole('main').getByTestId('resume-preview').locator('[data-resume-diff]')).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('diff-highlights-desktop.png') })
  await page.setViewportSize({ width: 390, height: 844 })
  const originalBounds = (await original.boundingBox())!
  const optimizedBounds = (await optimized.boundingBox())!
  expect(optimizedBounds.y).toBeGreaterThan(originalBounds.y)
  await expect(added).toHaveCSS('background-color', 'rgb(255, 240, 217)')
  await page.screenshot({ path: testInfo.outputPath('diff-highlights-mobile.png') })
})

test('原文为空时新增的普通段落全部标为淡橙色', async ({ page }) => {
  const after = '完成报名流程原型设计。\n\n整理流程测试记录与交付说明。'
  await page.route('**/api/resume/optimize', async route => {
    const input = route.request().postDataJSON()
    await route.fulfill({ json: { changes: [{ section: 'projects', itemId: input.resume.projects[0].id,
      before: '', after, reason: '合成空原文的新增段落。',
    }], questions: [] } })
  })
  await importResume(page)
  await page.getByText('项目经历', { exact: true }).first().click()
  await page.locator('[class*="_edit_"]').first().locator('textarea').fill('')
  await startOptimization(page)
  const review = page.getByTestId('optimization-page')
  await dismissMatchDialog(page)
  await review.getByRole('tab', { name: '修改对比（1）', exact: true }).click()
  const original = review.getByRole('region', { name: '优化前', exact: true })
  const optimized = review.getByRole('region', { name: '优化后', exact: true })
  await expect(original).toContainText('未填写内容')
  await expect(original.locator('[data-resume-diff]')).toHaveCount(0)
  await expect(optimized.locator('p[data-resume-diff="added"]')).toHaveCount(2)
  await expect(optimized.locator('[data-resume-diff="modified"]')).toHaveCount(0)
})

test('结构化结果的版本不匹配时保留当前内容并显示配置错误信息', async ({ page }) => {
  await importResume(page)
  await page.route('**/api/resume/optimize', async route => {
    const input = route.request().postDataJSON()
    await route.fulfill({ json: { status: 'COMPLETED', clientRequestId: input.requestId, result: {
      kind: 'RESUME_OPTIMIZATION', sourceSnapshotHash: 'sha256:' + 'a'.repeat(64), suggestions: [], factGaps: [],
    } } })
  })
  await startOptimization(page)
  await expect(page.getByTestId('optimization-page')).toContainText('优化结果与当前请求不一致')
  await page.getByTestId('optimization-page').getByRole('button', { name: '返回编辑器', exact: true }).last().click()
  await expect(page.getByTestId('resume-preview')).toContainText(originalDescription)
  await page.route('**/api/resume/optimize', route => route.fulfill({ status: 503, json: { error: {
    code: 'DEEPSEEK_NOT_CONFIGURED', message: '请在服务端 .env.resume-local 中填写 DEEPSEEK_API_KEY。',
  } } }))
  await startOptimization(page)
  await expect(page.getByTestId('optimization-page')).toContainText('DEEPSEEK_API_KEY')
  await expect(page.getByTestId('resume-preview')).toContainText(originalDescription)
})

test('弹窗核对岗位依据，取消后仍能确认基础稿并导出', async ({ page }, testInfo) => {
  const after = '围绕报名流程完成原型设计，整理测试反馈并记录验证结论。'
  let generations = 0
  let handoffs = 0
  await page.route('**/api/agent/career/tasks', route => { handoffs++; return route.fulfill({ status: 503, json: { message: '测试不创建会话' } }) })
  await page.route('**/api/resume/optimize', async route => {
    generations++
    const input = route.request().postDataJSON()
    await route.fulfill({ json: { changes: [{ section: 'projects', itemId: input.resume.projects[0].id,
      before: originalDescription, after, reason: '保留真实动作并明确验证工作。' }], questions: [] } })
  })
  await page.route('**/api/resume/match', async route => {
    const input = route.request().postDataJSON()
    const project = input.resumeDocument.sections.flatMap((section: { blocks: { blockId: string; body: string }[] }) => section.blocks)
      .find((block: { body: string }) => block.body === originalDescription)
    const assessment = (status: string, reason: string, quote?: string) => ({ status, reason, evidence: quote ? [{ blockId: project.blockId, quote }] : [] })
    await route.fulfill({ json: { requestId: input.requestId, sourceSnapshotHash: input.sourceSnapshotHash, optimizedSnapshotHash: input.optimizedSnapshotHash,
      requirements: [
        { id: 'r1', label: '原型设计', category: 'SKILL', priority: 'REQUIRED', jdEvidence: '原型设计',
          before: assessment('MATCHED', '有明确的原型设计动作。', originalDescription), after: assessment('MATCHED', '原有能力得到保留。', after) },
        { id: 'r2', label: '用户反馈整理', category: 'EXPERIENCE', priority: 'REQUIRED', jdEvidence: '用户反馈整理',
          before: assessment('PARTIAL', '有反馈记录，但验证工作表达不足。', originalDescription), after: assessment('MATCHED', '更清楚地表达反馈与验证工作。', after) },
        { id: 'r3', label: '团队协作能力', category: 'SOFT', priority: 'REQUIRED', jdEvidence: '团队协作能力',
          before: assessment('NOT_SHOWN', '没有团队分工或协作依据。'), after: assessment('NOT_SHOWN', '优化措辞不会增加协作经历。') },
      ] } })
  })
  await importResume(page)
  await startOptimization(page)
  const review = page.getByTestId('optimization-page')
  const dialog = matchDialog(page)
  await expect(dialog).toBeVisible()
  await expect(review.getByTestId('job-match-panel')).toHaveCount(0)
  await expect(dialog.getByTestId('job-match-panel').getByRole('button', { name: '团队协作能力', exact: true })).toBeVisible()
  const feedback = dialog.getByRole('button', { name: '用户反馈整理', exact: true })
  await expect(feedback).toHaveCSS('color', 'rgb(139, 82, 7)')
  await feedback.click()
  const evidence = dialog.getByRole('region', { name: '匹配依据', exact: true })
  await expect(evidence).toContainText(originalDescription)
  await expect(evidence).toContainText(after)
  await dialog.getByTestId('job-match-panel').getByRole('radio', { name: '优化后', exact: true }).filter({ visible: true }).click()
  await expect(feedback).toHaveCSS('color', 'rgb(23, 99, 65)')
  await dialog.getByRole('button', { name: '团队协作能力', exact: true }).click()
  await expect(evidence).toContainText('优化措辞不会增加协作经历。')
  await expect(evidence.getByText('未体现', { exact: true })).toHaveCount(2)
  await expect(dialog.getByRole('checkbox')).toHaveCount(0)
  await expect(dialog.getByRole('button', { name: '前往优化' })).toBeEnabled()
  await expect.poll(() => handoffs).toBe(0)
  await page.screenshot({ path: testInfo.outputPath('job-match-dialog-desktop.png') })
  await page.setViewportSize({ width: 390, height: 844 })
  const body = dialog.locator('.ant-modal-body')
  await body.evaluate(node => { node.scrollTop = node.scrollHeight })
  await expect(dialog.getByRole('button', { name: '前往优化' })).toBeInViewport({ ratio: 1 })
  await expect(dialog.getByRole('button', { name: '取消优化' })).toBeInViewport({ ratio: 1 })
  await page.screenshot({ path: testInfo.outputPath('job-match-dialog-mobile.png') })
  await dismissMatchDialog(page)
  await expect(review.getByTestId('resume-preview')).toContainText(after)
  await review.getByRole('button', { name: '返回编辑器', exact: true }).click()
  await expect(page.getByTestId('resume-preview')).toContainText(originalDescription)
  await expect(page.getByTestId('resume-preview')).not.toContainText(after)
  await page.getByRole('button', { name: 'AI 简历优化', exact: true }).click()
  await expect(review.getByTestId('resume-preview')).toContainText(after)
  expect(generations).toBe(1)
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(review.getByRole('button', { name: '确认并调整样式', exact: true })).toBeInViewport()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await review.getByRole('button', { name: '查看岗位匹配' }).click()
  await dismissMatchDialog(page)
  await review.getByRole('button', { name: '确认并调整样式', exact: true }).click()
  await expect(page).not.toHaveURL(/\/optimize$/)
  await expect(page.getByTestId('resume-preview')).toContainText(after)
  await expect(page.getByRole('button', { name: '更换模板', exact: true })).toBeVisible()
  expect(await exportPdf(page)).toContain(after)
  expect(handoffs).toBe(0)
  expect(await page.evaluate(() => Object.values(localStorage).join(''))).not.toContain(after)
  await page.getByRole('button', { name: 'AI 简历优化', exact: true }).click()
  await page.getByLabel('岗位要求', { exact: true }).fill(jobDescription + '补充新的岗位偏好。')
  await page.getByTestId('optimization-page').getByRole('button', { name: '返回编辑器', exact: true }).first().click()
  await page.getByRole('button', { name: '撤回本次优化', exact: true }).click()
  await expect(page.getByTestId('resume-preview')).toContainText(originalDescription)
})

test('自动核对时逐次提示，耗尽后才显示手动重试', async ({ page }) => {
  await page.route('**/api/resume/optimize', route => route.fulfill({ json: { changes: [], questions: [] } }))
  await importResume(page)
  await page.evaluate(() => {
    const original = window.fetch.bind(window)
    window.fetch = (input, init) => {
      if (!String(input).endsWith('/api/resume/match')) return original(input, init)
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          const write = (event: unknown) => controller.enqueue(new TextEncoder().encode(JSON.stringify(event) + '\n'))
          window.addEventListener('first-repair', () => write({ type: 'repair', attempt: 1 }), { once: true })
          window.addEventListener('second-repair', () => write({ type: 'repair', attempt: 2 }), { once: true })
          window.addEventListener('repairs-exhausted', () => {
            write({ type: 'error', error: { message: '自动核对两次后，部分岗位依据仍无法确认。' } })
            controller.close()
          }, { once: true })
        },
      })
      return Promise.resolve(new Response(body, { headers: { 'Content-Type': 'application/x-ndjson' } }))
    }
  })
  await startOptimization(page)
  const dialog = matchDialog(page)
  await expect(dialog.getByRole('status')).toContainText('正在核对岗位要求')
  for (const [index, name] of ['first-repair', 'second-repair'].entries()) {
    await page.evaluate(event => window.dispatchEvent(new Event(event)), name)
    await expect(dialog.getByRole('status')).toContainText(`正在重新核对岗位依据（第 ${index + 1}/2 次）`)
    await expect(dialog.getByRole('button', { name: '重试分析' })).toHaveCount(0)
    await expect(dialog.getByRole('button', { name: '前往优化' })).toBeDisabled()
  }
  await page.evaluate(() => window.dispatchEvent(new Event('repairs-exhausted')))
  await expect(dialog.getByRole('button', { name: '重试分析' })).toBeVisible()
  await dismissMatchDialog(page)
  await expect(page.getByRole('button', { name: '确认并调整样式' })).toBeEnabled()
})

test('匹配分析失败可单独重试，迟到结果和陈旧优化稿不覆盖编辑内容', async ({ page }) => {
  const after = '围绕报名流程完成原型设计，并整理测试反馈。'
  let generations = 0
  let analyses = 0
  await page.route('**/api/resume/optimize', async route => {
    generations++
    const input = route.request().postDataJSON()
    await route.fulfill({ json: { changes: [{ section: 'projects', itemId: input.resume.projects[0].id,
      before: originalDescription, after, reason: '明确原有经历。' }], questions: [] } })
  })
  await page.route('**/api/resume/match', async route => {
    const input = route.request().postDataJSON()
    if (!analyses++) return route.fulfill({ status: 502, json: { error: { message: '匹配分析暂未完成。' } } })
    return route.fulfill({ json: { requestId: input.requestId, sourceSnapshotHash: input.sourceSnapshotHash,
      optimizedSnapshotHash: input.optimizedSnapshotHash, requirements: [] } })
  })
  await importResume(page)
  await page.getByText('项目经历', { exact: true }).first().click()
  await startOptimization(page)
  const review = page.getByTestId('optimization-page')
  await expect(review.getByTestId('resume-preview')).toContainText(after)
  await matchDialog(page).getByRole('button', { name: '重试分析', exact: true }).click()
  await expect(matchDialog(page)).toContainText('未识别到具体岗位要求')
  await dismissMatchDialog(page)
  expect(analyses).toBe(2)
  expect(generations).toBe(1)
  await review.getByRole('button', { name: '返回编辑器', exact: true }).click()
  const manual = originalDescription + '补充了用户亲自核对的信息。'
  await page.locator('[class*="_edit_"]').first().locator('textarea').fill(manual)
  await page.getByRole('button', { name: 'AI 简历优化', exact: true }).click()
  await review.getByRole('button', { name: '确认并调整样式', exact: true }).click()
  await expect(review).toContainText('这份结果不能覆盖当前内容')
  await review.getByRole('button', { name: '返回编辑器', exact: true }).click()
  await expect(page.getByTestId('resume-preview')).toContainText(manual)
})

test('拒绝扫描件和伪装文件，PDF 正文可进入模板编辑', async ({ page }) => {
  await page.goto('/resume')
  await page.locator('input[type=file]').setInputFiles(fixture('scan-only.pdf'))
  await expect(page.getByText(/没有读到足够的简历正文/)).toBeVisible()
  await page.locator('input[type=file]').setInputFiles(fixture('invalid.pdf'))
  await expect(page.getByText(/这个文件的内容与 PDF 格式不符/)).toBeVisible()
  await page.locator('input[type=file]').setInputFiles(fixture('original-resume.pdf'))
  await page.getByRole('button', { name: '使用极简模板', exact: true }).click()
  await expect(page.getByTestId('resume-preview')).toContainText('林小橙')
  await expect(page.getByTestId('resume-preview')).toContainText('校园活动报名平台')
})

test('重新导入字距较大的中文 PDF 时，项目正文和个人优势进入可导出的简历', async ({ page }) => {
  await page.setContent('<meta charset="utf-8"><h1>林小橙</h1><h2>项 ⽬ 经 历</h2><p>报名助手</p><p>整理报名反馈，设计了报名表单并请同学试用。</p><h2>个 ⼈ 优 势</h2><p>能够根据试用记录调整表单并逐条验证结果。</p>')
  const buffer = await page.pdf({ format: 'A4' })
  await page.goto('/resume')
  await page.locator('input[type=file]').setInputFiles({ name: '字距样例.pdf', mimeType: 'application/pdf', buffer })
  await page.getByRole('button', { name: '使用极简模板', exact: true }).click()
  const pdfText = (await exportPdf(page)).replace(/\s+/g, '')
  expect(pdfText).toContain('整理报名反馈，设计了报名表单并请同学试用。')
  expect(pdfText).toContain('能够根据试用记录调整表单并逐条验证结果。')
})

test('手机宽度下顶部品牌和 AI 入口可见，上传区占满可用宽度', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/resume')
  await expect(page.getByRole('heading', { name: '简历优化', exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: '返回 KNOWVIA 首页', exact: true })).toBeInViewport()
  await expect(page.getByRole('complementary')).toHaveCount(0)
  await expect(page.getByRole('navigation', { name: '求职功能' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'AI 简历优化', exact: true })).toBeInViewport()
  await expect(page.getByRole('button', { name: 'AI 简历优化', exact: true })).toBeDisabled()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

for (const extension of ['pdf', 'docx']) {
  test(`${extension} 导入保留技能四列表格、独立章节和可编辑内容`, async ({ page }) => {
    await page.goto('/resume')
    await page.locator('input[type=file]').setInputFiles(fixture(`table-resume.${extension}`))
    await page.getByRole('button', { name: '使用极简模板', exact: true }).click()
    const preview = page.getByTestId('resume-preview')
    const table = preview.locator('table')
    await expect(table).toHaveCount(1)
    await expect(table.locator('th')).toHaveCount(4)
    await expect(table.locator('tbody tr')).toHaveCount(5)
    await expect(table.locator('tbody tr').first().locator('td')).toHaveText([
      '任务拆解与流程编排', 'Prompt 设计与评测', 'Claude Code / Codex', 'TypeScript / JavaScript',
    ])
    await expect(preview.getByText('技能清单', { exact: true })).toBeVisible()
    await expect(preview.getByText('岗位匹配能力', { exact: true })).toBeVisible()
    await expect(preview.getByText('个人优势', { exact: true })).toBeVisible()
    await preview.getByText('技能清单', { exact: true }).click()
    const editor = page.locator('[class*="_edit_"]').first()
    await expect(editor.locator('textarea')).not.toHaveValue(/岗位匹配能力|个人优势/)
    await preview.getByText('岗位匹配能力', { exact: true }).click()
    await expect(editor.locator('textarea')).toHaveValue(/将需求拆解为输入输出/)
    await editor.locator('textarea').fill('**Agent 方案设计**\n\n用户核对后的岗位匹配能力。')
    await expect(preview).toContainText('用户核对后的岗位匹配能力。')
    if (extension === 'pdf') {
      for (const name of ['经典', '现代两栏', '编辑风', '创意', '优雅', '左右栏', '时间线']) {
        await page.getByRole('button', { name: '更换模板', exact: true }).click()
        await page.getByRole('dialog').getByRole('button', { name: `使用${name}模板`, exact: true }).click()
        await expect(preview.locator('.resume-markdown table')).toHaveCount(1)
        await expect(preview).toContainText('用户核对后的岗位匹配能力。')
        const overflow = await preview.locator('.resume-markdown table').evaluate(element => element.scrollWidth > element.clientWidth + 1)
        expect(overflow).toBe(false)
      }
    }
  })
}

test('章节可连续上下拖动，预览顺序同步且保留编辑和隐藏状态', async ({ page }) => {
  await importResume(page)
  const list = page.locator('[class*="_reorderGroup_"]')
  const labels = list.locator('[class*="_sectionLabel_"]')
  const before = await labels.allTextContents()
  const sourceRow = list.locator('li').filter({ hasText: '专业技能' })
  const source = sourceRow.locator('[class*="_sectionLabel_"]')
  await source.click()
  const content = page.locator('[class*="_edit_"]').first().locator('textarea')
  await content.fill((await content.inputValue()) + '\n用户确认的技能内容。')
  const target = list.locator('li').first()
  const start = (await source.boundingBox())!
  const end = (await target.boundingBox())!
  await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2)
  await page.mouse.down()
  await page.mouse.move(start.x + start.width / 2, end.y + 3, { steps: 30 })
  await page.mouse.up()
  await expect(labels.first()).toHaveText('专业技能')
  expect(await labels.allTextContents()).toEqual(['专业技能', ...before.filter(title => title !== '专业技能')])
  const preview = page.getByTestId('resume-preview')
  expect(await preview.getByText('专业技能', { exact: true }).evaluate(element => element.getBoundingClientRect().top))
    .toBeLessThan(await preview.getByText('项目经历', { exact: true }).evaluate(element => element.getBoundingClientRect().top))
  await list.locator('li').filter({ hasText: '专业技能' }).getByTitle('隐藏', { exact: true }).click()
  const returnStart = (await sourceRow.locator('[class*="_dragHandle_"]').boundingBox())!
  const last = (await list.locator('li').last().boundingBox())!
  await page.mouse.move(returnStart.x + returnStart.width / 2, returnStart.y + returnStart.height / 2)
  await page.mouse.down()
  await page.mouse.move(returnStart.x + returnStart.width / 2, last.y + last.height - 3, { steps: 30 })
  await page.mouse.up()
  await expect(labels.last()).toHaveText('专业技能')
  await expect(preview.getByText('专业技能', { exact: true })).not.toBeVisible()
  await list.locator('li').last().getByTitle('显示', { exact: true }).click()
  await expect(preview.getByText('专业技能', { exact: true })).toBeVisible()
  await list.locator('li').last().getByText('专业技能', { exact: true }).click()
  await expect(page.locator('[class*="_edit_"]').first().locator('textarea')).toHaveValue(/需求分析/)
  await expect(content).toHaveValue(/用户确认的技能内容/)
  const keyboardHandle = page.getByRole('button', { name: '拖动专业技能调整顺序', exact: true })
  await keyboardHandle.focus()
  await keyboardHandle.press('ArrowUp')
  await expect(labels.nth(before.length - 2)).toHaveText('专业技能')
  await keyboardHandle.press('ArrowDown')
  await expect(labels.last()).toHaveText('专业技能')
  const pdf = await exportPdf(page)
  expect(pdf.indexOf('专业技能')).toBeGreaterThan(pdf.indexOf('项目经历'))
  expect(pdf).toContain('用户确认的技能内容。')
})

test('全部预设已存在时可添加多个自定义模块，并沿用八套模板的模块排版', async ({ page }) => {
  await importResume(page)
  await page.getByRole('button', { name: /添加模块/ }).click()
  const create = page.getByRole('button', { name: '创建模块', exact: true })
  await expect(create).toBeDisabled()
  await page.getByLabel('模块名称', { exact: true }).fill('校园经历')
  await create.click()
  const preview = page.getByTestId('resume-preview')
  const editor = page.locator('[class*="_edit_"]').first()
  await expect(preview.getByText('校园经历', { exact: true })).toBeVisible()
  await expect(editor.getByLabel('模块名称', { exact: true })).toHaveValue('校园经历')
  await editor.getByLabel('模块内容', { exact: true }).fill('**校园社团**\n\n- 组织校内分享，整理报名反馈。')
  await expect(preview.getByText('校园社团', { exact: true })).toBeVisible()
  await expect(preview.locator('li').filter({ hasText: '组织校内分享' })).toHaveCount(1)
  await editor.getByLabel('模块名称', { exact: true }).fill('志愿经历')
  const list = page.locator('[class*="_reorderGroup_"]')
  await expect(list.locator('[class*="_sectionLabel_"]').last()).toHaveText('志愿经历')
  for (const name of ['极简', '经典', '现代两栏', '编辑风', '创意', '优雅', '左右栏', '时间线']) {
    await page.getByRole('button', { name: '更换模板', exact: true }).click()
    await page.getByRole('dialog').getByRole('button', { name: `使用${name}模板`, exact: true }).click()
    await expect(preview).toContainText('组织校内分享，整理报名反馈。')
    const style = (element: HTMLElement) => {
      const css = getComputedStyle(element)
      return [css.fontSize, css.fontWeight, css.color, css.fontFamily, css.letterSpacing]
    }
    expect(await preview.getByText('志愿经历', { exact: true }).evaluate(style))
      .toEqual(await preview.getByText('项目经历', { exact: true }).evaluate(style))
  }
  await page.getByRole('button', { name: /添加模块/ }).click()
  await page.getByLabel('模块名称', { exact: true }).last().fill('校园经历')
  await page.getByRole('button', { name: '创建模块', exact: true }).click()
  await expect(editor.getByLabel('模块内容', { exact: true })).toHaveValue('')
  await editor.getByLabel('模块内容', { exact: true }).fill('第二个模块的独立内容。')
  const row = list.locator('li').filter({ hasText: '校园经历' })
  await row.getByRole('button', { name: '拖动校园经历调整顺序', exact: true }).press('ArrowUp')
  await expect(list.locator('[class*="_sectionLabel_"]').nth(5)).toHaveText('校园经历')
  await row.getByTitle('隐藏', { exact: true }).click()
  await expect(preview).not.toContainText('第二个模块的独立内容。')
  await row.getByTitle('显示', { exact: true }).click()
  await expect(preview).toContainText('第二个模块的独立内容。')
  await row.getByTitle('删除模块', { exact: true }).click()
  await expect(row).toHaveCount(0)
  await expect(preview).not.toContainText('第二个模块的独立内容。')
  await expect(preview).toContainText('组织校内分享，整理报名反馈。')
  const pdf = await exportPdf(page)
  expect(pdf).toContain('志愿经历')
  expect(pdf).toContain('组织校内分享，整理报名反馈。')
  expect(pdf).not.toContain('第二个模块的独立内容。')
  expect(await page.evaluate(() => Object.values(localStorage).join(''))).not.toContain('组织校内分享')
})

test('Word 加粗后的中文冒号不泄漏星号，保留正文里的真实星号', async ({ page }) => {
  const word = new Document({ sections: [{ children: [
    new Paragraph('李同学'),
    new Paragraph({ text: '教育背景', heading: HeadingLevel.HEADING_1 }),
    new Paragraph({ text: '示例大学 2023.09 — 2027.06', heading: HeadingLevel.HEADING_2 }),
    new Paragraph({ children: [new TextRun({ text: '课程成果：', bold: true }), new TextRun('完成数据库课程设计。')] }),
    new Paragraph({ text: '实习经历', heading: HeadingLevel.HEADING_1 }),
    new Paragraph({ text: '示例科技有限公司 2025.01 — 2025.06', heading: HeadingLevel.HEADING_2 }),
    new Paragraph({ bullet: { level: 0 }, children: [
      new TextRun({ text: '客户端接入：', bold: true }), new TextRun('在 Electron 中完成联调。'),
    ] }),
    new Paragraph({ bullet: { level: 0 }, children: [
      new TextRun({ text: '使用 SELECT *：', bold: true }), new TextRun('核对导入的记录。'),
    ] }),
    new Paragraph({ text: '项目经历', heading: HeadingLevel.HEADING_1 }),
    new Paragraph({ text: '文档处理平台', heading: HeadingLevel.HEADING_2 }),
    new Paragraph({ bullet: { level: 0 }, children: [
      new TextRun({ text: '回归验证： ', bold: true }), new TextRun('用 SELECT * 核对结果。保留 **待确认：**这一文本标记。'),
    ] }),
  ] }] })
  await page.goto('/resume')
  await page.locator('input[type=file]').setInputFiles({
    name: '导入加粗回归.docx',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    buffer: await Packer.toBuffer(word),
  })
  await page.getByRole('button', { name: '使用编辑风模板', exact: true }).click()
  const preview = page.getByTestId('resume-preview')
  await expect(preview.locator('strong').filter({ hasText: /^课程成果：$/u })).toBeVisible()
  await expect(preview.locator('strong').filter({ hasText: /^客户端接入：$/u })).toBeVisible()
  await expect(preview.locator('strong').filter({ hasText: /^回归验证：$/u })).toBeVisible()
  await expect(preview.locator('strong').filter({ hasText: /^使用 SELECT \*：$/u })).toBeVisible()
  await expect(preview).toContainText('SELECT *')
  await expect(preview).toContainText('**待确认：**')
  await expect(preview).not.toContainText('**客户端接入')
  await page.locator('[class*="_reorderGroup_"]').getByText('项目经历', { exact: true }).click()
  const editor = page.locator('[class*="_edit_"]').first().locator('textarea')
  await editor.fill((await editor.inputValue()) + '\n- **历史稿标签：**这段通过旧版 Markdown 保存。\n- **复合*格式*：**保持。\n- 测试字面量 `**标点：**原样保留`。\n\n> ```\n> **标点：**引用中的代码\n> ```')
  await expect(preview.locator('strong').filter({ hasText: /^历史稿标签：$/u })).toBeVisible()
  await expect(preview.locator('strong > em').filter({ hasText: /^格式$/u })).toBeVisible()
  await expect(preview.locator('code').filter({ hasText: '原样保留' })).toContainText('**标点：**原样保留')
  await expect(preview.locator('blockquote pre code')).toContainText('**标点：**引用中的代码')
  const pdf = (await exportPdf(page)).replace(/\s+/g, '')
  expect(pdf).toContain('客户端接入：在Electron')
  expect(pdf).toContain('SELECT*')
  expect(pdf).toContain('**待确认：**')
  expect(pdf).not.toContain('**客户端接入')
  expect(pdf).not.toContain('**历史稿标签')
})

test('手机宽度可预览编辑风 PDF，取消后可重新预览并下载', async ({ page }) => {
  await importResume(page)
  await page.getByRole('button', { name: '更换模板', exact: true }).click()
  await page.getByRole('button', { name: '使用编辑风模板', exact: true }).click()
  await page.locator('[class*="_reorderGroup_"]').getByText('专业技能', { exact: true }).click()
  const rows = Array.from({ length: 34 }, (_, i) =>
    `- 合成练习 ${i + 1}：整理报名流程的反馈，核对表单字段，记录原型试用中的问题并验证修订结果。`)
  await page.locator('[class*="_edit_"]').first().locator('textarea').fill(rows.join('\n'))
  await page.setViewportSize({ width: 390, height: 844 })
  await withResumePdfService(page, async () => {
    await page.getByRole('button', { name: '导出 PDF', exact: true }).click()
    await expect(pdfDialog(page).getByRole('img', { name: '第 2 页，共 2 页' })).toBeVisible()
    const bounds = (await pdfDialog(page).boundingBox())!
    expect(bounds.x).toBeGreaterThanOrEqual(0)
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(390)
    await pdfDialog(page).getByRole('button', { name: /^取\s*消$/u }).click()
    await expect(pdfDialog(page)).toBeHidden()
  })
  const text = (await exportPdf(page)).replace(/\s+/g, '')
  expect(text).toContain('校园活动报名平台')
})

test('简历超过两页时保留编辑稿和超页提醒', async ({ page }) => {
  await importResume(page)
  const list = page.locator('[class*="_reorderGroup_"]')
  await list.getByText('专业技能', { exact: true }).click()
  const editor = page.locator('[class*="_edit_"]').first().locator('textarea')
  const rows = Array.from({ length: 80 }, (_, i) =>
    `- 合成练习 ${i + 1}：整理报名流程的反馈，核对表单字段，记录原型试用中的问题并验证修订结果。`)
  await editor.fill(rows.join('\n'))
  await withResumePdfService(page, async () => {
    const ready = page.waitForResponse(response => response.url().endsWith('/api/agent/resume/pdf'))
    await page.getByRole('button', { name: '导出 PDF', exact: true }).click()
    expect((await ready).status()).toBe(422)
    await expect(page.getByText(/当前版式需要 \d+ 页/)).toBeVisible()
    await expect(pdfDialog(page)).toBeHidden()
  })
  expect(await editor.inputValue()).toBe(rows.join('\n'))
})

test('手机端可以创建自定义模块，再次打开时支持继续添加', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await importResume(page)
  await page.getByRole('button', { name: /添加模块/ }).click()
  const popover = page.locator('[class*="_addPopover_"]')
  const name = popover.getByLabel('模块名称', { exact: true })
  await name.fill('   ')
  await expect(popover.getByRole('button', { name: '创建模块', exact: true })).toBeDisabled()
  const bounds = (await popover.boundingBox())!
  expect(bounds.x).toBeGreaterThanOrEqual(0)
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(390)
  await name.fill('荣誉奖项')
  await name.press('Enter')
  await expect(popover).not.toBeVisible()
  const editor = page.locator('[class*="_edit_"]').first()
  await expect(editor.getByLabel('模块名称', { exact: true })).toHaveValue('荣誉奖项')
  await editor.getByLabel('模块内容', { exact: true }).fill('校级项目展示优秀奖。')
  await expect(page.getByTestId('resume-preview')).toContainText('校级项目展示优秀奖。')
  await page.getByRole('button', { name: /添加模块/ }).click()
  await expect(name).toHaveValue('')
  await expect(popover.getByRole('button', { name: '创建模块', exact: true })).toBeDisabled()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})
