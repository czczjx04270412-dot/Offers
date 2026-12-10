import { expect, test, type Page } from '@playwright/test'
import { platformReadFailure } from '../../../ai-job-application/consumer/extension/platform-access.js'
import { expectReaderLog } from './read-job-diagnostics'

async function mockBackground(page: Page, failure: 'verification_required' | 'login_required' | 'rate_limited' = 'verification_required',
  platform: 'boss' | 'liepin' | 'shixiseng' = 'boss') {
  const sourceName = { boss: 'BOSS', liepin: '猎聘', shixiseng: '实习僧' }[platform]
  const failureMessage = platformReadFailure(sourceName, { state: failure }).message
  const blockedKeyword = platform === 'boss' ? 'Agent开发' : 'Agent'
  await page.addInitScript(({ failure, platform, sourceName, failureMessage, blockedKeyword }) => {
    Math.random = () => 0
    const state = { recovered: false, calls: [] as { command: string; keyword?: string }[], holdPage: false, detailError: '', legacyError: '',
      releasePage: null as null | (() => Promise<void>) }
    Object.assign(window, { bossAccessTest: state })
    window.addEventListener('message', event => {
      const request = event.data
      if (request?.channel !== 'knowvia-jobs-request') return
      state.calls.push({ command: request.command, keyword: request.payload?.keyword })
      let data: unknown = {}, error = '', platformAccess: unknown
      if (request.command === 'PING') data = { installed: true, version: '0.12.2', background_read: true, browser_running: false, platforms: ['boss', 'liepin', 'shixiseng'] }
      if (request.command === 'PREPARE') data = { ready: true }
      if (request.command === `OPEN_${platform.toUpperCase()}`) {
        state.recovered = true
        data = { message: `已打开 ${sourceName}，完成处理后返回恢复读取。` }
      }
      if (request.command === 'FETCH_PAGE') {
        const keyword = request.payload.keyword as string
        if (keyword === blockedKeyword && !state.recovered) {
          error = state.legacyError || failureMessage
          platformAccess = state.legacyError ? undefined : {
            state: failure, httpStatus: failure === 'login_required' ? 401 : failure === 'rate_limited' ? 429 : 200,
            ...(platform === 'boss' && failure === 'verification_required' ? { businessCode: 37 } : {}),
          }
        } else {
          data = { hasMore: false, jobs: [{ encryptJobId: keyword === 'Agent开发' ? 'recovered-agent' : 'cached-product',
            jobName: keyword === 'Agent开发' ? '恢复后的 Agent 开发岗位' : '缓存里的产品岗位', brandName: '合成企业',
            cityName: '深圳', jobDegree: '本科', securityId: 'synthetic', jobType: 4 }] }
        }
      }
      if (request.command === 'FETCH_DETAIL') {
        data = { graduateYear: '2027', applicationDeadline: '2027.06.30', postDescription: '合成岗位职责。' }
        error = state.detailError
      }
      const respond = () => window.postMessage({ channel: 'knowvia-jobs-response', version: 1, id: request.id,
        ok: !error, data, error, platformAccess }, location.origin)
      if (request.command === 'FETCH_PAGE' && state.holdPage) {
        state.releasePage = () => new Promise(resolve => {
          const settled = (reply: MessageEvent) => {
            if (reply.data?.channel !== 'knowvia-jobs-response' || reply.data.id !== request.id) return
            window.removeEventListener('message', settled)
            queueMicrotask(resolve)
          }
          window.addEventListener('message', settled)
          respond()
        })
      } else setTimeout(respond, 5)
    })
  }, { failure, platform, sourceName, failureMessage, blockedKeyword })
}

async function search(page: Page, keyword: string) {
  await page.getByLabel('岗位或公司关键词').fill(keyword)
  await page.getByLabel('读取页数', { exact: true }).selectOption('1')
  await page.getByRole('button', { name: '搜索岗位', exact: true }).click()
}

test('BOSS 连续搜索跨标签共享间隔，每次重新取样，等待可取消', async ({ page, context }) => {
  const second = await context.newPage()
  const now = Date.now()
  for (const tab of [page, second]) {
    await mockBackground(tab)
    await tab.clock.setFixedTime(now)
    await tab.goto('/applications?source=boss')
  }
  await search(page, '产品经理')
  await expect(page.getByRole('table')).toContainText('缓存里的产品岗位')

  const calls = () => second.evaluate(() => (window as any).bossAccessTest.calls
    .filter((call: { command: string }) => call.command === 'FETCH_PAGE').length)
  await second.evaluate(() => {
    const delays: number[] = []
    Object.assign(window, { observedSearchDelays: delays })
    Math.random = () => 0.999999
    const schedule = window.setTimeout.bind(window)
    window.setTimeout = (handler, delay, ...args) => {
      if (delay === 41447 || delay === 2080) delays.push(delay)
      return schedule(handler, delay === 2080 ? 0 : delay, ...args)
    }
  })
  await search(second, '财务')
  const observed = () => second.evaluate(() => (window as any).observedSearchDelays)
  await expect.poll(observed).toContain(41447)
  expect(await calls()).toBe(0)
  await second.getByRole('button', { name: '停止读取', exact: true }).click()
  await expect(second.getByRole('button', { name: '停止读取', exact: true })).toHaveCount(0)

  // A new request draws a fresh delay even after cancelling the previous one.
  await second.clock.setFixedTime(now + 1245)
  await second.evaluate(() => { Math.random = () => 0.5 })
  await search(second, '财务运营')
  await expect.poll(observed).toContain(2080)
  await expect(second.getByRole('table')).toContainText('缓存里的产品岗位')
  expect(await calls()).toBe(1)
  await second.evaluate(() => { Math.random = () => 0 })
  await search(second, 'Agent开发')
  await expect(second.getByText('BOSS 访问受限，请查看平台提示', { exact: true })).toBeVisible()
  expect(await calls()).toBe(2)
})

