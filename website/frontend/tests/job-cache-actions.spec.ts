import { expect, test, type Page } from '@playwright/test'
import { expectCompletedDetails, expectReaderLog } from './read-job-diagnostics'
import { platformJobTargets, requestJobAction, selectedApplicationTargets, type JobActionRequest } from '../../../ai-job-application/consumer/src/jobActions'
import { initialFilters, normalizeJob } from '../../../ai-job-application/consumer/src/model'
import { sessionRow } from '../../../ai-job-application/consumer/src/catalogViewModel'
import { DEFAULT_RESUME_DATA } from '../../../ai-resume-optimization/src/types/resume'

async function seedAutofillResume(page: Page) {
  const resume = { ...structuredClone(DEFAULT_RESUME_DATA), id: 'synthetic-resume', title: '合成填写模板', createdAt: '2026-11-11', updatedAt: '2026-11-11' }
  await page.addInitScript(value => localStorage.setItem('zhitu_resumes_local-resume-preview', JSON.stringify([value])), resume)
}

async function mockReader(page: Page) {
  await page.addInitScript(() => {
    Math.random = () => 0
    const win = window as unknown as { commands: { command: string; payload: { page?: number } }[] }
    win.commands = []
    window.addEventListener('message', event => {
      const request = event.data
      if (request?.channel !== 'knowvia-jobs-request') return
      win.commands.push(request)
      let data: unknown = {}
      if (request.command === 'PING') data = { installed: true, browser_running: true, search_ready: true,
        greetings: true, greeting_concurrency: 2, greeting_retry: true }
      if (request.command === 'PREPARE') data = { ready: true }
      if (request.command === 'FETCH_DETAIL') data = { graduateYear: 2027, applicationDeadline: '2027-06-30' }
      if (request.command === 'SEND_GREETING') data = { state: 'sent', message: '合成招呼已发送。' }
      if (request.command === 'FETCH_PAGE') data = { hasMore: request.payload.page < 3, jobs: [{
        encryptJobId: `cached-${request.payload.page}`, jobName: `缓存测试岗位${request.payload.page}`,
        brandName: '合成企业', salaryDesc: '10-20K', jobDegree: '本科', cityName: '深圳', jobType: 4,
        graduateYear: 2027, applicationDeadline: '2027-06-30', securityId: 'synthetic', postDescription: '已披露的测试岗位正文。',
      }] }
      if (request.command === 'FETCH_PAGE' && request.payload.keyword === '校招') data = { hasMore: false, jobs: [
        { encryptJobId: 'restore-first', jobName: '已确认届数的校招岗', securityId: 'fresh-first' },
        { encryptJobId: 'restore-pending', jobName: '等待核实的校招岗', securityId: 'fresh-pending' },
      ] }
      window.postMessage({ channel: 'knowvia-jobs-response', version: 1, id: request.id, ok: true, data }, location.origin)
    })
  })
}

async function prepareSearch(page: Page) {
  await mockReader(page)
  await page.goto('/applications?source=boss')
  await page.getByLabel('岗位或公司关键词').fill('缓存测试')
  await page.getByRole('combobox', { name: '学历要求', exact: true }).selectOption('本科')
  await page.getByLabel('读取页数', { exact: true }).selectOption('1')
  await page.getByRole('button', { name: '搜索岗位', exact: true }).click()
  await expect(page.getByRole('button', { name: '继续读取', exact: true })).toBeVisible()
  await expect(page.getByRole('table')).toContainText('缓存测试岗位1')
}

