import { syntheticOfficialAgentOptions, useOfficialAgentService } from './helpers/officialAgentService'
import { chromium, expect, test, type BrowserContext, type Page, type Worker } from '@playwright/test'
import { cp, mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { addReviewedTemplate, reviewTemplate, uploadTemplate } from './helpers/applicationTemplates'

const profile = { name: '合成小橙', phone: '13800138000', email: 'synthetic@example.test', age: '', birthDate: '',
  education: [{ id: 'education-one', school: '合成大学', major: '金融科技', degree: '本科', startDate: '2023-09', endDate: '2027-06' }] }
const systems = {
  moka: { origin: 'https://app.mokahr.com', catalogId: 'a1111111-1111-4111-8111-111111111111',
    detailPath: '/campus-recruitment/synthetic/123#/job/a1111111-1111-4111-8111-111111111111',
    applyPath: '/campus_apply/synthetic/123#/job/a1111111-1111-4111-8111-111111111111/apply?pure=1',
    loginPath: '/campus_apply/synthetic/123', hostPermission: 'https://app.mokahr.com/*' },
  feishu: { origin: 'https://synthetic.jobs.feishu.cn', site: 'Campus_test', jobId: '7700813619571362098', catalogId: 'f1111111-1111-4111-8111-111111111111',
    detailPath: '/Campus_test/position/7700813619571362098/detail', applyPath: '/Campus_test/resume/7700813619571362098/apply',
    loginPath: '/Campus_test/login?redirect_path=%2Fresume%2F7700813619571362098%2Fapply', hostPermission: 'https://*.jobs.feishu.cn/*' },
  beisen: { origin: 'https://synthetic.zhiye.com', jobId: 'a2c5c700-1007-4b73-bc09-f350490d2d40', catalogId: 'b1111111-1111-4111-8111-111111111111',
    detailPath: '/intern/detail?jobAdId=a2c5c700-1007-4b73-bc09-f350490d2d40',
    applyPath: '/form?fromPage=job&jobAdId=a2c5c700-1007-4b73-bc09-f350490d2d40',
    loginPath: '/login?goto=form%3FfromPage%3Djob%26jobAdId%3Da2c5c700-1007-4b73-bc09-f350490d2d40', hostPermission: 'https://*.zhiye.com/*' },
}
type System = keyof typeof systems

test('投递进度追问定位到对应岗位，问答仅传送查询范围', async ({ page, context }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1220 })
  const modelCalls: unknown[] = []
  await useOfficialAgentService(context, {
    defaultModel: { provider: 'Deepseek', model: 'deepseek-v4-flash', apiKey: 'synthetic' },
    fetchModelCatalog: async () => Response.json({ data: [{ id: 'deepseek-v4-flash' }] }),
    invoke: async ({ application, applicationTools, userMessage }) => {
      modelCalls.push(application)
      applicationTools?.select(userMessage.includes('需要我') ? [1, 2] : [3])
      return { fullContent: '这是按官网同步记录生成的进度说明。', reasoningContent: '' }
    },
  })
  const progress = JSON.parse(await readFile(path.join(import.meta.dirname, '../../../docs/fixtures/official-application-progress.json'), 'utf8'))
  const names = ['合成验证公司', '合成卡点公司', '合成已投递公司']
  await page.goto('/agent-learning/chat')
  const sessionId = await page.evaluate(async ({ progress, names }) => {
    await fetch('/api/agent/session')
    const ownerId = 'local-resume-preview'
    const headers = { 'Content-Type': 'application/json', 'X-Knowvia-Account': ownerId }
    const jobs = progress.jobs.map(({ jobId }: { jobId: string }, index: number) => ({
      jobId, title: '产品实习', company: names[index],
      jobUrl: 'https://synthetic.jobs.feishu.cn/Campus_test/position/7700813619571362098/detail',
    }))
    const created = await fetch('/api/agent/official-applications', { method: 'POST', headers, body: JSON.stringify({
      operationId: crypto.randomUUID(), ownerId, resumeId: 'synthetic', resumeRevision: 'v1', modelSelection: null, jobs,
    }) })
    if (!created.ok) throw new Error('Could not create application fixture')
    const { sessionId } = await created.json()
    const url = '/api/agent/official-applications/' + sessionId + '/progress'
    const queued = progress.jobs.map(({ jobId }: { jobId: string }) => ({ jobId, state: 'queued', details: { step: 'queued' } }))
    const opening = [{ ...queued[0], state: 'opening', details: { step: 'open_website' } }, ...queued.slice(1)]
    for (const snapshot of [
      { ...progress, version: 3, jobs: queued }, { ...progress, version: 4, jobs: opening },
      { ...progress, version: 5, jobs: opening }, progress, progress,
    ]) {
      const saved = await fetch(url, { method: 'PUT', headers, body: JSON.stringify(snapshot) })
      if (!saved.ok) throw new Error('Could not save application fixture')
    }
    return sessionId as string
  }, { progress, names })
  await page.goto('/agent-learning/chat/' + sessionId)
  const panel = page.getByRole('main')
  const jobs = panel.getByRole('list', { name: '本次投递岗位' })
  const verification = jobs.getByRole('listitem').filter({ hasText: '合成验证公司' })
  await expect(verification).toHaveAttribute('data-tone', 'verification')
  await expect(jobs.getByRole('listitem').filter({ hasText: '合成卡点公司' })).toHaveAttribute('data-tone', 'error')
  await verification.getByText('执行记录 3 条').click()
  const steps = verification.getByRole('list', { name: '执行步骤' })
  await expect(steps.getByRole('listitem')).toHaveCount(3)
  await steps.getByText('检查登录', { exact: true }).click()
  await expect(steps.getByText('官网要求验证。完成对应岗位卡的验证后，助手会继续读取官网。')).toBeVisible()
  await expect(jobs.getByText('已尝试辅助处理，仍需核对。')).toBeVisible()
  await expect(jobs.getByRole('listitem').last()).toContainText('已投递')
  const reply = panel.getByRole('log', { name: '对话记录' })
  const question = panel.getByRole('textbox', { name: '询问投递进度' })
  await expect(panel.getByRole('button', { name: '恢复监听' })).toHaveCount(0)
  const composer = panel.getByTestId('chat-composer')
  await expect(composer.getByRole('button', { name: '上传附件' })).toBeVisible()
  await expect(composer.getByRole('button', { name: /深度思考/ })).toBeVisible()
  await expect(composer.getByRole('combobox', { name: '聊天模型' })).toBeVisible()
  await expect(composer.getByRole('button', { name: /排队/ })).toBeVisible()
  await question.fill('哪几家需要我处理？')
  await question.press('Enter')
  const verify = reply.getByRole('button', { name: '合成验证公司 · 产品实习 · 需要验证码' })
  await expect(verify).toBeVisible()
  await expect(reply.getByRole('button', { name: /合成卡点公司.*技术卡点/ })).toBeVisible()
  await expect(reply.getByRole('button', { name: /合成已投递公司/ })).toHaveCount(0)
  await expect(reply.getByText('这是按官网同步记录生成的进度说明。')).toBeVisible()
  await expect(reply.getByRole('button', { name: '复制回复' })).toBeVisible()
  await expect(reply.getByRole('button', { name: '引用', exact: true })).toBeEnabled()
  await expect(reply.getByRole('button', { name: '重新生成' })).toBeEnabled()
  await page.screenshot({ path: testInfo.outputPath('official-chat.png') })
  await verify.click()
  await expect(page.getByRole('list', { name: '本次投递岗位' }).getByRole('listitem').filter({ hasText: '合成验证公司' })).toBeFocused()
  await question.fill('合成已投递公司的状态怎么样？')
  await question.press('Enter')
  await expect(reply.getByRole('button', { name: '合成已投递公司 · 产品实习 · 已投递' })).toBeVisible()
  await expect(panel.getByRole('button', { name: '哪些岗位需要我？' })).toBeEnabled()
  await question.fill('123987')
  await question.press('Enter')
  await expect(panel.getByText(/验证码请在岗位卡片填写/)).toBeVisible()
  expect(modelCalls).toHaveLength(2)
  expect(JSON.stringify(modelCalls)).not.toContain('123987')
  expect(JSON.stringify(modelCalls)).not.toContain('synthetic.jobs.feishu.cn')
  await page.reload()
  await expect(reply.getByRole('button', { name: '合成已投递公司 · 产品实习 · 已投递' })).toBeVisible()
  await verification.getByText('执行记录 3 条').click()
  await expect(steps.getByRole('listitem')).toHaveCount(3)
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(question).toBeInViewport()
  expect(await panel.evaluate(element => element.scrollWidth)).toBeLessThanOrEqual(390)
  const heartbeat = (version: number, age: number) => page.evaluate(async ({ progress, sessionId, version, age }) => {
    const at = Date.now() - age
    const snapshot = { ...progress, version, jobs: progress.jobs.map((job: any) => ({
      ...job, details: { ...job.details, lastWorkerAt: at, lastObservedAt: at },
    })) }
    const response = await fetch('/api/agent/official-applications/' + sessionId + '/progress', {
      method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-Knowvia-Account': 'local-resume-preview' },
      body: JSON.stringify(snapshot),
    })
    if (!response.ok) throw Error('Heartbeat fixture ' + response.status)
  }, { progress, sessionId, version, age })
  await heartbeat(progress.version + 1, 120000)
  await expect(verification).toHaveAttribute('data-tone', 'error')
  await expect(verification.getByText('连接中断', { exact: true })).toBeVisible()
  await heartbeat(progress.version + 2, 0)
  await expect(verification).toHaveAttribute('data-tone', 'verification')
  await expect(verification.getByText(/正在监听官网 · 上次成功读取/)).toBeVisible()
  await expect(steps.getByRole('listitem')).toHaveCount(3)
})

