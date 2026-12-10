import { expect, test } from '@playwright/test'
import { addReviewedTemplate } from './helpers/applicationTemplates'
import { syntheticOfficialAgentOptions, useOfficialAgentService } from './helpers/officialAgentService'

test('目录投递沿用聊天选择，切换后离开任务页的下一步仍调用选定型号', async ({ page, context }) => {
  process.env.MODEL_CONFIG_SECRET = 'synthetic-official-picker'
  const calls: string[] = []
  const models = ['gpt-6.2-sol', 'gpt-6.2-astra']
  await useOfficialAgentService(context, { ...syntheticOfficialAgentOptions,
    fetchModelCatalog: async () => Response.json({ data: models.map(id => ({ id })) }),
    invokeApplicationDecision: async (config, evidence) => { calls.push(config.model!); return evidence.allowed[0] },
  })
  await page.goto('/workspace/resumes')
  await addReviewedTemplate(page, '合成简历.docx', { name: '合成用户', phone: '13800138000', email: 'synthetic@example.test' })
  await page.evaluate(async () => {
    await fetch('/api/agent/session')
    const response = await fetch('/api/agent/model-settings/main', { method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: 'OpenAI', apiKey: 'synthetic-official-picker-key' }) })
    if (!response.ok) throw Error(await response.text())
  })
  await page.goto('/agent-learning/chat')
  const picker = page.getByRole('combobox', { name: '聊天模型' })
  await picker.selectOption(models[1])
  const id = '3c5fff11-24b7-40c8-b9fa-9252bca9f88e'
  const jobUrl = 'https://app.mokahr.com/campus-recruitment/synthetic/123#/job/' + id
  const job = { id, sourceId: 'synthetic', sourceKind: 'enterprise', title: '合成实习', company: '合成企业', employmentType: 'internship',
    recruitmentChannel: 'campus', locationRaw: '深圳', cityCodes: [], educationRaw: '本科', minimumDegree: 'bachelor', salaryRaw: null,
    salary: null, publishedAt: null, deadlineAt: null, sourceUpdatedAt: null, recruitmentStatus: 'open', lastVerifiedAt: null }
  await page.route('**/api/catalog/v1/jobs**', route => route.fulfill({ json: new URL(route.request().url()).pathname.endsWith('/jobs')
    ? { items: [job], total: 1, page: 1, pageSize: 20 }
    : { item: { ...job, responsibilities: null, requirements: null, applicationInstructions: null,
      sourceUrl: jobUrl, detailUrl: jobUrl, applyUrl: null, applicationMethod: 'web_form' } } }))
  await page.goto('/applications?source=catalog')
  await page.getByRole('table').getByRole('checkbox', { name: '全选本页岗位', exact: true }).check()
  const creating = page.waitForResponse(response => response.url().endsWith('/official-applications') && response.request().method() === 'POST')
  await page.getByRole('button', { name: '一键投递', exact: true }).click()
  const { sessionId, modelSelection } = await (await creating).json()
  expect(modelSelection.model).toBe(models[1])
  await expect(picker).toHaveValue(models[1])
  const binding = page.waitForResponse(response => response.url().endsWith('/' + sessionId + '/model') && response.request().method() === 'PUT')
  await picker.selectOption(models[0])
  expect((await binding).status()).toBe(200)
  await page.goto('/workspace')
  await page.evaluate(async ({ sessionId, id }) => {
    const url = '/api/agent/official-applications/' + sessionId
    const decisionId = crypto.randomUUID()
    const headers = { 'Content-Type': 'application/json', 'X-Knowvia-Account': 'local-resume-preview' }
    const progress = await fetch(url + '/progress', { method: 'PUT', headers, body: JSON.stringify({
      version: 1, state: 'running', jobs: [{ jobId: id, state: 'queued', details: {
        step: 'queued', agent: { id: decisionId, evidence: { phase: 'start', live: true } },
      } }],
    }) })
    if (!progress.ok) throw Error(await progress.text())
    const decision = await fetch(url + '/jobs/' + id + '/decision', { method: 'POST', headers, body: JSON.stringify({ decisionId }) })
    if (!decision.ok) throw Error(await decision.text())
  }, { id, sessionId })
  expect(calls).toEqual([models[0]])
  await page.goto('/agent-learning/chat/' + sessionId)
  await expect(picker).toHaveValue(models[0])
  await expect(page.getByLabel('本次投递岗位')).toContainText('步骤判断 · ' + models[0])
})

test('没有模型选择记录的旧会话保留进度，等待用户在该页选定模型', async ({ page, context }) => {
  await useOfficialAgentService(context, syntheticOfficialAgentOptions)
  await page.goto('/agent-learning/chat')
  const sessionId = await page.evaluate(async () => {
    await fetch('/api/agent/session')
    const response = await fetch('/api/agent/official-applications', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Knowvia-Account': 'local-resume-preview' },
      body: JSON.stringify({ ownerId: 'local-resume-preview', operationId: crypto.randomUUID(), resumeId: 'legacy', resumeRevision: 'v1',
        jobs: [{ jobId: 'synthetic', company: '合成公司', title: '合成岗位', jobUrl: 'https://sample.jobs.feishu.cn/detail/123' }] }),
    })
    return (await response.json()).sessionId
  })
  await page.goto('/agent-learning/chat/' + sessionId)
  await expect(page.getByRole('alert').filter({ hasText: '请为此投递任务选择主模型' })).toBeVisible()
  const picker = page.getByRole('combobox', { name: '聊天模型' })
  await expect(picker).toHaveValue('')
  const binding = page.waitForResponse(response => response.url().endsWith('/' + sessionId + '/model') && response.request().method() === 'PUT')
  await picker.selectOption({ index: 1 })
  const selected = await (await binding).json()
  expect(selected.provider).toBe('Qwen')
  await expect(picker).toHaveValue(selected.model)
  await page.reload()
  await expect(picker).toHaveValue(selected.model)
})
