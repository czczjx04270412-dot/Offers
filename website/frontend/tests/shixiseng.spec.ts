import { chromium, expect, test } from '@playwright/test'
import { expectCompletedDetails, expectReaderLog } from './read-job-diagnostics'
import { cp, mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createServer } from 'node:http'
import { shixisengParameters, shixisengJobs } from '../../../ai-job-application/consumer/extension/shixiseng.js'
import { parseShixisengDocument } from '../../../ai-job-application/consumer/extension/shixiseng-page.js'
import { initialFilters, applyJobDetails, normalizeJob } from '../../../ai-job-application/consumer/src/model'
import { platformJobId, platformJobLink } from '../../../ai-job-application/consumer/src/platforms'
import { platformJobTargets } from '../../../ai-job-application/consumer/src/jobActions'

function searchResponse(page = 1) {
  return { code: 100, msg: { total: 3, pageNumber: 2,
    data: Array.from({ length: page === 1 ? 2 : 1 }, (_, offset) => {
      const n = (page - 1) * 2 + offset + 1
      return { uuid: 'inn_fixture0' + n, name: n === 1 ? 'Agent开发实习&#xe039' : 'Agent开发实习' + n,
        cname: '合成企业' + n, city: '深圳', degree: '本科', industry: '人工智能', minsalary: 150 + n * 10, maxsalary: 200 + n * 10,
        privateAccount: 'must-not-leave-source' }
    }) } }
}

function detailFixture(id: string) {
  const n = id.slice(-1)
  return `<meta charset="utf-8"><div class="intern-detail-page"><div class="job-header">
    <div class="new_job_name"><span>Agent开发实习${n}</span></div>
    <div class="job_date"><span class="cutom_font">2026-11-12 09:30:00</span>刷新</div>
    <div class="job_msg"><span class="job_money">${150 + Number(n) * 10}-${200 + Number(n) * 10}元/天</span>
      <span class="job_academic">本科</span><span class="job_position">深圳</span></div></div>
    <div class="content_left"><div class="con-job"><div class="job_til">职位描述：</div>
      <div class="job_detail">岗位职责：开发Agent的工具调用模块。毕业时间：2027年。</div></div>
      <div class="con-job"><div class="job_til">投递要求：</div><div>截止日期：2027-06-30</div></div></div></div>
    <aside>推荐岗位：毕业时间：2029年 截止日期：2029-12-31</aside>`
}

test('实习僧岗位身份与来源地址校验，详情补齐名称和原文薪资', () => {
  const url = 'https://www.shixiseng.com/intern/inn_fixture01?pcm=pc_SearchList'
  expect(platformJobLink(url, 'shixiseng')).toBe(url)
  expect(platformJobId(url, 'shixiseng')).toBe('inn_fixture01')
  for (const invalid of ['https://www.shixiseng.com/', 'https://evil.test/intern/inn_fixture01',
    'https://www.shixiseng.com:444/intern/inn_fixture01', 'https://www.shixiseng.com/intern/../account']) {
    expect(platformJobLink(invalid, 'shixiseng')).toBeUndefined()
  }
  expect(() => shixisengParameters({ jobId: 'inn_fixture02', url }, true)).toThrow()
  const job = normalizeJob({ platform: 'shixiseng', jobUrl: url, jobName: '未知', jobTypeName: '实习', salaryDesc: '160-210元/天' })!
  const completed = applyJobDetails(job, { jobName: 'Agent开发实习', salaryDesc: '160-210/天',
    postDescription: '毕业时间：2027年', applicationDeadline: '2027-06-30' })
  expect(completed).toMatchObject({ title: 'Agent开发实习', salary: '160-210/天', graduate_year: '2027', deadline: '2027-06-30' })
  expect(platformJobTargets([completed])[0]).toMatchObject({ platform: 'shixiseng', jobId: 'inn_fixture01' })
  expect(applyJobDetails(completed, { postDescription: '补充正文' })).toMatchObject({ title: completed.title, salary: completed.salary })
})