test('刷新及重新打开恢复岗位与筛选，恢复从下一页读取，全部来源能使用本地缓存', async ({ page }) => {
  await page.context().route('**/api/catalog/v1/jobs**', route => route.fulfill({ json: { items: [], total: 0, page: 1, pageSize: 20 } }))
  await prepareSearch(page)
  await page.reload()
  await expect(page.getByRole('table')).toContainText('缓存测试岗位1')
  await expect(page.getByRole('table')).toContainText('2027届')
  await expect(page.getByLabel('岗位或公司关键词')).toHaveValue('缓存测试')
  await expect(page.getByRole('combobox', { name: '学历要求', exact: true })).toHaveValue('本科')
  expect(await page.evaluate(() => (window as unknown as { commands: { command: string }[] }).commands
    .filter(request => ['FETCH_PAGE', 'PREPARE', 'FETCH_DETAIL'].includes(request.command)))).toEqual([])
  await page.getByLabel('读取页数', { exact: true }).selectOption('1')
  await page.getByRole('button', { name: '继续读取', exact: true }).click()
  await expect(page.getByRole('table')).toContainText('缓存测试岗位2')
  expect(await page.evaluate(() => (window as unknown as { commands: { command: string; payload: { page?: number } }[] }).commands
    .filter(request => request.command === 'FETCH_PAGE').map(request => request.payload.page))).toEqual([2])
  const reopened = await page.context().newPage()
  await page.close()
  await reopened.goto('/applications?source=boss')
  await expect(reopened.getByRole('table')).toContainText('缓存测试岗位1')
  await expect(reopened.getByRole('table')).toContainText('缓存测试岗位2')
  await reopened.getByRole('button', { name: '全部', exact: true }).click()
  await expect(reopened.getByRole('table')).toContainText('缓存测试岗位2')
})

for (const interruptedPage of [1, 2]) {
  test(`第${interruptedPage}页原始数据保存后中断，刷新可解析该页且不重复请求`, async ({ page }) => {
    await mockReader(page)
    await page.addInitScript(pageNumber => {
      if (sessionStorage.getItem('test-raw-committed')) return
      const put = IDBObjectStore.prototype.put
      IDBObjectStore.prototype.put = function (value, key) {
        if (Array.isArray(key) && key[0] === 'boss-page' && value.page === pageNumber) {
          this.transaction.oncomplete = () => {
            sessionStorage.setItem('test-raw-committed', value.payload.jobs[0].jobName)
            this.transaction.db.close() // Lose the calling task immediately after the raw write commits.
          }
        }
        return put.call(this, value, key)
      }
    }, interruptedPage)
    await page.goto('/applications?source=boss')
    const search = page.getByRole('button', { name: '搜索岗位', exact: true })
    await page.getByLabel('岗位或公司关键词').fill('缓存测试')
    await page.getByLabel('读取页数', { exact: true }).selectOption('3')
    await search.click()
    const title = `缓存测试岗位${interruptedPage}`
    await expect.poll(() => page.evaluate(() => sessionStorage.getItem('test-raw-committed'))).toBe(title)
    await expect(page.getByRole('cell', { name: title })).toHaveCount(0)
    await page.reload()
    await page.getByLabel('岗位或公司关键词').fill('缓存测试')
    await page.getByLabel('读取页数', { exact: true }).selectOption('1')
    if (interruptedPage === 1) await search.click()
    else await page.getByRole('button', { name: /^(继续读取|恢复读取)$/ }).click()
    await expect(page.getByRole('table')).toContainText(title)
    await expectReaderLog(page, { pagesRead: interruptedPage, nextPage: interruptedPage + 1 })
    expect(await page.evaluate(n => (window as any).commands.filter((r: any) => r.command === 'FETCH_PAGE' && r.payload.page === n), interruptedPage)).toEqual([])
  })
}

test('本页原始写入事务失败时停止，前页和续读位置保留', async ({ page }) => {
  await prepareSearch(page)
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (value, key) {
      const request = put.call(this, value, key)
      if (Array.isArray(key) && key[0] === 'boss-pending-page' && value.page === 2) this.transaction.abort()
      return request
    }
  })
  await page.getByRole('button', { name: '继续读取', exact: true }).click()
  await expect(page.getByRole('status').filter({ hasText: '本页未能保存到浏览器' })).toBeVisible()
  await expectReaderLog(page, { event: 'storage_failed', operation: 'write', page: 2 })
  await expect(page.getByRole('table')).toContainText('缓存测试岗位1')
  await expect(page.getByRole('table')).not.toContainText('缓存测试岗位2')
  await page.reload()
  await expectReaderLog(page, { event: 'cache_restored', nextPage: 2 })
  await page.getByLabel('读取页数', { exact: true }).selectOption('1')
  await page.getByRole('button', { name: /^(继续读取|恢复读取)$/ }).click()
  await expect(page.getByRole('table')).toContainText('缓存测试岗位2')
})

