import { expect, test, chromium } from '@playwright/test'
import { cp, mkdtemp, readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { officialDestination, matchesOfficialDestination, autofillRequest } from '../../../ai-job-application/consumer/extension/autofill-contract.js'
import { createOfficialAutofill } from '../../../ai-job-application/consumer/extension/autofill.js'
import { DEFAULT_RESUME_DATA } from '../../../ai-resume-optimization/src/types/resume'

const jobId = '3c5fff11-24b7-40c8-b9fa-9252bca9f88e'
const taskId = '11111111-1111-4111-8111-111111111111'
const jobUrl = `https://app.mokahr.com/campus-recruitment/synthetic/123#/job/${jobId}`
const profile = { name: '合成小橙', phone: '13800138000', email: 'synthetic@example.test', age: '', birthDate: '',
  education: [{ id: 'edu-one', school: '合成大学', major: '金融科技', degree: '本科', startDate: '2023-09', endDate: '2027-06' }] }
const request = () => ({ operationId: taskId, ownerId: 'local-resume-preview', resumeId: 'synthetic-resume', revision: 'revision-one', profile,
  jobs: [{ jobId, title: '合成实习', company: '合成企业', jobUrl }] })
const sender = { url: 'http://127.0.0.1:5197/applications', tab: { id: 1, windowId: 2, incognito: false } }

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
  const tabs = new Map<number, { id: number; url: string; status: string; incognito: boolean }>([[1, { id: 1, url: 'http://127.0.0.1:5197/applications', status: 'complete', incognito: false }]])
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
      scripting: { executeScript: async (input: { args: unknown[]; target?: { documentIds?: string[] } }) => {
        if (typeof input.args[0] === 'string') return [{}]
        if (input.target?.documentIds) { writes.push(input.args[0]); return [{ documentId: 'synthetic-document', result: structuredClone(result) }] }
        if (typeof input.args[0] === 'object') return [{ documentId: 'synthetic-document', result: true }]
        return [{}]
      } },
    },
  }
}

test('任务复用操作ID、绑定发起标签，登录等待后恢复，并清理完成资料', async () => {
  const fake = fakeBrowser()
  let now = 0
  const runner = createOfficialAutofill(fake.browser, { now: () => now })
  await runner.handle('AUTOFILL_START', sender, request())
  await runner.tick()
  expect((await runner.handle('AUTOFILL_START', sender, request())).taskId).toBe(taskId)
  expect(fake.tabs.size).toBe(2)
  expect((await runner.handle('AUTOFILL_STATUS', sender, { taskId })).jobs[0].state).toBe('waiting_login')
  await expect(runner.handle('AUTOFILL_STATUS', { tab: { ...sender.tab, id: 2 } }, { taskId })).rejects.toThrow()
  now = 120000
  fake.setResult({ state: 'waiting_form', fields: [] })
  expect((await runner.handle('AUTOFILL_STATUS', sender, { taskId })).jobs[0].state).toBe('waiting_form')
  fake.setResult({ state: 'filled', fields: [] })
  expect((await runner.handle('AUTOFILL_STATUS', sender, { taskId })).state).toBe('finished')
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
  time = 21 * 60000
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
  const filling = runner.tick()
  await started
  const cancel = runner.handle('AUTOFILL_CANCEL', sender, { taskId })
  await expect.poll(() => cancelSignals).toBeGreaterThan(0)
  releaseFill()
  await filling
  expect((await cancel).state).toBe('cancelled')
  expect(JSON.stringify(fake.storage)).not.toContain(profile.email)
})

