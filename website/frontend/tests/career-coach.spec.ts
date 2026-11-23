import { test, expect, type Page } from '@playwright/test'
import { createRequire } from 'node:module'
import { once } from 'node:events'
import { createServer, request as httpRequest, type Server } from 'node:http'
import path from 'node:path'
import { readFile } from 'node:fs/promises'
import mammoth from 'mammoth'
import { Document, HeadingLevel, Packer, Paragraph } from 'docx'
import { readResumePdf } from './read-resume-pdf'

const require = createRequire(import.meta.url)
const { createLearningApp } = require('../../../agent-learning/server/dist/app.js')
const { LearningStorage } = require('../../../agent-learning/server/dist/storage.js')
let server: Server
let storage: InstanceType<typeof LearningStorage>
let apiOrigin: string
let proxyServer: Server
let browserOrigin: string
let frontendOrigin: string
let turnGate: Promise<void> | undefined
let releaseTurn: (() => void) | undefined
let failTurn = false
let invalidDraft: 'block' | 'number' | undefined
let turnCalls = 0
let topicFailures = 0
let correctionGate: Promise<void> | undefined
let releaseCorrection: (() => void) | undefined
let startGate: Promise<void> | undefined
let releaseStart: (() => void) | undefined
let failStart = false
let lastMode: number | undefined
let gradeAgent = false
let allowAgentRecheck = false
const jd = '产品实习生，参与需求分析、原型设计和用户反馈整理。'
const original = '梳理报名流程，完成原型设计并记录测试反馈。'
const fact = '我访谈了3名同学，把重复填写的问题整理成清单，并调整了报名原型。'
const candidate = original + '\n' + fact
const secondFact = '我把访谈记录整理成需求清单，组织同学试用原型并记录修改意见。'
const consolidatedFact = '我梳理报名流程、访谈同学，并根据试用反馈修改报名原型。'
const prdJD = '负责撰写 PRD，说明业务规则。'
const prdAnswer = '我修改了报名 PRD，写清满员后的候补规则，并交给研发评审。'
const prdReplacement = '修改报名 PRD，明确满员后的候补规则，并交给研发评审。'
const agentSource = '实现报名 Agent 的表单工具，使用固定输入回放测试参数是否正确。'
const agentDraft = '实现报名 Agent 的表单工具，并通过固定输入回放核对工具调用参数。'

test.beforeAll(async () => {
  storage = new LearningStorage(':memory:')
  server = createLearningApp({ storage, defaultModel: { provider: 'Deepseek', apiKey: 'synthetic-career-key' },
    loadCareerGuidance: async ({ role, references }: { role: string; references: string[] }) => {
      if (role === 'product') return { revision: 'fixture-product-wiki', guidance: ['真实用户与需求'],
        dimensions: [{ id: 'dimension-1', evidence: '需求依据', weight: 100, ruleIds: ['PM-02'] }],
        ruleCards: [{ id: 'PM-02', title: '需求依据', content: '说明事实来源' }] }
      expect(role).toBe('development')
      expect(references).toEqual(['AI 应用开发'])
      const ruleCards = [{ id: 'DEV-10', title: '应用评价', content: '明确任务、链路和验证' }]
      return { guidance: ['Agent 工作流和工具调用验证'], ruleCards,
        ...(gradeAgent && { revision: 'fixture-agent-wiki', dimensions: ['任务', '控制', '异常', '验证'].map((evidence, index) => ({
          id: 'dimension-' + (index + 1), evidence, ruleIds: ['DEV-10'], weight: [30, 25, 25, 20][index],
          ...(index === 2 && { fullEvidence: ['发生的异常', '实际处理', '验证结果'] }),
        })) }) }
    },
    invoke: async ({ res }: { res: import('node:http').ServerResponse }) => { res.setHeader('Content-Type', 'text/event-stream'); res.write('data: {"content":"项目中的学习对话"}\n\n'); res.end('data: [DONE]\n\n'); return { fullContent: '项目中的学习对话', disconnected: false } },
    invokeCareer: async ({ phase, context, mode, onContent, signal }: { phase: string; context: Record<string, any>; mode: number; onContent?: (text: string) => void; signal: AbortSignal }) => {
      if (phase === 'validate') return { verdicts: context.checks.map((check: { id: string }) => ({ id: check.id, accepted: true, reason: '合成测试证据' })) }
      if (phase === 'rate_direction') {
        if (context.direction === 'Agent 开发') {
          const project = context.blocks.find((block: { body: string }) => block.body.includes(agentSource) || block.body.includes(agentDraft))
          const quote = project?.body.includes(agentDraft) ? agentDraft : agentSource
          return { assessments: context.requirements.map(({ id }: { id: string }) => ({ requirementId: id, assessment: id === 'dimension-1'
            ? { status: 'MATCHED', reason: '原文说明了工具实现', evidence: [{ blockId: project.blockId, quote }] }
            : { status: 'NOT_SHOWN', reason: '待补充对应依据', evidence: [] } })) }
        }
        const project = context.blocks.find((block: { body: string }) => block.body.includes(original))
        return { assessments: [{ requirementId: 'dimension-1', assessment: { status: 'PARTIAL', reason: '有测试反馈，细节待确认',
          evidence: [{ blockId: project.blockId, quote: original }] } }] }
      }
      if (phase === 'recommend_direction' || phase === 'plan_direction') {
        const block = context.blocks.find((item: { body: string }) => item.body.includes(agentSource))
        if (phase === 'recommend_direction') return { suggestions: block ? [{ directionId: 'backend', blockId: block.blockId, quote: agentSource }] : [] }
        if (context.direction.id === 'consumer-ai') return { reviews: context.blocks.map((item: {blockId: string}) => ({
          blockId: item.blockId, objective: '补充本人负责的产品交付', dimensionId: 'dimension-1', question: '哪一次产品交付最能体现你的判断？'
        })) }
        expect(context.direction.id).toBe('agent')
        expect(context.roleRules).toHaveLength(1)
        if (block) return { reviews: [{ blockId: block.blockId, objective: '明确 Agent 工具和评测', rewrite: agentDraft,
          ...(gradeAgent && { dimensionId: 'dimension-1' }),
          evidence: [{ blockId: block.blockId, quote: agentSource }] }] }
        // First repair still lacks a conclusion. A later targeted recheck supplies individual citations.
        if (context.correction && !allowAgentRecheck) return { reviews: [] }
        return { reviews: context.blocks.map((item: { blockId: string; body: string }) => ({
          blockId: item.blockId, ...(gradeAgent && { dimensionId: 'dimension-1' }), objective: '保留原有经历边界', keepReason: '此段已说明个人贡献，可以保留现有描述。',
          evidence: [{ blockId: item.blockId, quote: item.body }],
        })) }
      }
      lastMode = mode
      if (phase === 'turn' || phase === 'closing') turnCalls++
      if (phase === 'start') {
        if (failStart) throw new Error('Synthetic analysis unavailable')
        await startGate
        return { reflection: '我已核对简历与岗位要求。我们先补充你亲自完成的工作，一次只聊一件事。', question: context.question ? { requirementId: context.question.requirementId, text: context.question.text, hints: ['回想一次亲手完成的访谈或反馈整理。'] } : null }
      }
      if (phase === 'closing' && context.messages.at(-1).content === '没有了') return { decision: 'finish', reflection: '好的，已整理你确认的内容。', question: null, facts: [] }
      if (phase === 'turn' && context.activeTopic?.jdQuote === prdJD) {
        const { requirementId, blockId } = context.question
        const answer = context.messages.at(-1)
        const project = context.blocks.find((item: { blockId: string }) => item.blockId === blockId)
        return { reflection: '你已经说清楚了文档、具体修改和评审对象。', question: null, decision: 'sufficient',
          facts: [{ text: answer.content, requirementId, evidence: [{ turnId: answer.id, quote: answer.content }] }],
          draft: { blockId, requirementId, text: project.body.replace(original, prdReplacement), factIndexes: [0] } }
      }
      if (phase === 'reassess' && context.requirements[0]?.jdEvidence === prdJD) {
        return { assessments: [{ requirementId: context.requirements[0].id, assessment: { status: 'MATCHED', reason: '用户已确认本人修改 PRD。',
          evidence: [{ blockId: context.changes[0].blockId, quote: prdReplacement }] } }] }
      }
      const block = context.blocks.find((item: { body: string }) => item.body.includes('梳理报名流程'))
      if (phase === 'reassess') return { assessments: context.requirements.map((item: { id: string }) => ({ requirementId: item.id,
        assessment: { status: 'MATCHED', reason: '已说明访谈对象、本人行动和原型调整。', evidence: [{ blockId: block.blockId, quote: fact }] } })) }
      if (context.correction) await correctionGate
      if (topicFailures > 0) {
        topicFailures--
        onContent?.('已收到你提供的具体经历。')
        return { decision: 'followup', facts: [], reflection: '已收到你提供的具体经历。',
          question: { requirementId: 'another-http-topic', text: '接下来换到 HTTP API，你实现过什么接口？', hints: [] } }
      }
      if (turnGate) {
        onContent?.('我们先从你实际参与的一件小事开始。')
        await Promise.race([turnGate, new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('stopped')), { once: true }))])
        if (failTurn) throw new Error('Synthetic turn failure')
      }
      const user = context.messages.at(-1)
      const requirementId = context.question.requirementId
      if (invalidDraft) {
        onContent?.('你补充的做法已经具体，我正在整理这段经历。')
        // An intentionally faulty model can name a different real block even
        // when the production prompt correctly limits its visible context.
        const task = storage.db.prepare('SELECT data FROM career_tasks').all().map((row: { data: string }) => JSON.parse(row.data))
          .find((task: { messages: { id: string }[] }) => task.messages.some(message => message.id === user.id))
        const wrongBlockId = task.targets.find((target: { blockId: string }) => target.blockId !== block.blockId).blockId
        return { decision: 'sufficient', reflection: '你补充的做法已经具体。', question: null,
          facts: [{ requirementId, text: fact, evidence: [{ turnId: user.id, quote: fact }] }],
          draft: { requirementId, blockId: invalidDraft === 'block' ? wrongBlockId : block.blockId,
            text: invalidDraft === 'number' ? candidate + ' 效率提升了98%。' : candidate, factIndexes: [0] } }
      }
      if (user.content === secondFact || user.content === consolidatedFact) return { decision: 'sufficient', reflection: '补充的交付物和验证过程已经明确，请核对表述。', question: null,
        facts: [{ requirementId, text: user.content, evidence: [{ turnId: user.id, quote: user.content }] }],
        draft: { requirementId, blockId: block.blockId, text: user.content === consolidatedFact ? consolidatedFact : candidate + '\n' + secondFact, factIndexes: [0] } }
      if (!user.content.includes('3名同学')) return { decision: 'followup', facts: [], reflection: '我们先从你实际参与的一件小事开始。',
        question: { requirementId, text: '你亲手完成了哪项用户反馈整理工作？', hints: ['可以回忆一次访谈，或者你整理过的一份反馈记录。'] } }
      return { decision: 'sufficient', reflection: '已经明确访谈对象、你整理的问题和后续原型调整。请核对整理后的表述。', question: null,
        facts: [{ requirementId, text: fact, evidence: [{ turnId: user.id, quote: fact }] }],
        draft: { requirementId, blockId: block.blockId, text: candidate, factIndexes: [0] } }
    },
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing career test address')
  apiOrigin = `http://127.0.0.1:${address.port}`
  // A real HTTP proxy preserves chunk delivery; route.fetch/fulfill buffers the whole SSE response.
  proxyServer = createServer((req, res) => {
    const agent = req.url?.startsWith('/api/agent/')
    const target = new URL(req.url || '/', agent ? apiOrigin : frontendOrigin)
    const upstream = httpRequest(target, { method: req.method, headers: { ...req.headers, host: target.host,
      ...(agent ? { origin: 'http://127.0.0.1:5197' } : {}) } }, reply => {
      res.writeHead(reply.statusCode || 502, reply.headers); reply.pipe(res)
    })
    upstream.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end() })
    res.on('close', () => { if (!res.writableEnded) upstream.destroy() })
    req.pipe(upstream)
  }).listen(0, '127.0.0.1')
  await once(proxyServer, 'listening')
  browserOrigin = `http://127.0.0.1:${(proxyServer.address() as { port: number }).port}`
})
test.afterAll(async () => {
  proxyServer?.closeAllConnections()
  if (proxyServer) await new Promise<void>(resolve => proxyServer.close(() => resolve()))
  server?.closeAllConnections()
  if (server) await new Promise<void>(resolve => server.close(() => resolve()))
  storage?.close()
})
test.beforeEach(async ({ page }, testInfo) => {
  frontendOrigin = testInfo.project.use.baseURL!
  gradeAgent = false
  allowAgentRecheck = false
  startGate = undefined; releaseStart = undefined; failStart = false; lastMode = undefined
  turnGate = undefined; releaseTurn = undefined; failTurn = false; invalidDraft = undefined; turnCalls = 0
  topicFailures = 0; correctionGate = undefined; releaseCorrection = undefined
  await page.route('**/api/resume/optimize', route => route.fulfill({ json: { changes: [], questions: ['请补充用户反馈整理中的个人贡献。'] } }))
  await page.route('**/api/resume/match', route => {
    const input = route.request().postDataJSON()
    const block = input.resumeDocument.sections.flatMap((item: { blocks: unknown[] }) => item.blocks).find((item: { body: string }) => item.body === original)
    const assessment = { status: 'PARTIAL', reason: '已有反馈记录，个人行动需要补充。', evidence: [{ blockId: block.blockId, quote: original }] }
    return route.fulfill({ json: { requestId: input.requestId, sourceSnapshotHash: input.sourceSnapshotHash, optimizedSnapshotHash: input.optimizedSnapshotHash,
      requirements: [{ id: 'feedback', label: '用户反馈整理', category: 'EXPERIENCE', priority: 'REQUIRED', jdEvidence: '用户反馈整理', before: assessment, after: assessment }] } })
  })
  page.on('dialog', dialog => { void dialog.accept() })
})