test('关闭平台标签可读取，失败查询与旧缓存刷新后可恢复，恢复时才重试', async ({ page }) => {
  await mockBackground(page)
  await page.goto('/applications?source=boss')
  await expect(page.getByText('助手已连接，平台状态待确认', { exact: true })).toBeVisible()
  await expect(page.getByText('输入关键词搜索岗位。', { exact: true })).toBeVisible()
  expect(await page.evaluate(() => (window as any).bossAccessTest.calls.filter((call: any) => call.command === 'FETCH_PAGE').length)).toBe(0)
  await search(page, '产品经理')
  await expect(page.getByRole('table')).toContainText('缓存里的产品岗位')
  await expect(page.getByText('BOSS 本次访问正常', { exact: true })).toBeVisible()

  await search(page, 'Agent开发')
  const dialog = page.getByRole('dialog', { name: '请前往 BOSS 完成安全验证' })
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: '稍后处理' }).click()
  await expect(dialog).toBeHidden()
  await expect(page.getByText('BOSS 访问受限，请查看平台提示', { exact: true })).toBeVisible()
  await expect(page.getByRole('table')).toContainText('缓存里的产品岗位')
  const results = page.getByRole('region', { name: '岗位列表' })
  await expect(results.getByRole('status')).toHaveText('请在 BOSS 查看访问提示。当前显示上次搜索的岗位。')
  await expect(results).not.toContainText(/发送给 BOSS 的关键词|字段已取得|详情已读取|HTTP|业务码/)
  const diagnostic = { event: 'failed', stage: 'list', page: 1, attemptedKeyword: 'Agent开发',
    displayedKeyword: '产品经理', access: 'verification_required', httpStatus: 200, businessCode: 37 }
  await expectReaderLog(page, diagnostic)
  await expect(page.getByRole('button', { name: '恢复本次搜索', exact: true })).toBeVisible()
  const failedCalls = await page.evaluate(() => (window as any).bossAccessTest.calls)
  expect(failedCalls.filter((call: any) => call.command === 'FETCH_PAGE')).toHaveLength(2)
  expect(failedCalls.filter((call: any) => call.command === 'OPEN_BOSS')).toHaveLength(0)

  await page.reload()
  await expect(page.getByRole('table')).toContainText('缓存里的产品岗位')
  await expect(page.getByLabel('岗位或公司关键词')).toHaveValue('Agent开发')
  await expect(page.getByRole('button', { name: '恢复本次搜索', exact: true })).toBeVisible()
  await expectReaderLog(page, diagnostic)
  expect(await page.evaluate(() => (window as any).bossAccessTest.calls.filter((call: any) => call.command === 'FETCH_PAGE').length)).toBe(0)
  await expect(dialog).toBeHidden()
  await page.getByRole('button', { name: '前往 BOSS 验证', exact: true }).click()
  await expect(page.getByText('助手已连接，平台状态待确认', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '恢复本次搜索', exact: true }).click()
  await expect(page.getByRole('table')).toContainText('恢复后的 Agent 开发岗位')
  await expect(page.getByRole('table')).not.toContainText('缓存里的产品岗位')
  await expect(page.getByText('BOSS 本次访问正常', { exact: true })).toBeVisible()
  const recoveredCalls = await page.evaluate(() => (window as any).bossAccessTest.calls)
  expect(recoveredCalls.filter((call: any) => call.command === 'FETCH_PAGE')).toEqual([{ command: 'FETCH_PAGE', keyword: 'Agent开发' }])
  expect(recoveredCalls.filter((call: any) => call.command === 'OPEN_BOSS')).toHaveLength(1)
})

