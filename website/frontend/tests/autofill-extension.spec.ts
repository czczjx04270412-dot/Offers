import { syntheticOfficialAgentOptions, useOfficialAgentService } from './helpers/officialAgentService'
import { expect, test, chromium, type Worker } from '@playwright/test'
import { cp, mkdtemp, readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { officialDestination, matchesOfficialDestination, autofillRequest } from '../../../ai-job-application/consumer/extension/autofill-contract.js'
import { createOfficialAutofill } from '../../../ai-job-application/consumer/extension/autofill.js'
import { addReviewedTemplate, reviewTemplate } from './helpers/applicationTemplates'

const jobId = '3c5fff11-24b7-40c8-b9fa-9252bca9f88e'
const taskId = '11111111-1111-4111-8111-111111111111'
const jobUrl = `https://app.mokahr.com/campus-recruitment/synthetic/123#/job/${jobId}`
const profile = { name: '合成小橙', phone: '13800138000', email: 'synthetic@example.test', age: '', birthDate: '',
  education: [{ id: 'edu-one', school: '合成大学', major: '金融科技', degree: '本科', startDate: '2023-09', endDate: '2027-06' }] }
const sessionId = '33333333-3333-4333-8333-333333333333'
const request = () => ({ sessionId, operationId: taskId, ownerId: 'local-resume-preview', resumeId: 'synthetic-resume', revision: 'revision-one', profile,
  jobs: [{ jobId, title: '合成实习', company: '合成企业', jobUrl }] })
const sender = { url: 'http://127.0.0.1:5197/agent-learning/chat/' + sessionId, tab: { id: 1, windowId: 2, incognito: false } }

test('官网目标绑定招聘系统、企业租户、校招、site与岗位，忽略不可信额外字段', () => {
  const target = officialDestination(jobUrl)
  expect(target.url).toBe(`https://app.mokahr.com/campus_apply/synthetic/123#/job/${jobId}/apply?pure=1`)
  expect(matchesOfficialDestination(target.url, target)).toBe(true)
  expect(matchesOfficialDestination(target.url.replace('/synthetic/', '/other/'), target)).toBe(false)
  expect(matchesOfficialDestination(target.url.replace(jobId, taskId), target)).toBe(false)
  for (const address of ['javascript:alert(1)', 'https://evil.test/', jobUrl.replace('app.mokahr.com', 'app.mokahr.com.evil.test'), jobUrl.replace('https://', 'http://'), jobUrl.replace('/123#', '/123?redirect=https://evil.test/#')]) {
    expect(() => officialDestination(address)).toThrow()
  }
  const clean = autofillRequest({ ...request(), profile: { ...profile, sourceText: 'private source', photo: 'private photo' }, script: 'arbitrary script' })
  expect(JSON.stringify(clean)).not.toContain('private')
  expect(JSON.stringify(clean)).not.toContain('arbitrary')
  expect(() => autofillRequest({ ...request(), profile: { ...profile, education: [profile.education[0], profile.education[0]] } })).toThrow()
})

function fakeBrowser() {
  const storage: Record<string, unknown> = {}
  const tabs = new Map<number, { id: number; url: string; status: string; incognito: boolean }>([[1, { id: 1, url: 'http://127.0.0.1:5197/agent-learning/chat/' + sessionId, status: 'complete', incognito: false }]])
  let nextId = 10
  const writes: unknown[] = []
  let result = { state: 'waiting_login', fields: [] }
  return {
    storage,
    tabs,
    writes,
    setResult(value: typeof result) { result = value },
    browser: {
      storage: { session: { get: async (key: string) => ({ [key]: structuredClone(storage[key]) }), set: async (value: Record<string, unknown>) => { Object.assign(storage, structuredClone(value)) } } },
      tabs: {
        get: async (id: number) => { if (!tabs.has(id)) throw new Error('missing tab'); return tabs.get(id) },
        create: async ({ url }: { url: string }) => { const tab = { id: nextId++, url, status: 'complete', incognito: false }; tabs.set(tab.id, tab); return tab },
        update: async (id: number) => { if (!tabs.has(id)) throw new Error('missing tab'); return tabs.get(id) },
      },
      scripting: { executeScript: async (input: { args: unknown[]; target?: { tabId?: number; documentIds?: string[] } }) => {
        if (typeof input.args[0] === 'string') return [{}]
        const probe = input.args[0] as { path?: string; origin?: string } | undefined
        if (probe?.path && probe.origin) {
          const tab = tabs.get(input.target?.tabId ?? 1)
          return [{ documentId: 'synthetic-document', result: tab && new URL(tab.url).pathname === probe.path &&
            new URL(tab.url).origin === probe.origin ? true : null }]
        }
        if (input.target?.documentIds) { writes.push(input.args[0]); return [{ documentId: 'synthetic-document', result: structuredClone(result) }] }
        if (typeof input.args[0] === 'object') return [{ documentId: 'synthetic-document', result: true }]
        return [{}]
      } },
    },
  }
}

test('官网中间跳转暂时无法核对时重读三次，不向未核对页面下发简历', async () => {
  let time = 0
  const fake = fakeBrowser()
  const runner = createOfficialAutofill(fake.browser, { now: () => time })
  const jobUrl = 'https://synthetic.jobs.feishu.cn/index/position/7700813619571362098/detail'
  await runner.handle('AUTOFILL_START', sender, { ...request(), jobs: [{ ...request().jobs[0], jobUrl }] })
  await runner.tick()
  const destination = [...fake.tabs.values()].find(tab => tab.id !== 1)!
  destination.url = 'https://synthetic.jobs.feishu.cn/index/login'
  const writes = fake.writes.length
  for (let attempt = 1; attempt <= 3; attempt++) {
    const status = await runner.handle('AUTOFILL_STATUS', sender, { taskId })
    expect(status.jobs[0]).toMatchObject({ state: 'waiting_form', readRetries: attempt })
    time += attempt * 1000
  }
  const failed = await runner.handle('AUTOFILL_STATUS', sender, { taskId })
  expect(failed.jobs[0]).toMatchObject({ state: 'failed', readRetries: 3 })
  expect(failed.jobs[0].message).toContain('已重试读取官网 3 次')
  expect(fake.writes).toHaveLength(writes)
})

test('Agent 批次等待官网登录时释放执行名额', async () => {
  const fake = fakeBrowser()
  const runner = createOfficialAutofill(fake.browser)
  const jobs = Array.from({ length: 11 }, (_, n) => ({ jobId: 'intern-' + n, title: '合成职位', company: '合成企业',
    jobUrl: 'https://site' + n + '.jobs.feishu.cn/index/position/7700813619571362098/detail' }))
  await runner.handle('AUTOFILL_START', sender, { ...request(), jobs })
  await runner.tick()
  for (const tab of fake.tabs.values()) if (tab.id !== 1)
    tab.url = new URL(tab.url).origin + '/index/login?redirect_path=%2Fresume%2F7700813619571362098%2Fapply'
  await expect.poll(async () => (await runner.handle('AUTOFILL_STATUS', sender, { taskId })).jobs[10].state).not.toBe('queued')
  expect(fake.tabs.size).toBe(12)
  expect((await runner.handle('AUTOFILL_STATUS', sender, { taskId })).jobs[0].state).toBe('waiting_login')
  await runner.handle('AUTOFILL_CANCEL', sender, { taskId })
})

test('旧弹窗和没有草稿授权的启动均在打开官网前被拒绝', async () => {
  const fake = fakeBrowser()
  const runner = createOfficialAutofill(fake.browser)
  fake.tabs.get(1)!.url = 'http://127.0.0.1:5197/applications'
  await expect(runner.handle('AUTOFILL_START', { ...sender, url: 'http://127.0.0.1:5197/applications' }, request())).rejects.toThrow(/任务页/)
  fake.tabs.get(1)!.url = sender.url
  fake.browser.scripting.executeScript = async () => [{ result: false }]
  await expect(runner.handle('AUTOFILL_START', sender, request())).rejects.toThrow(/会话校验失败/)
  expect(fake.tabs.size).toBe(1)
})

test('任务复用操作ID、绑定发起标签，登录等待后恢复，并清理完成资料', async () => {
  const fake = fakeBrowser()
  let now = 0
  const runner = createOfficialAutofill(fake.browser, { now: () => now })
  await runner.handle('AUTOFILL_START', sender, request())
  await runner.tick()
  expect((await runner.handle('AUTOFILL_START', sender, request())).taskId).toBe(taskId)
  expect(fake.tabs.size).toBe(2)
  await expect.poll(async () => (await runner.handle('AUTOFILL_STATUS', sender, { taskId })).jobs[0].state).toBe('waiting_login')
  fake.tabs.get(1)!.url = 'http://127.0.0.1:5197/applications'
  await expect(runner.handle('AUTOFILL_STATUS', sender, { taskId })).rejects.toThrow(/任务页/)
  fake.tabs.get(1)!.url = sender.url
  await expect(runner.handle('AUTOFILL_STATUS', { tab: { ...sender.tab, id: 2 } }, { taskId })).rejects.toThrow()
  now = 120000
  fake.setResult({ state: 'waiting_form', fields: [] })
  await expect.poll(async () => (await runner.handle('AUTOFILL_STATUS', sender, { taskId })).jobs[0].state).toBe('waiting_form')
  fake.setResult({ state: 'filled', fields: [] })
  await expect.poll(async () => (await runner.handle('AUTOFILL_STATUS', sender, { taskId })).state).toBe('finished')
  expect(JSON.stringify(fake.storage)).not.toContain(profile.email)
  expect(JSON.stringify(fake.storage)).not.toContain(profile.education[0].school)
})

test('离开企业或岗位后不传资料，过期、取消、关闭发起页与工作线程重建都可收敛', async () => {
  let time = 0
  const fake = fakeBrowser()
  let runner = createOfficialAutofill(fake.browser, { now: () => time })
  await runner.handle('AUTOFILL_START', sender, request())
  await runner.tick()
  const destination = [...fake.tabs.values()].find(tab => tab.id !== 1)!
  const before = fake.writes.length
  destination.url = destination.url.replace('/synthetic/', '/other/')
  expect((await runner.handle('AUTOFILL_STATUS', sender, { taskId })).jobs[0].state).toBe('failed')
  expect(fake.writes).toHaveLength(before)
  const another = { ...request(), operationId: '22222222-2222-4222-8222-222222222222' }
  await runner.handle('AUTOFILL_START', sender, another)
  runner = createOfficialAutofill(fake.browser, { now: () => time })
  expect(runner.busy()).toBe(true)
  expect((await runner.handle('AUTOFILL_STATUS', sender, { taskId: another.operationId })).state).toBe('running')
  time = 25 * 60 * 60000
  await runner.tick()
  expect(JSON.stringify(fake.storage)).not.toContain(profile.email)
  time = 0
  await runner.handle('AUTOFILL_START', sender, request())
  await runner.handle('AUTOFILL_CANCEL', sender, { taskId })
  expect(JSON.stringify(fake.storage)).not.toContain(profile.email)
  await runner.handle('AUTOFILL_START', sender, another)
  await runner.forget(1)
  expect(JSON.stringify(fake.storage)).not.toContain(profile.email)
})

test('取消立即向执行中的脚本发送停止信号，旧回执不会覆盖取消或恢复资料', async () => {
  const fake = fakeBrowser()
  let releaseFill: () => void = () => {}
  let signalStarted: () => void = () => {}
  const started = new Promise<void>(resolve => { signalStarted = resolve })
  const held = new Promise<void>(resolve => { releaseFill = resolve })
  let cancelSignals = 0
  fake.browser.scripting.executeScript = async input => {
    if (typeof input.args[0] === 'string') { cancelSignals++; return [{}] }
    if (input.target?.documentIds) { signalStarted(); await held; return [{ documentId: 'synthetic-document', result: { state: 'filled', fields: [] } }] }
    if (typeof input.args[0] === 'object') return [{ documentId: 'synthetic-document', result: true }]
    return [{}]
  }
  const runner = createOfficialAutofill(fake.browser)
  await runner.handle('AUTOFILL_START', sender, request())
  await runner.tick()
  await runner.tick()
  await started
  const cancel = runner.handle('AUTOFILL_CANCEL', sender, { taskId })
  await expect.poll(() => cancelSignals).toBeGreaterThan(0)
  releaseFill()
  expect((await cancel).state).toBe('cancelled')
  expect(JSON.stringify(fake.storage)).not.toContain(profile.email)
})

test('官网批次同时开启 10 个岗位，验证与慢表单期间仍可查询，空位继续派发', async () => {
  const fake = fakeBrowser()
  const runner = createOfficialAutofill(fake.browser)
  const feishuId = '7686424818195384582'
  const feishuOrigin = 'https://synthetic.jobs.feishu.cn'
  const jobs = Array.from({ length: 12 }, (_, index) => {
    const id = index === 0 ? feishuId : crypto.randomUUID()
    const url = index === 0
      ? feishuOrigin + '/index/position/' + feishuId + '/detail'
      : jobUrl.replace(jobId, id)
    return { jobId: id, title: '合成实习 ' + index, company: '合成企业', jobUrl: url }
  })
  let release: () => void = () => {}
  const hold = new Promise<void>(resolve => { release = resolve })
  const created: { id: number; active?: boolean }[] = []
  const create = fake.browser.tabs.create
  fake.browser.tabs.create = async (input: { url: string; active?: boolean }) => {
    const tab = await create(input)
    created.push({ id: tab.id, active: input.active })
    if (tab.url.startsWith(feishuOrigin))
      tab.url = feishuOrigin + '/index/login?redirect_path=' + encodeURIComponent('/resume/' + feishuId + '/apply')
    return tab
  }
  const pending = new Set<number>()
  const fillCounts = new Map<number, number>()
  let peak = 0
  const execute = fake.browser.scripting.executeScript
  fake.browser.scripting.executeScript = async (input: Parameters<typeof execute>[0] & { target?: { tabId?: number } }) => {
    if (!input.target?.documentIds || typeof input.args[0] === 'string') return execute(input)
    const id = input.target.tabId!
    fillCounts.set(id, (fillCounts.get(id) ?? 0) + 1)
    pending.add(id)
    peak = Math.max(peak, pending.size)
    await hold
    pending.delete(id)
    return [{ documentId: 'synthetic-document', result: { state: 'filled', fields: [] } }]
  }
  const status = () => runner.handle('AUTOFILL_STATUS', sender, { taskId })
  try {
    await runner.handle('AUTOFILL_START', sender, { ...request(), jobs })
    await runner.tick()
    const first = await status()
    expect(first.jobs[0].state).toBe('waiting_login')
    expect(first.jobs.slice(1, 10).map(job => job.state)).toEqual(Array(9).fill('filling'))
    expect(first.jobs[11].state).toBe('queued')
    expect(created.length).toBeLessThanOrEqual(11)
    expect(created.every(tab => tab.active === false)).toBe(true)
    await status()
    await expect.poll(async () => { await status(); return pending.size }).toBe(10)
    expect(created).toHaveLength(11)
    expect(fillCounts.size).toBe(10)
    expect([...fillCounts.values()].every(count => count === 1)).toBe(true)
    const verifying = [...fake.tabs.values()].find(tab => tab.url.startsWith(feishuOrigin))!
    expect(fillCounts.has(verifying.id)).toBe(false)
    verifying.url = officialDestination(jobs[0].jobUrl).url
    const atCapacity = await status()
    expect(atCapacity.jobs.filter(job => job.state === 'opening' || job.state === 'filling')).toHaveLength(10)
    expect(atCapacity.jobs[0].state).toBe('waiting_login')
    expect(atCapacity.jobs[0].waitingForSlot).toBe(true)
    expect(atCapacity.jobs[11].state).toBe('queued')
    expect(fillCounts.has(verifying.id)).toBe(false)
    release()
    await expect.poll(async () => (await status()).state).toBe('finished')
    expect((await status()).jobs[0].waitingForSlot).toBeUndefined()
    expect(created).toHaveLength(12)
    expect(peak).toBeLessThanOrEqual(10)
    expect([...fillCounts.values()].every(count => count === 1)).toBe(true)
    expect(JSON.stringify(fake.storage)).not.toContain(profile.email)
  } finally {
    release()
  }
})

test('真实扩展从官网一键开始、填写回读、提示未知必填项，资料变更停止待登录任务', async () => {
  test.setTimeout(120000)
  const temp = await mkdtemp(path.join(os.tmpdir(), 'knowvia-official-autofill-'))
  const extension = path.join(temp, 'extension')
  await cp(path.resolve(import.meta.dirname, '../../../ai-job-application/consumer/extension'), extension, { recursive: true })
  const context = await chromium.launchPersistentContext(path.join(temp, 'browser'), {
    headless: true, channel: 'msedge', ignoreDefaultArgs: ['--disable-extensions'],
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, '--host-resolver-rules=MAP app.mokahr.com ~NOTFOUND'],
  })
  try {
    await useOfficialAgentService(context, syntheticOfficialAgentOptions)
    const manifest = JSON.parse(await readFile(path.join(extension, 'manifest.json'), 'utf8'))
    expect(manifest.host_permissions).toContain('https://app.mokahr.com/*')
    expect(manifest.host_permissions).not.toContain('<all_urls>')
    const fixture = await readFile(path.join(import.meta.dirname, 'fixtures/moka-application.html'), 'utf8')
    let login = false
    let outbound = 0
    await context.route('https://app.mokahr.com/**', route => {
      if (route.request().method() !== 'GET') outbound++
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: login
        ? '<div role="dialog"><h2>登录</h2><input placeholder="请输入手机号"><input type="password"></div>' : fixture })
    })
    async function attachFixtureBeforeNavigation(worker: Worker) {
      await worker.evaluate(() => {
        const create = chrome.tabs.create.bind(chrome.tabs)
        chrome.tabs.create = ((options: chrome.tabs.CreateProperties) => create(
          options.url?.startsWith('https://app.mokahr.com/') ? { ...options, url: 'about:blank' } : options,
        )) as typeof chrome.tabs.create
      })
    }
    let sw = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker')
    await attachFixtureBeforeNavigation(sw)
    const summary = { id: jobId, sourceId: 'synthetic', sourceKind: 'enterprise', title: '合成实习', company: '合成企业', employmentType: 'internship', recruitmentChannel: 'campus', locationRaw: '深圳', cityCodes: [], educationRaw: '本科', minimumDegree: 'bachelor', salaryRaw: null, salary: null, publishedAt: null, deadlineAt: null, sourceUpdatedAt: null, recruitmentStatus: 'open', lastVerifiedAt: null }
    await context.route('**/api/catalog/v1/jobs**', route => route.fulfill({ json: new URL(route.request().url()).pathname.endsWith('/jobs')
      ? { items: [summary], total: 1, page: 1, pageSize: 20 }
      : { item: { ...summary, responsibilities: null, requirements: null, applicationInstructions: null,
        sourceUrl: jobUrl, detailUrl: jobUrl, applyUrl: null, applicationMethod: 'web_form' } } }))
    const filename = '自动填写合成模板.docx'
    const page = await context.newPage()
    await page.goto('http://127.0.0.1:5197/workspace/resumes')
    const templateId = await addReviewedTemplate(page, filename, profile)
    await page.goto('http://127.0.0.1:5197/applications?source=catalog')
    await expect(page.getByLabel('填写简历')).toHaveValue(templateId)
    await expect(page.getByRole('button', { name: '一键投递', exact: true })).toBeEnabled()
    await page.getByRole('table').getByRole('checkbox', { name: '全选本页岗位', exact: true }).check()
    const destinationCreated = context.waitForEvent('page')
    await page.getByRole('button', { name: '一键投递', exact: true }).click()
    const application = await destinationCreated
    // Chromium may create the tab before Playwright attaches its route. The ATS
    // host is blocked in DNS; after attachment the synthetic route serves it.
    await application.goto(officialDestination(jobUrl).url)
    try { await expect(page.getByLabel('官网填写进度')).toContainText(/已填写/) }
    catch (error) {
      console.log('Synthetic destination diagnostics', await Promise.all(context.pages().filter(item => item.url().startsWith('https://app.mokahr.com/')).map(async item => ({
        url: item.url(), structure: await item.evaluate(() => ({ title: document.title, sections: document.querySelectorAll('[data-nav-id]').length, body: document.body?.innerText.slice(0, 200) })),
      }))))
      throw error
    }
    expect(application).toBeTruthy()
    await expect(application.getByPlaceholder('请输入姓名', { exact: true })).toHaveValue(profile.name)
    await expect(application.getByPlaceholder('请输入邮箱', { exact: true })).toHaveValue(profile.email)
    await expect(application.getByPlaceholder('请输入就读学校')).toHaveValue(profile.education[0].school)
    await expect(application.getByPlaceholder('请输入专业名称')).toHaveValue(profile.education[0].major)
    expect(outbound).toBe(0)
    await page.getByRole('button', { name: '停止后续处理', exact: true }).click()
    const stored = await sw.evaluate(async () => JSON.stringify(await chrome.storage.session.get(null)))
    expect(stored).not.toContain(profile.email)
    expect(stored).not.toContain(profile.education[0].school)
    await page.setViewportSize({ width: 390, height: 844 })
    await page.screenshot({ path: test.info().outputPath('official-task-mobile.png'), fullPage: true })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await page.setViewportSize({ width: 1440, height: 1050 })
    await page.getByRole('link', { name: '返回岗位列表' }).click()
    await page.getByRole('table').getByRole('checkbox', { name: '全选本页岗位', exact: true }).check()
    login = true
    const loginCreated = context.waitForEvent('page')
    await page.getByRole('button', { name: '一键投递', exact: true }).click()
    const loginPage = await loginCreated
    await loginPage.goto(officialDestination(jobUrl).url)
    await expect(page.getByLabel('官网填写进度')).toContainText('完成登录或验证')
    const cdp = await context.newCDPSession(page)
    const versions = new Map<string, { versionId: string; scriptURL: string; runningStatus: string }>()
    cdp.on('ServiceWorker.workerVersionUpdated', event => event.versions.forEach(version => versions.set(version.versionId, version)))
    await cdp.send('ServiceWorker.enable')
    await expect.poll(() => [...versions.values()].find(version => version.scriptURL === sw.url())?.versionId).toBeTruthy()
    const workerVersion = [...versions.values()].find(version => version.scriptURL === sw.url())!
    await cdp.send('ServiceWorker.stopWorker', { versionId: workerVersion.versionId })
    await cdp.send('ServiceWorker.startWorker', { scopeURL: new URL('/', sw.url()).href })
    await expect.poll(async () => {
      for (const candidate of context.serviceWorkers()) {
        try { if (await candidate.evaluate(version => chrome.runtime.getManifest().version === version, manifest.version)) { sw = candidate; return true } }
        catch { /* Wait for the restarted worker execution context. */ }
      }
      return false
    }).toBe(true)
    await expect.poll(() => sw.evaluate(async () => {
      const values = Object.values(await chrome.storage.session.get(null)).flat() as { state: string; profile?: unknown }[]
      return values.some(task => task.state === 'running' && Boolean(task.profile))
    })).toBe(true)
    await cdp.detach()
    await attachFixtureBeforeNavigation(sw)
    await page.getByRole('button', { name: '停止后续处理', exact: true }).click()
    await expect(page.getByLabel('官网填写进度')).toContainText('填写已取消。')
    await expect(page.getByLabel('官网填写进度')).toContainText('填写已取消。')
    await page.getByRole('link', { name: '返回岗位列表' }).click()
    await page.getByRole('table').getByRole('checkbox', { name: '全选本页岗位', exact: true }).check()
    const thirdCreated = context.waitForEvent('page')
    await page.getByRole('button', { name: '一键投递', exact: true }).click()
    const third = await thirdCreated
    await third.goto(officialDestination(jobUrl).url)
    await expect(page.getByLabel('官网填写进度')).toContainText('完成登录或验证')
    const review = await context.newPage()
    await review.goto('http://127.0.0.1:5197/workspace/resumes')
    await reviewTemplate(review, filename, { ...profile, name: '变更后的合成姓名' })
    await review.close()
    await expect(page.getByLabel('官网填写进度')).toContainText(/已变更|取消/)
    await expect.poll(() => sw.evaluate(async () => JSON.stringify(await chrome.storage.session.get(null)))).not.toContain(profile.email)
  } finally {
    await context.close()
    await rm(temp, { recursive: true, force: true })
  }
})

