import { chromium, expect, test } from '@playwright/test'
import { expectCompletedDetails } from './read-job-diagnostics'
import { mkdtemp, rm, readFile, cp, writeFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
// The extension is plain JS so it can be loaded unpacked without a build step.
import { authorizedSender, searchParameters, detailParameters } from '../../../ai-job-application/consumer/extension/protocol.js'
import { selectSearchTab } from '../../../ai-job-application/consumer/extension/connection.js'
import { createUpdater } from '../../../ai-job-application/consumer/extension/updates.js'
import { parseBossDocument } from '../../../ai-job-application/consumer/extension/detail.js'
import { applyJobDetails, normalizeJob } from '../../../ai-job-application/consumer/src/model'

// Replay the original modules so Playwright's transformed import bindings do
// not become unresolved variables when this code runs inside the browser.
const detailModules = ['platform-access.js', 'boss-access.js', 'detail.js'].map(name => readFileSync(path.resolve(import.meta.dirname,
  '../../../ai-job-application/consumer/extension', name), 'utf8').replace(/^import .*\r?\n/gm, '').replace(/^export /gm, '')).join('\n')
const detailScript = (params: unknown) => `(async () => { ${detailModules}; return readBossDetail(${JSON.stringify(params)}, parseBossDocument); })()`

test('后台MCP观察到的校招节点结构回放，拆分span仍能提取毕业时间和截止日期', async ({ page }) => {
  // Replays the platform text observed through MCP using synthetic nested spans.
  // Responses and job identity are synthetic and do not count as live job audits.
  const jobId = 'rendered-metadata-fixture'
  await page.route('https://www.zhipin.com/web/geek/job', route => route.fulfill({ contentType: 'text/html', body: '<h1>合成搜索页</h1>' }))
  await page.route('https://www.zhipin.com/wapi/zpgeek/job/detail.json*', route => route.fulfill({ json: {
    code: 0, zpData: { jobInfo: { encryptId: jobId, jobType: 0, postDescription: '重点看应届毕业生。' } },
  } }))
  await page.route(`https://www.zhipin.com/job_detail/${jobId}.html*`, route => route.fulfill({
    contentType: 'text/html', body: `<h1>合成校招岗位</h1>
      <div class="job-detail-section"><p class="school-job-sec">
        <span>毕业时<span style="display:none">来自BOSS直聘</span><span class="split-label">间</span>：2026<span class="split-unit">年</span></span>
        <span>招聘截止日期：2026.10.31</span>
      </p></div><aside>推荐岗位：毕业时间：2028年</aside><p>公司成立日期：2023-07-05</p>`,
  }))
  await page.goto('https://www.zhipin.com/web/geek/job')
  const result = await page.evaluate(detailScript({ jobId, securityId: 'synthetic' }))
  expect(result).toMatchObject({ graduateYear: '毕业时间：2026年', applicationDeadline: '2026.10.31' })
  const job = normalizeJob({ encryptJobId: jobId, jobName: '合成校招岗位', jobExperience: '在校/应届' })!
  expect(applyJobDetails(job, result)).toMatchObject({ graduate_year: '2026', deadline: '2026-10-31' })
})

test('成功读取并核对岗位身份后才可从状态字段或该岗位页面确认已关闭', async ({ page }) => {
  const jobId = 'closure-fixture'
  let jobInfo = { encryptId: jobId, jobStatusDesc: '已关闭' }
  let redirect = false
  let html = '<h1>合成岗位</h1><div class="job-banner"><div class="op-btn"><button>该职位已关闭</button></div></div>'
  await page.route('https://www.zhipin.com/**', route => {
    const url = new URL(route.request().url())
    if (url.pathname.endsWith('detail.json')) return route.fulfill({ json: { code: 0, zpData: { jobInfo } } })
    if (redirect && url.pathname.endsWith('/' + jobId + '.html'))
      return route.fulfill({ status: 302, headers: { Location: '/' } })
    return route.fulfill({ contentType: 'text/html; charset=utf-8', body: html })
  })
  await page.goto('https://www.zhipin.com/web/geek/job')
  const input = { jobId, securityId: 'synthetic' }
  expect(await page.evaluate(detailScript(input))).toEqual({ jobClosed: true })
  jobInfo = { encryptId: 'different-job', jobStatusDesc: '已关闭' }
  expect(await page.evaluate(detailScript(input))).not.toHaveProperty('jobClosed')
  jobInfo = { encryptId: jobId, jobStatusDesc: '' }
  expect(await page.evaluate(detailScript(input))).toMatchObject({ jobClosed: true })
  html = '<h1>合成岗位</h1><aside class="job-recommend"><span class="job-status">该职位已关闭</span></aside>'
  expect(await page.evaluate(detailScript(input))).not.toHaveProperty('jobClosed')
  html = '<h1>请完成安全验证</h1><div class="job-status">该职位已关闭</div>'
  const verification = await page.evaluate(detailScript(input))
  expect(verification).not.toHaveProperty('jobClosed')
  expect(verification).toMatchObject({ detailAccess: { state: 'verification_required' } })
  html = '<h1>合成岗位</h1><section class="job-sec-text">负责安全验证产品</section><footer>安全验证说明</footer><div role="dialog" hidden>请完成安全验证</div>'
  expect(await page.evaluate(detailScript(input))).not.toHaveProperty('detailAccess')
  const livePath = '/job_detail/' + jobId + '.html'
  await page.goto('https://www.zhipin.com' + livePath)
  expect(await page.evaluate(parseBossDocument, { jobId, livePath, navigation: true })).toMatchObject({ state: 'ready' })
  await page.locator('[role=dialog]').evaluate(node => node.removeAttribute('hidden'))
  expect(await page.evaluate(parseBossDocument, { jobId, livePath, navigation: true })).toMatchObject({ state: 'verification' })
  redirect = true
  expect(await page.evaluate(detailScript(input))).toMatchObject({ detailAccess: { state: 'unavailable' } })
})

test('详情失败保留HTTP状态和业务码，不把不同错误统一判成登录失效', async ({ page }) => {
  await page.route('https://www.zhipin.com/web/geek/job', route => route.fulfill({ contentType: 'text/html', body: '<h1>合成搜索页</h1>' }))
  let response = { status: 429, body: 'limited', contentType: 'text/plain' }
  const attempts: string[] = []
  await page.route('https://www.zhipin.com/wapi/zpgeek/job/detail.json*', route => {
    attempts.push(route.request().url())
    return route.fulfill(response)
  })
  await page.goto('https://www.zhipin.com/web/geek/job')
  const params = { jobId: 'diagnostic-fixture', securityId: 'secret-fixture-not-for-error-output' }
  const limited = await page.evaluate(detailScript(params))
  expect(limited.error).toContain('请求较频繁')
  expect(limited.platformAccess).toEqual({ state: 'rate_limited', httpStatus: 429 })
  response = { status: 200, contentType: 'application/json', body: JSON.stringify({ code: 37, message: 'synthetic denial', zpData: { privateData: 'must-not-leak' } }) }
  const denied = await page.evaluate(detailScript(params))
  expect(denied.error).toContain('检查网络或平台提示')
  expect(denied.platformAccess).toEqual({ state: 'unavailable', httpStatus: 200, businessCode: 37 })
  expect(denied.error).not.toMatch(/HTTP|业务码|200|37/)
  expect(JSON.stringify(denied)).not.toContain('must-not-leak')
  expect(JSON.stringify(denied)).not.toContain(params.securityId)
  response.body = JSON.stringify({ code: 37, message: '您的环境存在异常.' })
  const environment = await page.evaluate(detailScript(params))
  expect(environment.error).toContain('查看提示')
  expect(environment.platformAccess).toEqual({ state: 'verification_required', httpStatus: 200, businessCode: 37 })
  expect(environment.error).not.toMatch(/HTTP|业务码|200|37/)
  expect(attempts).toHaveLength(3)
})

test('详情接口已给出缺失字段时省略HTML，补充页明确拒绝时返回暂停', async ({ page }) => {
  await page.route('https://www.zhipin.com/web/geek/job', route => route.fulfill({ contentType: 'text/html', body: '<h1>合成搜索页</h1>' }))
  let job = { encryptId: 'metadata-fixture', graduateYear: 2027, applicationDeadline: '2027-06-30', postDescription: '合成岗位正文。' }
  let htmlStatus = 429, htmlBody = 'limited', htmlRequests = 0
  await page.route('https://www.zhipin.com/wapi/zpgeek/job/detail.json*', route => route.fulfill({ json: { code: 0, zpData: { jobInfo: job } } }))
  await page.route('https://www.zhipin.com/job_detail/metadata-fixture.html*', route => {
    htmlRequests++
    return route.fulfill({ status: htmlStatus, contentType: 'text/html', body: htmlBody })
  })
  await page.goto('https://www.zhipin.com/web/geek/job')
  const params = { jobId: 'metadata-fixture', securityId: 'synthetic' }
  const complete = await page.evaluate(detailScript(params))
  expect(complete).toMatchObject({ graduateYear: 2027, applicationDeadline: '2027-06-30' })
  expect(htmlRequests).toBe(0)
  job = { ...job, applicationDeadline: '' }
  expect(await page.evaluate(detailScript(params))).toMatchObject({ postDescription: '合成岗位正文。', graduateYear: 2027,
    detailWarning: expect.stringContaining('请求较频繁'), detailAccess: { state: 'rate_limited', httpStatus: 429 } })
  expect(htmlRequests).toBe(1)
  htmlStatus = 200; htmlBody = '<h1>请完成验证</h1>'
  expect(await page.evaluate(detailScript(params))).toMatchObject({ postDescription: '合成岗位正文。',
    detailWarning: expect.stringContaining('已暂停读取'), detailAccess: { state: 'verification_required' } })
  expect(htmlRequests).toBe(2)
  const knownDeadline = await page.evaluate(detailScript({ ...params, needsDeadline: false }))
  expect(knownDeadline).toMatchObject({ graduateYear: 2027 })
  expect(htmlRequests).toBe(2)
})

test('BOSS静态元数据只解析当前岗位，不执行脚本或读取推荐岗位', async ({ page }) => {
  await page.goto('http://127.0.0.1:5197/')
  const html = `<h1>合成岗位</h1><section class="job-detail-section">
    <p class="school-job-sec"><span>毕业时<span style="display:none">来自BOSS直聘</span>间：2026年</span><span>招聘截止日期：2026.10.31</span></p>
    </section><aside>推荐岗位：毕业时间：2028年</aside><script>window.remoteExecuted=true</script>`
  const result = await page.evaluate(parseBossDocument, { html, jobId: 'metadata-fixture' })
  expect(result).toMatchObject({ graduateYear: '毕业时间：2026年', applicationDeadline: '2026.10.31' })
  expect(JSON.stringify(result)).not.toContain('2028')
  expect(await page.evaluate(() => (window as any).remoteExecuted)).toBeUndefined()
  const structured = await page.evaluate(parseBossDocument, { jobId: 'metadata-fixture', html: `<h1>岗位</h1>
    <script type="application/ld+json">{"@type":"JobPosting","url":"https://www.zhipin.com/job_detail/metadata-fixture.html","validThrough":"2027-06-30","datePosted":"2026-11-12"}</script>` })
  expect(structured).toMatchObject({ applicationDeadline: '2027-06-30', publishTime: '2026-11-12' })
  expect(await page.evaluate(parseBossDocument, { html: '<p>请完成安全验证</p>', jobId: 'metadata-fixture' }))
    .toMatchObject({ error: expect.stringContaining('已暂停读取') })
})

test('BOSS 连接识别独立打开的搜索页，隔离隐身、其他官网会话和非搜索页面', () => {
  const sender = { id: 10, windowId: 1, incognito: false }
  const base = { url: 'https://www.zhipin.com/web/geek/jobs', windowId: 1, incognito: false }
  const manual = { ...base, id: 20 }
  expect(selectSearchTab([manual], sender, [10])?.id).toBe(20)
  expect(selectSearchTab([{ ...manual, openerTabId: 11 }], sender, [10, 11])).toBeUndefined()
  expect(selectSearchTab([{ ...manual, incognito: true }], sender)).toBeUndefined()
  expect(selectSearchTab([{ ...manual, windowId: 2 }], sender)).toBeUndefined()
  expect(selectSearchTab([{ ...manual, url: 'https://www.zhipin.com/web/geek/chat' }], sender)).toBeUndefined()
  expect(selectSearchTab([manual, { ...base, id: 21, openerTabId: 10 }], sender, [10])?.id).toBe(21)
  // A user dragging the connected BOSS tab into another window keeps the same session.
  expect(selectSearchTab([manual, { ...base, id: 21, windowId: 2, openerTabId: 10 }], sender, [10])?.id).toBe(21)
})

test('自动更新等待读取空闲，生产版不检查本地文件，开发版自动发现新版本', async () => {
  let idle = false, reloads = 0, diskChecks = 0
  let onUpdate: () => void = () => {}
  let scheduled: () => void = () => {}
  const runtime = { getManifest: () => ({ version: '0.4.0' }),
    onUpdateAvailable: { addListener: (listener: () => void) => { onUpdate = listener } }, reload: () => { reloads++ } }
  const updater = createUpdater(runtime, () => idle, async () => { diskChecks++; return { version: '0.4.1' } }, (callback: () => void) => { scheduled = callback })
  onUpdate(); expect(reloads).toBe(0)
  idle = true; updater.flush(); idle = false; scheduled(); expect(reloads).toBe(0)
  idle = true; updater.flush(); scheduled(); expect(reloads).toBe(1)
  await updater.check(); expect(diskChecks).toBe(0)
  const local = createUpdater({ ...runtime, getManifest: () => ({ version: '0.4.0', version_name: '0.4.0-local' }) },
    () => idle, async () => { diskChecks++; return { version: '0.4.1' } }, (callback: () => void) => { scheduled = callback })
  expect(await local.check()).toBe(true)
  scheduled(); expect(reloads).toBe(2); expect(diskChecks).toBe(1)
})

test('扩展边界：只接受本地官网顶层页面，不能传入任意 URL 或脚本', () => {
  const sender = { id: 'extension', url: 'http://127.0.0.1:5186/applications', frameId: 0, tab: { id: 7, url: 'http://127.0.0.1:5186/applications' } }
  expect(authorizedSender(sender, 'extension')).toBe(true)
  expect(authorizedSender({ ...sender, id: 'other' }, 'extension')).toBe(false)
  expect(authorizedSender({ ...sender, url: 'https://evil.example/' }, 'extension')).toBe(false)
  expect(authorizedSender({ ...sender, frameId: 1 }, 'extension')).toBe(false)
  expect(authorizedSender({ ...sender, url: 'http://127.0.0.1:8000/' }, 'extension')).toBe(false)
  expect(searchParameters({ keyword: '产品经理', city: '101280600', page: 1, degree: '203', url: 'https://evil.example', script: 'alert(1)' }))
    .toEqual({ query: '产品经理', city: '101280600', page: '1', pageSize: '30', degree: '203' })
  expect(() => searchParameters({ keyword: '经理', city: 'invalid', page: 1 })).toThrow()
  expect(searchParameters({ keyword: 'AI产品经理实习', city: '100010000', page: 1, job_type: '实习' })).toMatchObject({ jobType: '1902' })
  expect(() => detailParameters({ jobId: '../evil', securityId: 'test' })).toThrow()
  expect(detailParameters({ jobId: 'valid-id', securityId: 'test', url: 'https://evil.example' })).toEqual({ jobId: 'valid-id', securityId: 'test' })
})

test('真实扩展后台链路：关闭BOSS后读取，保留并发、缓存、更新与失败保护', async () => {
  test.setTimeout(90_000)
  const sourceExtension = path.resolve(import.meta.dirname, '../../../ai-job-application/consumer/extension')
  const profile = await mkdtemp(path.join(os.tmpdir(), 'knowvia-extension-test-'))
  const extension = path.join(profile, 'extension')
  await cp(sourceExtension, extension, { recursive: true })
  const context = await chromium.launchPersistentContext(path.join(profile, 'browser'), {
    headless: true,
    channel: process.platform === 'win32' ? 'msedge' : 'chromium',
    ignoreDefaultArgs: ['--disable-extensions'],
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`,
      '--host-resolver-rules=MAP www.zhipin.com 127.0.0.1'],
  })
  try {
    const manifest = JSON.parse(await readFile(path.join(extension, 'manifest.json'), 'utf8'))
    expect(manifest.permissions).toEqual(['scripting', 'storage', 'alarms'])
    expect(manifest.incognito).toBe('split')
    const requests: string[] = []
    const listParameters: URLSearchParams[] = []
    let listDenied = false
    let holdList = false
    let releaseList: (() => void) | undefined
    let backgroundMetadataVisits = 0
    await context.route('https://www.zhipin.com/**', async route => {
      const url = route.request().url()
      requests.push(url)
      if (url.includes('/wapi/zpgeek/search/joblist.json')) {
        if (holdList) await new Promise<void>(resolve => { releaseList = resolve })
        expect(route.request().method()).toBe('POST')
        expect(route.request().headers()['content-type']).toBe('application/x-www-form-urlencoded')
        listParameters.push(new URLSearchParams(route.request().postData() || ''))
        if (listDenied) {
          await route.fulfill({ json: { code: 37, message: '您的环境存在异常.' } })
          return
        }
        await route.fulfill({ json: { code: 0, zpData: { hasMore: false, jobList: [
          { encryptJobId: 'extension-fixture', jobName: 'AI产品经理', jobType: 4, brandName: '合成测试企业',
            jobDegree: '本科', cityName: '深圳', securityId: 'fixture-security', lid: 'fixture-lid', privateAccountData: 'must-not-leak' },
          { encryptJobId: 'non-intern', jobName: 'AI产品经理（有实习经历优先）', jobType: 0, brandName: '不应出现的全职企业', jobDegree: '本科' },
        ] } } })
      } else if (url.includes('/wapi/zpgeek/job/detail.json')) {
        await route.fulfill({ json: { code: 0, zpData: { jobInfo: { encryptId: 'extension-fixture', jobType: 4,
          postDescription: '用户研究，产品规划，每周4天。', jobStatusDesc: '最新', privateAccountData: 'must-not-leak' }, bossInfo: { activeTimeDesc: '今日活跃' } } } })
      } else if (url.includes('/job_detail/extension-fixture.html')) {
        if (route.request().isNavigationRequest()) backgroundMetadataVisits++
        await route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<h1>AI产品经理</h1>
          <div class="job-detail-section"><p class="school-job-sec"><span>毕业时间：2027年</span><span>招聘截止日期：2027.06.30</span></p></div>
          <script type="application/ld+json">{"@id":"https://www.zhipin.com/job_detail/extension-fixture.html","upDate":"2026-11-06T20:05:39"}</script>
          <aside>推荐岗位：毕业时间：2028年 招聘截止日期：2028.12.31</aside><p>公司成立于2020-01-01</p>` })
      } else await route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><body>合成 BOSS 搜索页，仅用于回归验证</body></html>' })
    })
    // User opened BOSS independently: no Knowvia openerTabId.
    const existingBoss = await context.newPage()
    await existingBoss.goto('https://www.zhipin.com/web/geek/job')
    const firstWebsite = await context.newPage()
    await firstWebsite.goto('http://127.0.0.1:5197/applications?source=boss')
    await expect(firstWebsite.getByText('助手已连接，平台状态待确认', { exact: true })).toBeVisible()
    await firstWebsite.close()
    const page = await context.newPage()
    // Keep the production list pacing from making this synthetic read timing-dependent.
    await page.addInitScript(() => { Math.random = () => 0 })
    await page.goto('http://127.0.0.1:5197/applications?source=boss')
    await expect(page.getByText('助手已连接，平台状态待确认', { exact: true })).toBeVisible()
    await expect.poll(() => context.pages().filter(tab => tab.url().startsWith('https://www.zhipin.com/')).length).toBe(1)
    await page.getByLabel('岗位或公司关键词').fill('AI产品经理实习')
    await page.getByRole('combobox', { name: '学历要求', exact: true }).selectOption('本科')
    await page.getByRole('button', { name: '搜索岗位', exact: true }).click()
    await expect(page.getByRole('table').getByText('合成测试企业')).toBeVisible()
    await expect(page.getByRole('table').getByRole('link', { name: '前往 BOSS', exact: true })).toHaveAttribute('href', /job_detail\/extension-fixture\.html\?securityId=fixture-security&lid=fixture-lid$/)
    expect(listParameters[0].get('degree')).toBe('203')
    expect(listParameters[0].get('jobType')).toBe('1902')
    await expect(page.getByRole('group', { name: '招聘类型' }).getByRole('button', { name: '实习', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByRole('table')).not.toContainText('不应出现的全职企业')
    await expect(page.getByRole('button', { name: '补全本页详情' })).toHaveCount(0)
    await expect(page.getByRole('table')).toContainText('2027届')
    await expect(page.getByRole('columnheader', { name: '截止时间', exact: true })).toBeVisible()
    await expect(page.getByRole('table')).toContainText('2027-06-30')
    await expect(page.getByRole('table')).not.toContainText('2028')
    await expect(page.getByRole('table')).not.toContainText('2026/11/6')
    await expect(page.getByRole('table')).not.toContainText('2020/1/1')
    await expectCompletedDetails(page, 1)
    await expect(page.locator('body')).not.toContainText('must-not-leak')
    const boss = context.pages().find(tab => tab.url().startsWith('https://www.zhipin.com/'))!
    expect(boss.url()).toBe('https://www.zhipin.com/web/geek/job')
    await boss.close()
    await page.screenshot({ path: '../.local-preview/job-search-extension-desktop.png', fullPage: true })
    await page.setViewportSize({ width: 390, height: 844 })
    await expect(page.getByRole('article')).toContainText('2027届')
    await expect(page.getByRole('article')).toContainText('截止时间')
    await expect(page.getByRole('article')).toContainText('2027-06-30')
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await page.screenshot({ path: '../.local-preview/job-search-details-mobile.png', fullPage: true })
    // Closing every platform tab still permits another complete read.
    const pagesBeforeRefresh = listParameters.length
    const detailsBeforeRefresh = requests.filter(url => url.includes('/wapi/zpgeek/job/detail.json')).length
    await page.getByRole('button', {name:'读取最新',exact:true}).click()
    await expect.poll(() => listParameters.length).toBe(pagesBeforeRefresh + 1)
    await expect(page.getByRole('button', {name:'停止读取',exact:true})).toHaveCount(0)
    await expectCompletedDetails(page, 1, 15000)
    expect(requests.filter(url => url.includes('/wapi/zpgeek/job/detail.json'))).toHaveLength(detailsBeforeRefresh)
    await expect(page.getByRole('article')).toContainText('2027届')
    expect(backgroundMetadataVisits).toBe(0)
    expect(context.pages().filter(tab=>tab.url().startsWith('https://www.zhipin.com/'))).toHaveLength(0)
    // Two website tabs share a browser profile. A second search must not navigate
    // the first task's BOSS page while its list request is still running.
    const otherWebsite = await context.newPage()
    await otherWebsite.goto('http://127.0.0.1:5197/applications?source=boss')
    holdList = true
    await page.getByRole('button', { name: '读取最新', exact: true }).click()
    await expect.poll(() => Boolean(releaseList)).toBe(true)
    const conflict = await otherWebsite.evaluate(() => new Promise<{ ok: boolean; error?: string }>(resolve => {
      const id = crypto.randomUUID()
      const receive = (event: MessageEvent) => {
        if (event.data?.channel !== 'knowvia-jobs-response' || event.data.id !== id) return
        window.removeEventListener('message', receive); resolve(event.data)
      }
      window.addEventListener('message', receive)
      window.postMessage({ channel: 'knowvia-jobs-request', version: 1, id, command: 'PREPARE',
        payload: { keyword: '第二个搜索任务', city: '100010000', page: 1 } }, location.origin)
    }))
    expect(conflict).toMatchObject({ ok: false, error: expect.stringContaining('另一个 Knowvia 页面正在读取') })
    holdList = false; releaseList!()
    await expect(page.getByRole('button', {name:'停止读取',exact:true})).toHaveCount(0)
    await expectCompletedDetails(page, 1)
    await otherWebsite.close()
    // Update the test-owned unpacked copy. No browser click/reload or website refresh.
    const nextVersion = manifest.version.replace(/\d+$/, (patch: string) => String(Number(patch) + 1))
    await writeFile(path.join(extension, 'manifest.json'), JSON.stringify({ ...manifest, version: nextVersion, version_name: `${nextVersion}-local` }))
    await expect.poll(async () => {
      for (const worker of context.serviceWorkers()) {
        try {
          const version = await worker.evaluate(() => (globalThis as any).chrome.runtime.getManifest().version)
          if (version === nextVersion) return version
        } catch { /* The old worker disappears during update. */ }
      }
      return ''
    }, { timeout: 35000, intervals: [1000] }).toBe(nextVersion)
    await expect(page.getByLabel('岗位或公司关键词')).toHaveValue('AI产品经理实习')
    await expect(page.getByRole('article')).toContainText('2027届')
    const replies = await page.evaluate(async () => {
      const id = crypto.randomUUID(), received: { ok: boolean; data?: { version: string } }[] = []
      const receive = (event: MessageEvent) => { if (event.data?.channel === 'knowvia-jobs-response' && event.data.id === id) received.push(event.data) }
      window.addEventListener('message', receive)
      window.postMessage({ channel: 'knowvia-jobs-request', version: 1, id, command: 'PING', payload: { busy: false } }, location.origin)
      await new Promise(resolve => setTimeout(resolve, 1500))
      window.removeEventListener('message', receive)
      return received
    })
    expect(replies).toHaveLength(1)
    expect(replies[0]).toMatchObject({ ok: true, data: { version: nextVersion } })
    listDenied = true
    const previousDetails = requests.filter(url => url.includes('/wapi/zpgeek/job/detail.json')).length
    await page.getByRole('button', { name: '读取最新', exact: true }).click()
    await expect(page.getByText('请在 BOSS 查看访问提示。', { exact: false })).toBeVisible()
    await expect(page.getByText('BOSS 访问受限，请查看平台提示', { exact: true })).toBeVisible()
    await expect(page.locator('main')).not.toContainText('业务码')
    await expect(page.locator('main')).not.toContainText('HTTP')
    expect(requests.filter(url => url.includes('/wapi/zpgeek/job/detail.json'))).toHaveLength(previousDetails)
    const dialog = page.getByRole('dialog', { name: '请前往 BOSS 完成安全验证' })
    await expect(dialog).toBeVisible()
    const searchTab = await context.newPage()
    await searchTab.goto('https://www.zhipin.com/web/geek/job')
    const challenge = await context.newPage()
    await challenge.goto('https://www.zhipin.com/web/passport/zp/security.html')
    await page.bringToFront()
    const pageCount = context.pages().length
    const requestsBeforeVerify = listParameters.length
    await dialog.getByRole('button', { name: '前往 BOSS 验证' }).click()
    await expect(dialog).toBeHidden()
    const worker = context.serviceWorkers().at(-1)!
    await expect.poll(() => worker.evaluate(async () => (await (globalThis as any).chrome.tabs.query({ active: true }))[0]?.url))
      .toBe(challenge.url())
    expect(context.pages()).toHaveLength(pageCount)
    expect(listParameters).toHaveLength(requestsBeforeVerify)
  } finally {
    await context.close()
    // Only the new test-owned temporary directory; no user browser profile is touched.
    const resolved = path.resolve(profile)
    if (path.dirname(resolved) === path.resolve(os.tmpdir()) && path.basename(resolved).startsWith('knowvia-extension-test-')) await rm(resolved, { recursive: true, force: true })
  }
})