test('实习僧后台搜索字段与分页，拒绝无效响应和社招', () => {
  const query = { keyword: 'Agent', city: '深圳', degree: '本科', job_type: '实习', page: 1 }
  expect(shixisengParameters(query)).toEqual(query)
  const first = shixisengJobs(searchResponse(), query)
  expect(first.jobs).toHaveLength(2)
  expect(first.hasMore).toBe(true)
  expect(first.jobs[0]).toMatchObject({ platform: 'shixiseng', jobName: '未知', salaryDesc: '160-210元/天' })
  expect(JSON.stringify(first)).not.toContain('must-not-leave-source')
  expect(shixisengJobs(searchResponse(2), { ...query, page: 2 }).hasMore).toBe(false)
  expect(() => shixisengJobs({ code: 401 }, query)).toThrow('未返回有效搜索结果')
  expect(() => shixisengParameters({ ...query, job_type: '社招' })).toThrow('实习和校招')
})

test('静态详情解析不执行来源脚本，仅提取当前岗位的原文与截止时间', async ({ page }) => {
  await page.goto('http://127.0.0.1:5197/')
  const html = detailFixture('inn_fixture01') + '<script>window.remoteExecuted=true</script>'
  const result = await page.evaluate(parseShixisengDocument, { html })
  expect(result).toMatchObject({ jobName: 'Agent开发实习1', salaryDesc: '160-210元/天', applicationDeadline: '2027-06-30', updateTime: '2026-11-12 09:30:00' })
  expect(JSON.stringify(result)).not.toContain('2029')
  expect(await page.evaluate(() => (window as any).remoteExecuted)).toBeUndefined()
  expect(await page.evaluate(parseShixisengDocument, { html: '<h1>请完成安全验证</h1>' }))
    .toMatchObject({ error: expect.stringContaining('已暂停后台读取') })
})