test('首屏验证每次中断只弹一次，打开验证页后等待手动恢复', async ({ page }) => {
  await mockBackground(page)
  await page.goto('/applications?source=boss')
  await search(page, 'Agent开发')
  const dialog = page.getByRole('dialog', { name: '请前往 BOSS 完成安全验证' })
  await expect(dialog).toBeVisible()
  // The modal receives keyboard focus when its opening animation finishes.
  await expect.poll(() => dialog.evaluate(node => node.contains(document.activeElement))).toBe(true)
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  // The same first-page failure is served from cache, even without any saved jobs.
  await search(page, 'Agent开发')
  const resume = page.getByRole('button', { name: '恢复本次搜索', exact: true })
  await expect(resume).toBeEnabled()
  const calls = () => page.evaluate(() => (window as any).bossAccessTest.calls
    .filter((call: { command: string }) => ['FETCH_PAGE', 'OPEN_BOSS'].includes(call.command)).map((call: { command: string }) => call.command))
  expect(await calls()).toEqual(['FETCH_PAGE'])
  await expect(dialog).toBeHidden()
  await resume.click()
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: '前往 BOSS 验证' }).click()
  await expect(dialog).toBeHidden()
  expect(await calls()).toEqual(['FETCH_PAGE', 'FETCH_PAGE', 'OPEN_BOSS'])
  await resume.click()
  await expect(page.getByRole('table')).toContainText('恢复后的 Agent 开发岗位')
})

for (const [platform, sourceName] of [['boss', 'BOSS'], ['liepin', '猎聘'], ['shixiseng', '实习僧']] as const) {
  for (const [failure, label] of [['login_required', '需要登录'], ['rate_limited', '请求受限，已暂停']] as const) {
    test(`${platform} ${failure} 显示操作提示，登录按钮打开对应平台且不自动重试`, async ({ page }) => {
      await mockBackground(page, failure, platform)
      await page.goto(`/applications?source=${platform}`)
      await search(page, 'Agent开发')
      await expect(page.getByText(`${sourceName} ${label}`, { exact: true })).toBeVisible()
      await expect(page.getByRole('dialog')).toHaveCount(0)
      await expect(page.getByRole('button', { name: '恢复本次搜索', exact: true })).toBeVisible()
      await expect(page.locator('main')).not.toContainText('HTTP')
      await expect(page.locator('main')).not.toContainText('业务码')
      if (failure === 'login_required') await page.getByRole('button', { name: `前往 ${sourceName} 登录`, exact: true }).click()
      const calls = await page.evaluate(() => (window as any).bossAccessTest.calls)
      expect(calls.filter((call: any) => call.command === 'FETCH_PAGE')).toHaveLength(1)
      expect(calls.filter((call: any) => call.command === 'FETCH_DETAIL')).toHaveLength(0)
      expect(calls.filter((call: any) => call.command === `OPEN_${platform.toUpperCase()}`)).toHaveLength(failure === 'login_required' ? 1 : 0)
    })
  }
}

test('旧助手的数字诊断不显示，保留平台处理提示且不推断为未登录', async ({ page }) => {
  await mockBackground(page)
  await page.goto('/applications?source=boss')
  await page.evaluate(() => { (window as any).bossAccessTest.legacyError = 'BOSS 暂时无法读取（HTTP 200，业务码 32），请打开 BOSS 查看提示后恢复。' })
  await search(page, 'Agent开发')
  await expect(page.getByText('BOSS 当前读取失败', { exact: true })).toBeVisible()
  await expect(page.getByText('读取未完成，可重试。', { exact: false })).toBeVisible()
  await expect(page.locator('main')).not.toContainText('HTTP')
  await expect(page.locator('main')).not.toContainText('业务码')
  await expect(page.getByRole('button', { name: '前往 BOSS 登录', exact: true })).toHaveCount(0)
})

test('列表成功后详情普通错误也显示读取失败，保留岗位且不自动重试', async ({ page }) => {
  await mockBackground(page)
  await page.goto('/applications?source=boss')
  await page.evaluate(() => { (window as any).bossAccessTest.detailError = 'BOSS 详情返回格式异常，已暂停读取。' })
  await search(page, '产品经理')
  await expect(page.getByText('部分岗位详情未读到。', { exact: false })).toBeVisible()
  await expect(page.getByRole('table')).toContainText('缓存里的产品岗位')
  const calls = await page.evaluate(() => (window as any).bossAccessTest.calls)
  expect(calls.filter((call: any) => call.command === 'FETCH_PAGE')).toHaveLength(1)
  expect(calls.filter((call: any) => call.command === 'FETCH_DETAIL')).toHaveLength(1)
})

test('取消首屏读取后，迟到响应不会把平台状态重新标为正常', async ({ page }) => {
  await mockBackground(page)
  await page.goto('/applications?source=boss')
  await page.evaluate(() => { (window as any).bossAccessTest.holdPage = true })
  await search(page, '产品经理')
  await page.waitForFunction(() => Boolean((window as any).bossAccessTest.releasePage))
  await expect(page.getByText('正在确认 BOSS 可读取状态', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '停止读取', exact: true }).click()
  await expect(page.getByText('助手已连接，平台状态待确认', { exact: true })).toBeVisible()
  await page.evaluate(() => (window as any).bossAccessTest.releasePage())
  await expect(page.getByText('助手已连接，平台状态待确认', { exact: true })).toBeVisible()
  await expect(page.getByText('缓存里的产品岗位', { exact: true })).toHaveCount(0)
  expect(await page.evaluate(() => (window as any).bossAccessTest.calls.filter((call: any) => call.command === 'FETCH_DETAIL').length)).toBe(0)
})