async function enterCareer(page: Page, jobDescription = jd, projectBody?: string) {
  await page.goto(browserOrigin + '/resume')
  await page.locator('input[type=file]').setInputFiles(path.join(import.meta.dirname, 'fixtures/original-resume.docx'))
  await page.getByRole('button', { name: '使用极简模板', exact: true }).click()
  if (projectBody) {
    await page.getByText('项目经历', { exact: true }).first().click()
    await page.locator('[class*="_edit_"]').first().locator('textarea').fill(projectBody)
  }
  await page.getByRole('button', { name: 'AI 简历优化', exact: true }).click()
  await page.getByLabel('岗位要求', { exact: true }).fill(jobDescription)
  await page.getByRole('button', { name: '开始优化', exact: true }).click()
  await expect(page.getByRole('button', { name: '前往优化', exact: true })).toBeEnabled()
  await page.getByRole('button', { name: '前往优化', exact: true }).click()
  await expect(page).toHaveURL(/\/agent-learning\/chat\/[^/?]+/)
  await expect(page.getByRole('navigation', { name: 'Agent 学习功能' }).getByRole('link', { name: '岗位适配' })).toHaveCount(0)
  await expect(page.getByRole('navigation', { name: 'Agent 学习功能' }).getByRole('link', { name: '学习助手' })).toHaveAttribute('aria-current', 'page')
  await expect(page.getByRole('region', { name: '简历优化项目' })).toBeVisible()
  await expect(page.getByTestId('career-coach')).toBeVisible()
}

async function answerAndConfirm(page: Page, text = fact) {
  await page.getByLabel('你的回答', { exact: true }).fill(text)
  await page.getByRole('button', { name: '发送消息' }).click()
  await page.getByRole('button', { name: '准确，继续' }).click()
  await expect(page.getByRole('meter', { name: '岗位适配度' })).toHaveAttribute('aria-valuenow', '100')
}

async function reachClosing(page: Page) {
  await expect(page.getByRole('button', { name: '停止生成' })).toHaveCount(0)
  await expect(page.getByRole('region', { name: '当前问题' })).toHaveCount(0)
  await expect(page.getByRole('log')).toContainText('还有什么需要补充的吗？')
  await expect(page.getByRole('button', { name: '没有了，生成简历' })).toBeEnabled()
}

async function mockPrdAnalysis(page: Page) {
  await page.route('**/api/resume/optimize', route => {
    const input = route.request().postDataJSON()
    const block = input.resumeDocument.sections.flatMap((item: { blocks: unknown[] }) => item.blocks).find((item: { body: string }) => item.body.includes(original))
    return route.fulfill({ headers: { 'X-Resume-Job-Focused': '1' }, json: { changes: [], questions: ['补充无关的缓存命中率'], factGaps: [
      { factGapId: 'prd', category: 'MISSING_RESPONSIBILITY', description: '核实本人在报名项目中修改的 PRD 内容。',
        relatedBlockId: block.blockId, jobFocus: { jdQuote: prdJD, ruleIds: ['PM-04', 'PM-05'], question: '你写过哪份需求文档？' } },
    ] } })
  })
  await page.route('**/api/resume/match', route => {
    const input = route.request().postDataJSON()
    const assessment = { status: 'NOT_SHOWN', reason: '材料中缺少 PRD 交付依据。', evidence: [] }
    return route.fulfill({ json: { requestId: input.requestId, sourceSnapshotHash: input.sourceSnapshotHash, optimizedSnapshotHash: input.optimizedSnapshotHash,
      requirements: [{ id: 'prd-writing', label: '撰写 PRD', category: 'EXPERIENCE', priority: 'REQUIRED', jdEvidence: prdJD, before: assessment, after: assessment }] } })
  })
}

test('通用优化无需 JD，覆盖推荐方向，核对经历并导出', async ({ page }) => {
  await page.goto(browserOrigin + '/resume')
  await page.locator('input[type=file]').setInputFiles(path.join(import.meta.dirname, 'fixtures/original-resume.docx'))
  await page.getByRole('button', { name: '使用极简模板', exact: true }).click()
  await page.getByText('项目经历', { exact: true }).first().click()
  await page.locator('[class*="_edit_"]').first().locator('textarea').fill(agentSource)
  await page.getByRole('button', { name: 'AI 简历优化', exact: true }).click()
  await expect(page.getByLabel('岗位要求', { exact: true })).toHaveValue('')
  const importLayout = page.waitForResponse(response => response.url().endsWith('/api/agent/resume/pdf') && response.request().method() === 'POST')
  const createTask = page.waitForRequest(request => request.url().endsWith('/api/agent/career/tasks') && request.method() === 'POST')
  await page.getByRole('button', { name: '通用简历优化', exact: true }).click()
  const measured = await importLayout
  expect(measured.ok()).toBe(true)
  expect((await createTask).postDataJSON().layout.pages).toBe(Number(measured.headers()['x-resume-pages']))
  const picker = page.getByRole('region', { name: '选择求职方向' })
  await expect(picker).toContainText('推荐主投 · 后端开发')
  await expect(picker).toContainText(agentSource)
  await expect(page.getByLabel('你的回答', { exact: true })).toBeDisabled()
  await picker.getByText('查看其他方向', { exact: true }).click()
  await picker.getByRole('button', { name: 'Agent 开发', exact: true }).click()
  await expect(page.getByText('当前方向', { exact: true })).toBeVisible()
  await expect(page.getByRole('meter', { name: '岗位适配度' })).toHaveCount(0)
  const recheck = page.getByRole('button', { name: '重试本段', exact: true })
  await expect(page.getByText('当前待核对 · 工作经历 · 星河科技有限公司')).toBeVisible()
  await expect(page.getByRole('button', { name: '沿用原文，继续', exact: true })).toBeEnabled()
  await expect(recheck).toBeEnabled()
  allowAgentRecheck = true
  await recheck.click()
  const draft = page.getByRole('region', { name: '待确认的简历表述' })
  await expect(draft.getByLabel('候选简历表述')).toHaveText(agentDraft)
  await page.reload()
  await expect(draft.getByLabel('候选简历表述')).toHaveText(agentDraft)
  await draft.getByRole('button', { name: '准确，继续' }).click()
  for (const section of ['专业技能', '自我评价']) {
    await expect(page.getByText('当前待核对 · ' + section, { exact: true })).toBeVisible()
    await recheck.click()
  }
  await reachClosing(page)
  await expect(page.getByRole('complementary', { name: '经历优化进度' }).locator('[data-state="confirmed"]').first()).toBeVisible()
  await page.getByRole('button', { name: '没有了，生成简历' }).click()
  await page.getByRole('button', { name: '预览下载稿' }).click()
  const preview = page.getByRole('dialog', { name: '预览优化后简历' })
  await expect(preview).toContainText(agentDraft)
  await expect(preview).not.toContainText('求职方向 · Agent 开发')
  await preview.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(preview).toHaveCount(0)
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: '下载最新简历（Word）' }).click()
  const file = await (await download).path()
  expect(file).toBeTruthy()
  const { value } = await mammoth.extractRawText({ path: file! })
  expect(value).toContain(agentDraft)
  expect(value).not.toContain('求职方向 · Agent 开发')
  const pdfDownload = page.waitForEvent('download')
  await page.getByRole('button', { name: '下载最新简历（PDF）' }).click()
  const pdf = await readResumePdf(await pdfDownload)
  expect(pdf.pages).toBeLessThanOrEqual(2)
  expect(pdf.text).toContain(agentDraft.replace(/\s+/g, ''))
  expect(pdf.text).not.toContain('求职方向·Agent开发')
})

test('Agent 开发显示 Wiki 加权分和独立的段落进度', async ({ page }) => {
  gradeAgent = true
  await page.goto(browserOrigin + '/resume')
  await page.locator('input[type=file]').setInputFiles(path.join(import.meta.dirname, 'fixtures/original-resume.docx'))
  await page.getByRole('button', { name: '使用极简模板', exact: true }).click()
  await page.getByText('项目经历', { exact: true }).first().click()
  await page.locator('[class*="_edit_"]').first().locator('textarea').fill(agentSource)
  await page.getByRole('button', { name: 'AI 简历优化', exact: true }).click()
  await page.getByRole('button', { name: '通用简历优化', exact: true }).click()
  const picker = page.getByRole('region', { name: '选择求职方向' })
  await picker.getByText('查看其他方向', { exact: true }).click()
  await picker.getByRole('button', { name: 'Agent 开发', exact: true }).click()
  await expect(page.getByRole('meter', { name: '方向匹配度' })).toHaveAttribute('aria-valuenow', '30')
  const rail = page.getByRole('complementary', { name: '经历优化进度' })
  await expect(rail.getByLabel('已完成 2 项，共 5 项')).toBeVisible()
  await page.reload()
  await expect(page.getByRole('meter', { name: '方向匹配度' })).toHaveAttribute('aria-valuenow', '30')
  await expect(rail.getByLabel('已完成 2 项，共 5 项')).toBeVisible()
  await page.getByRole('button', { name: '准确，继续' }).click()
  await expect(page.getByText(/本次方向匹配度\s*30 → 30 分/)).toBeVisible()
  await page.getByText('查看本次修改对比').click()
  const comparison = page.locator('details').filter({ has: page.getByText('查看本次修改对比', { exact: true }) })
  await expect(comparison).toContainText(agentSource)
  await expect(comparison).toContainText(agentDraft)
  await expect(page.getByRole('button', { name: '没有了，生成简历' })).toBeVisible()
})