test('实际扩展无平台标签页搜索翻页、补详情、携带登录Cookie并恢复缓存', async ({}, testInfo) => {
  test.setTimeout(100_000)
  const profile = await mkdtemp(path.join(os.tmpdir(), 'knowvia-shixiseng-test-'))
  const extension = path.join(profile, 'extension')
  await cp(path.resolve(import.meta.dirname, '../../../ai-job-application/consumer/extension'), extension, { recursive: true })
  const context = await chromium.launchPersistentContext(path.join(profile, 'browser'), {
    headless: true, channel: process.platform === 'win32' ? 'msedge' : 'chromium', ignoreDefaultArgs: ['--disable-extensions'],
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, '--host-resolver-rules=MAP www.shixiseng.com 127.0.0.1'],
  })
  const cookieServer = createServer((request, response) => {
    response.setHeader('Content-Type', 'application/json')
    response.end(JSON.stringify({ signedIn: (request.headers.cookie || '').includes('synthetic_session=signed-in-fixture') }))
  })
  await new Promise<void>(resolve => { cookieServer.listen(0, '127.0.0.1', resolve) })
  try {
    const cookieUrl = `http://127.0.0.1:${(cookieServer.address() as { port: number }).port}/cookie-check`
    await context.addCookies([{ name: 'synthetic_session', value: 'signed-in-fixture', url: cookieUrl,
      httpOnly: true, sameSite: 'Strict' }])
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker')
    // Routing interception precedes browser Cookie attachment. Use a real local
    // server to verify that the browser sends HttpOnly cookies with include.
    expect(await worker.evaluate(async url => ({
      include: await (await fetch(url, { credentials: 'include' })).json(),
      omit: await (await fetch(url, { credentials: 'omit' })).json(),
    }), cookieUrl)).toEqual({ include: { signedIn: true }, omit: { signedIn: false } })
    const queries: URL[] = []
    let details = 0, denied = false
    await context.route('https://www.shixiseng.com/**', async route => {
      const url = new URL(route.request().url())
      expect(route.request().isNavigationRequest()).toBe(false)
      if (url.pathname === '/app/interns/search/v2') {
        queries.push(url)
        await route.fulfill({ json: denied ? { code: 403 } : searchResponse(Number(url.searchParams.get('page'))) })
      } else {
        details++
        await route.fulfill({ contentType: 'text/html', body: detailFixture(url.pathname) })
      }
    })
    const page = await context.newPage()
    const created: string[] = []
    context.on('page', tab => { created.push(tab.url()) })
    await page.route('**/api/catalog/v1/jobs**', route => route.fulfill({ json: { items: [], total: 0, page: 1, pageSize: 20 } }))
    await page.goto('http://127.0.0.1:5197/applications?source=shixiseng')
    await expect(page.getByText('助手已连接，平台状态待确认', { exact: true })).toBeVisible()
    expect(await page.getByRole('img', { name: '实习僧标志' }).evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0)).toBe(true)
    await page.getByLabel('岗位或公司关键词').fill('agent开发')
    await page.getByRole('combobox', { name: '工作城市', exact: true }).selectOption('深圳')
    await page.getByRole('combobox', { name: '学历要求', exact: true }).selectOption('本科')
    await page.getByRole('group', { name: '招聘类型' }).getByRole('button', { name: '实习', exact: true }).click()
    await page.getByLabel('读取页数').selectOption('3')
    await page.getByRole('button', { name: '搜索岗位', exact: true }).click()
    await expect(page.getByRole('table').locator('tbody tr')).toHaveCount(3, { timeout: 60_000 })
    await expectCompletedDetails(page, 3, 30_000, 'shixiseng')
    expect(queries.map(url => url.searchParams.get('page'))).toEqual(['1', '2'])
    expect(queries[0].searchParams.get('degree')).toBe('本科')
    expect(queries[0].searchParams.get('keyword')).toBe('Agent')
    expect(details).toBe(3)
    expect(created).toEqual([])
    await expect(page.getByRole('table')).toContainText('Agent开发实习1')
    await expect(page.getByRole('table')).toContainText('2027-06-30')
    await expect(page.getByRole('table').getByRole('link', { name: '前往 实习僧' }).first()).toHaveAttribute('href', /^https:\/\/www\.shixiseng\.com\/intern\/inn_fixture0\d\?pcm=pc_SearchList$/)
    await page.reload()
    await expect(page.getByRole('table').locator('tbody tr')).toHaveCount(3)
    await expectReaderLog(page, { event: 'cache_restored', details: { complete: 3, unread: 0 } }, undefined, 'shixiseng')
    expect(queries).toHaveLength(2)
    denied = true
    await page.getByRole('button', { name: '读取最新', exact: true }).click()
    await expectReaderLog(page, { event: 'failed', stage: 'list', page: 1 }, undefined, 'shixiseng')
    expect(queries).toHaveLength(3)
    expect(details).toBe(3)
    await expect(page.getByRole('table').locator('tbody tr')).toHaveCount(3)
    expect(created).toEqual([])
    await page.getByRole('button', { name: '全部', exact: true }).click()
    await expect(page.getByText('本次实习僧读取 3 个', { exact: false })).toBeVisible()
    await page.setViewportSize({ width: 390, height: 844 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await page.screenshot({ path: testInfo.outputPath('shixiseng-background-mobile.png'), fullPage: true })
  } finally {
    await context.close()
    await new Promise<void>((resolve, reject) => { cookieServer.close(error => error ? reject(error) : resolve()) })
    const resolved = path.resolve(profile)
    if (path.dirname(resolved) === path.resolve(os.tmpdir()) && path.basename(resolved).startsWith('knowvia-shixiseng-test-')) {
      await rm(resolved, { recursive: true, force: true })
    }
  }
})