test('真实扩展从官网一键开始、填写回读、提示未知必填项，资料变更停止待登录任务', async () => {
  test.setTimeout(120000)
  const temp = await mkdtemp(path.join(os.tmpdir(), 'knowvia-official-autofill-'))
  const extension = path.join(temp, 'extension')
  await cp(path.resolve(import.meta.dirname, '../../../ai-job-application/consumer/extension'), extension, { recursive: true })
  const context = await chromium.launchPersistentContext(path.join(temp, 'browser'), {
    headless: true, channel: 'msedge', ignoreDefaultArgs: ['--disable-extensions'],
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  })
  try {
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
    const resume = { ...structuredClone(DEFAULT_RESUME_DATA), id: 'synthetic-resume', title: '自动填写合成模板', templateId: 'template-1',
      createdAt: '2026-11-11', updatedAt: '2026-11-11', basic: { ...structuredClone(DEFAULT_RESUME_DATA.basic), ...profile }, education: profile.education }
    await context.addInitScript(value => {
      if (location.hostname === '127.0.0.1') localStorage.setItem('zhitu_resumes_local-resume-preview', JSON.stringify([value]))
    }, resume)
    const summary = { id: jobId, sourceId: 'synthetic', sourceKind: 'enterprise', title: '合成实习', company: '合成企业', employmentType: 'internship', recruitmentChannel: 'campus', locationRaw: '深圳', cityCodes: [], educationRaw: '本科', minimumDegree: 'bachelor', salaryRaw: null, salary: null, publishedAt: null, deadlineAt: null, sourceUpdatedAt: null, recruitmentStatus: 'open', lastVerifiedAt: null }
    await context.route('**/api/catalog/v1/jobs**', route => route.fulfill({ json: new URL(route.request().url()).pathname.endsWith('/jobs')
      ? { items: [summary], total: 1, page: 1, pageSize: 20 }
      : { item: { ...summary, responsibilities: null, requirements: null, applicationInstructions: null,
        sourceUrl: jobUrl, detailUrl: jobUrl, applyUrl: null, applicationMethod: 'web_form' } } }))
    const page = await context.newPage()
    await page.goto('http://127.0.0.1:5197/applications?source=catalog')
    await expect(page.getByLabel('填写简历')).toHaveValue('synthetic-resume')
    await expect(page.getByRole('button', { name: '一键投递', exact: true })).toBeEnabled()
    await page.getByRole('table').getByRole('checkbox', { name: '全选本页岗位', exact: true }).check()
    const destinationCreated = context.waitForEvent('page')
    await page.getByRole('button', { name: '一键投递', exact: true }).click()
    const application = await destinationCreated
    // Extension-created tabs can start navigation before Playwright attaches its routing session.
    // Reload the controlled fixture after attachment, keeping the same official URL and document lifecycle.
    await application.waitForLoadState('domcontentloaded')
    await application.reload()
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
    let sw = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker')
    const stored = await sw.evaluate(async () => JSON.stringify(await chrome.storage.session.get(null)))
    expect(stored).not.toContain(profile.email)
    expect(stored).not.toContain(profile.education[0].school)
    await page.setViewportSize({ width: 390, height: 844 })
    await page.screenshot({ path: 'D:/knownai/outputs/official-autofill-2026-11-11/mobile.png', fullPage: true })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    login = true
    const loginCreated = context.waitForEvent('page')
    await page.getByRole('button', { name: '一键投递', exact: true }).click()
    const loginPage = await loginCreated
    await loginPage.waitForLoadState('domcontentloaded')
    await loginPage.reload()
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
    await page.getByRole('button', { name: '停止填写', exact: true }).click()
    await expect(page.getByRole('status')).toContainText('填写已取消。')
    await page.waitForTimeout(1800)
    await expect(page.getByRole('status')).toContainText('填写已取消。')
    await expect(page.getByLabel('官网填写进度')).toContainText('填写已取消。')
    const thirdCreated = context.waitForEvent('page')
    await page.getByRole('button', { name: '一键投递', exact: true }).click()
    const third = await thirdCreated
    await third.waitForLoadState('domcontentloaded')
    await third.reload()
    await expect(page.getByLabel('官网填写进度')).toContainText('完成登录或验证')
    await page.evaluate(async () => {
      const store = (await import('/src/shared/store/index.ts')).default
      store.dispatch({ type: 'resume/setActiveResume', payload: 'synthetic-resume' })
      store.dispatch({ type: 'resume/updateBasicInfo', payload: { name: '变更后的合成姓名' } })
    })
    await expect(page.getByRole('status')).toContainText(/已变更|取消/)
    expect(await sw.evaluate(async () => JSON.stringify(await chrome.storage.session.get(null)))).not.toContain(profile.email)
  } finally {
    await context.close()
    await rm(temp, { recursive: true, force: true })
  }
})