test('产品通用优化按导入的栏目顺序显示进度和方向评分', async ({ page }) => {
  await page.goto(browserOrigin + '/resume')
  await page.locator('input[type=file]').setInputFiles(path.join(import.meta.dirname, 'fixtures/original-resume.docx'))
  await page.getByRole('button', { name: '使用极简模板', exact: true }).click()
  await page.getByRole('button', { name: 'AI 简历优化', exact: true }).click()
  await page.getByRole('button', { name: '通用简历优化', exact: true }).click()
  const picker = page.getByRole('region', { name: '选择求职方向' })
  await picker.getByRole('button', { name: 'C 端 AI 应用产品', exact: true }).click()
  const meter = page.getByRole('meter', { name: '方向匹配度' })
  await expect(meter).toHaveAttribute('aria-valuenow', '50')
  await expect(meter.getByText('初始 50 分', { exact: true })).toBeVisible()
  await expect(meter.locator('[class*="scoreFill"]')).toHaveAttribute('style', /width:\s*50%/)
  await expect(meter.locator('[class*="scoreBaseline"]')).toHaveAttribute('style', /left:\s*50%/)
  const rail = page.getByRole('complementary', { name: '经历优化进度' })
  const marks = await rail.getByRole('button').evaluateAll(buttons => buttons.map(button => button.getAttribute('aria-label') || ''))
  const education = marks.findIndex(label => /教育|示例大学/u.test(label))
  const project = marks.findIndex(label => /项目/u.test(label))
  expect(education).toBeGreaterThanOrEqual(0)
  expect(project).toBeGreaterThan(education)
  await rail.getByRole('button').nth(project).hover()
  await expect(page.getByRole('tooltip')).toContainText('校园活动报名平台')
  await expect(page.getByText('方向匹配度 50 / 100 · 初始 50 分', { exact: true })).toBeVisible()
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 })
    const scoreBox = await meter.boundingBox()
    const railBox = await rail.boundingBox()
    expect(railBox!.y).toBeGreaterThanOrEqual(scoreBox!.y + scoreBox!.height)
  }
})

test('从简历优化进入岗位定向访谈，按 PRD 要求核实并替换项目正文', async ({ page }) => {
  await mockPrdAnalysis(page)
  await enterCareer(page, '产品实习生\n' + prdJD)
  const question = page.getByRole('region', { name: '当前问题' })
  await expect(question).toContainText(prdJD)
  await expect(question).toContainText('校园活动报名平台')
  await expect(question).toContainText('亲手写过或改过')
  await expect(question).not.toContainText('缓存命中率')
  await answerAndConfirm(page, prdAnswer)
  await page.getByRole('button', { name: '应用到简历' }).click()
  const preview = page.getByTestId('resume-preview')
  await expect(preview).toContainText(prdReplacement)
  await expect(preview).not.toContainText(original)
})

test('导入页首职位描述和单行教育经历，选择模板后仍完整显示', async ({ page }) => {
  const role = 'AI 应用开发 全栈 · 桌面端与 LLM 应用'
  const word = new Document({ sections: [{ children: [
    new Paragraph('李同学'),
    new Paragraph(role),
    new Paragraph('13800000000 · import@example.test'),
    new Paragraph('曾获选示例优秀实习生'),
    new Paragraph('示例科技大学 · 金融科技应用本科 · 2024.09 - 2028.06'),
    new Paragraph({ text: '实习经历', heading: HeadingLevel.HEADING_1 }),
    new Paragraph({ text: '示例科技有限公司 2026.07 — 2026.09', heading: HeadingLevel.HEADING_2 }),
    new Paragraph('完成服务接口的联调和交付。'),
    new Paragraph({ text: '项目经历', heading: HeadingLevel.HEADING_1 }),
    new Paragraph({ text: '文档处理平台', heading: HeadingLevel.HEADING_2 }),
    new Paragraph('负责文档上传和文件解析。'),
  ] }] })
  await page.goto(browserOrigin + '/resume')
  await page.locator('input[type=file]').setInputFiles({
    name: '页首内容回归.docx',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    buffer: await Packer.toBuffer(word),
  })
  await page.getByRole('button', { name: '使用编辑风模板', exact: true }).click()
  const preview = page.getByTestId('resume-preview')
  await expect(preview).toContainText(role)
  await expect(preview).toContainText('示例科技大学')
  await expect(preview).toContainText('金融科技应用 · 本科')
  await expect(preview).toContainText('2024.09 - 2028.06')
  await expect(preview).toContainText('文档处理平台')
})

test('页首有无法确认的学校信息时，导入提示需要核对', async ({ page }) => {
  const word = new Document({ sections: [{ children: [
    new Paragraph('李同学'),
    new Paragraph('参与后端开发与服务维护'),
    new Paragraph('import@example.test'),
    new Paragraph('示例科技大学'),
    new Paragraph('与示例科技学院 2024.09—2025.02 期间联合研发课程助手'),
    new Paragraph({ text: '实习经历', heading: HeadingLevel.HEADING_1 }),
    new Paragraph({ text: '示例科技有限公司 2026.07 — 2026.09', heading: HeadingLevel.HEADING_2 }),
    new Paragraph('完成服务接口的联调和交付。'),
    new Paragraph({ text: '项目经历', heading: HeadingLevel.HEADING_1 }),
    new Paragraph('负责文档上传和文件解析。'),
  ] }] })
  await page.goto(browserOrigin + '/resume')
  await page.locator('input[type=file]').setInputFiles({
    name: '页首待核对.docx',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    buffer: await Packer.toBuffer(word),
  })
  await expect(page.getByRole('alert')).toContainText('部分栏目需要核对')
  await page.getByRole('button', { name: '查看识别内容', exact: true }).click()
  const source = page.getByRole('dialog', { name: '原始简历识别内容' })
  await expect(source).toContainText('示例科技大学')
  await expect(source).toContainText('参与后端开发与服务维护')
  await page.keyboard.press('Escape')
  await expect(source).toBeHidden()
  await page.getByRole('button', { name: '使用编辑风模板', exact: true }).click()
  const preview = page.getByTestId('resume-preview')
  await expect(preview).not.toContainText('参与后端开发与服务维护')
  await expect(preview).not.toContainText('联合研发课程助手')
})

test('导入 Word 保留多段实习、多项目与下级标题的归属', async ({ page }) => {
  const heading = (text: string, level: (typeof HeadingLevel)[keyof typeof HeadingLevel] = HeadingLevel.HEADING_1) => new Paragraph({ text, heading: level })
  const entry = (text: string) => heading(text, HeadingLevel.HEADING_2)
  const paragraph = (text: string) => new Paragraph(text)
  const word = new Document({ sections: [{ children: [
    paragraph('李同学'),
    paragraph('示例大学 · 金融科技应用 · 本科 · 2022.09 — 2026.07'),
    heading('教育背景'),
    paragraph('2022年9月 — 2026年7月'),
    entry('示例大学 | 金融科技应用 | 本科'),
    heading('课程作品 2023.09 — 2024.01', HeadingLevel.HEADING_3),
    paragraph('制作数据分析项目。'),
    heading('实习经历'),
    entry('Agent 开发实习生 | 2026.07 — 2026.09'),
    paragraph('示例科技有限公司'),
    paragraph('完成服务接口的联调和交付。'),
    entry('内容生产工作流'),
    entry('运营后台与 Electron 客户端接入 2026.04 — 2026.06'),
    paragraph('完成内容审核页与桌面端联调。'),
    heading('项目经历'),
    entry('训练学习助手 2026.06 — 2026.09'),
    heading('异常处理 2026.07 — 2026.08', HeadingLevel.HEADING_3),
    heading('项目经历', HeadingLevel.HEADING_3),
    paragraph('验证工具失败时的处理流程。'),
    paragraph('验证结果'),
    paragraph('- 2026.08 — 2026.09 核对运行日志'),
    entry('文档处理平台'),
    paragraph('负责文档上传和文件解析。'),
    heading('个人优势'),
    paragraph('能够独立完成需求梳理、开发和验收。'),
  ] }] })
  await page.goto(browserOrigin + '/')
  const bytes = [...await Packer.toBuffer(word)]
  const resumeRoot = path.resolve(import.meta.dirname, '../../..').split(path.sep).join('/')
  const prefill = await page.evaluate(async ({ data, moduleUrl }) => {
    const { readResume } = await import(moduleUrl)
    const file = new File([new Uint8Array(data)], 'resume.docx')
    return (await readResume(file, new AbortController().signal)).parsed.prefill
  }, { data: bytes, moduleUrl: '/@fs/' + resumeRoot + '/ai-resume-optimization/src/lib/resume-import.ts' })
  expect(prefill.education).toHaveLength(1)
  expect(prefill.education[0]).toMatchObject({ school: '示例大学', startDate: '2022年9月', endDate: '2026年7月' })
  expect(prefill.education[0].description).toContain('### 课程作品')
  expect(prefill.experience.map(item => [item.company, item.position])).toEqual([
    ['示例科技有限公司', 'Agent 开发实习生'],
    ['内容生产工作流', '运营后台与 Electron 客户端接入'],
  ])
  expect(prefill.experience[0].details).toBe('完成服务接口的联调和交付。')
  expect(prefill.experience[1].details).toBe('完成内容审核页与桌面端联调。')
  expect(prefill.projects.map(item => item.name)).toEqual(['训练学习助手', '文档处理平台'])
  expect(prefill.projects[0].description).toContain('### 异常处理 2026.07 — 2026.08')
  expect(prefill.projects[0].description).toContain('### 项目经历')
  expect(prefill.projects[0].description).toContain('验证结果\n- 2026.08 — 2026.09 核对运行日志')
  expect(prefill.projects[1].description).toBe('负责文档上传和文件解析。')
  expect(prefill.menuSections.filter(item => item.enabled).map(item => item.title)).toEqual(
    expect.arrayContaining(['实习经历', '项目经历', '个人优势']),
  )
  expect(prefill.customData).toEqual({})
})

test('多段项目仅核对和编辑本次修改的段落，确认后刷新保留完整项目', async ({ page }, testInfo) => {
  const paragraphs = [
    '- **项目背景**：校园活动开放报名后，组织者需要在报名表、社群通知和签到名单之间反复核对信息。',
    '- **需求梳理**：沿着创建活动、填写报名和现场签到的流程，整理组织者与参与者各自需要确认的事项。',
    '- **流程验证**：' + original,
    '- **项目交付**：把报名表单与现场签到说明交给下一期活动组织者，并记录后续维护所需的步骤。',
  ]
  await mockPrdAnalysis(page)
  await enterCareer(page, '产品实习生\n' + prdJD, paragraphs.join('\n'))
  await page.getByLabel('你的回答', { exact: true }).fill(prdAnswer)
  await page.getByRole('button', { name: '发送消息' }).click()
  const card = page.getByRole('region', { name: '待确认的简历表述' })
  const proposed = '流程验证：' + prdReplacement
  await expect(card.getByLabel('候选简历表述')).toHaveText(proposed)
  await expect(card).not.toContainText(/项目背景|需求梳理|项目交付/)
  await card.scrollIntoViewIfNeeded()
  await expect(card.getByRole('button', { name: '准确，继续' })).toBeInViewport()
  await page.screenshot({ path: testInfo.outputPath('career-paragraph-review.png') })

  await card.getByRole('button', { name: '调整这段表述' }).click()
  const editor = card.getByRole('textbox', { name: '候选简历表述' })
  await expect(editor).toHaveValue(proposed)
  const edited = '流程验证：我' + prdReplacement
  await editor.fill(edited)
  await card.getByRole('button', { name: '准确，继续' }).click()
  await expect(card).toHaveCount(0)
  await page.reload()
  await page.getByRole('button', { name: '应用到简历', exact: true }).click()
  const preview = page.getByTestId('resume-preview')
  await expect(preview).toContainText(edited)
  await page.reload()
  await expect(preview).toContainText(edited)
  await page.getByText('项目经历', { exact: true }).first().click()
  const saved = await page.locator('[class*="_edit_"]').first().locator('textarea').inputValue()
  const lines = saved.split('\n')
  expect(lines).toHaveLength(paragraphs.length)
  expect(lines[2].replace(/^- |\*\*/g, '')).toBe(edited)
  expect(lines.slice(0, 2)).toEqual(paragraphs.slice(0, 2))
  expect(lines[3]).toBe(paragraphs[3])
})