test('连接期间任务页保留岗位，验证提示与跳过操作在同一岗位卡中', async ({ page }) => {
  await useOfficialAgentService(page.context())
  await page.clock.install()
  await page.goto('/workspace/resumes')
  await addReviewedTemplate(page, '合成模板.docx', profile)
  await page.addInitScript(() => {
    const win = window as unknown as { releaseAutofillPing?: () => void; autofillCommands: string[]; skippedJob?: string[]; observedMessage?: string }
    const id = '3c5fff11-24b7-40c8-b9fa-9252bca9f88e'
    win.autofillCommands = []
    window.addEventListener('message', event => {
      const request = event.data
      if (request?.channel !== 'knowvia-jobs-request') return
      win.autofillCommands.push(request.command)
      const reply = (data: unknown) => window.postMessage({ channel: 'knowvia-jobs-response', version: 1, id: request.id, ok: true, data }, location.origin)
      if (request.command === 'PING') { win.releaseAutofillPing = () => reply({ official_autofill: true, official_agent_session: true, official_agent_navigation: true, official_background_agent: true, official_autofill_systems: ['moka', 'feishu', 'beisen'] }); return }
      if (request.command === 'AUTOFILL_RESPOND' && request.payload.action === 'skip_job') {
        win.skippedJob = [request.payload.jobId, request.payload.promptId]
      }
      if (request.command === 'AUTOFILL_START') {
        // The worker accepted this operation, but the page refreshes before its response arrives.
        sessionStorage.setItem('synthetic-start-count', String(Number(sessionStorage.getItem('synthetic-start-count')) + 1))
        return
      }
      if (['AUTOFILL_STATUS', 'AUTOFILL_RESPOND'].includes(request.command)) reply({
        taskId: request.payload.operationId || request.payload.taskId, state: win.skippedJob ? 'finished' : 'running',
        backgroundAgent: true, version: win.skippedJob ? 2 : 1,
        jobs: [{ jobId: id, title: '合成实习', company: '合成企业',
          state: win.skippedJob ? 'cancelled' : 'waiting_login', message: win.skippedJob ? '已跳过此岗位。' : win.observedMessage || '等待官网验证。',
          fields: [], ...(!win.skippedJob && { prompt: { id: 'synthetic-verification', origin: 'https://app.mokahr.com', label: '验证码',
            kind: 'verification', stage: 'challenge', canVerify: false, canRequestCode: false } }) }],
      })
    })
  })
  const summary = { id: jobId, sourceId: 'synthetic', sourceKind: 'enterprise', title: '合成实习', company: '合成企业', employmentType: 'internship', recruitmentChannel: 'campus', locationRaw: '深圳', cityCodes: [], educationRaw: '本科', minimumDegree: 'bachelor', salaryRaw: null, salary: null, publishedAt: null, deadlineAt: null, sourceUpdatedAt: null, recruitmentStatus: 'open', lastVerifiedAt: null }
  await page.route('**/api/catalog/v1/jobs**', route => route.fulfill({ json: new URL(route.request().url()).pathname.endsWith('/jobs')
    ? { items: [summary], total: 1, page: 1, pageSize: 20 }
    : { item: { ...summary, responsibilities: null, requirements: null, applicationInstructions: null,
      sourceUrl: jobUrl, detailUrl: jobUrl, applyUrl: null, applicationMethod: 'web_form' } } }))
  await page.goto('/applications?source=catalog')
  await page.getByRole('table').getByRole('checkbox', { name: '全选本页岗位', exact: true }).check()
  await page.getByRole('button', { name: '一键投递', exact: true }).click()
  await expect(page.getByLabel('官网填写进度')).toContainText('正在连接浏览器助手')
  await expect.poll(() => page.evaluate(() => (window as unknown as { autofillCommands: string[] }).autofillCommands)).toContain('PING')
  await expect(page).toHaveURL(/\/agent-learning\/chat\//)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.evaluate(() => (window as unknown as { releaseAutofillPing: () => void }).releaseAutofillPing())
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem('synthetic-start-count'))).toBe('1')
  await page.reload()
  const card = page.getByLabel('本次投递岗位').getByRole('listitem').first()
  await expect(card).toContainText('请前往官网完成安全验证。')
  await expect(card.getByRole('button', { name: '提交验证码' })).toHaveCount(0)
  await page.evaluate(() => { (window as unknown as { observedMessage: string }).observedMessage = '合成定时回读。' })
  await expect(card).toContainText('合成定时回读。')
  await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now() + 100)))
  const statusReads = () => page.evaluate(() =>
    (window as unknown as { autofillCommands: string[] }).autofillCommands.filter(command => command === 'AUTOFILL_STATUS').length)
  const reads = await statusReads()
  const notify = (otherTask: boolean) => page.evaluate(other => {
    const { taskId } = JSON.parse(sessionStorage.getItem('knowvia-official-autofill-task')!)
    const win = window as unknown as { observedMessage: string }
    win.observedMessage = '合成事件回读。'
    for (let i = 0; i < 40; i++)
      window.dispatchEvent(new CustomEvent('knowvia-application-progress', { detail: { taskId: other ? 'other-task' : taskId } }))
  }, otherTask)
  await notify(true)
  await page.clock.fastForward(400)
  expect(await statusReads()).toBe(reads)
  await notify(false)
  await page.clock.fastForward(400)
  await expect(card).toContainText('合成事件回读。')
  expect(await statusReads()).toBe(reads + 1)
  await page.clock.resume()
  await card.getByRole('button', { name: '跳过该岗位' }).click()
  await expect(card).toContainText('已跳过此岗位。')
  expect(await page.evaluate(() => (window as unknown as { skippedJob: string[] }).skippedJob)).toEqual([jobId, jobId])
  expect(await page.evaluate(() => sessionStorage.getItem('synthetic-start-count'))).toBe('1')
})

