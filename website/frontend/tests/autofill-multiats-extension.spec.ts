import { chromium, expect, test, type BrowserContext, type Page, type Worker } from '@playwright/test'
import { cp, mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { DEFAULT_RESUME_DATA } from '../../../ai-resume-optimization/src/types/resume'

const profile = { name: '合成小橙', phone: '13800138000', email: 'synthetic@example.test', age: '', birthDate: '',
  education: [{ id: 'education-one', school: '合成大学', major: '金融科技', degree: '本科', startDate: '2023-09', endDate: '2027-06' }] }
const systems = {
  feishu: { origin: 'https://synthetic.jobs.feishu.cn', site: 'Campus_test', jobId: '7700813619571362098', catalogId: 'f1111111-1111-4111-8111-111111111111',
    detailPath: '/Campus_test/position/7700813619571362098/detail', applyPath: '/Campus_test/resume/7700813619571362098/apply',
    loginPath: '/Campus_test/login?redirect_path=%2Fresume%2F7700813619571362098%2Fapply', hostPermission: 'https://*.jobs.feishu.cn/*' },
  beisen: { origin: 'https://synthetic.zhiye.com', jobId: 'a2c5c700-1007-4b73-bc09-f350490d2d40', catalogId: 'b1111111-1111-4111-8111-111111111111',
    detailPath: '/intern/detail?jobAdId=a2c5c700-1007-4b73-bc09-f350490d2d40',
    applyPath: '/form?fromPage=job&jobAdId=a2c5c700-1007-4b73-bc09-f350490d2d40',
    loginPath: '/login?goto=form%3FfromPage%3Djob%26jobAdId%3Da2c5c700-1007-4b73-bc09-f350490d2d40', hostPermission: 'https://*.zhiye.com/*' },
}
type System = keyof typeof systems
type Injection = { hasProfile: boolean; documentIds: string[] }
type StoredTask = { taskId: string; state: string; profile?: unknown; jobs: { state: string; system?: string; documentId?: string; fields: { field: string; status: string; message: string }[] }[] }

async function withExtension(run: (context: BrowserContext, worker: Worker) => Promise<void>) {
  const tempRoot = await realpath(os.tmpdir())
  const temp = await mkdtemp(path.join(tempRoot, 'knowvia-multiats-'))
  let context: BrowserContext | undefined
  try {
    const extension = path.join(temp, 'extension')
    await cp(path.resolve(import.meta.dirname, '../../../ai-job-application/consumer/extension'), extension, { recursive: true })
    const manifest = JSON.parse(await readFile(path.join(extension, 'manifest.json'), 'utf8'))
    expect(manifest.host_permissions).toEqual(expect.arrayContaining([systems.feishu.hostPermission, systems.beisen.hostPermission]))
    expect(manifest.host_permissions).not.toContain('<all_urls>')
    context = await chromium.launchPersistentContext(path.join(temp, 'browser'), {
      headless: true, channel: 'msedge', ignoreDefaultArgs: ['--disable-extensions'],
      args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
    })
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker', { timeout: 20000 })
    // Record routing metadata while preserving the real scripting implementation and document IDs.
    await worker.evaluate(() => {
      const win = globalThis as typeof globalThis & { multiatsInjections?: Injection[] }
      win.multiatsInjections = []
      const execute = chrome.scripting.executeScript.bind(chrome.scripting)
      chrome.scripting.executeScript = ((details: chrome.scripting.ScriptInjection<unknown[], unknown>) => {
        const first = details.args?.[0] as { profile?: unknown } | undefined
        win.multiatsInjections!.push({ hasProfile: Boolean(first && typeof first === 'object' && first.profile), documentIds: [...details.target.documentIds || []] })
        return execute(details)
      }) as typeof chrome.scripting.executeScript
    })
    await run(context, worker)
  } finally {
    await context?.close()
    const resolved = await realpath(temp)
    const relative = path.relative(tempRoot, resolved)
    if (path.dirname(resolved) !== tempRoot || path.isAbsolute(relative) || relative.startsWith('..')
      || !path.basename(resolved).startsWith('knowvia-multiats-')) throw new Error('Temporary browser directory escaped the task temp root.')
    await rm(resolved, { recursive: true, force: true })
  }
}

async function installFixtures(context: BrowserContext, system: System, initiallyLoggedOut = false) {
  const target = systems[system]
  const fixture = await readFile(path.join(import.meta.dirname, `fixtures/${system}-application.html`), 'utf8')
  let loggedIn = !initiallyLoggedOut
  let nonGetRequests = 0
  await context.route(`${target.origin}/**`, route => {
    if (route.request().method() !== 'GET') nonGetRequests++
    const url = new URL(route.request().url())
    if (!loggedIn && `${url.pathname}${url.search}` === target.applyPath)
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<script>location.replace(${JSON.stringify(`${target.origin}${target.loginPath}`)})</script>` })
    if (!loggedIn) return route.fulfill({ contentType: 'text/html; charset=utf-8', body:
      '<!doctype html><meta charset="utf-8"><div role="dialog"><h2>登录</h2><input placeholder="手机号码"><input id="code" placeholder="验证码"><label><input id="login-consent" type="checkbox">同意隐私政策</label></div>' })
    return route.fulfill({ contentType: 'text/html; charset=utf-8', body: fixture })
  })
  const resume = { ...structuredClone(DEFAULT_RESUME_DATA), id: 'synthetic-resume', title: '官网填写合成简历', templateId: 'template-1',
    createdAt: '2026-11-11', updatedAt: '2026-11-11', basic: { ...structuredClone(DEFAULT_RESUME_DATA.basic), ...profile }, education: profile.education }
  const other = { ...structuredClone(resume), id: 'synthetic-other', title: '另一份合成简历', basic: { ...resume.basic, name: '其他合成人员' } }
  await context.addInitScript(resumes => {
    if (location.hostname === '127.0.0.1') localStorage.setItem('zhitu_resumes_local-resume-preview', JSON.stringify(resumes))
  }, [resume, other])
  const summary = { id: target.catalogId, sourceId: `synthetic-${system}`, sourceKind: 'enterprise', title: '合成实习', company: '合成企业',
    employmentType: 'internship', recruitmentChannel: 'campus', locationRaw: '深圳', cityCodes: [], educationRaw: '本科', minimumDegree: 'bachelor',
    salaryRaw: null, salary: null, publishedAt: null, deadlineAt: null, sourceUpdatedAt: null, recruitmentStatus: 'open', lastVerifiedAt: null }
  const detailUrl = `${target.origin}${target.detailPath}`
  await context.route('**/api/catalog/v1/jobs**', route => route.fulfill({ json: new URL(route.request().url()).pathname.endsWith('/jobs')
    ? { items: [summary], total: 1, page: 1, pageSize: 20 }
    : { item: { ...summary, responsibilities: null, requirements: null, applicationInstructions: null,
      sourceUrl: detailUrl, detailUrl, applyUrl: null, applicationMethod: 'web_form' } } }))
  return { logIn: () => { loggedIn = true }, nonGetRequests: () => nonGetRequests }
}

async function startFromUi(context: BrowserContext, system: System) {
  const page = await context.newPage()
  await page.goto('http://127.0.0.1:5197/applications?source=catalog', { waitUntil: 'domcontentloaded', timeout: 20000 })
  const resume = page.getByLabel('填写简历')
  await expect(resume.locator('option')).toHaveCount(3)
  await resume.selectOption('synthetic-resume')
  const selectJobs = page.getByRole('table').getByRole('checkbox', { name: '全选本页岗位', exact: true })
  await expect(selectJobs).toBeVisible()
  await selectJobs.check()
  const button = page.getByRole('button', { name: '一键投递', exact: true })
  await expect(button).toBeEnabled()
  const created = context.waitForEvent('page', { timeout: 20000 })
  await button.click()
  const application = await created
  // The initial extension-created navigation can precede routing attachment or redirect.
  // Repeat the task's original official URL after attachment, with a new real document.
  await application.goto(`${systems[system].origin}${systems[system].applyPath}`, { waitUntil: 'commit', timeout: 20000 })
  await expect(application).toHaveURL(new RegExp(`^${systems[system].origin.replace(/[.]/g, '\\.')}/`))
  return { page, application }
}

const tasks = (worker: Worker) => worker.evaluate(async () => (await chrome.storage.session.get('knowvia-official-autofill'))['knowvia-official-autofill'] as StoredTask[])
const injections = (worker: Worker) => worker.evaluate(() => (globalThis as typeof globalThis & { multiatsInjections: Injection[] }).multiatsInjections)

async function verifyCompletion(page: Page, application: Page, worker: Worker, system: System) {
  await expect(page.getByLabel('官网填写进度')).toContainText('部分项目需要处理', { timeout: 30000 })
  await expect(page.getByLabel('官网填写进度').locator('summary')).toContainText(/待处理 [1-9]/)
  const key = (name: string) => system === 'beisen' ? `[data-key="${name}"]` : `[data-form-field-name="${({ phone: 'mobile', major: 'field_of_study' } as Record<string, string>)[name] || name}"]`
  for (const name of ['name', 'phone', 'email'] as const)
    await expect(application.locator(`${key(name)} input`)).toHaveValue(profile[name])
  for (const name of ['school', 'major'] as const)
    await expect(application.locator(`${key(name)} input`)).toHaveValue(profile.education[0][name])
  if (system === 'feishu') {
    await expect(application.locator(`${key('degree')} .ud__select__selector__selectItem`)).toHaveText('本科')
    const inputs = application.locator('.throne-biz-date-range-picker-input input')
    await expect(inputs.nth(0)).toHaveValue('2023-09')
    await expect(inputs.nth(1)).toHaveValue('2027-06')
    expect(await inputs.nth(0).getAttribute('data-committed')).toBe('2023-09')
  } else {
    await expect(application.locator(`${key('degree')} .phoenix-select__tagItem`)).toHaveText('本科')
    for (const name of ['startDate', 'endDate'] as const) {
      const date = application.locator(`${key(name)} .phoenix-select__tagItem`)
      await expect(date).toHaveText(profile.education[0][name].replace('-', '/'))
      expect((await date.innerText()).replaceAll('/', '-')).toBe(profile.education[0][name])
      await expect(application.locator(`${key(name)} input`)).toHaveValue('')
    }
  }
  await expect(application.locator('#consent')).not.toBeChecked()
  expect(await application.evaluate(() => Boolean((window as any).fixtureSubmitted || (window as any).fixtureSaved))).toBe(false)
  const stored = await tasks(worker)
  expect(stored).toHaveLength(1)
  expect(stored[0].state).toBe('finished')
  expect(stored[0]).not.toHaveProperty('profile')
  const job = stored[0].jobs[0]
  expect(job.state).toBe('needs_attention')
  expect(job.documentId).toEqual(expect.any(String))
  expect(job.fields).toEqual(expect.arrayContaining(['name', 'phone', 'email', 'school', 'major', 'degree', 'startDate', 'endDate'].map(name =>
    expect.objectContaining({ field: ['name', 'phone', 'email'].includes(name) ? name : `education.0.${name}`, status: 'filled' }))))
  expect(job.fields.some(field => field.field.startsWith('required.') && field.status === 'missing')).toBe(true)
  const writes = (await injections(worker)).filter(item => item.hasProfile)
  expect(writes.length).toBeGreaterThan(0)
  expect(writes.every(item => item.documentIds.length === 1 && item.documentIds[0] === job.documentId)).toBe(true)
  const serialized = await worker.evaluate(async () => JSON.stringify(await chrome.storage.session.get(null)))
  for (const privateValue of [profile.name, profile.phone, profile.email, profile.education[0].school, profile.education[0].major])
    expect(serialized).not.toContain(privateValue)
}

for (const system of ['feishu', 'beisen'] as const) {
  test(`${system} 真实扩展从选岗选简历启动，按documentId填写回读并清理完成资料`, async () => {
    test.setTimeout(120000)
    await withExtension(async (context, worker) => {
      const fixture = await installFixtures(context, system)
      const { page, application } = await startFromUi(context, system)
      await expect(application).toHaveURL(`${systems[system].origin}${systems[system].applyPath}`)
      await verifyCompletion(page, application, worker, system)
      expect(fixture.nonGetRequests()).toBe(0)
    })
  })
}

test('飞书实际登录URL等待期间不下发profile，模拟用户登录后自动恢复同一任务', async () => {
  test.setTimeout(120000)
  await withExtension(async (context, worker) => {
    const fixture = await installFixtures(context, 'feishu', true)
    const { page, application } = await startFromUi(context, 'feishu')
    await expect(application).toHaveURL(`${systems.feishu.origin}${systems.feishu.loginPath}`)
    await expect(page.getByLabel('官网填写进度')).toContainText('完成登录或验证', { timeout: 30000 })
    const waiting = await tasks(worker)
    expect(waiting[0].state).toBe('running')
    expect(waiting[0].jobs[0].state).toBe('waiting_login')
    expect(waiting[0].jobs[0].documentId).toBeUndefined()
    expect((await injections(worker)).some(item => item.hasProfile)).toBe(false)
    await expect(application.locator('input[placeholder="手机号码"]')).toHaveValue('')
    await expect(application.locator('#code')).toHaveValue('')
    await expect(application.locator('#login-consent')).not.toBeChecked()
    fixture.logIn()
    await application.goto(`${systems.feishu.origin}${systems.feishu.applyPath}`)
    await verifyCompletion(page, application, worker, 'feishu')
    expect((await tasks(worker))[0].taskId).toBe(waiting[0].taskId)
    expect(fixture.nonGetRequests()).toBe(0)
  })
})