test('进入时等待真实分析，问题使用原聊天布局和问题旁动作', async ({ page }, testInfo) => {
  startGate = new Promise<void>(resolve => { releaseStart = resolve })
  await enterCareer(page)
  await expect(page.getByRole('status', { name: 'Agent 工作进度' })).toContainText('正在阅读简历')
  await expect(page.getByRole('meter')).toHaveCount(0)
  await expect(page.getByRole('region', { name: '当前问题' })).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('career-thinking.png') })
  releaseStart!()
  const question = page.getByRole('region', { name: '当前问题' })
  await expect(question.getByRole('button', { name: '暂时想不起来' })).toBeVisible()
  await expect(question.getByRole('button', { name: '没有相关经历' })).toBeVisible()
  const composer = page.getByTestId('chat-composer')
  await expect(composer.getByRole('button', { name: '暂时想不起来' })).toHaveCount(0)
  await expect(composer.getByRole('button', { name: '深度思考' })).toBeVisible()
  await expect(page.locator('[class*="_aiReply_"]')).not.toHaveCount(0)
  await expect(page.locator('[class*="_chatBoxId_"]')).toHaveCount(1)
  await page.screenshot({ path: testInfo.outputPath('career-initial-question.png') })
  await composer.getByRole('button', { name: '深度思考' }).click()
  await page.getByLabel('你的回答', { exact: true }).fill('我主要参与开发。')
  await composer.getByRole('button', { name: '发送消息' }).click()
  await expect(question).toContainText('你亲手完成了哪项用户反馈整理工作？')
  expect(lastMode).toBe(1)
  await question.getByRole('button', { name: '给我一点提示' }).click()
  await expect(page.getByText('可以回忆一次访谈，或者你整理过的一份反馈记录。')).toBeVisible()
  await question.getByRole('button', { name: '暂时想不起来' }).click()
  await expect(page.getByRole('button', { name: '没有了，生成简历' })).toBeVisible()
  await expect(question).toHaveCount(0)
  await expect(page.getByText('可以从课程作业、实习、个人项目或社团经历中回忆。', { exact: true })).toHaveCount(0)
})

test('分析失败可重试，失败前不显示预制结果', async ({ page }) => {
  failStart = true
  await enterCareer(page)
  await expect(page.getByRole('status').filter({ hasText: '简历分析暂未完成' })).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)
  await expect(page.getByRole('meter')).toHaveCount(0)
  failStart = false
  await page.getByRole('button', { name: '继续分析' }).click()
  await expect(page.getByRole('region', { name: '当前问题' })).toBeVisible()
})

test('Word 保留中文、表格、WebP 头像和模块顺序，排除隐藏经历', async ({ page }) => {
  await enterCareer(page)
  await expect(page.getByRole('region', { name: '当前问题' })).toBeVisible()
  const bytes = await page.evaluate(async () => {
    const { data: sessions } = await (await fetch('/api/agent/chat/history')).json()
    const id = sessions.find((session: { uuid: string }) => location.pathname.endsWith(session.uuid)).career_task_id
    const { data } = await (await fetch(`/api/agent/career/tasks/${id}`)).json()
    const resume = data.currentResume
    resume.projects[0].visible = false
    resume.basic.name = '合成测试同学'
    const avatar = document.createElement('canvas')
    avatar.width = 2; avatar.height = 2
    avatar.getContext('2d')!.fillRect(0, 0, 2, 2)
    resume.basic.photo = avatar.toDataURL('image/webp')
    resume.basic.photoConfig.visible = true
    resume.skillContent = '| 技能 | 依据 |\n| --- | --- |\n| 用户研究 | 访谈记录 |'
    resume.customData['custom-evidence'] = [{ id: 'custom-item', title: '独立成果', subtitle: '合成课程', dateRange: '2026', description: '- 整理真实用户反馈', visible: true }]
    resume.menuSections = [{ id: 'basic', title: '基本信息', enabled: true, order: 0 },
      { id: 'custom-evidence', title: '实践依据', enabled: true, order: 1 },
      { id: 'skills', title: '技能', enabled: true, order: 2 },
      { id: 'projects', title: '项目经历', enabled: true, order: 3 }]
    const moduleUrl = '/@fs/D:/knownai/ai-resume-optimization/src/lib/resume-word-export.ts'
    const { createResumeWordBlob } = await import(moduleUrl)
    return Array.from(new Uint8Array(await (await createResumeWordBlob(resume)).arrayBuffer()))
  })
  const buffer = Buffer.from(bytes)
  const result = await mammoth.convertToHtml({ buffer })
  expect(result.value).toContain('<table>')
  expect(result.value).toContain('<img src="data:image/png;base64,')
  const text = (await mammoth.extractRawText({ buffer })).value
  expect(text).toContain('合成测试同学')
  expect(text).toContain('独立成果')
  expect(text).toContain('访谈记录')
  expect(text.indexOf('独立成果')).toBeLessThan(text.indexOf('用户研究'))
  expect(text).not.toContain(original)
})

test('收尾再补充、生成最新 Word、刷新恢复和再次补充后更新文件', async ({ page }, testInfo) => {
  await enterCareer(page)
  await answerAndConfirm(page)
  await reachClosing(page)
  await page.reload()
  await expect(page.getByRole('button', { name: '没有了，生成简历' })).toBeEnabled()
  await page.getByRole('button', { name: '没有了，生成简历' }).click()
  const downloadButton = page.getByRole('button', { name: '下载最新简历（Word）' })
  await expect(downloadButton).toBeVisible()
  await page.reload()
  await expect(downloadButton).toBeVisible()
  const pdfDownload = page.waitForEvent('download')
  await page.getByRole('button', { name: '下载最新简历（PDF）' }).click()
  const pdf = await readResumePdf(await pdfDownload)
  expect(pdf.pages).toBeLessThanOrEqual(2)
  expect(pdf.text).toContain(fact)
  const firstDownload = page.waitForEvent('download')
  await downloadButton.click()
  const firstFile = await firstDownload
  expect(firstFile.suggestedFilename()).toMatch(/-优化简历\.docx$/)
  const firstPath = testInfo.outputPath('confirmed-resume.docx')
  await firstFile.saveAs(firstPath)
  const firstBuffer = await readFile(firstPath)
  expect(firstBuffer.subarray(0, 2).toString()).toBe('PK')
  const firstText = (await mammoth.extractRawText({ buffer: firstBuffer })).value
  expect(firstText).toContain(fact)
  expect(firstText).not.toContain(secondFact)
  await page.screenshot({ path: testInfo.outputPath('career-download.png') })

  await page.getByLabel('你的回答', { exact: true }).fill(secondFact)
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect(page.getByLabel('候选简历表述')).toHaveText(secondFact)
  await expect(downloadButton).toHaveCount(0)
  await expect(page.getByRole('button', { name: '没有了，生成简历' })).toHaveCount(0)
  await page.getByRole('button', { name: '准确，继续' }).click()
  await reachClosing(page)
  await page.getByLabel('你的回答', { exact: true }).fill('没有了')
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect(downloadButton).toBeVisible()
  const secondDownload = page.waitForEvent('download')
  await downloadButton.click()
  const secondPath = testInfo.outputPath('latest-resume.docx')
  await (await secondDownload).saveAs(secondPath)
  const latestText = (await mammoth.extractRawText({ buffer: await readFile(secondPath) })).value
  expect(latestText).toContain(fact)
  expect(latestText).toContain(secondFact)
})

test('导出失败只在最新简历下载区提示，可继续使用对话', async ({ page }) => {
  await enterCareer(page)
  await answerAndConfirm(page)
  await reachClosing(page)
  await page.getByRole('button', { name: '没有了，生成简历' }).click()
  const downloads = page.getByRole('region', { name: '最新简历下载' })
  for (const [format, path] of [['PDF', 'download-resume-pdf.tsx'], ['Word', 'resume-word-export.ts']]) {
    await page.route(`**/lib/${path}*`, route => route.abort('failed'))
    await downloads.getByRole('button', { name: `下载最新简历（${format}）` }).click()
    await expect(downloads.getByRole('alert')).toContainText(`${format} 下载未完成`)
    await expect(page.getByRole('alert')).toHaveCount(1)
    await expect(page.getByRole('button', { name: '重试回复' })).toHaveCount(0)
    await expect(page.getByLabel('你的回答', { exact: true })).toBeEnabled()
  }
})

test('分析同步后逐轮引导，确认更新评分，刷新恢复并写回原简历', async ({ page }, testInfo) => {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await enterCareer(page)
  const taskUrl = page.url()
  const meter = page.getByRole('meter', { name: '岗位适配度' })
  await expect(meter).toHaveAttribute('aria-valuenow', '50')
  const fill = meter.locator('[class*="scoreFill"]')
  await expect(fill).toHaveAttribute('style', /width: 50%/)
  await expect(page.getByTestId('chat-composer').getByRole('button', { name: '暂时想不起来' })).toHaveCount(0)
  await expect(page.getByRole('region', { name: '当前问题' }).getByRole('button', { name: '没有相关经历' })).toBeVisible()
  await page.getByLabel('你的回答', { exact: true }).fill('我主要参与开发。')
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect(page.getByRole('region', { name: '当前问题', exact: true }).getByText('你亲手完成了哪项用户反馈整理工作？')).toBeVisible()
  await expect(page.getByLabel('候选简历表述')).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('career-question-desktop.png') })
  await page.reload()
  await expect(page.getByRole('log')).toContainText('我主要参与开发。')
  await page.getByRole('button', { name: '给我一点提示' }).click()
  await expect(page.getByText('可以回忆一次访谈，或者你整理过的一份反馈记录。')).toBeVisible()
  await page.getByRole('link', { name: '稍后继续', exact: true }).click()
  await expect(page.getByPlaceholder('给 ai小助手 发送消息')).toBeVisible()
  await page.getByRole('region', { name: '简历优化项目' }).getByRole('button', { name: 'original-resume', exact: true }).click()
  await expect(page.getByRole('log')).toContainText('我主要参与开发。')
  await page.getByLabel('你的回答', { exact: true }).fill(fact)
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect(page.getByLabel('候选简历表述')).toHaveText(fact)
  await expect(page.getByLabel('你的回答', { exact: true })).toBeEnabled()
  await page.getByRole('button', { name: '准确，继续' }).click()
  await expect(page.getByRole('meter', { name: '岗位适配度' })).toHaveAttribute('aria-valuenow', '100')
  await expect(fill).toHaveAttribute('style', /width: 100%/)
  await expect(meter).toContainText('初始 50 分')
  await expect.poll(() => fill.evaluate(node => Math.abs(node.getBoundingClientRect().width - node.parentElement!.getBoundingClientRect().width))).toBeLessThan(1)
  await page.screenshot({ path: testInfo.outputPath('career-desktop.png') })
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await expect(page.getByRole('button', { name: '发送消息' })).toBeInViewport({ ratio: 1 })
  await page.screenshot({ path: testInfo.outputPath('career-mobile.png') })
  await page.setViewportSize({ width: 1440, height: 1050 })
  await page.getByRole('button', { name: '应用到简历' }).click()
  await expect(page.getByTestId('resume-preview')).toContainText(fact)
  await page.reload()
  await expect(page.getByTestId('resume-preview')).toContainText(fact)
  // A recovered task has no durable last-application receipt; do not invent a per-round undo.
  await expect(page.getByRole('button', { name: '撤回本次优化', exact: true })).toHaveCount(0)
  await page.goto(taskUrl)
  await expect(page.getByRole('meter', { name: '岗位适配度' })).toHaveAttribute('aria-valuenow', '100')
  expect(errors).toEqual([])
})

