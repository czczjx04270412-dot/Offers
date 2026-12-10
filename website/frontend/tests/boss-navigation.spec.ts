import { chromium, expect, test, type Page } from '@playwright/test'
import { cp, mkdtemp, rm } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'

async function message(page: Page, command: string, payload?: unknown) {
  return page.evaluate(({ command, payload }) => new Promise<any>(resolve => {
    const id = crypto.randomUUID()
    const listener = (event: MessageEvent) => {
      if (event.data?.channel !== 'knowvia-jobs-response' || event.data.id !== id) return
      window.removeEventListener('message', listener); resolve(event.data)
    }
    window.addEventListener('message', listener)
    window.postMessage({ channel: 'knowvia-jobs-request', version: 1, id, command, payload }, location.origin)
  }), { command, payload })
}

test('前往BOSS：验证、回首页、原标签页重试与成功状态，保留岗位和链接', async ({}, testInfo) => {
  test.setTimeout(90_000)
  const profile = await mkdtemp(path.join(os.tmpdir(), 'knowvia-navigation-test-'))
  const extension = path.join(profile, 'extension')
  await cp(path.resolve(import.meta.dirname, '../../../ai-job-application/consumer/extension'), extension, { recursive: true })
  const context = await chromium.launchPersistentContext(path.join(profile, 'browser'), {
    headless: true, channel: process.platform === 'win32' ? 'msedge' : 'chromium',
    ignoreDefaultArgs: ['--disable-extensions'],
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, '--host-resolver-rules=MAP www.zhipin.com 127.0.0.1'],
  })
  // Extension-created tabs can navigate before Playwright attaches request routing.
  // Attach to the blank tab first so every fixture navigation stays intercepted.
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker')
  await worker.evaluate(() => {
    const create = chrome.tabs.create.bind(chrome.tabs)
    chrome.tabs.create = async options => {
      const tab = await create({ ...options, url: 'about:blank' })
      await new Promise<void>(resolve => { (globalThis as any).releaseFixtureNavigation = resolve })
      return chrome.tabs.update(tab.id, { url: options.url })
    }
  })
  const exact = 'https://www.zhipin.com/job_detail/navigation-fixture.html?securityId=synthetic-security&lid=synthetic-lid'
  let valid = false, detailVisits = 0, listVisits = 0, holdList = false, releaseList: (() => void) | undefined
  try {
    await context.route('**/api/catalog/v1/jobs**', route => route.fulfill({ json: { items: [], total: 0, page: 1, pageSize: 20 } }))
    await context.route('https://www.zhipin.com/**', async route => {
      const url = new URL(route.request().url())
      if (url.pathname.includes('/search/joblist.json')) {
        expect(route.request().method()).toBe('POST')
        const params = new URLSearchParams(route.request().postData() || '')
        listVisits++
        if (holdList && params.get('page') === '1') await new Promise<void>(resolve => { releaseList = resolve })
        return route.fulfill({ json: { code: 0, zpData: { hasMore: holdList, jobList: [{
          encryptJobId: 'navigation-fixture', jobName: '合成实习岗位', brandName: '合成企业', jobType: 4,
          jobDegree: '本科', graduateYear: 2027, applicationDeadline: '2027-06-30', securityId: 'synthetic-security', lid: 'synthetic-lid',
          postDescription: '合成岗位正文。',
        }] } } })
      }
      if (url.pathname === '/job_detail/navigation-fixture.html') {
        detailVisits++
        if (!valid) return route.fulfill({ status: 302, headers: { location: 'https://www.zhipin.com/web/passport/zp/security.html?callbackUrl=%2Fjob_detail%2Fnavigation-fixture.html' } })
        return route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<h1>合成实习岗位</h1><section class="job-detail-section">职位描述：合成测试内容</section>' })
      }
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: /^\/web\/geek\/jobs?$/.test(url.pathname)
        ? '<p>合成 BOSS 职位搜索页面</p>' : '<p>正在加载</p>' })
    })
    const boss = await context.newPage(); await boss.goto('https://www.zhipin.com/web/geek/job')
    const page = await context.newPage()
    // List pacing has its own tests. Keep the pending navigation fixture deterministic.
    await page.addInitScript(() => { Math.random = () => 0.05 })
    await page.goto('http://127.0.0.1:5197/applications?source=boss')
    await expect(page.getByText('助手已连接，平台状态待确认', { exact: true })).toBeVisible()
    expect((await message(page, 'PING')).data.job_navigation).toBe(true)
    await page.getByLabel('岗位或公司关键词').fill('合成实习岗位')
    await page.getByRole('button', { name: '搜索岗位', exact: true }).click()
    const link = page.getByRole('table').getByRole('link', { name: '前往 BOSS', exact: true })
    await expect(link).toHaveAttribute('href', exact)
    const openedPromise = context.waitForEvent('page')
    await link.click()
    const opened = await openedPromise
    await opened.route('**/*', route => route.fallback())
    await expect.poll(() => worker.evaluate(() => typeof (globalThis as any).releaseFixtureNavigation)).toBe('function')
    await worker.evaluate(() => { (globalThis as any).releaseFixtureNavigation() })
    const status = page.getByRole('status', { name: 'BOSS 岗位打开状态' })
    await expect(status).toContainText('安全验证')
    await expect(opened).toHaveURL(/\/web\/passport\/zp\/security\.html/)
    expect(detailVisits).toBe(1)
    await status.getByRole('button', { name: '查看 BOSS 页面', exact: true }).click()
    expect(detailVisits).toBe(1)
    // Simulates the recorded verification callback landing on BOSS's homepage.
    await opened.goto('https://www.zhipin.com/')
    await expect(status).toContainText('回到了首页')
    await expect(page.getByRole('table')).toContainText('合成实习岗位')
    await expect(link).toHaveAttribute('href', exact)
    await status.screenshot({ path: testInfo.outputPath('navigation-home.png') })
    const count = context.pages().length
    valid = true
    await status.getByRole('button', { name: '重试这个岗位', exact: true }).click()
    await expect(status).toContainText('已打开岗位详情')
    await expect(opened).toHaveURL(exact)
    expect(context.pages()).toHaveLength(count); expect(detailVisits).toBe(2)
    // Repeated clicks focus the same owned detail tab rather than opening duplicates.
    await link.click(); await expect(status).toContainText('已打开岗位详情')
    expect(context.pages()).toHaveLength(count); expect(detailVisits).toBe(2)
    const other = await context.newPage(); await other.goto('http://127.0.0.1:5197/applications')
    const navigation = await message(page, 'OPEN_JOB', { url: exact })
    expect(await message(other, 'JOB_OPEN_STATUS', { navigationId: navigation.data.navigationId })).toMatchObject({ ok: false })
    expect(await message(page, 'OPEN_JOB', { url: 'https://evil.example/job_detail/fixture.html' })).toMatchObject({ ok: false })
    await other.close()
    // A click during an in-flight list request pauses the reader before opening.
    holdList = true; await page.getByRole('button', { name: '读取最新', exact: true }).click()
    await expect.poll(() => Boolean(releaseList)).toBe(true)
    const before = listVisits
    await link.click()
    await expect(page.getByText('读取已暂停。', { exact: true })).toBeVisible()
    holdList = false; releaseList!()
    await expect(status).toContainText('已打开岗位详情')
    expect(listVisits).toBe(before)
    expect(await message(page, 'FETCH_PAGE', { keyword: '合成', city: '100010000', page: 3 })).toMatchObject({ ok: false, error: expect.stringContaining('已暂停') })
    expect(listVisits).toBe(before)
    await page.setViewportSize({ width: 390, height: 844 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await page.screenshot({ path: testInfo.outputPath('navigation-mobile.png'), fullPage: true })
  } finally {
    releaseList?.(); await context.close()
    const target = path.resolve(profile)
    if (path.dirname(target) === path.resolve(os.tmpdir()) && path.basename(target).startsWith('knowvia-navigation-test-')) await rm(target, { recursive: true, force: true })
  }
})