for (const source of ['all', 'catalog']) {
  test(`五份简历初始空选择可以点击并获得指引，明确选中后直接发起填写 ${source}`, async ({ page }) => {
    await useOfficialAgentService(page.context())
  await page.goto('/workspace/resumes')
    const ids: string[] = []
    for (let index = 0; index < 5; index++)
      ids.push(await addReviewedTemplate(page, `合成模板 ${index}.docx`, { name: `合成人员${index}` }))
    await page.addInitScript(() => {
      const win = window as unknown as { autofillRequests: { command: string; payload: unknown }[]; rejectAutofillStart?: boolean; legacyExtension?: boolean }
      win.autofillRequests = []
      window.addEventListener('message', event => {
        const request = event.data
        if (request?.channel !== 'knowvia-jobs-request') return
        const started = win.autofillRequests.some(item => item.command === 'AUTOFILL_START')
        win.autofillRequests.push({ command: request.command, payload: request.payload })
        if (request.command === 'AUTOFILL_START' && win.rejectAutofillStart) {
          win.rejectAutofillStart = false
          window.postMessage({ channel: 'knowvia-jobs-response', version: 1, id: request.id, ok: false,
            error: '请在对应的 Agent 投递任务页确认开始。' }, location.origin)
          return
        }
        if (request.command === 'AUTOFILL_STATUS' && !started) {
          window.postMessage({ channel: 'knowvia-jobs-response', version: 1, id: request.id, ok: false,
            error: '填写任务已结束或属于其他页面，请重新发起。' }, location.origin)
          return
        }
        const data = request.command === 'PING' ? { official_autofill: true, official_agent_session: true, official_agent_navigation: true, official_background_agent: !win.legacyExtension, official_autofill_systems: ['moka', 'feishu', 'beisen'] } : {
          taskId: request.payload.operationId || request.payload.taskId, state: 'finished', version: 1,
          jobs: [{ jobId: '3c5fff11-24b7-40c8-b9fa-9252bca9f88e', title: '合成实习', company: '合成企业', state: 'filled', message: '合成填写已完成。', fields: [] }],
        }
        window.postMessage({ channel: 'knowvia-jobs-response', version: 1, id: request.id, ok: true, data }, location.origin)
      })
    })
    const summary = { id: jobId, sourceId: 'synthetic', sourceKind: 'enterprise', title: '合成实习', company: '合成企业', employmentType: 'internship', recruitmentChannel: 'campus', locationRaw: '深圳', cityCodes: [], educationRaw: '本科', minimumDegree: 'bachelor', salaryRaw: null, salary: null, publishedAt: null, deadlineAt: null, sourceUpdatedAt: null, recruitmentStatus: 'open', lastVerifiedAt: null }
    await page.route('**/api/catalog/v1/jobs**', route => route.fulfill({ json: new URL(route.request().url()).pathname.endsWith('/jobs')
      ? { items: [summary], total: 1, page: 1, pageSize: 20 }
      : { item: { ...summary, responsibilities: null, requirements: null, applicationInstructions: null,
        sourceUrl: jobUrl, detailUrl: jobUrl, applyUrl: null, applicationMethod: 'web_form' } } }))
    await page.goto(`/applications?source=${source}`)
    const button = page.getByRole('button', { name: '一键投递', exact: true })
    const resume = page.getByLabel('填写简历')
    await expect(button).toBeEnabled()
    await expect(resume).toHaveValue('')
    await expect(resume.locator('option')).toHaveCount(6)
    await button.click()
    await expect(page.getByRole('status')).toContainText('请先勾选要投递的岗位')
    const selected = page.getByRole('table').getByRole('checkbox', { name: '选择 合成企业 · 合成实习', exact: true })
    await selected.check()
    await button.click()
    await expect(page.getByRole('status')).toContainText('请选择一份用于填写的简历')
    await expect(resume).toBeFocused()
    expect(await page.evaluate(() => (window as unknown as { autofillRequests: unknown[] }).autofillRequests.filter(request => (request as { command: string }).command === 'AUTOFILL_START'))).toEqual([])
    await resume.selectOption(ids[3])
    if (source === 'catalog') await page.evaluate(() => { (window as unknown as { rejectAutofillStart: boolean }).rejectAutofillStart = true })
    const creation = page.waitForResponse(response => response.url().endsWith('/official-applications') && response.request().method() === 'POST')
    await button.click()
    const { operationId, ownerId, resumeId, resumeRevision } = await (await creation).json()
    await expect(page.getByLabel('官网填写进度')).toContainText('合成企业 · 合成实习')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    if (source === 'catalog') {
      await expect(page.getByRole('alert')).toContainText('请在对应的 Agent 投递任务页确认开始。')
      await expect(page.getByRole('button', { name: '重试启动', exact: true })).toBeEnabled()
      // Reopening an unstarted draft, even with a stale browser binding, cannot replay the selection.
      await page.evaluate(binding => sessionStorage.setItem('knowvia-official-autofill-task', JSON.stringify(binding)),
        { taskId: operationId, ownerId, resumeId, revision: resumeRevision })
      await page.reload()
      await expect(page.getByRole('alert').filter({ hasText: '已保存这次选择' })).toBeVisible()
      expect(await page.evaluate(() => sessionStorage.getItem('knowvia-official-autofill-task'))).toBeNull()
      expect(await page.evaluate(() => (window as unknown as { autofillRequests: { command: string }[] }).autofillRequests.filter(request => request.command === 'AUTOFILL_START'))).toHaveLength(0)
      await page.evaluate(() => { (window as unknown as { legacyExtension: boolean }).legacyExtension = true })
      await page.getByRole('button', { name: '开始填写', exact: true }).click()
      await expect(page.getByRole('alert')).toContainText('支持后台投递任务')
      expect(await page.evaluate(() => (window as unknown as { autofillRequests: { command: string }[] }).autofillRequests.filter(request => request.command === 'AUTOFILL_START'))).toHaveLength(0)
      await page.evaluate(() => { (window as unknown as { legacyExtension: boolean }).legacyExtension = false })
      await page.getByRole('button', { name: '重试启动', exact: true }).click()
    }
    await expect(page.getByLabel('官网填写进度')).toContainText('合成填写已完成。')
    const starts = await page.evaluate(() => (window as unknown as { autofillRequests: { command: string; payload: unknown }[] }).autofillRequests.filter(request => request.command === 'AUTOFILL_START'))
    expect(starts).toHaveLength(1)
    expect(starts.at(-1)?.payload).toMatchObject({ operationId, backgroundAgent: true, resumeId: ids[3], profile: { name: '合成人员3' }, jobs: [{ jobId }] })
    if (source === 'catalog') {
      await page.reload()
      await expect(page.getByRole('alert').filter({ hasText: '已保留岗位进度' })).toBeVisible()
      await expect(page.getByRole('button', { name: '开始填写', exact: true })).toHaveCount(0)
      expect(await page.evaluate(() => (window as unknown as { autofillRequests: { command: string }[] }).autofillRequests.filter(request => request.command === 'AUTOFILL_START'))).toHaveLength(0)
    }
    await page.getByRole('link', { name: '返回岗位列表' }).click()
    await expect(selected).not.toBeChecked()
    await expect(selected).toBeVisible()
    await expect(button).toBeEnabled()
    await page.setViewportSize({ width: 390, height: 844 })
    await expect(page.getByRole('article').getByRole('checkbox')).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  })
}