test('没有相关经历可加入学习规划，评分与简历事实保持有据', async ({ page }) => {
  await enterCareer(page)
  await page.getByRole('button', { name: '没有相关经历', exact: true }).click()
  await expect(page.getByLabel('岗位能力学习任务')).toBeVisible()
  await page.getByLabel('岗位能力学习任务').locator('summary').click()
  await page.getByRole('button', { name: '加入学习规划', exact: true }).click()
  await expect(page.getByRole('link', { name: '已加入学习规划，前往查看' })).toBeVisible()
  await expect(page.getByRole('meter', { name: '岗位适配度' })).toHaveAttribute('aria-valuenow', '50')
  await expect(page.getByRole('button', { name: '应用到简历' })).toHaveCount(0)
  await page.getByRole('link', { name: '已加入学习规划，前往查看' }).click()
  await expect(page.getByTestId('path-sidebar')).toContainText('职业成长练习')
})

test('用户已手动修改同段时应用会提示冲突并保留编辑内容', async ({ page }) => {
  await enterCareer(page)
  await page.getByLabel('你的回答', { exact: true }).fill(fact)
  await page.getByRole('button', { name: '发送消息' }).click()
  await page.getByRole('button', { name: '准确，继续' }).click()
  await expect(page.getByRole('meter', { name: '岗位适配度' })).toHaveAttribute('aria-valuenow', '100')
  await page.getByRole('button', { name: '查看简历', exact: true }).click()
  await page.getByText('项目经历', { exact: true }).first().click()
  const manual = original + ' 我在编辑器中补充了另一项内容。'
  await page.locator('[class*="_edit_"]').first().locator('textarea').fill(manual)
  await page.goBack()
  await page.getByRole('button', { name: '应用到简历' }).click()
  await expect(page.getByLabel('岗位分析与评分').getByRole('alert')).toContainText('编辑器中这段经历已有新的修改')
  await page.getByRole('button', { name: '查看简历', exact: true }).click()
  await expect(page.getByTestId('resume-preview')).toContainText(manual)
})

for (const restoreOriginal of [false, true]) test(`同一段经历可分轮${restoreOriginal ? '恢复原文' : '应用'}，撤回仅撤回最新一轮`, async ({ page }) => {
  await enterCareer(page)
  await page.getByLabel('你的回答', { exact: true }).fill(fact)
  await page.getByRole('button', { name: '发送消息' }).click()
  await page.getByRole('button', { name: '准确，继续' }).click()
  await expect(page.getByRole('meter', { name: '岗位适配度' })).toHaveAttribute('aria-valuenow', '100')
  await page.getByRole('button', { name: '应用到简历' }).click()
  await expect(page.getByTestId('resume-preview')).toContainText(fact)
  await page.goBack()
  const nextAnswer = restoreOriginal ? consolidatedFact : secondFact
  await page.getByLabel('你的回答', { exact: true }).fill(nextAnswer)
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect(page.getByLabel('候选简历表述')).toHaveText(nextAnswer)
  if (restoreOriginal) {
    await page.getByRole('button', { name: '调整这段表述' }).click()
    await page.getByLabel('候选简历表述').fill(original)
  }
  await page.getByRole('button', { name: '准确，继续' }).click()
  await page.getByRole('button', { name: '应用到简历' }).click()
  if (restoreOriginal) {
    await expect(page.getByTestId('resume-preview')).toContainText(original)
    await expect(page.getByTestId('resume-preview')).not.toContainText(fact)
  } else await expect(page.getByTestId('resume-preview')).toContainText(secondFact)
  await page.getByRole('button', { name: '撤回本次优化', exact: true }).click()
  await expect(page.getByTestId('resume-preview')).not.toContainText(secondFact)
  await expect(page.getByTestId('resume-preview')).toContainText(fact)
})

test('岗位已匹配时仍同步结构化待补充项到学习助手', async ({ page }) => {
  const description = '请补充你亲自收集用户反馈的过程。'
  await page.route('**/api/resume/optimize', route => {
    const input = route.request().postDataJSON()
    const block = input.resumeDocument.sections.flatMap((section: { blocks: unknown[] }) => section.blocks).find((item: { body: string }) => item.body === original)
    return route.fulfill({ json: { status: 'COMPLETED', clientRequestId: input.requestId, result: {
      kind: 'RESUME_OPTIMIZATION', sourceSnapshotHash: input.sourceSnapshotHash, suggestions: [],
      factGaps: [{ factGapId: 'personal-feedback', category: 'MISSING_RESPONSIBILITY', description, relatedBlockId: block.blockId }],
    } } })
  })
  await page.route('**/api/resume/match', route => {
    const input = route.request().postDataJSON()
    const block = input.resumeDocument.sections.flatMap((section: { blocks: unknown[] }) => section.blocks).find((item: { body: string }) => item.body === original)
    const assessment = { status: 'MATCHED', reason: '简历已有反馈整理依据。', evidence: [{ blockId: block.blockId, quote: original }] }
    return route.fulfill({ json: { requestId: input.requestId, sourceSnapshotHash: input.sourceSnapshotHash, optimizedSnapshotHash: input.optimizedSnapshotHash,
      requirements: [{ id: 'feedback', label: '用户反馈整理', category: 'EXPERIENCE', priority: 'REQUIRED', jdEvidence: '用户反馈整理', before: assessment, after: assessment }] } })
  })
  await enterCareer(page)
  await expect(page.getByRole('meter', { name: '岗位适配度' })).toHaveAttribute('aria-valuenow', '100')
  await expect(page.getByRole('region', { name: '当前问题', exact: true })).toContainText('你亲自完成的一个动作是什么？')
  await page.getByText('查看岗位分析与待补充事项', { exact: true }).click()
  await expect(page.getByText(description, { exact: true })).toBeVisible()
  await page.getByLabel('你的回答', { exact: true }).fill(fact)
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect(page.getByLabel('候选简历表述')).toHaveText(fact)
})


test('项目显示完整简历名，支持添加和删除，并保留原简历', async ({ page }) => {
  await enterCareer(page)
  const project = page.getByRole('region', { name: '简历优化项目' })
  await expect(project.getByRole('button', { name: 'original-resume', exact: true })).toBeVisible()
  await expect(project).not.toContainText('.docx')
  await expect(project).not.toContainText('补充中')
  await expect(page.getByRole('region', { name: '当前问题' })).toBeVisible()
  await page.getByRole('button', { name: '添加项目', exact: true }).click()
  await page.getByLabel('项目名称', { exact: true }).fill('产品学习')
  await page.getByRole('button', { name: '创建项目', exact: true }).click()
  await expect(page).toHaveURL(/\/agent-learning\/chat\?project=/)
  await page.getByPlaceholder('给 ai小助手 发送消息').fill('制定学习计划')
  await page.getByPlaceholder('给 ai小助手 发送消息').press('Enter')
  await expect(page.getByRole('region', { name: '产品学习项目' })).toContainText('制定学习计划')
  await expect(page.getByRole('button', { name: '停止生成' })).toHaveCount(0)
  await page.getByRole('button', { name: '产品学习项目操作' }).click()
  await page.getByRole('menuitem', { name: '删除项目' }).click()
  await page.getByRole('dialog').getByRole('button', { name: '删除项目' }).click()
  await expect(page.getByRole('region', { name: '产品学习项目' })).toHaveCount(0)
  await project.getByRole('button', { name: 'original-resume', exact: true }).click()
  await expect(page.getByRole('region', { name: '当前问题' })).toBeVisible()
})

test('真实 SSE 在完成前展示，发送即清空，失败刷新重试不重复回答', async ({ page }, testInfo) => {
  await enterCareer(page)
  await expect(page.getByRole('region', { name: '当前问题' })).toBeVisible()
  turnGate = new Promise(resolve => { releaseTurn = resolve })
  const answer = '我整理了报名流程中的用户反馈。'
  await page.getByLabel('你的回答', { exact: true }).fill(answer)
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect(page.getByLabel('你的回答', { exact: true })).toHaveValue('')
  await expect(page.getByLabel('正在生成的回复')).toContainText('我们先从你实际参与的一件小事开始。')
  await expect(page.getByRole('button', { name: '停止生成' })).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('native-career-sse.png') })
  failTurn = true; releaseTurn!()
  await expect(page.getByRole('button', { name: '重试回复' })).toBeVisible()
  await expect(page.getByRole('log').getByText(answer, { exact: true })).toHaveCount(1)
  await expect(page.getByLabel('你的回答', { exact: true })).toHaveValue('')
  await page.reload()
  await expect(page.getByRole('button', { name: '重试回复' })).toBeVisible()
  await expect(page.getByRole('log').getByText(answer, { exact: true })).toHaveCount(1)
  failTurn = false; turnGate = undefined
  await page.getByRole('button', { name: '重试回复' }).click()
  await expect(page.getByRole('region', { name: '当前问题' })).toContainText('你亲手完成了哪项用户反馈整理工作？')
  await expect(page.getByRole('log').getByText(answer, { exact: true })).toHaveCount(1)
  await expect(page.getByRole('button', { name: '重试回复' })).toHaveCount(0)
})

test('切换会话保持生成，停止后安静保留已发送内容且只手动继续', async ({ page }) => {
  await enterCareer(page)
  await expect(page.getByRole('region', { name: '当前问题' })).toBeVisible()
  const url = page.url()
  turnGate = new Promise(resolve => { releaseTurn = resolve })
  await page.getByLabel('你的回答', { exact: true }).fill('我记录了同学试用报名原型的反馈。')
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect(page.getByLabel('正在生成的回复')).toBeVisible()
  await page.getByRole('link', { name: '稍后继续' }).click()
  await page.getByRole('region', { name: '简历优化项目' }).getByRole('button', { name: 'original-resume', exact: true }).click()
  await expect(page).toHaveURL(url)
  await expect(page.getByLabel('正在生成的回复')).toContainText('我们先从你实际参与的一件小事开始。')
  await page.getByRole('button', { name: '停止生成' }).click()
  await expect(page.getByRole('button', { name: '继续生成' })).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)
  await expect(page.getByLabel('你的回答', { exact: true })).toHaveValue('')
  await page.reload()
  await expect(page.getByRole('log')).toContainText('我记录了同学试用报名原型的反馈。')
  await expect(page.getByRole('button', { name: '继续生成' })).toBeVisible()
  turnGate = undefined; releaseTurn!()
  await page.getByRole('button', { name: '继续生成' }).click()
  await expect(page.getByRole('region', { name: '当前问题' })).toContainText('你亲手完成了哪项用户反馈整理工作？')
})


test('请求接受前断网，连续重试仍保留回答且不会回填输入框', async ({ page }) => {
  await enterCareer(page)
  await expect(page.getByRole('region', { name: '当前问题' })).toBeVisible()
  await page.route('**/api/agent/chat/call', route => route.abort('failed'))
  const answer = '我亲自整理了一份课程反馈清单。'
  await page.getByLabel('你的回答', { exact: true }).fill(answer)
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect(page.getByRole('button', { name: '重试回复' })).toBeVisible()
  await expect(page.getByRole('log').getByText(answer, { exact: true })).toHaveCount(1)
  await page.getByRole('button', { name: '重试回复' }).click()
  await expect(page.getByRole('button', { name: '重试回复' })).toBeVisible()
  await expect(page.getByRole('log').getByText(answer, { exact: true })).toHaveCount(1)
  await expect(page.getByLabel('你的回答', { exact: true })).toHaveValue('')
  await page.unroute('**/api/agent/chat/call')
  await page.getByRole('button', { name: '重试回复' }).click()
  await expect(page.getByRole('region', { name: '当前问题' })).toContainText('你亲手完成了哪项用户反馈整理工作？')
  await expect(page.getByRole('log').getByText(answer, { exact: true })).toHaveCount(1)
})