test('Agent 任务卡在页面刷新后继续，验证码与最终提交只作用于对应岗位', async () => {
  test.setTimeout(90000)
  await withExtension(async (context, worker) => {
    const taskId = 'c1111111-1111-4111-8111-111111111111'
    const ids = [systems.feishu.catalogId, systems.beisen.catalogId]
    const origin = 'https://app.mokahr.com'
    const urls = ids.map((id, i) => origin + '/campus_apply/synthetic' + i + '/123#/job/' + id + '/apply?pure=1')
    const form = '<section data-nav-id="block-basicInfo"><h2>基本资料</h2><label data-field><span data-field-title>邮箱</span><input type="email" required></label><label data-field><span data-field-title>成绩排名</span><select required><option value="">请选择</option><option>前10%</option><option>其他</option></select></label></section><button id="apply">提交申请</button>'
    const login = '<div role="dialog"><h2>登录</h2><input type="email"><input autocomplete="one-time-code" placeholder="邮箱验证码"><button id="request">获取验证码</button><button id="verify">登录</button></div>'
    await context.route(origin + '/**', route => route.fulfill({ contentType: 'text/html; charset=utf-8',
      body: '<main></main><script>const form=' + JSON.stringify(form) + '; const draw=()=>{document.querySelector("main").innerHTML=form; document.querySelector("#apply").onclick=()=>{window.submits=(window.submits||0)+1}};' +
        (route.request().url().includes('synthetic0') ? 'document.querySelector("main").innerHTML=' + JSON.stringify(login) + ';document.querySelector("#request").onclick=()=>window.requests=(window.requests||0)+1;document.querySelector("#verify").onclick=()=>{if(document.querySelector("[autocomplete]").value==="123987")draw()};' : 'draw();') + '</script>' }))
    const page = await context.newPage()
    await page.goto('http://127.0.0.1:5197/')
    const selection = { operationId: taskId, ownerId: 'local-resume-preview', resumeId: 'demo', resumeRevision: 'v1',
      jobs: ids.map((jobId, i) => ({ jobId, jobUrl: urls[i], title: '合成岗位', company: '合成企业' })) }
    const sessionId = await page.evaluate(async data => {
      await fetch('/api/agent/session')
      const response = await fetch('/api/agent/official-applications', { method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Knowvia-Account': data.ownerId }, body: JSON.stringify(data) })
      return (await response.json()).sessionId as string
    }, selection)
    await page.goto('http://127.0.0.1:5197/agent-learning/chat/' + sessionId)
    const send = (command: string, payload: Record<string, unknown>) => page.evaluate(({ command, payload }) => new Promise<any>((resolve, reject) => {
      const id = crypto.randomUUID()
      function onMessage(event: MessageEvent) {
        if (event.data?.id !== id || event.data?.channel !== 'knowvia-jobs-response') return
        window.removeEventListener('message', onMessage)
        if (event.data.ok) resolve(event.data.data); else reject(new Error(event.data.error))
      }
      window.addEventListener('message', onMessage)
      window.postMessage({ channel: 'knowvia-jobs-request', version: 1, id, command, payload }, location.origin)
    }), { command, payload })
    const status = () => send('AUTOFILL_STATUS', { taskId })
    const find = async (index: number, kind: string) => {
      await expect.poll(async () => (await status()).jobs[index].prompt?.kind, { timeout: 15000 }).toBe(kind)
      return (await status()).jobs[index].prompt
    }
    const reply = (i: number, promptId: string, action: string, value?: string) => send('AUTOFILL_RESPOND', { taskId, jobId: ids[i], promptId, action, value })
    const existing = new Set(context.pages())
    // Let Playwright attach its synthetic routes before the first ATS request in a new tab.
    await worker.evaluate(() => {
      const create = chrome.tabs.create.bind(chrome.tabs)
      const deferred: { tabId: number; url: string }[] = []
      ;(globalThis as any).deferredApplications = deferred
      chrome.tabs.create = (async (options: chrome.tabs.CreateProperties) => {
        const tab = await create({ ...options, url: 'about:blank' })
        deferred.push({ tabId: tab.id!, url: options.url! })
        return tab
      }) as typeof chrome.tabs.create
    })
    const start = { sessionId, operationId: taskId, ownerId: selection.ownerId, resumeId: 'demo', revision: 'v1',
      profile: { name: '', phone: '', email: 'synthetic@example.test', birthDate: '', age: '', education: [] }, jobs: selection.jobs }
    await expect(send('AUTOFILL_START', { ...start, jobs: selection.jobs.slice(1) })).rejects.toThrow(/会话校验失败/)
    expect(context.pages().filter(p => !existing.has(p))).toHaveLength(0)
    await send('AUTOFILL_START', start)
    // Extension-created first navigations may start before Playwright attaches routing.
    await expect.poll(() => context.pages().filter(p => !existing.has(p)).length).toBe(2)
    await worker.evaluate(async () => {
      for (const { tabId, url } of (globalThis as any).deferredApplications) await chrome.tabs.update(tabId, { url })
    })
    const verification = await find(0, 'verification')
    expect((await find(1, 'field')).options).toEqual(['前10%', '其他'])
    await page.reload()
    expect((await find(0, 'verification')).id).toBe(verification.id)
    await expect(reply(1, verification.id, 'verify', '123987')).rejects.toThrow()
    await reply(0, verification.id, 'request_code')
    await reply(0, verification.id, 'request_code')
    const next = await find(0, 'verification')
    await reply(0, next.id, 'verify', '123987')
    expect(await worker.evaluate(async () => JSON.stringify(await chrome.storage.session.get(null)))).not.toContain('123987')
    const question = await find(0, 'field')
    await reply(0, question.id, 'answer', '前10%')
    const submit = await find(0, 'confirm_submit')
    const app = context.pages().find(p => p.url().includes('synthetic0'))!
    expect(await app.evaluate(() => (window as any).submits || 0)).toBe(0)
    const beforeSubmit = await status()
    await reply(0, submit.id, 'submit')
    await reply(0, submit.id, 'submit')
    const pending = await status()
    expect(pending.progressDetails).toBe(true)
    expect(pending.jobs[0].state).toBe(beforeSubmit.jobs[0].state)
    expect(pending.jobs[0].pendingSubmission).toBe(true)
    expect(pending.version).toBeGreaterThan(beforeSubmit.version)
    expect(await app.evaluate(() => [(window as any).requests, (window as any).submits])).toEqual([1, 1])
    await app.evaluate(() => { document.querySelector('main')!.innerHTML = '<h2>投递成功</h2>' })
    await expect.poll(async () => (await status()).jobs[0].state).toBe('submitted')
    expect((await status()).jobs[1].state).toBe('needs_attention')
    await page.evaluate(async id => {
      const removed = await fetch('/api/agent/chat/delSession/' + id, { method: 'DELETE', headers: { 'Content-Type': 'application/json' } })
      if (!removed.ok) throw new Error('合成会话未删除')
    }, sessionId)
    const remaining = await find(1, 'field')
    await expect(reply(1, remaining.id, 'answer', '其他')).rejects.toThrow(/会话校验失败/)

  })
})
type Injection = { hasProfile: boolean; documentIds: string[] }
type StoredTask = { taskId: string; state: string; profile?: unknown; jobs: { state: string; system?: string; documentId?: string; fields: { field: string; status: string; message: string }[] }[] }

async function withExtension(run: (context: BrowserContext, worker: Worker) => Promise<void>,
  agentOptions?: Parameters<typeof useOfficialAgentService>[1]) {
  const tempRoot = await realpath(os.tmpdir())
  const temp = await mkdtemp(path.join(tempRoot, 'knowvia-multiats-'))
  let context: BrowserContext | undefined
  try {
    const extension = path.join(temp, 'extension')
    await cp(path.resolve(import.meta.dirname, '../../../ai-job-application/consumer/extension'), extension, { recursive: true })
    const manifest = JSON.parse(await readFile(path.join(extension, 'manifest.json'), 'utf8'))
    expect(manifest.host_permissions).toEqual(expect.arrayContaining(Object.values(systems).map(system => system.hostPermission)))
    expect(manifest.host_permissions).not.toContain('<all_urls>')
    context = await chromium.launchPersistentContext(path.join(temp, 'browser'), {
      headless: true, channel: 'msedge', ignoreDefaultArgs: ['--disable-extensions'],
      args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`,
        '--host-resolver-rules=MAP *.jobs.feishu.cn ~NOTFOUND, MAP *.zhiye.com ~NOTFOUND, MAP app.mokahr.com ~NOTFOUND'],
    })
    await useOfficialAgentService(context, { ...syntheticOfficialAgentOptions, ...agentOptions })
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

async function installFixtures(context: BrowserContext, system: System, initiallyLoggedOut = false, needsReview = false, compareOrder = false,
  modifyHtml = (html: string) => html) {
  const target = systems[system]
  const fixture = modifyHtml(await readFile(path.join(import.meta.dirname, `fixtures/${system}-application.html`), 'utf8'))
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
  const templates = await context.newPage()
  await templates.goto('http://127.0.0.1:5197/workspace/resumes')
  if (needsReview) await uploadTemplate(templates, '官网填写合成简历.docx')
  else await addReviewedTemplate(templates, '官网填写合成简历.docx', profile)
  await addReviewedTemplate(templates, '另一份合成简历.docx', { name: '其他合成人员' })
  await templates.close()
  const summary = { id: target.catalogId, sourceId: `synthetic-${system}`, sourceKind: 'enterprise', title: '合成实习', company: '合成企业',
    employmentType: 'internship', recruitmentChannel: 'campus', locationRaw: '深圳', cityCodes: [], educationRaw: '本科', minimumDegree: 'bachelor',
    salaryRaw: null, salary: null, publishedAt: null, deadlineAt: null, sourceUpdatedAt: null, recruitmentStatus: 'open', lastVerifiedAt: null }
  const detailUrl = `${target.origin}${target.detailPath}`
  const other = { ...summary, id: 'f2222222-2222-4222-8222-222222222222', title: '未投递对照岗位' }
  await context.route('**/api/catalog/v1/jobs**', route => {
    const last = new URL(route.request().url()).pathname.split('/').pop()
    if (last === 'jobs' || last === 'search') {
      const applied = last === 'search' && route.request().postDataJSON()?.appliedJobIds?.includes(summary.id)
      return route.fulfill({ json: {
        items: compareOrder ? applied ? [other, summary] : [summary, other] : [summary],
        total: compareOrder ? 2 : 1, page: 1, pageSize: 20,
        ...(last === 'search' ? { unappliedTotal: applied ? 1 : compareOrder ? 2 : 1 } : {}),
      } })
    }
    return route.fulfill({ json: { item: { ...(last === other.id ? other : summary), responsibilities: null, requirements: null, applicationInstructions: null,
      sourceUrl: detailUrl, detailUrl, applyUrl: null, applicationMethod: 'web_form' } } })
  })
  return { logIn: () => { loggedIn = true }, nonGetRequests: () => nonGetRequests }
}

async function startFromUi(context: BrowserContext, system: System, selectAll = true, worker: Worker = context.serviceWorkers()[0]) {
  const page = await context.newPage()
  await page.goto('http://127.0.0.1:5197/applications?source=catalog', { waitUntil: 'domcontentloaded', timeout: 20000 })
  const resume = page.getByLabel('填写简历')
  await expect(resume.locator('option')).toHaveCount(3)
  await resume.selectOption({ label: '官网填写合成简历.docx' })
  const selectJobs = page.getByRole('table').getByRole('checkbox', { name: selectAll ? '全选本页岗位' : '选择 合成企业 · 合成实习', exact: true })
  await expect(selectJobs).toBeVisible()
  await selectJobs.check()
  const button = page.getByRole('button', { name: '一键投递', exact: true })
  await expect(button).toBeEnabled()
  const activeWorker = worker || await context.waitForEvent('serviceworker')
  await activeWorker.evaluate(origin => {
    const create = chrome.tabs.create.bind(chrome.tabs)
    // Let the test browser attach the intercepted ATS route to the new page.
    chrome.tabs.create = ((options: chrome.tabs.CreateProperties) =>
      create(options.url?.startsWith(origin + '/') ? { ...options, url: 'about:blank' } : options)) as typeof chrome.tabs.create
  }, systems[system].origin)
  const created = context.waitForEvent('page', { timeout: 20000 })
  await button.click()
  const application = await Promise.race([created, page.getByRole('alert').waitFor().then(async () => { throw new Error(await page.getByRole('alert').innerText()) })])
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
  await expect(page.getByLabel('官网填写进度').getByText(/已核验 \d+ 项，待处理 [1-9]/)).toBeVisible()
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
  expect(stored[0].state).toBe('running')
  const job = stored[0].jobs[0]
  expect(job.state).toBe('needs_attention')
  expect(job.documentId).toEqual(expect.any(String))
  expect(job.fields).toEqual(expect.arrayContaining(['name', 'phone', 'email', 'school', 'major', 'degree', 'startDate', 'endDate'].map(name =>
    expect.objectContaining({ field: ['name', 'phone', 'email'].includes(name) ? name : `education.0.${name}`, status: 'filled' }))))
  expect(job.fields.some(field => field.field.startsWith('required.') && field.status === 'missing')).toBe(true)
  const writes = (await injections(worker)).filter(item => item.hasProfile)
  expect(writes.length).toBeGreaterThan(0)
  expect(writes.every(item => item.documentIds.length === 1 && item.documentIds[0] === job.documentId)).toBe(true)

}

for (const system of ['feishu', 'beisen'] as const) {
  test(`${system} 真实扩展从选岗选简历启动，按documentId填写回读并清理完成资料`, async () => {
    test.setTimeout(120000)
    await withExtension(async (context, worker) => {
      const fixture = await installFixtures(context, system)
      if (system === 'feishu') await worker.evaluate(() => {
        const get = chrome.tabs.get.bind(chrome.tabs)
        chrome.tabs.get = (async (id: number) => {
          const tab = await get(id)
          if (tab.url?.startsWith('http://127.0.0.1:5197/agent-learning/chat/'))
            return { ...tab, url: 'http://127.0.0.1:5197/applications?source=catalog' }
          return tab
        }) as typeof chrome.tabs.get
      })
      const { page, application } = await startFromUi(context, system, true, worker)
      await expect(application).toHaveURL(`${systems[system].origin}${systems[system].applyPath}`)
      await verifyCompletion(page, application, worker, system)
      await page.getByRole('button', { name: '停止后续处理' }).click()
      await expect.poll(async () => (await tasks(worker))[0].state).toBe('cancelled')
      const serialized = await worker.evaluate(async () => JSON.stringify(await chrome.storage.session.get(null)))
      for (const privateValue of [profile.name, profile.phone, profile.email, profile.education[0].school, profile.education[0].major])
        expect(serialized).not.toContain(privateValue)
      expect(fixture.nonGetRequests()).toBe(0)
    })
  })
}

test('Agent 用主模型匹配简历，集中补答后原岗位继续并等待本人提交', async () => {
  test.setTimeout(120000)
  const modelInputs: string[] = []
  const phases: string[] = []
  const auxiliaryCalls: string[] = []
  await withExtension(async context => {
    const extras = [
      ['成绩排名', '<input id="rank" required>'],
      ['最早到岗日期', '<input id="available" type="date" required>'],
      ['自我介绍', '<textarea id="intro" required></textarea>'],
    ].map(([label, control]) => '<div class="ud-formily-item" data-form-field-name="extra"><div class="ud-formily-item-label-content"><label>'
      + label + '</label><i class="ud-formily-item-asterisk">*</i></div>' + control + '</div>').join('')
    await installFixtures(context, 'feishu', false, false, false, html => html
      .replace(/<div class="ud-formily-item unknown" data-form-field-name="current_city">[^\r\n]+/, '')
      .replace('>学历类型<', '>最高学历<')
      .replace('</main>', extras + '</main>')
      .replace('type="submit">提交<', 'type="submit">提交申请<'))
    const { page, application } = await startFromUi(context, 'feishu', false)
    await expect(application.locator('[data-form-field-name="education_type"] input')).toHaveValue('本科', { timeout: 25000 })
    const card = page.getByLabel('官网填写进度')
    await expect(card).toContainText('请补充以下信息')
    await expect(card.getByRole('button', { name: '使用草稿' })).toBeVisible({ timeout: 25000 })
    await expect(card.getByLabel('最高学历')).toHaveCount(0)
    await expect(application.locator('#rank')).toHaveValue('')
    await expect(application.locator('#available')).toHaveValue('')
    await expect(application.locator('#intro')).toHaveValue('')
    await card.getByLabel('成绩排名').fill('前10%')
    await card.getByLabel('最早到岗日期').fill('2026-12-21')
    await card.getByRole('button', { name: '使用草稿' }).click()
    await card.getByRole('button', { name: '填写已回答项' }).click()
    await expect(application.locator('#rank')).toHaveValue('前10%')
    await expect(application.locator('#available')).toHaveValue('2026-12-21')
    await expect(application.locator('#intro')).toHaveValue('我在合成大学学习。')
    await expect(card.getByRole('button', { name: '确认提交该岗位' })).toBeVisible()
    expect(await application.evaluate(() => Boolean((window as any).fixtureSubmitted))).toBe(false)
    expect(phases).toEqual(['start', 'form', 'review'])
    expect(auxiliaryCalls).toEqual([])
    expect(modelInputs.length).toBeGreaterThan(0)
    for (const input of modelInputs) {
      for (const privateValue of [profile.name, profile.phone, profile.email, '成绩排名', '最早到岗日期'])
        expect(input).not.toContain(privateValue)
    }
  }, {
    defaultModel: { provider: 'Qwen', apiKey: 'synthetic' },
    invokeApplicationDecision: async (config, input) => {
      expect(config.provider).toBe('Qwen')
      phases.push(input.phase)
      return input.allowed[0]
    },
    invokeApplicationRecovery: async (_, input) => { auxiliaryCalls.push(input.field); return 'manual' },
    invokeApplicationFields: async (config, input) => {
      expect(config.provider).toBe('Qwen')
      modelInputs.push(JSON.stringify(input))
      return input.questions.flatMap<{ index: number; fact: number; draft?: string }>(question => {
        if (question.label === '最高学历') return [{ index: question.index, fact: input.facts.findIndex(fact => fact.kind === 'degree') }]
        if (question.label === '自我介绍') return [{ index: question.index, fact: input.facts.findIndex(fact => fact.kind === 'school'),
          draft: '我在合成大学学习。' }]
        return []
      })
    },
  })
})

for (const permanent of [false, true]) {
  test(`网申辅助模型只协助一次，官网回读${permanent ? '失败后转人工' : '成功后继续'}`, async () => {
    test.setTimeout(120000)
    process.env.MODEL_CONFIG_SECRET = 'synthetic-official-application-encryption'
    const calls: string[] = []
    const phases: string[] = []
    await withExtension(async context => {
      await installFixtures(context, 'feishu', false, false, false, html => html
        .replace(/^<div class="ud-formily-item unknown"[^\r\n]+/gm, '')
        .replace('type="submit">提交<', 'type="submit">提交申请<')
        .concat(`<script>
          const school = document.querySelector('[data-form-field-name="school"] input');
          window.schoolWrites = 0;
          school.addEventListener('input', () => {
            if (!school.value) return;
            window.schoolWrites++;
            if (${String(permanent)} || window.schoolWrites === 1) school.value = '';
          });
        </script>`))
      const settings = await context.newPage()
      await settings.goto('http://127.0.0.1:5197/')
      const configured = await settings.evaluate(async () => {
        await fetch('/api/agent/session')
        const response = await fetch('/api/agent/model-settings/auxiliary', {
          method: 'PUT', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ provider: 'Qwen', apiKey: 'synthetic-qwen-key' }),
        })
        return response.status
      })
      expect(configured).toBe(200)
      await settings.close()
      const { page, application } = await startFromUi(context, 'feishu', false)
      const card = page.getByLabel('官网填写进度')
      if (permanent) {
        await expect(card).toContainText('官网仍未通过该字段的核对', { timeout: 35000 })
        await expect(card).toContainText('第 1 条教育经历 · 学校回读未通过')
        await page.reload()
        await expect(card).toContainText('官网仍未通过该字段的核对')
        await expect(card.getByRole('button', { name: '查看官网' })).toBeVisible()
        await expect(application.locator('[data-form-field-name="school"] input')).toHaveValue('')
      } else {
        await expect(card.getByRole('button', { name: '确认提交该岗位' })).toBeVisible({ timeout: 35000 })
        await expect(application.locator('[data-form-field-name="school"] input')).toHaveValue(profile.education[0].school)
      }
      expect(await application.evaluate(() => (window as any).schoolWrites)).toBe(2)
      expect(await application.evaluate(() => Boolean((window as any).fixtureSubmitted))).toBe(false)
      expect(calls).toEqual([JSON.stringify({ field: 'education.0.school', reason: 'field_readback',
        system: 'feishu', attempted: 'fill_and_read_back' })])
      expect(phases).toEqual(permanent ? ['start', 'form', 'technical'] : ['start', 'form', 'technical', 'review'])
    }, {
      defaultModel: { provider: 'OpenAI', apiKey: 'synthetic' },
      invokeApplicationDecision: async (model, input) => {
        expect(model.provider).toBe('OpenAI')
        phases.push(input.phase)
        return input.allowed[0]
      },
      fetchModelCatalog: async () => Response.json({ data: [{ id: 'qwen-plus' }] }),
      invokeApplicationRecovery: async (model, evidence) => {
        expect(model.provider).toBe('Qwen')
        calls.push(JSON.stringify(evidence))
        return 'retry_form'
      },
    })
  })
}

test('聊天口语指令按绑定岗位执行并保存浏览器回执', async () => {
  test.setTimeout(90000)
  await withExtension(async (context, worker) => {
    const fixture = await installFixtures(context, 'feishu', true)
    const { page } = await startFromUi(context, 'feishu', true, worker)
    const card = page.getByLabel('官网填写进度')
    await expect(card).toContainText('完成登录或验证')
    const question = page.getByRole('textbox', { name: '询问投递进度' })
    const reply = page.getByRole('log', { name: '对话记录' })
    await question.fill('先把简历里的手机号带到这家的登录页')
    await question.press('Enter')
    await expect(reply).toContainText('浏览器执行结果')
    await expect(reply).toContainText(/手机号(已回读核对|尚未核对)|未取得可用的简历联系方式/)
    await question.fill('重新填写')
    await question.press('Enter')
    await expect(reply.getByText(/已收到重新填写指令/)).toBeVisible()
    await expect.poll(async () => (await reply.innerText()).split('浏览器执行结果').length - 1).toBe(2)
    await question.fill('那这家先放一边，不用再跟了')
    await question.press('Enter')
    await expect(reply).toContainText(/浏览器执行结果[\s\S]*已停止/)
    await expect.poll(async () => (await tasks(worker))[0].jobs[0].state).toBe('cancelled')
    await page.reload()
    await expect(reply).toContainText('已停止')
    expect(fixture.nonGetRequests()).toBe(0)
  }, {
    invoke: async ({ applicationTools, userMessage }) => {
      applicationTools?.propose?.({ action: userMessage.includes('手机号') ? 'prefill_phone' : 'skip', positions: [1] })
      return { fullContent: '待浏览器回执。', reasoningContent: '' }
    },
  })
})

test('助手升级清空任务后从原会话恢复等待登录的监听', async () => {
  test.setTimeout(120000)
  await withExtension(async (context, worker) => {
    const fixture = await installFixtures(context, 'feishu', true)
    const { page } = await startFromUi(context, 'feishu', true, worker)
    const panel = page.getByLabel('官网填写进度')
    await expect(panel).toContainText('完成登录或验证')
    const original = (await tasks(worker))[0]
    const originalUrl = page.url()
    const sessionId = new URL(originalUrl).pathname.split('/').at(-1)!
    const read = () => page.evaluate(async id => {
      const res = await fetch('/api/agent/official-applications/' + id, { headers: { 'X-Knowvia-Account': 'local-resume-preview' } })
      return res.json()
    }, sessionId)
    const waiting = () => expect.poll(async () => (await read()).progress?.jobs[0]?.state, { timeout: 20000 }).toBe('waiting_login')
    await waiting()
    const jobId = (await read()).jobs[0].jobId
    const otherChat = await context.newPage()
    await otherChat.goto(originalUrl)
    await otherChat.getByRole('button', { name: '恢复监听' }).click()
    await expect(otherChat.getByRole('alert').filter({ hasText: '请返回发起此投递的浏览器标签页' })).toBeVisible()
    await otherChat.close()
    expect((await tasks(worker))?.[0]?.taskId).toBe(original.taskId)
    // startFromUi temporarily redirects newly created test tabs to about:blank.
    // Drive any reopened tab onto the intercepted fixture once Playwright attaches.
    context.on('page', reopened => { void reopened.goto(systems.feishu.origin + systems.feishu.applyPath).catch(() => {}) })
    const loseBinding = async () => {
      await worker.evaluate(() => chrome.storage.session.remove('knowvia-official-autofill'))
      await page.reload()
    }
    await loseBinding()
    await expect.poll(async () => (await tasks(worker))?.[0]?.taskId, { timeout: 20000 }).toBe(original.taskId)
    await expect(panel).toContainText('完成登录或验证')
    await waiting()
    await loseBinding()
    const question = page.getByRole('textbox', { name: '询问投递进度' })
    await question.fill('重新填写')
    await question.press('Enter')
    await expect(page.getByRole('log', { name: '对话记录' })).toContainText(/已恢复原批次监听|待登录|待验证码|已继续/, { timeout: 25000 })
    await expect.poll(async () => (await tasks(worker))?.[0]?.taskId).toBe(original.taskId)
    await waiting()
    expect(page.url()).toBe(originalUrl)
    expect((await read()).jobs.map((job: { jobId: string }) => job.jobId)).toEqual([jobId])
    expect(fixture.nonGetRequests()).toBe(0)
  })
})

test('升级后在原表单恢复待补资料的岗位，保留已经填写的内容', async () => {
  await withExtension(async (context, worker) => {
    const fixture = await installFixtures(context, 'feishu', false, false, false, html => html.replace('</main>',
      '<section><h3>作品</h3><button type="button">+ 添加</button></section></main>'))
    const { page, application } = await startFromUi(context, 'feishu', false, worker)
    const card = page.getByLabel('官网填写进度')
    const materials = card.getByRole('region', { name: '本岗位补充资料' })
    await expect(materials).toBeVisible()
    await materials.getByRole('button', { name: '添加作品', exact: true }).click()
    await materials.getByRole('button', { name: '无作品', exact: true }).click()
    await expect(materials.getByRole('status')).toContainText('本次无作品，已留空')
    await expect(materials.getByLabel('资料名称')).toHaveCount(0)
    await expect.poll(async () => (await tasks(worker))[0].jobs[0].state).toBe('needs_attention')
    const resumeName = application.locator('[data-form-field-name="name"] input').first()
    const oldName = await resumeName.inputValue()
    expect(oldName).toBeTruthy()
    const id = page.url().split('/').at(-1)!
    await expect.poll(async () => page.evaluate(async sessionId => {
      const response = await fetch('/api/agent/official-applications/' + sessionId, { headers: { 'X-Knowvia-Account': 'local-resume-preview' } })
      return (await response.json()).progress?.jobs[0]?.details?.step
    }, id)).toBe('review_form')
    const pages = context.pages().length
    await worker.evaluate(() => chrome.storage.session.remove('knowvia-official-autofill'))
    await page.reload()
    await expect(materials).toBeVisible({ timeout: 20000 })
    await expect(resumeName).toHaveValue(oldName)
    expect(context.pages().length).toBe(pages)
    expect(fixture.nonGetRequests()).toBe(0)
  })
})

test('人工核对时卡片和聊天都能让主模型从同一份表单继续填写', async () => {
  test.setTimeout(90000)
  let formDecisions = 0
  await withExtension(async (context, worker) => {
    const fixture = await installFixtures(context, 'feishu', false, false, false, html =>
      html.replace(/<div class="ud-formily-item unknown" data-form-field-name="education_type".*?<\/div><input><\/div>/, ''))
    const { page, application } = await startFromUi(context, 'feishu', false, worker)
    const card = page.getByLabel('官网填写进度')
    await expect(card).toContainText('部分项目需要处理', { timeout: 30000 })
    const original = (await tasks(worker))[0]
    const documentId = original.jobs[0].documentId
    const match = { siteName: '合成公司官网名称', sourceName: '合成简历项目组' }
    expect(await page.evaluate(async ({ match, job }) => {
      const session = location.pathname.split('/').at(-1)
      return (await fetch('/api/agent/official-applications/' + session + '/jobs/' + job + '/experience-match', {
        method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-Knowvia-Account': 'local-resume-preview' },
        body: JSON.stringify(match),
      })).status
    }, { match, job: systems.feishu.catalogId })).toBe(200)
    const name = application.locator('[data-form-field-name="name"] input')
    await expect(name).toHaveValue(profile.name)
    const writes = async () => (await injections(worker)).filter(item => item.hasProfile && item.documentIds.includes(documentId!)).length
    const resume = card.getByRole('button', { name: '继续填写', exact: true })
    const chat = page.getByRole('textbox', { name: '询问投递进度' })
    for (const entry of ['card', 'chat', 'url']) {
      const oldDecisions = formDecisions
      const oldWrites = await writes()
      if (entry === 'card') await resume.click({ timeout: 6000 })
      else {
        await chat.fill(entry === 'url' ? application.url() + '\n继续' : '请继续填写这个岗位的申请表')
        await chat.press('Enter')
      }
      await expect.poll(() => formDecisions).toBeGreaterThan(oldDecisions)
      await expect.poll(writes).toBeGreaterThan(oldWrites)
      const matches = await worker.evaluate(async () => (await chrome.storage.session.get('knowvia-official-autofill'))['knowvia-official-autofill'][0].profile.experienceMatches)
      expect(matches).toContainEqual({ jobId: systems.feishu.catalogId, ...match })
      await expect(resume).toBeEnabled()
    }
    expect((await tasks(worker))[0].taskId).toBe(original.taskId)
    await expect(name).toHaveValue(profile.name)
    await expect(application.locator('#consent')).not.toBeChecked()
    expect(await application.evaluate(() => Boolean((window as any).fixtureSubmitted))).toBe(false)
    expect(fixture.nonGetRequests()).toBe(0)
  }, {
    invokeApplicationDecision: async (_model, evidence) => {
      if (evidence.phase === 'form') formDecisions++
      return evidence.allowed[0]
    },
    invoke: async ({ applicationTools }) => {
      applicationTools?.propose?.({ action: 'continue', positions: [1] })
      return { fullContent: '继续填写。', reasoningContent: '' }
    },
  })
})

test('原表单关闭后跟随用户新开的同岗位标签，切换分区时主模型按现场重新判断', async () => {
  test.setTimeout(100000)
  const sections: string[] = []
  await withExtension(async (context, worker) => {
    const system = systems.feishu
    const fixture = await installFixtures(context, 'feishu', false, false, false, html =>
      html.replace('</form>', '<button type="button" role="tab">实习经历</button><section class="applyFormModuleWrapper__example"><div class="applyFormModuleWrapper-text">项目经历</div><input aria-label="项目名称"></section></form>'))
    const { page, application } = await startFromUi(context, 'feishu', false, worker)
    const card = page.getByLabel('官网填写进度')
    await expect(card).toContainText('部分项目需要处理', { timeout: 30000 })
    const previous = (await tasks(worker))[0]
    await application.close()
    await expect(card).toContainText('等待打开岗位')
    await worker.evaluate(() => chrome.storage.session.remove('knowvia-official-autofill'))
    await page.reload()
    await expect(card.getByRole('link', { name: '打开岗位官网' })).toBeVisible({ timeout: 25000 })
    const replacement = await context.newPage()
    await replacement.goto(system.origin + '/Campus_test/position/7700813619571362000/detail')
    await expect(card).toContainText('等待打开岗位')
    await replacement.goto(system.origin + system.applyPath)
    await replacement.bringToFront()
    await expect(replacement.locator('[data-form-field-name="name"] input').first()).not.toHaveValue('', { timeout: 20000 })
    await expect(card).toContainText('部分项目需要处理', { timeout: 20000 })
    await replacement.getByRole('tab', { name: '实习经历' }).click()
    await expect.poll(() => sections, { timeout: 15000 }).toContain('internship')
    await replacement.getByRole('textbox', { name: '项目名称' }).click()
    await expect.poll(() => sections, { timeout: 15000 }).toContain('project')
    expect((await tasks(worker))[0].taskId).toBe(previous.taskId)
    expect(fixture.nonGetRequests()).toBe(0)
  }, { invokeApplicationDecision: async (_model, evidence) => {
    if (evidence.phase === 'form' && evidence.section) sections.push(evidence.section)
    return evidence.allowed[0]
  } })
})

test('恢复双岗位时各自接续，缺少一个原标签仍可跟随另一个岗位', async () => {
  test.setTimeout(90000)
  await withExtension(async (context, worker) => {
    const fixture = await installFixtures(context, 'feishu', true)
    const { page, application } = await startFromUi(context, 'feishu', true, worker)
    const panel = page.getByLabel('官网填写进度')
    await expect(panel).toContainText('完成登录或验证')
    await page.getByRole('button', { name: '停止后续处理' }).click()
    await expect.poll(async () => (await tasks(worker))[0].state).toBe('cancelled')
    await application.close()
    const original = page.url().split('/').at(-1)!
    const replacement = await context.newPage()
    await replacement.goto(systems.feishu.origin + systems.feishu.loginPath)
    const second = { jobId: systems.beisen.catalogId, company: '第二家合成企业', title: '合成实习',
      jobUrl: systems.beisen.origin + systems.beisen.detailPath }
    const id = await page.evaluate(async ({ original, second }) => {
      const api = '/api/agent/official-applications'
      const headers = { 'Content-Type': 'application/json', 'X-Knowvia-Account': 'local-resume-preview' }
      const { ownerId, resumeId, resumeRevision, modelSelection, jobs } = await (await fetch(api + '/' + original, { headers })).json()
      const response = await fetch(api, { method: 'POST', headers, body: JSON.stringify({
        operationId: crypto.randomUUID(), ownerId, resumeId, resumeRevision, modelSelection, jobs: [second, jobs[0]],
      }) })
      if (!response.ok) throw Error('创建测试批次失败 ' + response.status)
      const { sessionId } = await response.json()
      const written = await fetch(api + '/' + sessionId + '/progress', { method: 'PUT', headers, body: JSON.stringify({
        version: 1, state: 'running', jobs: [
          { jobId: second.jobId, state: 'needs_attention', details: { step: 'review_form', pauseReason: 'manual_review_required', nextAction: 'open_website' } },
          { jobId: jobs[0].jobId, state: 'waiting_login', details: { step: 'check_login', pauseReason: 'login_required', nextAction: 'open_website' } },
        ],
      }) })
      if (!written.ok) throw Error('保存测试进度失败 ' + written.status)
      return sessionId
    }, { original, second })
    await page.goto('http://127.0.0.1:5197/agent-learning/chat/' + id)
    const cards = panel.getByRole('list', { name: '本次投递岗位' }).locator(':scope > li')
    await expect(cards.nth(0).getByRole('link', { name: '打开岗位官网' })).toBeVisible({ timeout: 20000 })
    await expect(cards.nth(1)).toContainText(/待验证码|待登录/)
    await expect(cards.nth(1)).toContainText(/上次成功读取|最近.*读取/, { timeout: 20000 })
    await expect(cards.nth(0)).toContainText('等待打开岗位')
    expect(fixture.nonGetRequests()).toBe(0)
  })
})

test('聊天重新填写在助手重载后只恢复同一失败岗位', async () => {
  test.setTimeout(90000)
  await withExtension(async (context, worker) => {
    const fixture = await installFixtures(context, 'feishu', true)
    const { page, application } = await startFromUi(context, 'feishu', true, worker)
    const card = page.getByLabel('官网填写进度')
    await expect(card).toContainText('完成登录或验证')
    const oldTask = (await tasks(worker))[0]
    const originalChat = page.url()
    await worker.evaluate(() => chrome.storage.session.remove('knowvia-official-autofill'))
    // A pre-upgrade worker could have persisted a terminal failure after leaving the job.
    await page.evaluate(async sessionId => {
      const url = '/api/agent/official-applications/' + sessionId
      const headers = { 'Content-Type': 'application/json', 'X-Knowvia-Account': 'local-resume-preview' }
      const { progress } = await (await fetch(url, { headers })).json()
      const saved = await fetch(url + '/progress', { method: 'PUT', headers, body: JSON.stringify({
        ...progress, version: progress.version + 1, state: 'finished',
        jobs: progress.jobs.map(({ jobId }: { jobId: string }) => ({ jobId, state: 'failed', details: { step: 'complete' } })),
      }) })
      if (!saved.ok) throw Error('合成失败状态未写入：' + saved.status)
    }, originalChat.split('/').at(-1)!)
    await page.reload()
    await expect(card.getByRole('button', { name: '重新填写' })).toBeVisible()
    let temporaryReadErrors = 0
    await page.route('**/api/agent/official-applications/' + new URL(originalChat).pathname.split('/').at(-1), route => {
      if (route.request().method() !== 'GET' || temporaryReadErrors >= 3) return route.fallback()
      temporaryReadErrors++
      return route.fulfill({ status: 503, json: { message: '合成临时读取失败' } })
    })
    const reopened = context.waitForEvent('page', { timeout: 25000 })
    const question = page.getByRole('textbox', { name: '询问投递进度' })
    await question.fill('重新填写')
    await question.press('Enter')
    const newApplication = await reopened
    await newApplication.goto(systems.feishu.origin + systems.feishu.applyPath)
    await expect(newApplication).toHaveURL(systems.feishu.origin + systems.feishu.loginPath)
    await expect(card).toContainText('完成登录或验证')
    await expect(page.getByText(/已收到重试指令/)).toBeVisible()
    expect(page.url()).toBe(originalChat)
    expect(temporaryReadErrors).toBe(3)
    expect((await tasks(worker))[0]).toMatchObject({ taskId: oldTask.taskId, jobs: [{ state: 'waiting_login', attempt: 1 }] })
    expect((await injections(worker)).some(item => item.hasProfile)).toBe(false)
    expect(fixture.nonGetRequests()).toBe(0)
  })
})

test('导入简历核对并保存后，刷新投递入口并由真实扩展填写飞书合成申请表', async () => {
  test.setTimeout(120000)
  await withExtension(async (context, worker) => {
    const fixture = await installFixtures(context, 'feishu', false, true)
    const review = await context.newPage()
    await review.goto('http://127.0.0.1:5197/workspace/resumes')
    await reviewTemplate(review, '官网填写合成简历.docx', profile)
    await review.close()
    const { page, application } = await startFromUi(context, 'feishu')
    await verifyCompletion(page, application, worker, 'feishu')
    expect(fixture.nonGetRequests()).toBe(0)
  })
})

test('飞书实际登录URL等待期间不下发profile，模拟用户登录后自动恢复同一任务', async () => {
  test.setTimeout(120000)
  await withExtension(async (context, worker) => {
    const fixture = await installFixtures(context, 'feishu', true)
    const { page, application } = await startFromUi(context, 'feishu')
    await expect(application).toHaveURL(`${systems.feishu.origin}${systems.feishu.loginPath}`)
    await expect(page.getByLabel('官网填写进度')).toContainText('完成登录或验证', { timeout: 30000 })
    const dialog = page.getByLabel('官网填写进度')
    const row = dialog.getByRole('list', { name: '本次投递岗位' }).getByRole('listitem').first()
    await expect(row).toContainText('合成企业 · 合成实习')
    await expect(row).toContainText('待验证码')
    await row.getByRole('button', { name: '前往验证' }).click()
    await expect.poll(() => worker.evaluate(async () => (await chrome.tabs.query({ active: true })).map(tab => tab.url)))
      .toContain(application.url())
    await page.bringToFront()
    await expect(page.getByRole('dialog')).toHaveCount(0)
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


test('飞书区号和手机号由 Agent 准备，验证卡先显示，确认隐私后发送并登录', async () => {
  test.setTimeout(90000)
  let releaseModel!: () => void
  const held = new Promise<void>(resolve => { releaseModel = resolve })
  const inputs: unknown[] = []
  await withExtension(async context => {
    const system = systems.feishu
    await installFixtures(context, 'feishu')
    await context.route(system.origin + '/**', route => {
      const { pathname } = new URL(route.request().url())
      if (pathname === system.applyPath) return route.fulfill({ contentType: 'text/html; charset=utf-8',
        body: `<script>location.replace(${JSON.stringify(system.origin + system.loginPath)})</script>` })
      if (pathname === '/' + system.site + '/login') return route.fulfill({ contentType: 'text/html; charset=utf-8',
        body: `<main><form><h1>登录</h1><div>
          <button type="button" id="country" role="combobox" aria-label="国家/地区区号">请选择</button>
          <div id="choices" hidden><div role="option" id="mainland">中国大陆 <span>+86</span></div></div>
          <input id="phone" placeholder="手机号码"></div>
          <input id="code" placeholder="验证码">
          <button type="button" id="send" disabled>获取验证码</button>
          <button type="button" id="login" disabled>登录</button>
          <label><input id="privacy" type="checkbox">同意并阅读《隐私声明》</label>
        </form></main>
        <script>
          const field = id => document.getElementById(id)
          const update = () => setTimeout(() => {
            field('send').disabled = field('country').textContent !== '+86' || !field('phone').value || !field('privacy').checked
            field('login').disabled = !field('code').value || !field('privacy').checked
          }, 120)
          field('country').onclick = () => { field('choices').hidden = !field('choices').hidden }
          field('mainland').onclick = () => { field('country').textContent = '+86'; field('choices').hidden = true; update() }
          for (const id of ['phone', 'privacy', 'code']) field(id).addEventListener('input', update)
          field('send').onclick = () => { document.body.dataset.sent = String(Number(document.body.dataset.sent || 0) + 1) }
          field('login').onclick = () => { document.body.dataset.verified = String(field('code').value === '123987') }
        </script>` })
      return route.fallback()
    })
    const { page, application } = await startFromUi(context, 'feishu', false)
    const card = page.getByLabel('官网填写进度')
    const send = card.getByRole('button', { name: '获取验证码' })
    await expect(send).toBeVisible({ timeout: 7000 })
    await expect(send).toBeDisabled()
    await expect(application.locator('#country')).toHaveText('+86')
    await expect(application.locator('#phone')).toHaveValue(profile.phone)
    await expect(card.locator('[data-tone="verification"]').first()).toBeVisible()
    await expect(card.getByText(/上次成功读取/)).toBeVisible()
    releaseModel()
    await expect(application.locator('#privacy')).not.toBeChecked()
    await expect(application.locator('body')).not.toHaveAttribute('data-sent', /./)
    await application.locator('#privacy').check()
    await expect(send).toBeEnabled({ timeout: 5000 })
    await send.click()
    await expect(application.locator('body')).toHaveAttribute('data-sent', '1')
    await card.getByLabel('输入官网短信或邮箱验证码').fill('123987')
    await card.getByRole('button', { name: '提交验证码' }).click()
    await expect(application.locator('body')).toHaveAttribute('data-verified', 'true')
    expect(inputs).not.toContainEqual(expect.objectContaining({ phase: 'verification', stage: 'ready' }))
  }, {
    defaultModel: { provider: 'Deepseek', apiKey: 'synthetic' },
    invokeApplicationDecision: async (_config, evidence) => {
      if (evidence.phase !== 'verification') return evidence.allowed[0]
      inputs.push(evidence)
      await held
      return evidence.allowed[0]
    },
  })
})

test('一键投递后离开任务页，后台继续观察官网验证直至同岗位回执', async () => {
  test.setTimeout(100000)
  const decisions: { phase: string; live?: true; stage?: string; allowed: string[] }[] = []
  await withExtension(async (context, worker) => {
    const system = systems.feishu
    await installFixtures(context, 'feishu')
    let openedDetail = false
    await context.route(system.origin + '/**', route => {
      const url = new URL(route.request().url())
      if (url.pathname === system.applyPath) {
        const next = openedDetail ? system.loginPath : system.detailPath
        return route.fulfill({ contentType: 'text/html; charset=utf-8',
          body: `<script>location.replace(${JSON.stringify(system.origin + next)})</script>` })
      }
      if (url.pathname === system.detailPath) {
        openedDetail = true
        return route.fulfill({ contentType: 'text/html; charset=utf-8', body:
          `<main><div class="job-header"><h1 class="job-title">合成实习</h1><a id="apply" href="${system.applyPath}">申请职位</a></div></main>
          <script>if(sessionStorage.getItem('verified')) document.getElementById('apply').outerHTML = '<span>已投递</span>'</script>` })
      }
      if (url.pathname !== '/' + system.site + '/login') return route.abort()
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: `
        <main><form><h1>登录</h1><input type="tel" aria-label="手机号码">
          <input id="code" autocomplete="one-time-code" placeholder="验证码">
          <button type="button" id="send">获取验证码</button><button type="button" id="login">登录</button>
          <p role="status" id="status"></p></form>
          <div role="dialog" hidden id="challenge"><h2>请完成安全验证</h2><button id="dismiss">关闭</button></div>
        </main><script>
          const el = id => document.getElementById(id);
          let requested = 0;
          el('send').onclick = () => {
            if (++requested === 1) { el('challenge').hidden = false; return }
            el('send').textContent = '59秒后重新发送'; el('send').disabled = true;
            el('status').textContent = '验证码已发送';
          };
          el('dismiss').onclick = () => { el('challenge').hidden = true; el('send').textContent = '重新发送' };
          el('login').onclick = () => {
            if (el('code').value === '582901') {
              sessionStorage.setItem('verified', 'true'); location.assign(${JSON.stringify(system.origin + system.detailPath)});
            }
            else el('status').textContent = '验证码错误';
          };
        </script>` })
    })
    const { page, application } = await startFromUi(context, 'feishu', false, worker)
    await expect(page).toHaveURL(/\/agent-learning\/chat\/[\w-]+/)
    const sessionId = new URL(page.url()).pathname.split('/').at(-1)!
    const resource = '/api/agent/official-applications/' + sessionId
    const read = () => page.evaluate(async path => {
      const res = await fetch(path, { headers: { 'X-Knowvia-Account': 'local-resume-preview' } })
      if (!res.ok) throw new Error('合成会话读取失败 ' + res.status)
      return res.json()
    }, resource)
    const stage = async () => {
      const gate = (await read()).progress?.jobs[0]?.details?.agent
      return gate?.result?.source === 'main' ? gate.evidence.stage : undefined
    }
    await expect.poll(async () => (await read()).progress?.jobs[0]?.details?.contactStatus, { timeout: 18000 }).toBe('verified')
    const workspace = 'http://127.0.0.1:5197/workspace/resumes'
    await page.goto(workspace)
    await expect(page.getByLabel('官网填写进度')).toHaveCount(0)
    const callers: string[] = []
    page.on('request', req => {
      if (req.url().endsWith('/decision') && req.method() === 'POST') callers.push(req.frame().url())
    })
    await application.bringToFront()
    await application.getByRole('button', { name: '获取验证码' }).click()
    await expect.poll(stage, { timeout: 15000 }).toBe('challenge')
    const challengeId = (await read()).progress.jobs[0].details.agent.id
    await application.getByRole('button', { name: '关闭' }).click()
    await expect.poll(stage, { timeout: 15000 }).toBe('challenge_closed')
    const stale = await page.evaluate(async ({ path, decisionId }) => {
      const res = await fetch(path, { method: 'POST', headers: {
        'Content-Type': 'application/json', 'X-Knowvia-Account': 'local-resume-preview',
      }, body: JSON.stringify({ decisionId }) })
      return { status: res.status, code: (await res.json()).code }
    }, { path: resource + '/jobs/' + system.catalogId + '/decision', decisionId: challengeId })
    expect(stale).toEqual({ status: 409, code: 'stale_decision' })
    await application.getByRole('button', { name: '重新发送' }).click()
    await expect.poll(stage, { timeout: 15000 }).toBe('sms_sent')
    await application.locator('#code').fill('999000')
    await application.getByRole('button', { name: '登录' }).click()
    await expect.poll(stage, { timeout: 15000 }).toBe('code_error')
    await application.locator('#code').fill('582901')
    await application.getByRole('button', { name: '登录' }).click()
    await expect.poll(async () => (await read()).progress?.jobs[0].state, { timeout: 15000 }).toBe('submitted')
    const saved = await read()
    expect(saved.progress.jobs[0].details).toMatchObject({ receipt: 'confirmed', receiptSource: 'job_detail' })
    expect(decisions[0]).toMatchObject({ phase: 'start', live: true, allowed: ['open_job', 'manual'] })
    expect(decisions.filter(call => call.phase === 'navigation').map(call => call.allowed[0])).toEqual(['inspect_page', 'enter_form'])
    const stages = decisions.filter(decision => decision.phase === 'verification').map(decision => decision.stage)
    expect(stages.filter((stage, i) => !i || stages[i - 1] !== stage)).toEqual(['challenge', 'challenge_closed', 'sms_sent', 'code_error'])
    expect(decisions.every(decision => decision.live)).toBe(true)
    expect(callers.filter(url => url === workspace).length).toBeGreaterThanOrEqual(5)
    expect(JSON.stringify([saved.progress, saved.activity, decisions])).not.toMatch(/582901|999000|13800138000/)
    await expect(page).toHaveURL(workspace)
  }, { invokeApplicationDecision: async (_model, evidence) => {
    decisions.push(evidence)
    return evidence.allowed[0]
  } })
})

test('主模型读取十四个控件但没有可填项时，岗位卡能在同一页面重新读取', async () => {
  test.setTimeout(75000)
  let reads = 0
  await withExtension(async (context, worker) => {
    await installFixtures(context, 'feishu')
    await context.route(systems.feishu.origin + '/**', route => route.fulfill({ contentType: 'text/html; charset=utf-8',
      body: '<main><form>' + '<input aria-label="选填内容">'.repeat(14) + '</form></main>' }))
    const { page, application } = await startFromUi(context, 'feishu', false, worker)
    const card = page.getByLabel('官网填写进度')
    await expect.poll(() => reads, { timeout: 25000 }).toBe(1)
    const resume = card.getByRole('button', { name: '继续填写', exact: true })
    await expect(resume).toBeEnabled()
    await expect(card.getByRole('status').filter({ hasText: '14 个可编辑控件' })).toBeVisible()
    await resume.click()
    await expect.poll(() => reads).toBe(2)
    await expect(resume).toBeEnabled()
    await expect(application.locator('input')).toHaveCount(14)
    expect((await tasks(worker))[0].jobs[0].state).toBe('needs_attention')
    await expect(card.getByRole('button', { name: '确认提交该岗位' })).toHaveCount(0)
  }, { invokeApplicationDecision: async (_model, evidence) => {
    if (evidence.allowed[0] === 'read_fields') reads++
    return evidence.allowed[0]
  } })
})

test('首次读取已填完整的陌生表单即可核对并展示提交确认', async () => {
  await withExtension(async (context, worker) => {
    await installFixtures(context, 'feishu')
    await context.route(systems.feishu.origin + '/**', route => route.fulfill({ contentType: 'text/html; charset=utf-8',
      body: '<main><form onsubmit="event.preventDefault();document.body.dataset.sent=1"><label>毕业院校<input required value="合成大学"></label><button type="submit">提交申请</button></form></main>' }))
    const { page, application } = await startFromUi(context, 'feishu', false, worker)
    await expect(page.getByLabel('官网填写进度').getByRole('button', { name: '确认提交该岗位' })).toBeEnabled({ timeout: 20000 })
    expect(await application.locator('body').getAttribute('data-sent')).toBeNull()
  })
})

test('陌生官网表单在决策期间保留用户手填，逐项核对后由本人确认提交', async () => {
  test.setTimeout(75000)
  let releaseOld!: () => void
  const held = new Promise<void>(resolve => { releaseOld = resolve })
  const actions: string[] = []
  let firstGate = true
  await withExtension(async (context, worker) => {
    const system = systems.feishu
    await installFixtures(context, 'feishu')
    await context.route(system.origin + '/**', route => route.fulfill({ contentType: 'text/html; charset=utf-8',
      body: `<!doctype html><main><h1>合成实习申请</h1><form>
        <label for="days">每周可实习天数</label><input id="days" type="number" min="1" max="7" required>
        <label for="city">可到岗城市</label><select id="city" required>
          <option value="">请选择</option><option value="sz">深圳</option><option value="sh">上海</option>
        </select><button type="submit">提交申请</button></form><p role="status"></p></main>
        <script>document.querySelector('form').onsubmit = event => {
          event.preventDefault();
          document.body.dataset.submitted = String(Number(document.body.dataset.submitted || 0) + 1);
          document.querySelector('[role=status]').textContent = '申请提交成功';
        }</script>` }))
    const { page, application } = await startFromUi(context, 'feishu', false, worker)
    const card = page.getByLabel('官网填写进度')
    const submits = () => application.locator('body').getAttribute('data-submitted')
    const days = application.getByLabel('每周可实习天数')
    await expect.poll(() => actions, { timeout: 20000 }).toContain('hold_read_fields')
    await days.fill('4')
    try {
      await expect.poll(() => actions, { timeout: 6500 }).toContain('read_fields')
    } finally { releaseOld() }
    await expect(card.getByLabel('可到岗城市')).toBeVisible({ timeout: 12000 })
    await expect(card.getByLabel('每周可实习天数')).toHaveCount(0)
    await expect(days).toHaveValue('4')
    await expect(card.getByRole('button', { name: '确认提交该岗位' })).toHaveCount(0)
    await card.getByLabel('可到岗城市').selectOption({ label: '深圳' })
    await card.getByRole('button', { name: '填写已回答项' }).click()
    await expect(application.getByLabel('可到岗城市')).toHaveValue('sz')
    const confirm = card.getByRole('button', { name: '确认提交该岗位' })
    await expect(confirm).toBeEnabled({ timeout: 17000 })
    expect(actions).toContain('prepare_confirmation')
    expect(actions.slice(0, 3)).toEqual(['open_job', 'inspect_page', 'hold_read_fields'])
    expect(await submits()).toBeNull()
    await expect(days).toHaveValue('4')
    await confirm.click()
    await expect(card).toContainText('官网已确认该岗位投递成功。')
    await expect.poll(submits).toBe('1')
    const result = await page.evaluate(async () => {
      const url = '/api/agent/official-applications/' + location.pathname.split('/').at(-1)
      const response = await fetch(url, { headers: { 'X-Knowvia-Account': 'local-resume-preview' } })
      return (await response.json()).progress.jobs[0]
    })
    expect(result).toMatchObject({ state: 'submitted', details: { receipt: 'confirmed' } })
  }, { invokeApplicationDecision: async (_model, evidence) => {
    const planned = evidence.allowed[0]
    if (planned === 'read_fields' && firstGate) {
      firstGate = false
      actions.push('hold_read_fields')
      await held
      return 'manual'
    }
    actions.push(planned)
    return planned
  } })
})

test('飞书重填跳回已投递岗位详情时同步既有投递，不填写或提交', async () => {
  test.setTimeout(90000)
  await withExtension(async (context, worker) => {
    const system = systems.feishu
    await installFixtures(context, 'feishu', false, false, true)
    const anotherJob = system.detailPath.replace(system.jobId, '7700813619571362099')
    let destination = anotherJob
    let nonGetRequests = 0
    await context.route(system.origin + '/**', async route => {
      if (route.request().method() !== 'GET') nonGetRequests++
      const { pathname } = new URL(route.request().url())
      if (pathname === system.applyPath) return route.fulfill({ contentType: 'text/html; charset=utf-8',
        body: `<script>location.replace(${JSON.stringify(system.origin + destination)})</script>` })
      if (pathname === system.detailPath || pathname === anotherJob) return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: '<!doctype html><main><header><div><div><div><span>合成实习</span></div></div></div><span>已投递</span></header><h2>职位描述</h2></main>',
      })
      return route.fallback()
    })
    const { page, application } = await startFromUi(context, 'feishu', false)
    await expect(application).toHaveURL(system.origin + anotherJob)
    const card = page.getByLabel('官网填写进度')
    await expect(card).toContainText('等待打开岗位')
    expect((await injections(worker)).some(item => item.hasProfile)).toBe(false)

    destination = system.detailPath
    await application.bringToFront()
    await application.goto(system.origin + system.applyPath)
    await expect(application).toHaveURL(system.origin + system.detailPath)
    await expect(card).toContainText('官网显示该岗位已有投递记录', { timeout: 10000 })
    await expect(card.getByRole('button', { name: '重新填写' })).toHaveCount(0)
    await expect(card.getByRole('button', { name: '确认提交该岗位' })).toHaveCount(0)
    expect((await injections(worker)).some(item => item.hasProfile)).toBe(false)
    expect(nonGetRequests).toBe(0)
    await page.reload()
    await expect(card).toContainText('官网显示该岗位已有投递记录')
    await card.getByRole('link', { name: '返回岗位列表' }).click()
    await expect(page.getByRole('table').getByRole('row').nth(2).getByRole('link', { name: '已投递' })).toBeVisible()
  })
})

test('飞书回同岗位详情但无回执时，主模型接管三次重读并留出人工核对', async () => {
  test.setTimeout(90000)
  const decisions: { readRetries: number; live?: true; receiptRead?: string; allowed: string[] }[] = []
  let auxiliaryCalls = 0
  await withExtension(async (context, worker) => {
    const system = systems.feishu
    await installFixtures(context, 'feishu')
    await context.route(system.origin + '/**', route => {
      const { pathname } = new URL(route.request().url())
      if (pathname === system.applyPath) return route.fulfill({ contentType: 'text/html; charset=utf-8',
        body: `<script>location.replace(${JSON.stringify(system.origin + system.detailPath)})</script>` })
      if (pathname === system.detailPath) return route.fulfill({ contentType: 'text/html; charset=utf-8',
        body: '<main><header><h1>合成实习</h1></header><aside><span>已投递</span></aside></main>' })
      return route.fallback()
    })
    const { page, application } = await startFromUi(context, 'feishu', false)
    await expect(application).toHaveURL(system.origin + system.detailPath)
    const card = page.getByLabel('官网填写进度')
    await expect(card).toContainText('请在官网核对', { timeout: 45000 })
    await expect(card.getByRole('button', { name: '确认提交该岗位' })).toHaveCount(0)
    await expect(card.getByRole('button', { name: '查看官网' })).toBeVisible()
    expect((await injections(worker)).some(item => item.hasProfile)).toBe(false)
    expect(auxiliaryCalls).toBe(0)
    expect(decisions.map(call => call.readRetries)).toEqual([0, 1, 2, 3])
    expect(decisions.every(call => call.live && call.receiptRead === 'not_visible')).toBe(true)
    expect(decisions.at(-1)?.allowed).toEqual(['manual'])
    const saved = () => page.evaluate(async () => {
      const id = location.pathname.split('/').at(-1)
      const response = await fetch('/api/agent/official-applications/' + id,
        { headers: { 'X-Knowvia-Account': 'local-resume-preview' } })
      return (await response.json()).progress
    })
    await expect.poll(saved).toMatchObject({ assistantVersion: await worker.evaluate(() => chrome.runtime.getManifest().version), jobs: [{
      state: 'needs_attention', details: { agent: {
        evidence: { phase: 'navigation', readRetries: 3 }, result: { action: 'manual', source: 'main' },
      } },
    }] })
  }, {
    defaultModel: { provider: 'Deepseek', apiKey: 'synthetic' },
    invokeApplicationDecision: async (_config, evidence) => {
      if (evidence.phase === 'navigation') {
        decisions.push(evidence)
        return evidence.allowed.includes('retry_read') ? 'retry_read' : 'manual'
      }
      return evidence.allowed[0]
    },
    invokeApplicationRecovery: async () => { auxiliaryCalls++; return 'manual' },
  })
})

test('北森同站跳转重读后，原标签回到同一岗位表单即恢复填写', async () => {
  test.setTimeout(75000)
  const redirectReads: number[] = []
  await withExtension(async (context, worker) => {
    const system = systems.beisen
    await installFixtures(context, 'beisen')
    let redirect = true
    await context.route(system.origin + '/**', route => {
      const { pathname } = new URL(route.request().url())
      if (redirect && pathname === '/form') return route.fulfill({ contentType: 'text/html',
        body: '<script>location.replace("/transition")</script>' })
      if (pathname === '/transition') return route.fulfill({ contentType: 'text/html', body: '<main>Loading</main>' })
      return route.fallback()
    })
    const { page, application } = await startFromUi(context, 'beisen', false, worker)
    const card = page.getByLabel('官网填写进度')
    await expect(card).toContainText('官网跳转后未能匹配所选岗位', { timeout: 30000 })
    expect(redirectReads).toEqual([0,1,2,3])
    expect((await injections(worker)).some(item => item.hasProfile)).toBe(false)
    redirect = false
    await application.goto(system.origin + system.applyPath)
    await expect(application.locator('[data-key="name"] input')).toHaveValue(profile.name, { timeout: 20000 })
    await expect(card).toContainText('部分项目需要处理')
  }, { invokeApplicationDecision: async (_model, evidence) => {
    if (evidence.phase === 'navigation') redirectReads.push(evidence.readRetries)
    return evidence.allowed[0]
  } })
})

test('飞书重读耗尽停在中转页时回到同职位只读核对真实职位标题区域', async () => {
  test.setTimeout(90000)
  const navigation: number[] = []
  const redirectActions: string[][] = []
  await withExtension(async (context, worker) => {
    const system = systems.feishu
    const intermediate = '/Campus_test/'
    await installFixtures(context, 'feishu')
    let writes = 0
    await context.route(system.origin + '/**', route => {
      const { pathname } = new URL(route.request().url())
      if (route.request().method() !== 'GET') writes++
      if (pathname === system.applyPath) return route.fulfill({ contentType: 'text/html; charset=utf-8',
        body: `<script>location.replace(${JSON.stringify(system.origin + intermediate)})</script>` })
      if (pathname === intermediate) return route.fulfill({ contentType: 'text/html; charset=utf-8',
        body: '<main>加入度小满</main>' })
      if (pathname === system.detailPath) return route.fulfill({ contentType: 'text/html; charset=utf-8',
        body: '<main><div class="job-header sofiaBold"><span class="job-title">合成实习</span>' +
          (navigation.length >= 4 ? '<a aria-disabled="true"><p>已投递</p></a>' : '') + '</div></main>' })
      return route.fallback()
    })
    const { page, application } = await startFromUi(context, 'feishu', false)
    const card = page.getByLabel('官网填写进度')
    await expect(card).toContainText('官网显示该岗位已有投递记录', { timeout: 45000 })
    await expect(application).toHaveURL(system.origin + system.detailPath)
    expect(navigation).toEqual([0, 1, 2, 3])
    expect(redirectActions.slice(0, 3)).toEqual([['retry_read'], ['retry_read'], ['retry_read']])
    expect((await injections(worker)).some(item => item.hasProfile)).toBe(false)
    expect(writes).toBe(0)
    await page.reload()
    await expect(card).toContainText('官网显示该岗位已有投递记录')
  }, {
    defaultModel: { provider: 'Deepseek', apiKey: 'synthetic' },
    invokeApplicationDecision: async (_config, evidence) => {
      if (evidence.phase === 'navigation') {
        navigation.push(evidence.readRetries)
        if (evidence.reason === 'intermediate_redirect') redirectActions.push(evidence.allowed)
        return evidence.allowed.includes('retry_read') ? 'retry_read' : 'manual'
      }
      return evidence.allowed[0]
    },
  })
})

test('官网表单的提交回执才触发已投递置底，重新打开列表仍保留', async () => {
  test.setTimeout(120000)
  await withExtension(async (context, worker) => {
    const fixture = await installFixtures(context, 'feishu', false, false, true)
    const { page, application } = await startFromUi(context, 'feishu', false)
    await verifyCompletion(page, application, worker, 'feishu')
    const listing = await context.newPage()
    await listing.goto('http://127.0.0.1:5197/applications?source=catalog')
    const table = listing.getByRole('table')
    await expect(table.getByRole('row').nth(1)).toContainText('合成实习')
    await expect(table.getByRole('link', { name: '已投递' })).toHaveCount(0)
    await application.evaluate(() => {
      const notice = document.createElement('div')
      notice.id = 'synthetic-application-receipt'
      notice.setAttribute('role', 'status')
      notice.textContent = '草稿保存成功'
      document.body.append(notice)
    })
    await expect.poll(async () => (await tasks(worker))[0].jobs[0].state).toBe('needs_attention')
    await expect(table.getByRole('link', { name: '已投递' })).toHaveCount(0)
    await application.evaluate(() => {
      document.querySelector('#synthetic-application-receipt')!.textContent = '投递成功'
    })
    await expect(page.getByLabel('官网填写进度')).toContainText('官网已确认该岗位投递成功。')
    await expect.poll(() => page.evaluate(async () => {
      const sessionId = location.pathname.split('/').at(-1)
      const response = await fetch('/api/agent/official-applications/' + sessionId, {
        headers: { 'X-Knowvia-Account': 'local-resume-preview' },
      })
      return (await response.json()).progress?.jobs[0]?.details
    })).toMatchObject({ step: 'complete', receipt: 'confirmed', lastObservedAt: expect.any(Number) })
    await listing.reload()
    await expect(table.getByRole('row').nth(1)).toContainText('未投递对照岗位')
    await expect(table.getByRole('row').nth(2).getByRole('link', { name: '已投递' })).toBeVisible()
    const reopened = await context.newPage()
    await reopened.goto('http://127.0.0.1:5197/applications?source=catalog')
    await expect(reopened.getByRole('table').getByRole('row').nth(2).getByRole('link', { name: '已投递' })).toBeVisible()
    expect(fixture.nonGetRequests()).toBe(0)
  })
})

test('提交响应丢失后只核对官网回执，停止后续处理仍可置底', async () => {
  test.setTimeout(120000)
  await withExtension(async (context, worker) => {
    await installFixtures(context, 'feishu', false, false, true, html => html
      .replace(/^<div class="ud-formily-item unknown"[^\r\n]+/gm, '')
      .replace('type="submit">提交<', 'type="submit">提交申请<')
      .replace('window.fixtureSubmitted=true', 'window.fixtureSubmitted=(window.fixtureSubmitted||0)+1'))
    const { page, application } = await startFromUi(context, 'feishu', false)
    const card = page.getByLabel('官网填写进度')
    const confirm = card.getByRole('button', { name: '确认提交该岗位' })
    await expect(confirm).toBeVisible()
    expect(await application.evaluate(() => (window as any).fixtureSubmitted ?? 0)).toBe(0)
    const listing = await context.newPage()
    await listing.goto('http://127.0.0.1:5197/applications?source=catalog')
    const table = listing.getByRole('table')
    await expect(table.getByRole('row').nth(1)).toContainText('合成实习')
    await worker.evaluate(() => {
      const execute = chrome.scripting.executeScript.bind(chrome.scripting)
      chrome.scripting.executeScript = (async (details: chrome.scripting.ScriptInjection<unknown[], unknown>) => {
        const results = await execute(details)
        if ((details.args?.[0] as { action?: unknown } | undefined)?.action === 'submit')
          throw new Error('synthetic reply lost after website click')
        return results
      }) as typeof chrome.scripting.executeScript
    })
    let interruptedSync = false
    await page.route('**/official-applications/*/progress', route => {
      if (!interruptedSync && route.request().postDataJSON()?.jobs[0].details?.receipt === 'unknown') {
        interruptedSync = true
        return route.abort()
      }
      return route.fallback()
    })
    await page.bringToFront()
    await confirm.click()
    await expect(card.getByText('待核对', { exact: true })).toBeVisible()
    await expect(confirm).toHaveCount(0)
    const progress = () => page.evaluate(async () => {
      const sessionId = location.pathname.split('/').at(-1)
      const response = await fetch('/api/agent/official-applications/' + sessionId, {
        headers: { 'X-Knowvia-Account': 'local-resume-preview' },
      })
      return (await response.json()).progress
    })
    await expect.poll(async () => (await progress()).jobs[0].details.receipt).toBe('unknown')
    expect(interruptedSync).toBe(true)
    const ask = page.getByRole('textbox', { name: '询问投递进度' })
    await ask.fill('哪些岗位的回执待核对？')
    await ask.press('Enter')
    await expect(page.getByRole('log', { name: '对话记录' })
      .getByRole('button', { name: /合成企业.*需要核对官网回执/ })).toBeVisible()
    await application.evaluate(() => {
      const receipt = document.createElement('p')
      receipt.id = 'fixture-receipt'
      receipt.setAttribute('role', 'alert')
      receipt.textContent = '提交失败，请核对申请状态'
      document.body.append(receipt)
    })
    await page.reload()
    await expect(card.getByText('待核对', { exact: true })).toBeVisible()
    await expect(confirm).toHaveCount(0)
    await expect(table.getByRole('link', { name: '已投递' })).toHaveCount(0)
    const stop = card.getByRole('button', { name: '停止后续处理' })
    await stop.click()
    await expect.poll(async () => (await progress()).state).toBe('cancelled')
    await expect(card.getByText('待核对', { exact: true })).toBeVisible()
    await application.evaluate(() => { document.querySelector('#fixture-receipt')!.textContent = '申请提交成功' })
    await expect(card).toContainText('官网已确认该岗位投递成功。')
    await expect.poll(async () => (await progress()).jobs[0].details.receipt).toBe('confirmed')
    await expect(table.getByRole('row').nth(1)).toContainText('未投递对照岗位')
    const applied = table.getByRole('row').nth(2).getByRole('link', { name: '已投递' })
    await expect(applied).toHaveCSS('color', 'rgb(22, 113, 67)')
    expect(await application.evaluate(() => (window as any).fixtureSubmitted ?? 0)).toBe(1)
  })
})

for (const system of ['moka', 'beisen'] as const) {
  test(`${system} 人工确认后才点击官网，拒绝不会写回，成功回执只置底一次`, async () => {
    test.setTimeout(120000)
    await withExtension(async (context, worker) => {
      const fixture = await installFixtures(context, system, false, false, true, html => html
        .replace('window.fixtureSubmitted=true', 'window.fixtureSubmitted=(window.fixtureSubmitted||0)+1')
        .replace('预览并提交</button>', '提交申请</button>')
        + '<script>document.querySelectorAll("[data-key=unknown],.unknown").forEach(node=>node.remove())</script>')
      const { page, application } = await startFromUi(context, system, false, worker)
      const task = page.getByRole('region', { name: '官网填写进度' })
      const confirm = task.getByRole('button', { name: '确认提交该岗位' })
      const submitCount = () => application.evaluate(() =>
        (window as Window & { fixtureSubmitted?: number }).fixtureSubmitted ?? 0)
      await expect(confirm).toBeVisible()
      expect(await submitCount()).toBe(0)
      const listing = await context.newPage()
      await listing.goto('http://127.0.0.1:5197/applications?source=catalog')
      const table = listing.getByRole('table')
      await expect(table.getByRole('row').nth(1)).toContainText('合成实习')
      await page.bringToFront()
      await confirm.click()
      await expect.poll(submitCount).toBe(1)
      await application.evaluate(() => {
        const notice = document.createElement('p')
        notice.id = 'mock-official-receipt'
        notice.setAttribute('role', 'alert')
        notice.textContent = '官网拒绝申请，请检查填写资料'
        document.body.append(notice)
      })
      const ask = page.getByRole('textbox', { name: '询问投递进度' })
      const result = page.getByRole('log', { name: '对话记录' })
      await expect(task.getByText('待核对', { exact: true })).toBeVisible()
      await expect(task.getByText('官网提示提交失败，请查看该岗位的官网提示。', { exact: true }).first()).toBeVisible()
      await expect(confirm).toHaveCount(0)
      await expect(table.getByRole('link', { name: '已投递' })).toHaveCount(0)
      await page.reload()
      await expect(task.getByText('待核对', { exact: true })).toBeVisible()
      await expect(confirm).toHaveCount(0)
      await ask.fill('哪些岗位已经投递？')
      await ask.press('Enter')
      await expect(result).toContainText('当前没有符合这次查询的岗位。')
      expect(await submitCount()).toBe(1)
      await application.evaluate(() => { document.querySelector('#mock-official-receipt')!.textContent = '申请提交成功' })
      await expect(task).toContainText('官网已确认该岗位投递成功。')
      await expect(table.getByRole('row').nth(2).getByRole('link', { name: '已投递' })).toBeVisible()
      await ask.fill('合成企业的岗位现在是什么状态？')
      await ask.press('Enter')
      await expect(result.getByRole('button', { name: /合成企业.*已投递/ })).toBeVisible()
      expect(await submitCount()).toBe(1)
      expect(fixture.nonGetRequests()).toBe(0)
    })
  })
}

test('工作台作品在两份官网任务中分别勾选，只写入对应岗位表单与附件', async () => {
  test.setTimeout(180000)
  await withExtension(async (context, worker) => {
    const title = '合成作品集：用户研究报告'
    const url = 'https://portfolio.example.test/synthetic-report'
    const description = '合成调研项目的访谈与分析。'
    const filename = 'synthetic-work-sample.pdf'
    const bytes = '%PDF-1.4\nsynthetic-work-sample\n%%EOF'
    const library = await context.newPage()
    await library.goto('http://127.0.0.1:5197/workspace/materials')
    await library.getByRole('button', { name: '新增资料' }).click()
    await library.getByLabel('资料类型').selectOption('portfolio')
    await library.getByLabel('资料名称').fill(title)
    await library.getByLabel('链接（选填）').fill(url)
    await library.getByLabel('说明（选填）').fill(description)
    await library.locator('input[type=file]').setInputFiles({
      name: filename, mimeType: 'application/pdf', buffer: Buffer.from(bytes),
    })
    await library.getByRole('button', { name: '保存资料' }).click()
    await expect(library.getByRole('heading', { name: title })).toBeVisible()
    await library.close()

    const section = '<section><h2>作品集</h2><label>作品名称<input id="work-title"></label>' +
      '<label>作品链接<input id="work-url" type="url"></label><label>作品说明<textarea id="work-description"></textarea></label>' +
      '<label>作品附件<input id="work-file" type="file" accept=".pdf"></label></section>'
    const fixtureHtml = (html: string) => html.replace('</form>', section + '</form>')
    const first = await installFixtures(context, 'feishu', false, false, false, fixtureHtml)
    // This unrelated tab is open to the same official URL as the first task and must stay untouched.
    const unrelated = await context.newPage()
    await unrelated.goto(systems.feishu.origin + systems.feishu.applyPath)
    const sessions: string[] = []
    for (const system of ['feishu', 'beisen'] as const) {
      const fixture = system === 'feishu' ? first : await installFixtures(context, system, false, false, false, fixtureHtml)
      const { page, application } = await startFromUi(context, system, false, worker)
      const card = page.getByRole('region', { name: '官网填写进度' })
      const materials = card.getByRole('region', { name: '本岗位补充资料' })
      await expect(materials).toBeVisible({ timeout: 35000 })
      sessions.push(page.url())
      if (system === 'beisen') {
        await page.reload()
        await expect(materials).toBeVisible({ timeout: 35000 })
      }
      const choice = materials.getByRole('checkbox', { name: new RegExp(title) })
      const fill = materials.getByRole('button', { name: /填写已勾选资料/ })
      await expect(choice).not.toBeChecked()
      await expect(fill).toBeDisabled()
      await expect(materials.getByRole('button', { name: /添加获奖经历|添加证书/ })).toHaveCount(0)
      const readFile = (atsPage: Page) => atsPage.locator('#work-file').evaluate(async control => {
        const file = (control as HTMLInputElement).files![0]
        return file ? [file.name, file.type, await file.text()] : null
      })
      await expect(application.locator('#work-title')).toHaveValue('')
      await expect(application.locator('#work-url')).toHaveValue('')
      expect(await readFile(application)).toBeNull()
      if (system === 'feishu') {
        await materials.getByRole('button', { name: '添加作品' }).click()
        await materials.getByLabel('资料名称').fill('这次投递新增的作品')
        await materials.getByLabel('链接（选填）').fill('https://portfolio.example.test/second')
        await materials.getByRole('button', { name: '保存资料' }).click()
        const added = materials.getByRole('checkbox', { name: /这次投递新增的作品/ })
        await expect(added).toBeChecked()
        const edit = await context.newPage()
        await edit.goto('http://127.0.0.1:5197/workspace/materials')
        const entry = edit.getByRole('listitem').filter({ hasText: '这次投递新增的作品' })
        await entry.getByRole('button', { name: '编辑' }).click()
        await edit.getByLabel('链接（选填）').fill('https://portfolio.example.test/updated')
        await edit.getByRole('button', { name: '保存资料' }).click()
        await expect(added).not.toBeChecked()
        await expect(fill).toBeDisabled()
        await edit.close()
      }
      await choice.check()
      await expect(application.locator('#work-title')).toHaveValue('')
      await fill.click()
      await expect(materials.getByRole('status')).toContainText('已核对1/1条作品材料', { timeout: 20000 })
      await expect(application.locator('#work-title')).toHaveValue(title)
      await expect(application.locator('#work-url')).toHaveValue(url)
      await expect(application.locator('#work-description')).toHaveValue(description)
      expect(await readFile(application)).toEqual([filename, 'application/pdf', bytes])
      await expect(unrelated.locator('#work-title')).toHaveValue('')
      expect(await readFile(unrelated)).toBeNull()
      expect(await application.evaluate(() => Boolean((window as any).fixtureSubmitted || (window as any).fixtureSaved))).toBe(false)
      expect(fixture.nonGetRequests()).toBe(0)
      await page.getByRole('button', { name: '停止后续处理' }).click()
      await expect.poll(async () => (await tasks(worker)).at(-1)?.state).toBe('cancelled')
    }
    expect(new Set(sessions).size).toBe(2)
  })
})