test('发起填写的连接等待期间调整筛选，启动回执仍展示在当前页面', async ({ page }) => {
  const resume = { ...structuredClone(DEFAULT_RESUME_DATA), id: 'synthetic-resume', title: '合成模板', createdAt: '2026-11-11', updatedAt: '2026-11-11' }
  await page.addInitScript(value => {
    localStorage.setItem('zhitu_resumes_local-resume-preview', JSON.stringify([value]))
    const win = window as unknown as { releaseAutofillPing?: () => void; autofillCommands: string[] }
    win.autofillCommands = []
    window.addEventListener('message', event => {
      const request = event.data
      if (request?.channel !== 'knowvia-jobs-request') return
      win.autofillCommands.push(request.command)
      const reply = (data: unknown) => window.postMessage({ channel: 'knowvia-jobs-response', version: 1, id: request.id, ok: true, data }, location.origin)
      if (request.command === 'PING') { win.releaseAutofillPing = () => reply({ official_autofill: true }); return }
      if (request.command === 'AUTOFILL_START' || request.command === 'AUTOFILL_STATUS') reply({
        taskId: request.payload.operationId || request.payload.taskId, state: 'finished',
        jobs: [{ jobId: '3c5fff11-24b7-40c8-b9fa-9252bca9f88e', title: '合成实习', company: '合成企业', state: 'needs_attention', message: '合成填写已结束。', fields: [] }],
      })
    })
  }, resume)
  const summary = { id: jobId, sourceId: 'synthetic', sourceKind: 'enterprise', title: '合成实习', company: '合成企业', employmentType: 'internship', recruitmentChannel: 'campus', locationRaw: '深圳', cityCodes: [], educationRaw: '本科', minimumDegree: 'bachelor', salaryRaw: null, salary: null, publishedAt: null, deadlineAt: null, sourceUpdatedAt: null, recruitmentStatus: 'open', lastVerifiedAt: null }
  await page.route('**/api/catalog/v1/jobs**', route => route.fulfill({ json: new URL(route.request().url()).pathname.endsWith('/jobs')
    ? { items: [summary], total: 1, page: 1, pageSize: 20 }
    : { item: { ...summary, responsibilities: null, requirements: null, applicationInstructions: null,
      sourceUrl: jobUrl, detailUrl: jobUrl, applyUrl: null, applicationMethod: 'web_form' } } }))
  await page.goto('/applications?source=catalog')
  await page.getByRole('table').getByRole('checkbox', { name: '全选本页岗位', exact: true }).check()
  await page.getByRole('button', { name: '一键投递', exact: true }).click()
  await expect.poll(() => page.evaluate(() => (window as unknown as { autofillCommands: string[] }).autofillCommands)).toContain('PING')
  await page.getByRole('combobox', { name: '招聘渠道', exact: true }).selectOption('social')
  await expect(page.getByRole('button', { name: '清空选择', exact: true })).toHaveCount(0)
  await page.evaluate(() => (window as unknown as { releaseAutofillPing: () => void }).releaseAutofillPing())
  await expect(page.getByLabel('官网填写进度')).toContainText('合成填写已结束。')
})

for (const source of ['all', 'catalog']) {
  test(`五份简历初始空选择可以点击并获得指引，明确选中后直接发起填写 ${source}`, async ({ page }) => {
    const resumes = Array.from({ length: 5 }, (_, index) => ({
      ...structuredClone(DEFAULT_RESUME_DATA), id: `synthetic-resume-${index}`, title: `合成模板 ${index}`,
      createdAt: '2026-11-11', updatedAt: '2026-11-11',
      basic: { ...structuredClone(DEFAULT_RESUME_DATA.basic), name: `合成人员${index}` },
    }))
    await page.addInitScript(values => {
      localStorage.setItem('zhitu_resumes_local-resume-preview', JSON.stringify(values))
      const win = window as unknown as { autofillRequests: { command: string; payload: unknown }[] }
      win.autofillRequests = []
      window.addEventListener('message', event => {
        const request = event.data
        if (request?.channel !== 'knowvia-jobs-request') return
        win.autofillRequests.push({ command: request.command, payload: request.payload })
        const data = request.command === 'PING' ? { official_autofill: true } : {
          taskId: request.payload.operationId || request.payload.taskId, state: 'finished',
          jobs: [{ jobId: '3c5fff11-24b7-40c8-b9fa-9252bca9f88e', title: '合成实习', company: '合成企业', state: 'filled', message: '合成填写已完成。', fields: [] }],
        }
        window.postMessage({ channel: 'knowvia-jobs-response', version: 1, id: request.id, ok: true, data }, location.origin)
      })
    }, resumes)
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
    expect(await page.evaluate(() => (window as unknown as { autofillRequests: unknown[] }).autofillRequests)).toEqual([])
    await resume.selectOption('synthetic-resume-3')
    await button.click()
    await expect(page.getByLabel('官网填写进度')).toContainText('合成填写已完成。')
    const starts = await page.evaluate(() => (window as unknown as { autofillRequests: { command: string; payload: unknown }[] }).autofillRequests.filter(request => request.command === 'AUTOFILL_START'))
    expect(starts).toHaveLength(1)
    expect(starts[0].payload).toMatchObject({ resumeId: 'synthetic-resume-3', profile: { name: '合成人员3' }, jobs: [{ jobId }] })
    await page.getByRole('button', { name: '清空选择', exact: true }).click()
    await expect(selected).not.toBeChecked()
    await expect(selected).toBeVisible()
    await expect(button).toBeEnabled()
    await page.setViewportSize({ width: 390, height: 844 })
    await expect(page.getByRole('article').getByRole('checkbox')).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  })
}