test('收到前一次断网后自动重发同一请求', async ({ page }) => {
  await enterCareer(page)
  await expect(page.getByRole('region', { name: '当前问题' })).toBeVisible()
  const ids: string[] = []
  await page.route('**/api/agent/chat/call', route => {
    ids.push(route.request().postDataJSON().career.requestId)
    return ids.length === 1 ? route.abort('failed') : route.continue()
  })
  await page.getByLabel('你的回答', { exact: true }).fill(fact)
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect(page.getByLabel('候选简历表述')).toHaveText(fact)
  expect(ids).toHaveLength(2)
  expect(ids[0]).toBe(ids[1])
  await expect(page.getByRole('log').locator('[class*="_userQuestion_"]').filter({ hasText: fact })).toHaveCount(1)
})

test('切回会话时迟到的旧详情不会覆盖已生成的新问题', async ({ page }) => {
  await enterCareer(page)
  await expect(page.getByRole('region', { name: '当前问题' })).toBeVisible()
  turnGate = new Promise(resolve => { releaseTurn = resolve })
  await page.getByLabel('你的回答', { exact: true }).fill('我整理了报名流程的反馈。')
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect(page.getByLabel('正在生成的回复')).toBeVisible()
  let releaseDetail: (() => void) | undefined
  let detailEntered: (() => void) | undefined
  const detailReady = new Promise<void>(resolve => { detailEntered = resolve })
  const detailGate = new Promise<void>(resolve => { releaseDetail = resolve })
  await page.route('**/api/agent/career/tasks/*', async route => {
    const response = await route.fetch()
    detailEntered!()
    await detailGate
    await route.fulfill({ response })
  })
  await page.getByRole('link', { name: '稍后继续' }).click()
  await page.getByRole('region', { name: '简历优化项目' }).getByRole('button', { name: 'original-resume', exact: true }).click()
  await detailReady
  const finished = page.waitForResponse(response => response.url().endsWith('/api/agent/chat/getMessage?session_uuid=' + new URL(page.url()).pathname.split('/').at(-1)))
  releaseTurn!()
  await finished
  releaseDetail!()
  await expect(page.getByRole('region', { name: '当前问题' })).toContainText('你亲手完成了哪项用户反馈整理工作？')
  await expect(page.getByRole('button', { name: '重试回复' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '停止生成' })).toHaveCount(0)
})

for (const stop of [false, true]) test(`其他页面生成较久时只读取进度，${stop ? '点击停止即取消后台同步' : '更新问题后保留本页未发送的回答'}`, async ({ page }) => {
  await enterCareer(page)
  await expect(page.getByRole('region', { name: '当前问题' })).toBeVisible()
  turnGate = new Promise(resolve => { releaseTurn = resolve })
  await page.evaluate(async () => {
    const session = location.pathname.split('/').at(-1)
    const { data: sessions } = await (await fetch('/api/agent/chat/history')).json()
    const id = sessions.find((item: { uuid: string }) => item.uuid === session).career_task_id
    const { data: task } = await (await fetch(`/api/agent/career/tasks/${id}`)).json()
    void fetch('/api/agent/chat/call', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
      session_uuid: session, career: { operation: 'turn', action: 'answer', answer: '我整理过报名反馈。', revision: task.revision, requestId: crypto.randomUUID() },
    }) }).then(response => response.text())
  })
  await expect.poll(() => turnCalls).toBe(1)
  let posts = 0
  let reads = 0
  page.on('request', request => {
    if (request.url().includes('/api/agent/career/tasks/')) reads++
    if (request.url().endsWith('/api/agent/chat/call')) posts++
  })
  await page.getByLabel('你的回答', { exact: true }).fill(fact)
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect(page.getByRole('status', { name: 'Agent 工作进度' })).toContainText('正在同步最新对话')
  await expect.poll(() => reads).toBeGreaterThanOrEqual(3)
  await expect(page.getByRole('button', { name: '刷新对话' })).toHaveCount(0)
  if (stop) {
    await page.getByRole('button', { name: '停止生成' }).click()
    await expect(page.getByRole('button', { name: '继续生成' })).toBeVisible()
  }
  releaseTurn!()
  if (!stop) {
    await expect(page.getByRole('region', { name: '当前问题' })).toContainText('你亲手完成了哪项用户反馈整理工作？')
    await page.getByRole('button', { name: '编辑这条回答' }).click()
    await expect(page.getByLabel('你的回答', { exact: true })).toHaveValue(fact)
  } else {
    await expect(page.getByRole('log').getByText(fact, { exact: true })).toBeVisible()
  }
  expect(posts).toBe(1)
  expect(turnCalls).toBe(1)
})

test('其他页面只查看提示后，自动同步同一问题并保存一次回答', async ({ page }) => {
  await enterCareer(page)
  await expect(page.getByRole('region', { name: '当前问题' })).toBeVisible()
  await page.evaluate(async () => {
    const { data: sessions } = await (await fetch('/api/agent/chat/history')).json()
    const id = sessions.find((session: { uuid: string }) => location.pathname.endsWith(session.uuid)).career_task_id
    const { data: task } = await (await fetch(`/api/agent/career/tasks/${id}`)).json()
    const response = await fetch(`/api/agent/career/tasks/${id}/turn`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ revision: task.revision, requestId: crypto.randomUUID(), action: 'hint' }) })
    if (!response.ok) throw new Error('Synthetic external update failed')
  })
  await page.getByLabel('你的回答', { exact: true }).fill(fact)
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect(page.getByLabel('候选简历表述')).toHaveText(fact)
  await expect(page.getByRole('log').locator('[class*="_userQuestion_"]').filter({ hasText: fact })).toHaveCount(1)
})

test('其他页面已跳过问题，保留未发送的回答供编辑，不向新问题重发', async ({ page }) => {
  await enterCareer(page)
  await expect(page.getByRole('region', { name: '当前问题' })).toBeVisible()
  await page.evaluate(async () => {
    const { data: sessions } = await (await fetch('/api/agent/chat/history')).json()
    const id = sessions.find((session: { uuid: string }) => location.pathname.endsWith(session.uuid)).career_task_id
    const { data: task } = await (await fetch(`/api/agent/career/tasks/${id}`)).json()
    const response = await fetch(`/api/agent/career/tasks/${id}/turn`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ revision: task.revision, requestId: crypto.randomUUID(), action: 'skip' }) })
    if (!response.ok) throw new Error('Synthetic skip failed')
  })
  await page.getByLabel('你的回答', { exact: true }).fill(fact)
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect(page.getByRole('button', { name: '编辑这条回答' })).toBeVisible()
  expect(turnCalls).toBe(0)
  await page.getByRole('button', { name: '编辑这条回答' }).click()
  await expect(page.getByLabel('你的回答', { exact: true })).toHaveValue(fact)
  await expect(page.getByRole('button', { name: '重试回复' })).toHaveCount(0)
})

test('模型设置入口打开真实配置框，保存后继续先前的请求', async ({ page }) => {
  const ids: string[] = []
  await page.route('**/api/agent/chat/call', route => {
    ids.push(route.request().postDataJSON().career.requestId)
    return ids.length === 1 ? route.fulfill({ status: 409, json: { code: 'configuration', message: '需要配置模型' } }) : route.continue()
  })
  await page.route('**/api/agent/chat/uploadAiModel', route => route.fulfill({ json: { data: { model_version: 'synthetic' } } }))
  await enterCareer(page)
  await page.getByRole('button', { name: '打开模型设置' }).click()
  const dialog = page.getByRole('dialog', { name: '添加 AI 提供商' })
  await dialog.getByText('Deepseek', { exact: true }).click()
  await dialog.getByPlaceholder('sk-ant-api01-...').fill('synthetic-key')
  await dialog.getByRole('button', { name: '添加提供商' }).click()
  await expect(page.getByRole('region', { name: '当前问题' })).toBeVisible()
  expect(ids).toHaveLength(2)
  expect(ids[1]).toBe(ids[0])
})

test('需核对表述时在草稿旁保留修改，依据区可同时核对简历和对话原文', async ({ page }) => {
  await enterCareer(page)
  await page.getByLabel('你的回答', { exact: true }).fill(fact)
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect(page.getByLabel('候选简历表述')).toHaveText(fact)
  await page.route('**/api/agent/career/tasks/*', async route => {
    const response = await route.fetch()
    const json = await response.json()
    json.data.facts[0].resumeEvidence = { blockId: json.data.drafts[0].blockId, quote: original }
    await route.fulfill({ json })
  })
  await page.reload()
  const draft = page.getByRole('region', { name: '待确认的简历表述' })
  await draft.getByText('查看补充依据').click()
  await expect(draft.getByText(`简历原文 · ${original}`, { exact: true })).toBeVisible()
  await expect(draft.getByText(`对话原文 · ${fact}`, { exact: true })).toBeVisible()
  await page.route('**/api/agent/chat/call', route => route.fulfill({ status: 409, json: { code: 'user_action', message: '请核对这段表述。' } }))
  await draft.getByRole('button', { name: '调整这段表述' }).click()
  await draft.getByLabel('候选简历表述').fill(secondFact)
  await draft.getByRole('button', { name: '准确，继续' }).click()
  await expect(draft.getByRole('status')).toContainText('请核对这段表述')
  await expect(draft.getByLabel('候选简历表述')).toHaveValue(secondFact)
  await expect(page.getByRole('button', { name: '重试回复' })).toHaveCount(0)
})

test('首次读取任务、历史会话和消息短暂失败时，各自只补读一次', async ({ page }) => {
  await enterCareer(page)
  await expect(page.getByRole('region', { name: '当前问题' })).toBeVisible()
  const paths = ['**/api/agent/chat/history', '**/api/agent/career/tasks/*', '**/api/agent/chat/getMessage?*']
  const reads = new Map<string, number>()
  let posts = 0
  page.on('request', request => { if (request.url().endsWith('/api/agent/chat/call')) posts++ })
  for (const path of paths) {
    await page.route(path, route => {
      const count = (reads.get(path) || 0) + 1
      reads.set(path, count)
      if (count === 1) return path.includes('/tasks/') ? route.abort('failed') : route.fulfill({ status: 503, json: {} })
      return route.continue()
    })
  }
  await page.reload()
  await expect(page.getByLabel('你的回答', { exact: true })).toBeEnabled()
  await expect.poll(() => reads.get(paths[2])).toBe(2)
  await expect(page.getByRole('status', { name: 'Agent 工作进度' })).toHaveCount(0)
  expect(reads.get(paths[0])).toBeGreaterThanOrEqual(2) // History also refreshes when the route resolves a career task.
  expect(reads.get(paths[1])).toBe(2)
  expect(posts).toBe(0)
})

test('读取失败可以重新加载，删除的任务可返回项目列表', async ({ page }) => {
  await enterCareer(page)
  await expect(page.getByRole('region', { name: '当前问题' })).toBeVisible()
  const detailPattern = '**/api/agent/career/tasks/*'
  await page.route(detailPattern, route => route.fulfill({ status: 503, json: {} }))
  await page.reload()
  await expect(page.getByRole('button', { name: '重新加载' })).toBeVisible()
  await page.unroute(detailPattern)
  await page.getByRole('button', { name: '重新加载' }).click()
  await expect(page.getByRole('region', { name: '当前问题' })).toBeVisible()
  await page.route(detailPattern, route => route.fulfill({ status: 404, json: { code: 'missing_task' } }))
  await page.reload()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByRole('link', { name: '返回项目列表' }).click()
  await expect(page.getByRole('region', { name: '项目', exact: true })).toBeVisible()
})