test('BOSS左侧打招呼按钮准备可编辑的模板预览', async ({ page }) => {
  await prepareSearch(page)
  const button = page.getByRole('button', { name: '一键打招呼', exact: true })
  await expect(button).toBeEnabled()
  const position = await button.boundingBox()
  const heading = await page.getByRole('heading', { name: '岗位列表', exact: true }).boundingBox()
  expect(position!.x).toBeLessThan(heading!.x)
  const before = await page.evaluate(() => (window as unknown as { commands: unknown[] }).commands.length)
  await button.click()
  await expect(button).toBeDisabled()
  await expect(page.getByText('已选 0 个岗位', { exact: true })).toBeVisible()
  await expect(page.getByText('打招呼模板正在准备中，配置完成后即可使用。')).toHaveCount(0)
  await page.getByRole('table').getByRole('checkbox', { name: '选择 合成企业 · 缓存测试岗位1', exact: true }).check()
  await button.click()
  const preview = page.getByRole('region', { name: '招呼发送预览' })
  await expect(preview.getByLabel('招呼内容')).toHaveValue('您好，我对贵公司的{job_title}岗位很感兴趣，希望有机会进一步沟通。')
  await page.getByRole('button', { name: '关闭预览', exact: true }).click()
  await expect(page.getByRole('checkbox', { name: '选择 合成企业 · 缓存测试岗位1', exact: true })).toBeChecked()
  await expect(page.getByRole('button', { name: '取消选择', exact: true })).toBeVisible()
  await expect(button).toBeEnabled()
  expect(await page.evaluate(() => (window as unknown as { commands: { command: string }[] }).commands.slice(0)
    .filter(request => /GREET|SEND|APPLY/.test(request.command)))).toEqual([])
  expect(before).toBeGreaterThan(0)
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(button).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('全部与企业官网直接勾选岗位，缺少选择或简历时点击会给出操作提示', async ({ page }, testInfo) => {
  let writes = 0
  page.on('request', request => { if (request.method() !== 'GET' && request.url().includes('/api/') && !new URL(request.url()).pathname.endsWith('/jobs/search')) writes++ })
  const job = { id: '11111111-1111-4111-8111-111111111111', sourceId: 'synthetic', sourceKind: 'enterprise',
    title: '合成官网岗位', company: '合成企业', employmentType: 'full_time', recruitmentChannel: 'social',
    locationRaw: '深圳', cityCodes: ['440300'], educationRaw: '本科', minimumDegree: 'bachelor', salaryRaw: null,
    salary: null, publishedAt: null, deadlineAt: null, sourceUpdatedAt: null, recruitmentStatus: 'open', lastVerifiedAt: null }
  const form = 'https://app.mokahr.com/campus-recruitment/hypergryph/26326#/job/11111111-1111-4111-8111-111111111111'
  await page.route('**/api/catalog/v1/jobs**', route => route.fulfill({ json: /\/jobs(?:\/search)?$/.test(new URL(route.request().url()).pathname)
    ? { items: [job], total: 1, unappliedTotal: 1, page: 1, pageSize: 20 }
    : { item: { ...job, sourceUrl: form, detailUrl: form, applyUrl: form, applicationMethod: 'web_form',
      responsibilities: null, requirements: null, applicationInstructions: null } } }))
  await page.goto('/applications')
  await expect(page.getByRole('button', { name: '一键投递', exact: true })).toBeEnabled()
  await page.getByRole('button', { name: '一键投递', exact: true }).click()
  await expect(page.getByRole('status')).toContainText('请先勾选要投递的岗位')
  await expect(page.getByRole('table').locator(`a[href="${form}"]`).first()).toBeVisible()
  await page.getByRole('table').getByRole('checkbox', { name: '全选本页岗位', exact: true }).check()
  await page.getByRole('button', { name: '一键投递', exact: true }).click()
  await expect(page.getByRole('status')).toContainText('请先在工作台上传投递简历模板')
  await expect(page.getByRole('link', { name: '上传投递简历模板', exact: true })).toHaveAttribute('href', '/workspace/resumes')
  await expect(page.getByLabel('填写简历')).toBeFocused()
  await expect(page.getByLabel('填写简历')).toContainText('暂无投递简历模板')
  await page.getByRole('button', { name: '清空选择', exact: true }).click()
  await expect(page.getByRole('table').getByRole('checkbox', { name: '全选本页岗位', exact: true })).not.toBeChecked()
  await expect(page.getByRole('button', { name: '清空选择', exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: '企业官网', exact: true }).click()
  await expect(page.getByRole('table').getByRole('checkbox', { name: '全选本页岗位', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '一键投递', exact: true })).toBeEnabled()
  await page.getByRole('table').getByRole('checkbox', { name: '全选本页岗位', exact: true }).check()
  await page.screenshot({ path: testInfo.outputPath('catalog-action-desktop.png'), fullPage: true })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.screenshot({ path: testInfo.outputPath('catalog-action-mobile.png'), fullPage: true })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  expect(writes).toBe(0)
})

test('损坏缓存可恢复到可搜索页面，存储不可用时暂停读取', async ({ page }) => {
  await prepareSearch(page)
  await page.evaluate(() => new Promise<void>((resolve, reject) => {
    const opening = indexedDB.open('knowvia-job-search', 1)
    opening.onsuccess = () => {
      const db = opening.result, transaction = db.transaction('searches', 'readwrite')
      transaction.objectStore('searches').put({ version: 99 }, 'latest')
      transaction.oncomplete = () => { db.close(); resolve() }
      transaction.onerror = () => reject(transaction.error)
    }
  }))
  await page.reload()
  await expectReaderLog(page, { event: 'storage_failed', operation: 'read' })
  await page.getByLabel('岗位或公司关键词').fill('新查询')
  await page.getByLabel('读取页数', { exact: true }).selectOption('1')
  await page.getByRole('button', { name: '搜索岗位', exact: true }).click()
  await expect(page.getByRole('table')).toContainText('缓存测试岗位1')
  await expect(page.getByRole('button', { name: '继续读取', exact: true })).toBeVisible()
  await page.addInitScript(() => { Object.defineProperty(window, 'indexedDB', { value: { open() { throw new Error('Synthetic storage denial') } } }) })
  await page.reload()
  await page.getByLabel('岗位或公司关键词').fill('缓存测试')
  await page.getByLabel('读取页数', { exact: true }).selectOption('1')
  await page.getByRole('button', { name: '搜索岗位', exact: true }).click()
  await expect(page.getByText('未能打开浏览器岗位缓存，请检查存储空间或权限。', { exact: true })).toBeVisible()
  expect(await page.evaluate(() => (window as any).commands.filter((r: any) => r.command === 'FETCH_PAGE'))).toEqual([])
})

test('操作契约携带岗位身份和操作ID，当前只返回结构化准备状态', async () => {
  const job = normalizeJob({ encryptJobId: 'contract-job', jobName: '合成岗位', brandName: '合成企业', securityId: 'synthetic' })!
  const jobs = platformJobTargets([job])
  expect(jobs[0]).toMatchObject({ platform: 'boss', jobId: 'contract-job', title: '合成岗位' })
  expect(await requestJobAction({ version: 1, operationId: 'synthetic-greeting', action: 'greet', selection: { type: 'platform_jobs', jobs } }))
    .toMatchObject({ operationId: 'synthetic-greeting', status: 'blocked', code: 'GREETING_TEMPLATE_REQUIRED' })
  expect(await requestJobAction({ version: 1, operationId: 'synthetic-apply', action: 'apply',
    selection: { type: 'selected_jobs', jobs: selectedApplicationTargets([sessionRow(job)]) } }))
    .toMatchObject({ operationId: 'synthetic-apply', status: 'manual_ready' })
  expect(await requestJobAction({ version: 1, operationId: 'empty-apply', action: 'apply', selection: { type: 'selected_jobs', jobs: [] } }))
    .toMatchObject({ status: 'blocked', code: 'INVALID_REQUEST' })
  expect(await requestJobAction({ version: 1, operationId: 'empty-greet', action: 'greet', selection: { type: 'platform_jobs', jobs: [] } }))
    .toMatchObject({ status: 'blocked', code: 'INVALID_REQUEST' })
})

async function observeActions(page: Page) {
  await page.route('**/consumer/src/jobActions.ts*', async route => {
    const response = await route.fetch()
    const body = await response.text()
    const marker = 'export async function requestJobAction(input, signal) {'
    expect(body).toContain(marker)
    await route.fulfill({ response, body: body.replace(marker,
      `${marker}\n(globalThis.__jobActionRequests ||= []).push(structuredClone(input));`) })
  })
}

async function actionRequests(page: Page): Promise<JobActionRequest[]> {
  return page.evaluate(() => (window as unknown as { __jobActionRequests?: JobActionRequest[] }).__jobActionRequests || [])
}

test('BOSS关闭预览保留勾选，确认发送、取消选择或修改条件时清空', async ({ page }) => {
  await observeActions(page)
  await prepareSearch(page)
  await page.getByRole('button', { name: '继续读取', exact: true }).click()
  await expect(page.getByRole('table')).toContainText('缓存测试岗位2')
  await page.getByRole('button', { name: '停止读取', exact: true }).waitFor({ state: 'hidden' })
  const button = page.getByRole('button', { name: '一键打招呼', exact: true })
  await button.click()
  expect(await actionRequests(page)).toEqual([])
  const first = page.getByRole('table').getByRole('checkbox', { name: '选择 合成企业 · 缓存测试岗位1', exact: true })
  await first.check()
  await expect(page.getByText('已选 1 个岗位', { exact: true })).toBeVisible()
  await button.click()
  const requests = await actionRequests(page)
  expect(requests).toHaveLength(1)
  expect(requests[0]).toMatchObject({ action: 'greet', selection: { type: 'platform_jobs', jobs: [{ jobId: 'cached-1', company: '合成企业' }] } })
  const preview = page.getByRole('dialog')
  await page.getByRole('button', { name: '关闭预览', exact: true }).click()
  await expect(preview).toBeHidden()
  expect(requests[0].selection.jobs).toHaveLength(1)
  await expect(first).toBeChecked()
  await expect(page.getByRole('checkbox', { name: '选择 合成企业 · 缓存测试岗位2', exact: true })).not.toBeChecked()
  await expect(page.locator('#root').getByText('已选 1 个岗位', { exact: true })).toBeVisible()
  await button.click()
  await expect(preview.getByRole('listitem')).toHaveCount(1)
  await expect(preview.getByRole('listitem')).toContainText('缓存测试岗位1')
  await preview.getByRole('button', { name: '确认发送招呼', exact: true }).click()
  await expect(preview.getByText('合成招呼已发送。')).toBeVisible()
  await preview.getByRole('button', { name: '关闭预览', exact: true }).click()
  await expect(preview).toBeHidden()
  await expect(page.getByRole('checkbox')).toHaveCount(0)
  await expect(page.getByRole('button', { name: '取消选择', exact: true })).toHaveCount(0)
  await button.click()
  await expect(page.getByText('已选 0 个岗位', { exact: true })).toBeVisible()
  await expect(page.getByText('打招呼模板正在准备中，配置完成后即可使用。')).toHaveCount(0)
  await first.check()
  await page.getByRole('button', { name: '取消选择', exact: true }).click()
  await expect(page.getByRole('checkbox')).toHaveCount(0)
  await button.click()
  await first.check()
  await page.getByLabel('岗位或公司关键词').fill('修改后的关键词')
  await expect(page.getByRole('checkbox')).toHaveCount(0)
  await expect(page.getByRole('button', { name: '取消选择', exact: true })).toHaveCount(0)
})

test('全部来源跨页保留勾选，全选仅作用本页，接口携带明确的官网与BOSS岗位', async ({ page }) => {
  await seedAutofillResume(page)
  await observeActions(page)
  const jobs = Array.from({ length: 21 }, (_, index) => ({
    id: `${String(index + 1).padStart(8, '0')}-1111-4111-8111-111111111111`, sourceId: 'synthetic', sourceKind: 'enterprise',
    title: `官网岗位${index + 1}`, company: `企业${index + 1}`, employmentType: 'full_time', recruitmentChannel: 'social',
    locationRaw: '深圳', cityCodes: ['440300'], educationRaw: '本科', minimumDegree: 'bachelor', salaryRaw: null,
    salary: null, publishedAt: null, deadlineAt: null, sourceUpdatedAt: null, recruitmentStatus: 'open', lastVerifiedAt: null,
  }))
  await page.route('**/api/catalog/v1/jobs**', route => {
    const url = new URL(route.request().url())
    const pageNumber = Number(url.searchParams.get('page') || '1')
    const item = jobs.find(job => url.pathname.endsWith(job.id))
    const href = 'https://careers.example.test/job/' + item?.id
    return route.fulfill({ json: url.pathname.endsWith('/jobs')
      ? { items: jobs.slice((pageNumber - 1) * 20, pageNumber * 20), total: jobs.length, page: pageNumber, pageSize: 20 }
      : { item: { ...item, responsibilities: null, requirements: null, applicationInstructions: null, sourceUrl: href, detailUrl: href, applyUrl: null, applicationMethod: 'unknown' } } })
  })
  await prepareSearch(page)
  await page.getByRole('button', { name: '全部', exact: true }).click()
  const button = page.getByRole('button', { name: '一键投递', exact: true })
  await expect(page.getByRole('table').locator('tbody tr')).toHaveCount(20)
  await expect(button).toBeEnabled()
  expect(await actionRequests(page)).toEqual([])
  const first = page.getByRole('table').getByRole('checkbox', { name: '选择 企业1 · 官网岗位1', exact: true })
  await first.check()
  expect(await page.getByRole('table').getByRole('checkbox', { name: '全选本页岗位', exact: true }).evaluate((node: HTMLInputElement) => node.indeterminate)).toBe(true)
  await page.getByRole('button', { name: '下一页', exact: true }).click()
  await expect(page.getByRole('table')).toContainText('缓存测试岗位1')
  const boss = page.getByRole('table').getByRole('checkbox', { name: '选择 合成企业 · 缓存测试岗位1', exact: true })
  await boss.check()
  await expect(page.getByText('已选 2 个岗位', { exact: true })).toBeVisible()
  await page.getByRole('table').getByRole('checkbox', { name: '全选本页岗位', exact: true }).check()
  await expect(page.getByText('已选 3 个岗位', { exact: true })).toBeVisible()
  await page.getByRole('table').getByRole('checkbox', { name: '全选本页岗位', exact: true }).uncheck()
  await expect(page.getByText('已选 1 个岗位', { exact: true })).toBeVisible()
  await boss.check()
  await page.getByRole('button', { name: '上一页', exact: true }).click()
  await expect(first).toBeChecked()
  await button.click()
  await expect(page.getByRole('link', { name: '打开投递入口' })).toHaveCount(2)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.getByRole('button', { name: '清空选择', exact: true }).click()
  await expect(page.getByRole('table').getByRole('checkbox', { name: '全选本页岗位', exact: true })).not.toBeChecked()
  await expect(page.getByRole('button', { name: '清空选择', exact: true })).toHaveCount(0)
  const requests = await actionRequests(page)
  expect(requests).toHaveLength(1)
  expect(requests[0].action).toBe('apply')
  expect(requests[0].selection).toMatchObject({ type: 'selected_jobs', jobs: [
    { source: 'catalog', jobId: jobs[0].id, company: '企业1' },
    { source: 'platform', platform: 'boss', jobId: 'cached-1', company: '合成企业' },
  ] })
  expect(requests[0].selection.jobs).toHaveLength(2)
  await expect(page.getByText('已选 0 个岗位', { exact: true })).toBeVisible()
  await first.check()
  await page.setViewportSize({ width: 390, height: 844 })
  const mobile = page.getByRole('article').filter({ has: page.getByRole('heading', { name: '官网岗位1', exact: true }) })
  await expect(mobile.getByRole('checkbox')).toBeChecked()
  await mobile.getByRole('checkbox').uncheck()
  await expect(page.getByText('已选 0 个岗位', { exact: true })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await expect(page.getByRole('button', { name: '清空选择', exact: true })).toHaveCount(0)
  await expect(mobile.getByRole('checkbox')).toBeVisible()
  await page.getByRole('checkbox', { name: '全选本页岗位', exact: true }).check()
  await page.getByRole('combobox', { name: '学历要求', exact: true }).selectOption('bachelor')
  await expect(page.getByText('已选 0 个岗位', { exact: true })).toBeVisible()
})

test('关闭后保留待核实岗位和去重记录，仅重读详情所在页', async ({ page }) => {
  await mockReader(page)
  await page.goto('/applications?source=boss')
  const first = normalizeJob({ encryptJobId: 'restore-first', jobName: '已确认届数的校招岗', graduateYear: 2027, jobExperience: '应届', securityId: 'synthetic' })!
  const pending = normalizeJob({ encryptJobId: 'restore-pending', jobName: '等待核实的校招岗', jobExperience: '应届', securityId: 'synthetic' })!
  first.detail_state = 'reading'; pending.detail_state = 'reading'
  first.source_page = 5; pending.source_page = 5
  const saved = { version: 1, savedAt: new Date().toISOString(), query: { ...initialFilters, keyword: '校招', job_type: '校招', graduate_year: '2027' },
    jobs: [first], pending: [pending], seen: [first.id, pending.id], sourceEnd: 'source_end',
    run: { state: 'running', message: '合成运行状态', found: 1, raw_count: 2, skipped_count: 0, pages_read: 5, next_page: 6, stop_reason: null } }
  const cached = await page.evaluate(async value => {
    const cache = await import('/@fs/D:/knownai/ai-job-application/consumer/src/jobCache.ts')
    await cache.saveJobCache(value)
    const restored = await cache.loadJobCache()
    return { seen: restored.seen, states: [...restored.jobs, ...restored.pending].map((job: { detail_state: string }) => job.detail_state) }
  }, saved)
  expect(cached).toEqual({ seen: [first.id, pending.id], states: ['unread', 'unread'] })
  await page.reload()
  await expect(page.getByRole('button', { name: '停止读取', exact: true })).toHaveCount(0)
  await expectReaderLog(page, { event: 'cache_restored', details: { unread: 2 } })
  await expect(page.getByRole('table')).toContainText('已确认届数的校招岗')
  await expect(page.getByRole('table')).not.toContainText('等待核实的校招岗')
  await page.getByRole('button', { name: '恢复读取', exact: true }).click()
  await expect(page.getByRole('table')).toContainText('等待核实的校招岗')
  await expectCompletedDetails(page, 2)
  expect(await page.evaluate(() => (window as unknown as { commands: { command: string; payload: { page?: number } }[] }).commands
    .filter(request => request.command === 'FETCH_PAGE').map(request => request.payload.page))).toEqual([5])
})

test('较旧的查询任务或落后的同一任务不会覆盖共享浏览器缓存', async ({ page }) => {
  await prepareSearch(page)
  const saved = await page.evaluate(async () => {
    const cache = await import('/@fs/D:/knownai/ai-job-application/consumer/src/jobCache.ts')
    return await cache.loadJobCache()
  })
  const other = await page.context().newPage()
  await other.goto('/applications?source=boss')
  const newer = { ...saved, savedAt: '2030-01-03T00:00:00.000Z',
    run: { ...saved.run, started_at: '2030-01-02T00:00:00.000Z', pages_read: 3, next_page: 4 } }
  const stored = await other.evaluate(async value => {
    const cache = await import('/@fs/D:/knownai/ai-job-application/consumer/src/jobCache.ts')
    return await cache.saveJobCache(value)
  }, newer)
  expect(stored).toBe(true)
  const attempts = await page.evaluate(async value => {
    const cache = await import('/@fs/D:/knownai/ai-job-application/consumer/src/jobCache.ts')
    const stale = await cache.saveJobCache({ ...value, savedAt: '2030-01-04T00:00:00.000Z',
      run: { ...value.run, started_at: '2030-01-01T00:00:00.000Z', pages_read: 8, next_page: 9 } })
    const behind = await cache.saveJobCache({ ...value, savedAt: '2030-01-04T00:00:00.000Z',
      run: { ...value.run, pages_read: 2, next_page: 3 } })
    return { stale, behind, nextPage: (await cache.loadJobCache('boss', value.query)).run.next_page,
      latestPage: (await cache.loadJobCache()).run.next_page }
  }, newer)
  expect(attempts).toEqual({ stale: false, behind: false, nextPage: 4, latestPage: 4 })
})