test('服务端完成后响应丢失，读取原请求回执并保留一条回答', async ({ page }) => {
  await enterCareer(page)
  await expect(page.getByRole('region', { name: '当前问题' })).toBeVisible()
  await page.route('**/api/agent/chat/call', async route => {
    if (route.request().postDataJSON()?.career?.action !== 'answer') return route.continue()
    await route.fetch()
    await page.unroute('**/api/agent/chat/call')
    await route.abort('failed')
  })
  await page.getByLabel('你的回答', { exact: true }).fill(fact)
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect(page.getByLabel('候选简历表述')).toHaveText(fact)
  await expect(page.getByRole('log').locator('[class*="_userQuestion_"]').filter({ hasText: fact })).toHaveCount(1)
  await expect(page.getByRole('button', { name: '重试回复', exact: true })).toHaveCount(0)
  await expect(page.getByRole('alert')).toHaveCount(0)
  await expect(page.getByLabel('你的回答', { exact: true })).toHaveValue('')
})

test('接收回执途中断线，自动恢复已保存的回答，不重复显示', async ({ page }) => {
  await enterCareer(page)
  await expect(page.getByRole('region', { name: '当前问题' })).toBeVisible()
  turnGate = new Promise(resolve => { releaseTurn = resolve })
  await page.evaluate(() => {
    const originalFetch = window.fetch
    let loseResponse = true
    window.fetch = async (...args: Parameters<typeof fetch>) => {
      const response = await originalFetch(...args)
      if (loseResponse && String(args[0]).endsWith('/api/agent/chat/call')) {
        loseResponse = false
        const reader = response.body!.getReader()
        await reader.read() // The server accepted the answer, but the browser sees no event.
        await reader.cancel()
        return new Response(new ReadableStream({ start(controller) { controller.error(new TypeError('Failed to fetch')) } }), { headers: response.headers })
      }
      return response
    }
  })
  await page.getByLabel('你的回答', { exact: true }).fill(fact)
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect(page.getByRole('log').getByText(fact, { exact: true })).toHaveCount(1)
  releaseTurn!()
  turnGate = undefined
  await expect(page.getByLabel('候选简历表述')).toHaveText(fact)
  await expect(page.getByRole('log').locator('[class*="_userQuestion_"]').filter({ hasText: fact })).toHaveCount(1)
})

for (const loseAcknowledgement of [false, true]) test(`已保存的失败回答被后续对话替代${loseAcknowledgement ? '且接收回执丢失' : ''}，旧重试不会重复提交`, async ({ page }) => {
  await enterCareer(page)
  await expect(page.getByRole('region', { name: '当前问题' })).toBeVisible()
  turnGate = Promise.resolve()
  failTurn = true
  if (loseAcknowledgement) {
    await page.route('**/api/agent/chat/call', async route => {
      if (route.request().postDataJSON()?.career?.action !== 'answer') return route.continue()
      await route.fetch()
      await page.unroute('**/api/agent/chat/call')
      await route.abort('failed')
    })
  }
  await page.getByLabel('你的回答', { exact: true }).fill(fact)
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect(page.getByRole('button', { name: '重试回复', exact: true })).toBeVisible()
  turnGate = undefined
  failTurn = false
  await page.evaluate(async answer => {
    const sessionUuid = location.pathname.split('/').at(-1)
    const { data: sessions } = await (await fetch('/api/agent/chat/history')).json()
    const taskId = sessions.find((session: { uuid: string }) => session.uuid === sessionUuid).career_task_id
    const { data: task } = await (await fetch(`/api/agent/career/tasks/${taskId}`)).json()
    const response = await fetch('/api/agent/chat/call', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
      session_uuid: sessionUuid, career: { operation: 'turn', action: 'answer', answer, revision: task.revision, requestId: crypto.randomUUID() },
    }) })
    const body = await response.text()
    if (!body.includes('"task":')) throw new Error('Synthetic clarification failed')
  }, fact + ' 这次补充属于报名平台。')
  const callsBeforeRetry = turnCalls
  await page.getByRole('button', { name: '重试回复', exact: true }).click()
  await expect(page.getByLabel('候选简历表述')).toHaveText(fact)
  await expect(page.getByRole('alert')).toHaveCount(0)
  await expect(page.getByRole('button', { name: '重试回复', exact: true })).toHaveCount(0)
  await expect(page.getByRole('log').locator('[class*="_userQuestion_"]').filter({ hasText: new RegExp('^' + fact + '$') })).toHaveCount(1)
  expect(turnCalls).toBe(callsBeforeRetry)
})

test('最终简历生成后补充失败，刷新也不提供旧版下载', async ({ page }) => {
  await enterCareer(page)
  await answerAndConfirm(page)
  await reachClosing(page)
  await page.getByRole('button', { name: '没有了，生成简历' }).click()
  await expect(page.getByRole('button', { name: '下载最新简历（Word）' })).toBeEnabled()
  turnGate = new Promise(resolve => { releaseTurn = resolve })
  await page.getByLabel('你的回答', { exact: true }).fill('我还整理了新的需求文档。')
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect(page.getByLabel('正在生成的回复')).toBeVisible()
  failTurn = true; releaseTurn!()
  await expect(page.getByRole('button', { name: '重试回复' })).toBeVisible()
  await expect(page.getByRole('button', { name: '下载最新简历（Word）' })).toHaveCount(0)
  await page.reload()
  await expect(page.getByRole('button', { name: '重试回复' })).toBeVisible()
  await expect(page.getByRole('button', { name: '下载最新简历（Word）' })).toHaveCount(0)
  failTurn = false; turnGate = undefined
  await page.getByRole('button', { name: '重试回复' }).click()
  await expect(page.getByRole('region', { name: '当前问题' })).toContainText('你亲手完成了哪项用户反馈整理工作？')
})


test('应用到编辑器先完成原生同步，同步失败可在原对话重试并刷新恢复', async ({ page }) => {
  await enterCareer(page)
  await answerAndConfirm(page)
  await page.evaluate(async () => {
    // Native editor saves are page-scoped; inject failure at its actual queue adapter.
    const moduleUrl = '/@fs/D:/knownai/ai-resume-optimization/src/store/resumeStore.ts'
    const { resumeSaveQueue } = await import(moduleUrl)
    const originalSend = resumeSaveQueue.send
    resumeSaveQueue.send = async () => { throw new Error('Synthetic workspace save failure') }
    ;(window as unknown as { restoreResumeWrites: () => void }).restoreResumeWrites = () => { resumeSaveQueue.send = originalSend }
  })
  await page.getByRole('button', { name: '应用到简历', exact: true }).click()
  await expect(page.getByLabel('岗位分析与评分').getByRole('alert')).toBeVisible()
  await expect(page).toHaveURL(/\/agent-learning\/chat\//)
  await page.evaluate(() => (window as unknown as { restoreResumeWrites: () => void }).restoreResumeWrites())
  await page.getByRole('button', { name: '应用到简历', exact: true }).click()
  await expect(page.getByTestId('resume-preview')).toContainText(fact)
  await page.reload()
  await expect(page.getByTestId('resume-preview')).toContainText(fact)
})

test('两轮保存后刷新不虚构逐轮撤回，删除项目仍可打开已保存简历', async ({ page }) => {
  await enterCareer(page)
  const taskUrl = page.url()
  await answerAndConfirm(page)
  await page.getByRole('button', { name: '应用到简历', exact: true }).click()
  await expect(page.getByTestId('resume-preview')).toContainText(fact)
  await page.goBack()
  await answerAndConfirm(page, secondFact)
  await page.getByRole('button', { name: '应用到简历', exact: true }).click()
  await expect(page.getByTestId('resume-preview')).toContainText(secondFact)
  const editorUrl = page.url()
  await page.evaluate(async () => {
    const apiUrl = '/@fs/D:/knownai/ai-resume-optimization/src/api/resume.ts'
    const storeUrl = '/@fs/D:/knownai/ai-resume-optimization/src/utils/store.ts'
    const { retainResumesAPI } = await import(apiUrl)
    const { getStore } = await import(storeUrl)
    await retainResumesAPI([location.pathname.split('/').at(-1)], getStore('userId'))
  })
  await page.reload()
  await expect(page.getByTestId('resume-preview')).toContainText(secondFact)
  await expect(page.getByRole('button', { name: '撤回本次优化', exact: true })).toHaveCount(0)
  await page.goto(taskUrl)
  await page.getByRole('button', { name: '简历优化项目操作' }).click()
  await page.getByRole('menuitem', { name: '删除项目' }).click()
  await page.getByRole('dialog').getByRole('button', { name: '删除项目' }).click()
  await expect(page.getByRole('region', { name: '简历优化项目' })).toHaveCount(0)
  await page.goto(editorUrl)
  await expect(page.getByTestId('resume-preview')).toContainText(secondFact)
  await expect(page.getByRole('alert')).toHaveCount(0)
})

for (const failure of ['block', 'number'] as const) test(`AI ${failure === 'block' ? '放错经历' : '添加无依据数字'}且内部修复耗尽时，暂缓该项并保留原回答`, async ({ page }, testInfo) => {
  await page.route('**/api/resume/optimize', route => {
    const input = route.request().postDataJSON()
    const block = input.resumeDocument.sections.flatMap((section: { blocks: any[] }) => section.blocks).find((item: { body: string }) => item.body === original)
    return route.fulfill({ json: { status: 'COMPLETED', clientRequestId: input.requestId, result: {
      kind: 'RESUME_OPTIMIZATION', sourceSnapshotHash: input.sourceSnapshotHash, suggestions: [],
      factGaps: [{ factGapId: 'feedback-action', category: 'MISSING_RESPONSIBILITY', description: '请说明你亲自完成的反馈整理工作。', relatedBlockId: block.blockId }],
    } } })
  })
  await enterCareer(page)
  invalidDraft = failure
  await page.getByLabel('你的回答', { exact: true }).fill(fact)
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect(page.getByRole('log')).toContainText('你的回答已经保留')
  await expect(page.getByRole('alert')).toHaveCount(0)
  await expect(page.getByRole('button', { name: '重试回复', exact: true })).toHaveCount(0)
  expect(turnCalls).toBe(3)
  await expect(page.getByLabel('你的回答', { exact: true })).toHaveValue('')
  await expect(page.getByLabel('候选简历表述')).toHaveCount(0)
  await expect(page.getByRole('log').locator('[class*="_userQuestion_"]').filter({ hasText: fact })).toHaveCount(1)
  await page.screenshot({ path: testInfo.outputPath(`career-${failure}-notice.png`) })
  await expect(page.getByRole('button', { name: '没有了，生成简历' })).toBeVisible()
  await page.getByText('查看岗位分析与待补充事项', { exact: true }).click()
  await page.getByRole('button', { name: '重新补充', exact: true }).click()
  await expect(page.getByRole('region', { name: '当前问题' })).toBeVisible()
  await expect(page.getByRole('log').locator('[class*="_userQuestion_"]').filter({ hasText: fact })).toHaveCount(1)
})

test('只有项目待补充事项计入刻度，确认后变绿并在刷新后保留', async ({ page }, testInfo) => {
  await page.route('**/api/resume/optimize', route => {
    const input = route.request().postDataJSON()
    const block = input.resumeDocument.sections.flatMap((section: { blocks: any[] }) => section.blocks).find((item: { body: string }) => item.body === original)
    return route.fulfill({ json: { status: 'COMPLETED', clientRequestId: input.requestId, result: {
      kind: 'RESUME_OPTIMIZATION', sourceSnapshotHash: input.sourceSnapshotHash, suggestions: [],
      factGaps: Array.from({ length: 9 }, (_, index) => ({ factGapId: `feedback-${index}`, category: 'MISSING_RESPONSIBILITY',
        description: `请补充第 ${index + 1} 项反馈整理中的个人行动。`, relatedBlockId: block.blockId })),
    } } })
  })
  await enterCareer(page)
  const rail = page.getByRole('complementary', { name: '待补充事项进度' })
  await expect(rail.getByRole('button')).toHaveCount(9)
  await expect(rail).toContainText('0/9')
  await expect(rail.locator('[data-state="confirmed"]')).toHaveCount(0)
  await expect(rail.getByRole('button').last()).toHaveAccessibleName(/第 9 项/)
  await rail.getByRole('button').nth(2).hover()
  await expect(page.getByRole('tooltip')).toContainText('请补充第 3 项反馈整理中的个人行动。')
  await page.getByLabel('你的回答', { exact: true }).fill(fact)
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect(page.getByLabel('候选简历表述')).toHaveText(fact)
  await expect(rail.getByRole('button').first()).toHaveAttribute('data-state', 'review')
  await expect(rail).toContainText('0/9')
  await page.getByRole('button', { name: '准确，继续' }).click()
  await expect(rail.getByRole('button').first()).toHaveAttribute('data-state', 'confirmed')
  await expect(rail).toContainText('1/9')
  await expect(page.getByLabel('岗位分析与评分')).toContainText('当前岗位适配度 100 / 100 · 初始 50 分')
  await expect(page.getByRole('region', { name: '当前问题' })).toBeVisible()
  await page.getByRole('button', { name: '暂时想不起来', exact: true }).click()
  await expect(rail.getByRole('button').nth(1)).toHaveAttribute('data-state', 'skipped')
  await expect(rail).toContainText('1/9')
  await page.reload()
  await expect(rail.getByRole('button')).toHaveCount(9)
  await expect(rail.getByRole('button').first()).toHaveAttribute('data-state', 'confirmed')
  await expect(rail.getByRole('button').nth(1)).toHaveAttribute('data-state', 'skipped')
  await rail.getByRole('button').nth(2).focus()
  await expect(page.getByRole('tooltip')).toContainText('第 3 项')
  await page.screenshot({ path: testInfo.outputPath('supplement-progress-desktop.png') })
  await page.setViewportSize({ width: 390, height: 844 })
  await rail.getByRole('button').nth(3).click()
  await expect(page.getByRole('tooltip', { name: /第 4 项/ })).toContainText('请补充第 4 项反馈整理中的个人行动。')
  await expect(page.getByRole('tooltip')).toHaveCount(1)
  await expect(page.getByRole('tooltip').locator('p')).toHaveCSS('color', 'rgb(255, 255, 255)')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  const railBox = await rail.boundingBox()
  const replyBox = await page.getByRole('region', { name: '当前问题' }).boundingBox()
  expect(railBox!.x + railBox!.width).toBeLessThanOrEqual(replyBox!.x)
  await expect(page.getByRole('button', { name: '发送消息' })).toBeInViewport({ ratio: 1 })
  await page.screenshot({ path: testInfo.outputPath('supplement-progress-mobile.png') })
})

for (const corrected of [true, false]) test(`AI 换题时先纠正且不展示错误问题，${corrected ? '纠正后确认再推进' : '仍偏题则暂缓并保留回答'}`, async ({ page }) => {
  await enterCareer(page)
  await expect(page.getByRole('region', { name: '当前问题' })).toBeVisible()
  const currentQuestion = await page.getByRole('region', { name: '当前问题' }).locator('.markdown-body').innerText()
  topicFailures = corrected ? 1 : 3
  correctionGate = new Promise(resolve => { releaseCorrection = resolve })
  await page.getByLabel('你的回答', { exact: true }).fill(fact)
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect.poll(() => turnCalls).toBe(2)
  await expect(page.getByRole('log')).not.toContainText('接下来换到 HTTP API')
  await expect(page.getByRole('alert')).toHaveCount(0)
  await expect(page.getByLabel('你的回答', { exact: true })).toHaveValue('')
  const rail = page.getByRole('complementary', { name: '待补充事项进度' })
  await expect(rail.locator('[data-state="confirmed"]')).toHaveCount(0)
  await expect(page.getByRole('status', { name: 'Agent 工作进度' })).toContainText('正在核对这段经历')
  await expect(page.getByLabel('正在生成的回复')).toHaveCount(0)
  releaseCorrection!()
  if (!corrected) {
    await expect(page.getByRole('log')).toContainText('你的回答已经保留')
    await expect(page.getByRole('alert')).toHaveCount(0)
    expect(turnCalls).toBe(3)
    await expect(page.getByRole('log')).not.toContainText('接下来换到 HTTP API')
    await expect(page.getByRole('log')).toContainText(currentQuestion)
    await expect(page.getByRole('log').locator('[class*="_userQuestion_"]').filter({ hasText: fact })).toHaveCount(1)
    await expect(page.getByRole('button', { name: '没有了，生成简历' })).toBeVisible()
    return
  }
  await expect(page.getByLabel('候选简历表述')).toHaveText(fact)
  await expect(rail.locator('[data-state="confirmed"]')).toHaveCount(0)
  await expect(page.getByRole('log').locator('[class*="_userQuestion_"]').filter({ hasText: fact })).toHaveCount(1)
  await page.getByRole('button', { name: '准确，继续' }).click()
  await expect(page.getByRole('meter', { name: '岗位适配度' })).toHaveAttribute('aria-valuenow', '100')
  await expect(rail.locator('[data-state="confirmed"]')).toHaveCount(1)
})

test('没有独立待补充项时可从岗位分析选答，硬门槛不在选答内', async ({ page }) => {
  await page.route('**/api/resume/optimize', route => route.fulfill({ json: { changes: [], questions: [] } }))
  await page.route('**/api/resume/match', route => {
    const input = route.request().postDataJSON()
    const block = input.resumeDocument.sections.flatMap((section: { blocks: any[] }) => section.blocks).find((item: { body: string }) => item.body === original)
    const assessment = { status: 'MISMATCH', reason: '合成的明确差距判断。', evidence: [{ blockId: block.blockId, quote: original }] }
    return route.fulfill({ json: { requestId: input.requestId, sourceSnapshotHash: input.sourceSnapshotHash, optimizedSnapshotHash: input.optimizedSnapshotHash,
      requirements: [{ id: 'feedback', label: '用户反馈整理', category: 'SKILL', priority: 'REQUIRED', jdEvidence: '用户反馈整理', before: assessment, after: assessment },
        { id: 'hard-condition', label: '合成硬性条件', category: 'HARD', priority: 'REQUIRED', jdEvidence: '产品实习生', before: assessment, after: assessment }],
    } })
  })
  await enterCareer(page)
  const rail = page.getByRole('complementary', { name: '待补充事项进度' })
  await expect(rail).toHaveCount(0)
  await page.getByText('查看岗位分析与待补充事项', { exact: true }).click()
  await page.getByText('用户反馈整理 · 存在明确差距', { exact: true }).click()
  await page.getByRole('button', { name: '选答这项经历' }).click()
  await expect(page.getByRole('region', { name: '当前问题' })).toContainText('用户反馈整理')
})

test('精简最终稿刷新后可继续同一访谈，保护手动编辑并能撤回到上轮最终稿', async ({ page }) => {
  await enterCareer(page)
  const chatUrl = page.url()
  await page.getByLabel('你的回答', { exact: true }).fill(fact)
  await page.getByRole('button', { name: '发送消息' }).click()
  await page.getByRole('button', { name: '调整这段表述' }).click()
  const edited = [fact, '整理活动照片。', '准备活动场地。', '更新共享日历。', '核对报名信息。'].join('\n')
  const firstDraft = original + '\n' + edited
  await page.getByLabel('候选简历表述').fill(edited)
  await page.getByRole('button', { name: '准确，继续' }).click()
  const finish = async () => {
    await reachClosing(page)
    await page.getByRole('button', { name: '没有了，生成简历' }).click()
    await expect(page.getByRole('button', { name: '下载最新简历（PDF）' })).toBeVisible()
  }
  const apply = () => page.getByRole('button', { name: '应用到简历', exact: true }).click()
  const editorBody = async () => {
    await expect(page.getByTestId('resume-preview')).toBeVisible()
    await page.getByText('项目经历', { exact: true }).first().click()
    return page.locator('[class*="_edit_"]').first().locator('textarea')
  }
  await finish()
  await apply()
  const firstFinal = await (await editorBody()).inputValue()
  expect(firstFinal).not.toBe(firstDraft)
  expect(firstFinal).toContain(fact)
  const editorUrl = page.url()
  await page.evaluate(async () => {
    const apiUrl = '/@fs/D:/knownai/ai-resume-optimization/src/api/resume.ts'
    const storeUrl = '/@fs/D:/knownai/ai-resume-optimization/src/utils/store.ts'
    const { retainResumesAPI } = await import(apiUrl)
    const { getStore } = await import(storeUrl)
    await retainResumesAPI([location.pathname.split('/').at(-1)], getStore('userId'))
  })
  await page.reload()
  await expect(await editorBody()).toHaveValue(firstFinal)
  await page.goto(chatUrl)
  await answerAndConfirm(page, secondFact)
  await finish()
  // The saved first final is neither the source nor any confirmed draft.
  const otherTaskError = await page.evaluate(async () => {
    const apiUrl = '/@fs/D:/knownai/ai-resume-optimization/src/api/resume-coach.ts'
    const { applyCoachedResume } = await import(apiUrl)
    const { data: sessions } = await (await fetch('/api/agent/chat/history')).json()
    const id = sessions.find((session: { uuid: string }) => location.pathname.endsWith(session.uuid)).career_task_id
    const { data: task } = await (await fetch('/api/agent/career/tasks/' + id)).json()
    try {
      await applyCoachedResume(task.originalResume, task.finalResume, task.jobDescription, task.drafts, { taskId: 'different-task' })
      return ''
    } catch (error) { return (error as Error).message }
  })
  expect(otherTaskError).toContain('编辑器中这段经历已有新的修改')
  await apply()
  const secondFinal = await (await editorBody()).inputValue()
  expect(secondFinal).toContain(secondFact)
  await page.getByRole('button', { name: '撤回本次优化', exact: true }).click()
  await expect(await editorBody()).toHaveValue(firstFinal)
  const manual = firstFinal + '\n这是编辑器中新核实的事实。'
  await (await editorBody()).fill(manual)
  await page.goBack()
  await apply()
  await expect(page.getByLabel('岗位分析与评分').getByRole('alert')).toContainText('编辑器中这段经历已有新的修改')
  await page.getByRole('button', { name: '查看简历', exact: true }).click()
  await expect(page).toHaveURL(editorUrl)
  await expect(await editorBody()).toHaveValue(manual)
  await (await editorBody()).fill(firstFinal)
  await page.goBack()
  await apply()
  await expect(await editorBody()).toHaveValue(secondFinal)
})


test('后台同步达到上限只留一个刷新入口，保留未发送的内容', async ({ page }) => {
  await enterCareer(page)
  await expect(page.getByRole('region', { name: '当前问题' })).toBeVisible()
  let posts = 0
  let reads = 0
  await page.route('**/api/agent/chat/call', route => {
    posts++
    return route.fulfill({ status: 409, json: { code: 'busy', message: '当前对话正在其他页面生成。' } })
  })
  page.on('request', request => { if (request.url().includes('/api/agent/career/tasks/')) reads++ })
  await page.getByLabel('你的回答', { exact: true }).fill(fact)
  await page.getByRole('button', { name: '发送消息' }).click()
  const refresh = page.getByRole('button', { name: '刷新对话' })
  await expect(refresh).toBeVisible({ timeout: 25000 })
  expect(reads).toBe(7)
  expect(posts).toBe(1)
  await expect(page.getByRole('button', { name: '重试回复' })).toHaveCount(0)
  await refresh.click()
  await page.getByRole('button', { name: '编辑这条回答' }).click()
  await expect(page.getByLabel('你的回答', { exact: true })).toHaveValue(fact)
  expect(posts).toBe(1)
})
