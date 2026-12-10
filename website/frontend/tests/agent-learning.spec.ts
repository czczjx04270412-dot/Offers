import { test, expect, type Locator, type Page } from '@playwright/test'
import { createRequire } from 'node:module'
import { once } from 'node:events'
import type { Server } from 'node:http'
import { readFileSync } from 'node:fs'
import { strToU8, zipSync } from 'fflate'
import type { InvokeInterviewCoach } from '../../../agent-learning/server/interviewCoachModel'
import type { InvokeChatAgentParams } from '../../../agent-learning/server/langchain/agents/chatSearchAgent'
import type { InvokeDocumentStudy } from '../../../agent-learning/server/documentStudy'

const require = createRequire(import.meta.url)
const { createLearningApp } = require('../../../agent-learning/server/dist/app.js')
const { LearningStorage } = require('../../../agent-learning/server/dist/storage.js')
const interviewExample = require('../../../ai-mock-interview/docs/contracts/interview-learning-v1.example.json')
const interviewSource = { ...interviewExample.source, session_id: 'sess_' + 'a'.repeat(32) }
let server: Server
let storage: InstanceType<typeof LearningStorage>
let apiOrigin: string
const attachmentCalls: NonNullable<InvokeChatAgentParams['userAttachments']>[] = []
const generationCounts = new Map<string, number>()
const queuedCalls: { question: string; history: unknown[]; attachments: string[] }[] = []
const queuedReplyGates = new Map<string, Promise<void>>()
let documentFeedbackCalls = 0
process.env.MODEL_CONFIG_SECRET = 'synthetic-e2e-learning-secret'

test.beforeAll(async () => {
  storage = new LearningStorage(':memory:')
  server = createLearningApp({
    storage,
    interviewSource: async () => ({
      ...interviewExample, source: interviewSource, selected_task_id: null,
    }),
    defaultModel: { provider: 'Deepseek', apiKey: 'synthetic-e2e-key' },
    invokeDocumentStudy: (async ({ document, goal }) => {
      documentFeedbackCalls++
      return { quote: document.text, feedback: `围绕「${goal}」，可以先解释为什么选择这项业务指标。`,
        exercise: '从课程里选一个项目，用两分钟说明目标、约束和取舍。' }
    }) satisfies InvokeDocumentStudy,
    invokeInterviewCoach: (async ({ phase, context, onContent }) => {
      const baseline = { consistency: 2, logic: 1, expression: 1, relevance: 1 }
      if (phase === 'diagnosis') {
        await new Promise(resolve => setTimeout(resolve, 600))
        return { issues: [
          { dimension: 'logic', label: '明确活跃定义', questionId: 'q1', conflict: false, baseline,
            observation: '日活是指标，先解释什么行为算一次活跃。', question: '什么行为算一次有效活跃？',
            hint: '可以回想用户每天实际完成了什么。', criterion: '说明行为和周期。', anchors: [{ index: 1, quote: '我主要看日活。' }] },
          { dimension: 'relevance', label: '统一渠道比较条件', questionId: 'q3', conflict: false, baseline,
            observation: '比较留存，需要让各渠道的观察周期相同。', question: '你会选哪个周期比较渠道留存？',
            hint: '试试按用户首次进入后的天数来比较。', criterion: '说明对各渠道应用同一周期。', anchors: [{ index: 5, quote: '我会比较不同渠道的留存。' }] },
        ] }
      }
      onContent?.('你已经说清了')
      onContent?.('衡量标准。')
      return context.stage === 'drill' && !String(context.answer).includes('所有渠道都使用同一观察周期')
        ? { action: 'rehearse', reflection: '你已经说清了衡量标准。' }
        : { action: 'ready', reflection: '你已经说清了衡量标准。',
          rating: { grades: { ...baseline, logic: 2, expression: 2, relevance: 2 }, quote: String(context.answer).slice(0, 10) } }
    }) satisfies InvokeInterviewCoach,
    invoke: async ({ res, userAttachments, userMessage, chatHistory, turnStream }: InvokeChatAgentParams) => {
      const count = (generationCounts.get(userMessage) ?? 0) + 1
      generationCounts.set(userMessage, count)
      if (userMessage.startsWith('队列测试')) {
        queuedCalls.push({ question: userMessage, history: chatHistory.map(item => item.content), attachments: userAttachments?.map(item => item.name) ?? [] })
        const reply = `回复：${userMessage}`
        res.setHeader('Content-Type', 'text/event-stream')
        res.flushHeaders()
        const held = queuedReplyGates.get(userMessage)
        if (held && turnStream) {
          const stopped = await Promise.race([held.then(() => false), once(turnStream.signal, 'abort').then(() => true)])
          if (stopped) return { fullContent: '', reasoningContent: '', sources: [], incomplete: true }
        }
        res.write(`data: ${JSON.stringify({ content: reply })}\n\n`)
        return { fullContent: reply, reasoningContent: '', sources: [] }
      }
      if (userAttachments?.length) attachmentCalls.push(userAttachments)
      const empty = userMessage === '测试连续两次空回复' && count <= 2
      const reply = empty ? '' : userMessage === '帮我把这份课程安排用于业务面试练习。'
        ? '你可以从课程中的一个项目入手，先说明业务问题，再解释为什么选择这项指标。'
        : 'Agent 使用工具完成任务。' + (userAttachments?.length ? '\n\n![远程预览](https://attachment-preview.example.test/image.png)' : '')
      res.setHeader('Content-Type', 'text/event-stream')
      res.write(`data: ${JSON.stringify({ content: reply })}\n\n`)
      res.end('data: [DONE]\n\n')
      return { fullContent: reply, reasoningContent: '' }
    },
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing learning test address')
  apiOrigin = `http://127.0.0.1:${address.port}`
})
test.afterAll(async () => {
  server?.closeAllConnections()
  if (server) await new Promise<void>(resolve => server.close(() => resolve()))
  storage?.close()
})
test.beforeEach(async ({ page }) => {
  // Exercise the real learning API/storage with an isolated in-memory database.
  await page.route('**/api/agent/**', async route => {
    const original = new URL(route.request().url())
    const response = await route.fetch({ url: apiOrigin + original.pathname + original.search,
      headers: { ...route.request().headers(), origin: 'http://127.0.0.1:5197' } })
    await route.fulfill({ response })
  })
})

test('新旧聊天都能发送附件，文档、ZIP 和图片随消息交给模型', async ({ page }) => {
  const expectCardLayout = async (cards: Locator, message: string) => {
    const { left, right, bottom, bubbleTop, bubbleRight, viewportWidth } = await cards.evaluate((list, text) => {
      const bubble = list.nextElementSibling
      if (bubble?.textContent !== text) throw new Error('附件卡片后应紧跟对应的文字气泡')
      const { left, right, bottom } = list.getBoundingClientRect()
      const { top: bubbleTop, right: bubbleRight } = bubble.getBoundingClientRect()
      return { left, right, bottom, bubbleTop, bubbleRight, viewportWidth: window.innerWidth }
    }, message)
    expect(left).toBeGreaterThanOrEqual(0)
    expect(right).toBeLessThanOrEqual(viewportWidth)
    expect(bottom).toBeLessThan(bubbleTop)
    expect(right).toBeCloseTo(bubbleRight, 0)
  }
  const dropFile = async (name: string, type: string, bytes: Uint8Array) => {
    const transfer = await page.evaluateHandle(({ name, type, bytes }) => {
      const transfer = new DataTransfer()
      transfer.items.add(new File([new Uint8Array(bytes)], name, { type }))
      return transfer
    }, { name, type, bytes: [...bytes] })
    try {
      const area = page.getByTestId('chat-attachment-drop-area')
      const notice = page.getByText('松开添加附件', { exact: true })
      await area.dispatchEvent('dragenter', { dataTransfer: transfer })
      await expect(notice).toBeVisible()
      await area.dispatchEvent('dragleave', { dataTransfer: transfer })
      await expect(notice).toHaveCount(0)
      await area.dispatchEvent('dragenter', { dataTransfer: transfer })
      await area.dispatchEvent('dragover', { dataTransfer: transfer })
      await area.dispatchEvent('drop', { dataTransfer: transfer })
      await expect(notice).toHaveCount(0)
    } finally {
      await transfer.dispose()
    }
  }
  let remoteImageRequests = 0
  await page.route('https://attachment-preview.example.test/**', route => {
    remoteImageRequests++
    return route.fulfill({ status: 404 })
  })
  await page.goto('/agent-learning/chat')
  const png = Buffer.from(await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 64
    canvas.height = 48
    const context = canvas.getContext('2d')!
    context.fillStyle = '#315c82'
    context.fillRect(0, 0, 64, 48)
    return canvas.toDataURL('image/png').split(',')[1]
  }), 'base64')
  const chooserEvent = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: '上传附件' }).click()
  const pdf = readFileSync(new URL('./fixtures/table-resume.pdf', import.meta.url))
  const word = zipSync({ 'word/document.xml': strToU8('<w:document xmlns:w="urn:word"><w:body><w:p><w:r><w:t>Word 合成正文</w:t></w:r></w:p></w:body></w:document>') })
  const archive = zipSync({ 'notes.txt': strToU8('合成资料在 ZIP 内。') })
  await (await chooserEvent).setFiles([
    { name: '资料.pdf', mimeType: 'application/pdf', buffer: pdf },
    { name: '草稿.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer: Buffer.from(word) },
    { name: '示意图.png', mimeType: 'image/png', buffer: png },
  ])
  await expect(page.getByRole('button', { name: '移除 示意图.png' })).toBeVisible()
  await dropFile('资料包.zip', 'application/zip', archive)
  for (const name of ['资料.pdf', '草稿.docx', '资料包.zip', '示意图.png']) {
    await expect(page.getByRole('button', { name: `移除 ${name}` })).toBeVisible()
  }
  expect(attachmentCalls).toHaveLength(0)
  await page.getByPlaceholder('给 ai小助手 发送消息').press('Enter')
  await expect(page.getByText('Agent 使用工具完成任务。')).toBeVisible()
  const cards = page.getByRole('list', { name: '已发送附件' })
  const wordCard = cards.getByRole('listitem').filter({ hasText: '草稿.docx' })
  await expect(wordCard.getByText('Word 文档', { exact: true })).toBeVisible()
  await expect(cards.getByText('PDF 文档', { exact: true })).toBeVisible()
  await expect(cards.getByText('ZIP 压缩包', { exact: true })).toBeVisible()
  await expect(cards.getByText('图片', { exact: true })).toBeVisible()
  await expect(wordCard.getByText('草稿.docx', { exact: true })).toHaveCSS('color', 'rgb(29, 29, 31)')
  await expect(wordCard).toHaveCSS('background-color', 'rgb(255, 255, 255)')
  await expectCardLayout(cards, '请查看附件。')
  expect(attachmentCalls[0]).toEqual(expect.arrayContaining([
    expect.objectContaining({ name: '资料.pdf', text: expect.any(String) }),
    { name: '草稿.docx', kind: 'document', text: 'Word 合成正文' },
    expect.objectContaining({ name: '资料包.zip', text: expect.stringContaining('合成资料在 ZIP 内。') }),
    expect.objectContaining({ name: '示意图.png', dataUrl: expect.stringMatching(/^data:image\/jpeg;base64,/) }),
  ]))
  await page.reload()
  await expect(cards.getByText('资料包.zip', { exact: true })).toBeVisible()
  await expect(wordCard.getByText('Word 文档', { exact: true })).toBeVisible()
  await expect(page.getByRole('img', { name: '远程预览' })).toHaveCount(0)
  expect(remoteImageRequests).toBe(0)
  await dropFile('补充.txt', 'text/plain', strToU8('另一条合成资料。'))
  await expect(page.getByRole('button', { name: '移除 补充.txt' })).toBeVisible()
  await page.getByPlaceholder('给 ai小助手 发送消息').fill('补充一份文本。')
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect.poll(() => attachmentCalls.length).toBe(2)
  expect(attachmentCalls[1]).toEqual([{ name: '补充.txt', kind: 'document', text: '另一条合成资料。' }])
  await page.setViewportSize({ width: 320, height: 800 })
  const lastCards = cards.filter({ hasText: '补充.txt' })
  await expect(lastCards.getByText('文档', { exact: true })).toBeVisible()
  await expectCardLayout(lastCards, '补充一份文本。')
})

test('普通聊天的空回复自动补试一次，刷新后仍可重试原问题', async ({ page }) => {
  const question = '测试连续两次空回复'
  generationCounts.delete(question)
  await page.goto('/agent-learning/chat')
  await page.getByPlaceholder('给 ai小助手 发送消息').fill(question)
  await page.getByRole('button', { name: '发送消息' }).click()
  const retry = page.getByRole('button', { name: '重试回复', exact: true })
  await expect(retry).toBeVisible()
  expect(generationCounts.get(question)).toBe(2)
  await page.reload()
  await expect(retry).toBeVisible()
  await retry.click()
  await expect(page.locator('.markdown-body')).toHaveText('Agent 使用工具完成任务。')
  await expect(retry).toHaveCount(0)
  expect(generationCounts.get(question)).toBe(3)
  await expect(page.locator('[class*="_userQuestion_"]')).toHaveText(question)
})

test('生成时可输入并排队，按顺序发送追问和图片，可移除未发送消息', async ({ page }, testInfo) => {
  const first = '队列测试 首问'
  const second = '队列测试 看图片'
  const third = '队列测试 继续解释'
  const unwanted = '队列测试 删除这条'
  const release = Promise.withResolvers<void>()
  queuedReplyGates.set(first, release.promise)
  try {
    await page.goto('/agent-learning/chat')
    const input = page.getByPlaceholder('给 ai小助手 发送消息')
    await input.fill(first)
    await input.press('Enter')
    await expect.poll(() => queuedCalls.some(call => call.question === first)).toBe(true)
    await expect(input).toBeEnabled()
    await expect(page.getByRole('button', { name: '上传附件' })).toBeEnabled()
    const png = Buffer.from(await page.evaluate(() => {
      const canvas = document.createElement('canvas')
      canvas.width = 80
      canvas.height = 60
      const context = canvas.getContext('2d')!
      context.fillStyle = '#31658b'
      context.fillRect(0, 0, 80, 60)
      context.fillStyle = '#e6b369'
      context.fillRect(12, 12, 56, 36)
      return canvas.toDataURL('image/png').split(',')[1]
    }), 'base64')
    await page.getByLabel('选择附件文件').setInputFiles({ name: '示例图片.png', mimeType: 'image/png', buffer: png })
    const preview = page.getByRole('img', { name: '示例图片.png' })
    await expect(preview).toBeVisible()
    await expect.poll(() => preview.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(80)
    await page.getByRole('button', { name: '移除 示例图片.png' }).click()
    await expect(preview).toHaveCount(0)
    await input.evaluate((target, bytes) => {
      const clipboard = new DataTransfer()
      clipboard.items.add(new File([new Uint8Array(bytes)], '示例图片.png', { type: 'image/png' }))
      target.dispatchEvent(new ClipboardEvent('paste', { clipboardData: clipboard, bubbles: true, cancelable: true }))
    }, [...png])
    await expect(preview).toBeVisible()
    await input.fill(second)
    await expect(page.getByRole('button', { name: '停止生成' })).toBeEnabled()
    await expect(page.getByRole('button', { name: '加入发送队列' })).toBeEnabled()
    await page.getByTestId('chat-composer').screenshot({ path: testInfo.outputPath('followup-image-preview.png') })
    await page.getByRole('button', { name: '加入发送队列' }).click()
    await input.fill(third)
    await input.press('Enter')
    await input.fill(unwanted)
    await input.press('Enter')
    const queue = page.getByRole('region', { name: '发送队列' })
    await expect(queue.getByRole('listitem')).toHaveCount(3)
    await queue.getByRole('button', { name: `移除排队消息 ${unwanted}` }).click()
    await expect(queue.getByRole('listitem')).toHaveCount(2)
    const sessionUrl = page.url()
    await page.getByRole('button', { name: '开启新对话' }).click()
    await expect(queue).toHaveCount(0)
    await page.getByRole('button', { name: first, exact: true }).click()
    await expect(page).toHaveURL(sessionUrl)
    await expect(queue.getByRole('listitem')).toHaveCount(2)
    await page.getByTestId('chat-composer').screenshot({ path: testInfo.outputPath('followup-queue.png') })
    expect(queuedCalls.filter(call => [first, second, third, unwanted].includes(call.question)).map(call => call.question)).toEqual([first])
    release.resolve()
    await expect(page.getByText(`回复：${third}`, { exact: true })).toBeVisible()
    await expect(queue).toHaveCount(0)
    const calls = queuedCalls.filter(call => [first, second, third, unwanted].includes(call.question))
    expect(calls.map(call => call.question)).toEqual([first, second, third])
    expect(calls[1].history).toContain(`回复：${first}`)
    expect(calls[1].attachments).toEqual(['示例图片.png'])
    expect(calls[2].history).toContain(`回复：${second}`)
    await page.reload()
    await expect(page.getByText(third, { exact: true })).toHaveCount(1)
  } finally {
    release.resolve()
    queuedReplyGates.delete(first)
  }
})

test('停止当前回复后继续队列，发送失败时保留顺序和重试入口', async ({ page }) => {
  const first = '队列测试 中止当前'
  const second = '队列测试 暂时发送失败'
  const third = '队列测试 等待前一问'
  const release = Promise.withResolvers<void>()
  queuedReplyGates.set(first, release.promise)
  let rejectNext = true
  await page.route('**/api/agent/chat/addMessage', route => {
    if (rejectNext && route.request().postDataJSON().content === second) {
      rejectNext = false
      return route.fulfill({ status: 503, json: { message: '学习服务暂时不可用。' } })
    }
    return route.fallback()
  })
  try {
    await page.goto('/agent-learning/chat')
    const input = page.getByPlaceholder('给 ai小助手 发送消息')
    await input.fill(first)
    await input.press('Enter')
    await expect.poll(() => queuedCalls.some(call => call.question === first)).toBe(true)
    await input.fill(second)
    await input.press('Enter')
    await input.fill(third)
    await input.press('Enter')
    await page.getByRole('button', { name: '停止生成' }).click()
    const queue = page.getByRole('region', { name: '发送队列' })
    await expect(queue.getByRole('alert')).toHaveText('学习服务暂时不可用。')
    await expect(queue.getByRole('listitem')).toHaveCount(2)
    const prompts = () => queuedCalls.filter(call => [first, second, third].includes(call.question)).map(call => call.question)
    expect(prompts()).toEqual([first])
    await queue.getByRole('button', { name: '重试发送' }).click()
    await expect(page.getByText(`回复：${third}`, { exact: true })).toBeVisible()
    await expect(queue).toHaveCount(0)
    expect(prompts()).toEqual([first, second, third])
  } finally {
    release.resolve()
    queuedReplyGates.delete(first)
  }
})

test('队列操作可编辑、移到侧边聊天，并用引导优先发送', async ({ page }, testInfo) => {
  const first = '队列测试 主对话正在回复'
  const queued = '队列测试 普通追问'
  const sideQuestion = '队列测试 单独讨论'
  const original = '队列测试 优先消息草稿'
  const edited = '队列测试 优先消息改好'
  const release = Promise.withResolvers<void>()
  queuedReplyGates.set(first, release.promise)
  try {
    await page.goto('/agent-learning/chat')
    const mainInput = page.getByPlaceholder('给 ai小助手 发送消息')
    await mainInput.fill(first)
    await mainInput.press('Enter')
    await expect.poll(() => queuedCalls.some(call => call.question === first)).toBe(true)
    for (const question of [queued, sideQuestion, original]) {
      await mainInput.fill(question)
      await mainInput.press('Enter')
    }
    await page.getByRole('button', { name: `排队消息操作 ${original}` }).click()
    await expect(page.getByRole('menuitem', { name: /在侧边聊天中打开/ })).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('followup-menu.png'), animations: 'disabled' })
    await page.getByRole('menuitem', { name: /编辑消息/ }).click()
    await page.getByRole('textbox', { name: '编辑排队消息' }).fill(edited)
    await page.getByRole('button', { name: '保存', exact: true }).click()
    await expect(page.getByRole('region', { name: '发送队列' }).getByText(edited, { exact: true })).toBeVisible()

    await page.getByRole('button', { name: `排队消息操作 ${sideQuestion}` }).click()
    await page.getByRole('menuitem', { name: /在侧边聊天中打开/ }).click()
    const side = page.getByRole('complementary', { name: '侧边聊天' })
    await expect(side.getByText(`回复：${sideQuestion}`, { exact: true })).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('followup-side-chat.png') })
    expect(queuedCalls.find(call => call.question === sideQuestion)?.history).toEqual([])
    expect(queuedCalls.some(call => call.question === queued)).toBe(false)
    await expect(page.getByRole('button', { name: '停止生成' })).toBeEnabled()
    await page.getByRole('button', { name: `引导 ${edited}` }).click()
    await expect(page.getByText(`回复：${queued}`, { exact: true })).toBeVisible()
    await expect(page.getByRole('region', { name: '发送队列' })).toHaveCount(0)
    const prompts = queuedCalls.filter(call => [first, queued, sideQuestion, original, edited].includes(call.question)).map(call => call.question)
    expect(prompts).toEqual([first, sideQuestion, edited, queued])
    await side.getByRole('button', { name: '关闭侧边聊天' }).click()
    await expect(side).toHaveCount(0)
    await expect(page.getByText(`回复：${queued}`, { exact: true })).toBeVisible()
  } finally {
    release.resolve()
    queuedReplyGates.delete(first)
  }
})

test('关闭排队后可直接引导当前回复，也能重新开启排队', async ({ page }) => {
  const first = '队列测试 排队开关'
  const waiting = '队列测试 已经入列'
  const immediate = '队列测试 直接引导'
  const release = Promise.withResolvers<void>()
  queuedReplyGates.set(first, release.promise)
  try {
    await page.goto('/agent-learning/chat')
    const input = page.getByPlaceholder('给 ai小助手 发送消息')
    await input.fill(first)
    await input.press('Enter')
    await expect.poll(() => queuedCalls.some(call => call.question === first)).toBe(true)
    await input.fill(waiting)
    await input.press('Enter')
    await page.getByRole('button', { name: `排队消息操作 ${waiting}` }).click()
    await page.getByRole('menuitem', { name: /关闭排队/ }).click()
    const enableQueue = page.getByRole('button', { name: '开启排队', exact: true })
    await expect(enableQueue).toBeVisible()
    await input.fill(immediate)
    await page.getByRole('button', { name: '发送并引导' }).click()
    await expect(page.getByText(`回复：${waiting}`, { exact: true })).toBeVisible()
    await expect(page.getByRole('region', { name: '发送队列' })).toHaveCount(0)
    expect(queuedCalls.filter(call => [first, waiting, immediate].includes(call.question)).map(call => call.question)).toEqual([first, immediate, waiting])
    await page.reload()
    await expect(enableQueue).toBeVisible()
    await enableQueue.click()
    await expect(page.getByRole('button', { name: '关闭排队', exact: true })).toBeVisible()
  } finally {
    release.resolve()
    queuedReplyGates.delete(first)
  }
})

test('成功生成后丢失整个流式回包，通过原问题找回回复', async ({ page }) => {
  const question = '测试回包丢失'
  generationCounts.delete(question)
  await page.route('**/api/agent/chat/call', async route => {
    const response = await route.fetch({ url: apiOrigin + '/api/agent/chat/call',
      headers: { ...route.request().headers(), origin: 'http://127.0.0.1:5197' } })
    expect(await response.text()).toContain('[DONE]')
    await route.abort('failed')
  }, { times: 1 })
  await page.goto('/agent-learning/chat')
  const composer = page.getByPlaceholder('给 ai小助手 发送消息')
  await composer.fill(question)
  await composer.press('Enter')
  await expect(page.locator('.markdown-body')).toHaveText('Agent 使用工具完成任务。')
  await page.reload()
  await expect(page.locator('.markdown-body')).toHaveText('Agent 使用工具完成任务。')
  await expect(page.locator('[class*="_userQuestion_"]')).toHaveText(question)
  expect(generationCounts.get(question)).toBe(1)
})

test('保存用户问题后回包丢失，只提交一次问题和一次生成', async ({ page }) => {
  const question = '测试用户消息确认丢失'
  generationCounts.delete(question)
  await page.route('**/api/agent/chat/addMessage', async route => {
    const response = await route.fetch({ url: apiOrigin + '/api/agent/chat/addMessage',
      headers: { ...route.request().headers(), origin: 'http://127.0.0.1:5197' } })
    expect(response.status()).toBe(201)
    await route.abort('failed')
  }, { times: 1 })
  await page.goto('/agent-learning/chat')
  const input = page.getByPlaceholder('给 ai小助手 发送消息')
  await input.fill(question)
  await input.press('Enter')
  await expect(page.locator('.markdown-body')).toHaveText('Agent 使用工具完成任务。')
  await page.reload()
  await expect(page.locator('[class*="_userQuestion_"]')).toHaveText(question)
  await expect(page.locator('.markdown-body')).toHaveCount(1)
  expect(generationCounts.get(question)).toBe(1)
})

test('研读已发送的资料，刷新后从学习目标继续', async ({ page }, testInfo) => {
  const name = '业务面试课程安排.txt'
  const quote = '每位学员选一个业务问题，说明目标、指标和方案取舍。'
  const initialCalls = documentFeedbackCalls
  await page.goto('/agent-learning/chat')
  await page.getByLabel('选择附件文件').setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(quote) })
  await expect(page.getByRole('button', { name: `移除 ${name}` })).toBeVisible()
  await page.getByPlaceholder('给 ai小助手 发送消息').fill('帮我把这份课程安排用于业务面试练习。')
  await page.getByRole('button', { name: '发送消息' }).click()
  await page.getByRole('button', { name: '研读资料', exact: true }).click()
  const panel = page.getByRole('region', { name: `资料研读 · ${name}` })
  await expect(panel.getByRole('textbox')).toBeVisible()
  await page.reload()
  await expect(panel.getByRole('textbox')).toBeVisible()
  expect(documentFeedbackCalls).toBe(initialCalls)
  await panel.getByRole('button', { name: '准备面试' }).click()
  await panel.scrollIntoViewIfNeeded()
  await page.getByTestId('chat-attachment-drop-area').screenshot({ path: testInfo.outputPath('document-study-question.png') })
  await panel.getByRole('button', { name: '生成反馈' }).click()
  await expect(panel.locator('blockquote')).toHaveText(quote)
  await page.reload()
  await expect(panel).toContainText('为什么选择这项业务指标')
  expect(documentFeedbackCalls).toBe(initialCalls + 1)
  await panel.scrollIntoViewIfNeeded()
  await page.getByTestId('chat-attachment-drop-area').screenshot({ path: testInfo.outputPath('document-study-feedback.png') })
  await page.setViewportSize({ width: 360, height: 800 })
  const bounds = (await panel.boundingBox())!
  expect(bounds.x).toBeGreaterThanOrEqual(0)
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(360)
  await expect(page.getByRole('button', { name: '历史会话', exact: true })).toBeVisible()
})

test('Claude 选择器显示易读名称并保留供应商模型 ID', async ({ page }) => {
  const catalog = { provider: 'Relay', revision: 'first-config', model: 'claude-haiku-5-5', models: ['claude-haiku-5-5', 'claude-sonnet-5-5', 'custom-deployment'] }
  await page.route('**/api/agent/model-settings/chat-models*', route => route.fulfill({ json: catalog }))
  await page.goto('/agent-learning/chat')
  const picker = page.getByRole('combobox', { name: '聊天模型' })
  await expect(picker.getByRole('option', { name: 'Claude Sonnet 5.5' })).toHaveAttribute('value', 'claude-sonnet-5-5')
  await picker.selectOption('custom-deployment')
  await page.reload()
  await expect(picker).toHaveValue('custom-deployment')
  await picker.selectOption('claude-sonnet-5-5')
  await page.reload()
  await expect(picker).toHaveValue('claude-sonnet-5-5')
  catalog.revision = 'replacement-config'
  await page.reload()
  await expect(picker).toHaveValue('claude-haiku-5-5')
  await picker.selectOption('claude-sonnet-5-5')
  catalog.models = ['claude-haiku-5-5']
  await page.reload()
  await expect(picker).toHaveValue('claude-haiku-5-5')
})

type StreamFixtureEvent = { content: string } | { status: 'searching'; query: string }
type ChatFixtureWindow = Window & { sendChatEvents?: (events: StreamFixtureEvent[], done?: boolean) => void; replyPaints?: string[] }

async function installChatStreamFixture(page: Page) {
  await page.addInitScript(() => {
    const fixtureWindow = window as ChatFixtureWindow
    const originalFetch = window.fetch
    window.fetch = (input, init) => {
      if (input !== '/api/agent/chat/call') return originalFetch(input, init)
      const encoder = new TextEncoder()
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          const signal = init?.signal
          const abort = () => controller.error(signal?.reason)
          signal?.addEventListener('abort', abort, { once: true })
          fixtureWindow.sendChatEvents = (events, done) => {
            const data = events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('')
            controller.enqueue(encoder.encode(data + (done ? 'data: [DONE]\n\n' : '')))
            if (done) {
              signal?.removeEventListener('abort', abort)
              controller.close()
            }
          }
        },
      })
      return Promise.resolve(new Response(body, { headers: { 'Content-Type': 'text/event-stream' } }))
    }
  })
  return (events: StreamFixtureEvent[], done = false) => page.evaluate(
    ({ events, done }) => (window as ChatFixtureWindow).sendChatEvents!(events, done), { events, done },
  )
}

for (const stop of [false, true]) test(`聊天逐步显示合并到达的正文（${stop ? '停止生成' : '收到结束标记'}）`, async ({ page }) => {
  const send = await installChatStreamFixture(page)
  await page.goto('/agent-learning/chat')
  const composer = page.getByPlaceholder('给 ai小助手 发送消息')
  await composer.fill('验证流式体验')
  await composer.press('Enter')
  await expect.poll(() => page.evaluate(() => typeof (window as ChatFixtureWindow).sendChatEvents)).toBe('function')
  const thinking = page.getByRole('status', { name: '正在思考…' })
  await expect(thinking).toBeVisible()
  if (!stop) {
    await send([{ status: 'searching', query: '合成查询' }])
    await expect(page.getByText('搜索网页', { exact: true })).toBeVisible()
    await expect(thinking).toHaveCount(0)
  }
  await page.evaluate(() => {
    const paints: string[] = []
    const fixtureWindow = window as ChatFixtureWindow
    fixtureWindow.replyPaints = paints
    new MutationObserver(() => {
      const reply = document.querySelector('[class*="streamingContent"] .markdown-body')?.textContent
      if (reply && reply !== paints.at(-1)) paints.push(reply)
    }).observe(document.body, { subtree: true, childList: true, characterData: true })
  })
  const firstDelta = '第一段已经到达，应该从开头连续显示这一段文字。'
  await send([{ content: firstDelta }])
  await expect(page.getByText(firstDelta, { exact: true })).toBeVisible()
  await expect(thinking).toHaveCount(0)
  const firstSteps = await page.evaluate(() => (window as ChatFixtureWindow).replyPaints ?? [])
  expect(firstSteps.length).toBeGreaterThan(3)
  expect(Array.from(firstSteps[0]).length).toBeLessThanOrEqual(6)
  await send([{ content: '👩' }])
  await expect(page.getByText(firstDelta + '👩', { exact: true })).toBeVisible()
  await send([{ content: '🏽‍💻' }])
  await expect(page.getByText(firstDelta + '👩🏽‍💻', { exact: true })).toBeVisible()

  const body = '这是一批已经到达的文字。' + '逐步显示中文和字符👩🏽‍💻。'.repeat(65)
  const split = body.lastIndexOf('👩') + '👩'.length
  await send([{ content: '\n\n' + body.slice(0, split) }])
  await expect(page.getByText(/这是一批已经到达的文字。/)).toBeVisible()
  await send([{ content: body.slice(split) }, { content: '末尾字符。' }], !stop)
  if (stop) await page.getByRole('button', { name: '停止生成' }).click()
  await expect(page.getByText(/末尾字符。/)).toHaveCount(0, { timeout: 250 })
  await expect(page.getByRole('button', { name: '正在显示回复' })).toBeDisabled()
  await expect(page.getByText(body + '末尾字符。', { exact: true })).toBeVisible()
  const paints = await page.evaluate(() => (window as ChatFixtureWindow).replyPaints ?? [])
  const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  const lengths = paints.map(text => Array.from(graphemes.segment(text)).length)
  expect(Math.max(...lengths.map((length, index) => length - (lengths[index - 1] ?? 0)))).toBeLessThanOrEqual(12)
  expect(paints.every(text => !text.endsWith('👩🏽') && !text.endsWith('👩🏽‍')
    && (!text.includes('这是一批已经到达的文字') || !text.endsWith('👩')))).toBe(true)
  await expect(page.getByRole('button', { name: '正在显示回复' })).toHaveCount(0)
})

test('流式输出时回看历史不会被拉到底部，返回底部后恢复跟随', async ({ page }) => {
  const send = await installChatStreamFixture(page)
  await page.goto('/agent-learning/chat')
  const composer = page.getByPlaceholder('给 ai小助手 发送消息')
  await composer.fill('验证流式输出的阅读位置')
  await composer.press('Enter')
  await expect.poll(() => page.evaluate(() => typeof (window as ChatFixtureWindow).sendChatEvents)).toBe('function')
  const conversation = page.locator('[class*="_chatConversation_"]')
  const metrics = () => conversation.evaluate(element => ({
    top: element.scrollTop, remaining: element.scrollHeight - element.clientHeight - element.scrollTop,
  }))
  const added = (prefix: string) => Array.from({ length: 24 }, (_, index) => `\n\n${prefix} ${index + 1}`).join('')
  await send([{ content: added('第一批') }])
  await expect(page.getByText('第一批 24', { exact: true })).toBeVisible()
  await expect.poll(async () => (await metrics()).top).toBeGreaterThan(150)
  await expect.poll(async () => (await metrics()).remaining).toBeLessThan(3)
  await conversation.hover({ position: { x: 80, y: 180 } })
  await page.mouse.wheel(0, -300)
  await expect.poll(async () => (await metrics()).remaining).toBeGreaterThan(200)
  const readingTop = (await metrics()).top
  await send([{ content: added('后续内容') }])
  await expect(page.getByText('后续内容 24', { exact: true })).toBeVisible()
  expect(Math.abs((await metrics()).top - readingTop)).toBeLessThan(3)

  await page.getByRole('button', { name: '回到底部' }).click()
  await expect.poll(async () => (await metrics()).remaining).toBeLessThan(3)
  await send([{ content: added('继续跟随') }])
  await expect(page.getByText('继续跟随 24', { exact: true })).toBeVisible()
  await expect.poll(async () => (await metrics()).remaining).toBeLessThan(3)
  await conversation.hover({ position: { x: 80, y: 180 } })
  await page.mouse.wheel(0, -300)
  await expect.poll(async () => (await metrics()).remaining).toBeGreaterThan(200)
  const endingTop = (await metrics()).top
  await send([{ content: '\n\n回复结束。' }], true)
  await expect(page.getByRole('button', { name: '停止生成' })).toHaveCount(0)
  await expect(page.getByText('回复结束。', { exact: true })).toBeVisible()
  expect(Math.abs((await metrics()).top - endingTop)).toBeLessThan(3)
  await page.getByRole('button', { name: '回到底部' }).click()
  await expect.poll(async () => (await metrics()).remaining).toBeLessThan(3)
})

test('面试复盘先诊断再练，完整重答后更新分数和横杠', async ({ page }, testInfo) => {
  await page.goto('/agent-learning/chat')
  const path = await page.evaluate(async source => {
    await fetch('/api/agent/session')
    const response = await fetch('/api/agent/interview/import', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: source.session_id, revision: source.report_revision }) })
    if (!response.ok) throw new Error('Import failed ' + response.status)
    return (await response.json()).data.path
  }, interviewSource)
  await page.goto(path)
  await expect(page.getByText('正在核对整场问答，找出优先练习的问题…')).toBeVisible()
  const rail = page.getByRole('complementary', { name: '面试复盘学习进度' })
  const meter = page.getByRole('meter', { name: '面试复盘练习分' })
  await expect(meter).toHaveAttribute('aria-valuenow', '63')
  await expect(rail).toContainText('0/2')
  await expect(page.getByText('什么行为算一次有效活跃？', { exact: true })).toBeVisible()
  const marks = rail.getByRole('button')
  await marks.first().hover()
  await expect(page.getByRole('tooltip')).toContainText('明确活跃定义')
  await marks.first().blur()
  const editor = page.getByPlaceholder('给 ai小助手 发送消息')
  await editor.fill('我先统计每天完成一次练习的用户。')
  const hint = page.getByRole('button', { name: '给我一点提示', exact: true })
  const breakdownHint = page.getByText('可以回想用户每天实际完成了什么。')
  await hint.click()
  await expect(breakdownHint).toBeVisible()
  await expect(hint).toHaveAttribute('aria-expanded', 'true')
  await expect(editor).toHaveValue('我先统计每天完成一次练习的用户。')
  await expect(rail).toContainText('0/2')
  await expect(page.getByRole('button', { name: '这步练好了，继续' })).toHaveCount(0)
  await hint.click()
  await expect(breakdownHint).toBeHidden()
  await editor.press('Enter')
  await expect(page.getByText('说明行为和周期。', { exact: true })).toBeVisible()
  await expect(meter).toHaveAttribute('aria-valuenow', '63')
  await expect(rail).toContainText('0/2')
  await editor.fill('我用日活判断参与度，按当天至少完成一次练习的人数统计。')
  await editor.press('Enter')
  await expect(meter).toHaveAttribute('aria-valuenow', '81')
  await expect(rail).toContainText('1/2')
  await page.getByRole('button', { name: '这步练好了，继续' }).click()
  await expect(rail).toContainText('1/2')
  await expect(marks.first()).toHaveAttribute('data-state', 'confirmed')
  await expect(marks.nth(1)).toHaveAttribute('aria-current', 'step')
  await expect(page.getByText('你会选哪个周期比较渠道留存？', { exact: true })).toBeVisible()
  await expect(hint).toHaveCount(1)
  await expect(hint).toHaveAttribute('aria-expanded', 'false')
  await page.reload()
  await expect(rail).toContainText('1/2')
  await expect(meter).toHaveAttribute('aria-valuenow', '81')
  await page.screenshot({ path: testInfo.outputPath('guided-desktop.png') })
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.getByRole('button', { name: '历史会话', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '发送消息' })).toBeInViewport({ ratio: 1 })
  await hint.click()
  await expect(page.getByText('试试按用户首次进入后的天数来比较。')).toBeVisible()
  await expect(rail).toContainText('1/2')
  await marks.nth(1).click()
  await expect(page.getByRole('tooltip')).toContainText('正在练习')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('guided-mobile.png') })
  await editor.fill('比较各渠道用户首次进入后的第七天留存，所有渠道都使用同一观察周期。')
  await editor.press('Enter')
  await page.getByRole('button', { name: '完成本次学习' }).click()
  await expect(page.getByText('说明对各渠道应用同一周期。', { exact: true })).toHaveCount(0)
  await expect(rail).toContainText('2/2')
  await expect(hint).toHaveCount(0)
  await expect(page.getByText(/本场训练已完成/)).toBeVisible()
  await expect(meter).toHaveAttribute('aria-valuenow', '100')
})

test('面试复盘说下一个直接换题，跳过项仍为灰色', async ({ page }) => {
  await page.goto('/agent-learning/chat')
  const path = await page.evaluate(async source => {
    await fetch('/api/agent/session')
    const response = await fetch('/api/agent/interview/import', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: source.session_id, revision: source.report_revision }) })
    if (!response.ok) throw new Error('Import failed ' + response.status)
    return (await response.json()).data.path
  }, interviewSource)
  await page.goto(path)
  const editor = page.getByPlaceholder('给 ai小助手 发送消息')
  await expect(page.getByText('什么行为算一次有效活跃？', { exact: true })).toBeVisible()
  await editor.fill('好的下一个')
  await editor.press('Enter')
  await expect(page.getByText('你会选哪个周期比较渠道留存？', { exact: true })).toBeVisible()
  const rail = page.getByRole('complementary', { name: '面试复盘学习进度' })
  await expect(rail.getByRole('button', { name: /明确活跃定义，已跳过/ })).toHaveAttribute('data-state', 'pending')
  await expect(rail).toContainText('0/2')
  await page.reload()
  await expect(rail.getByRole('button', { name: /明确活跃定义，已跳过/ })).toBeVisible()
})

test('面试复盘完成回包丢失且刷新失败后可重新同步，无重复回答', async ({ page }) => {
  await page.goto('/agent-learning/chat')
  const path = await page.evaluate(async source => {
    await fetch('/api/agent/session')
    const response = await fetch('/api/agent/interview/import', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: source.session_id, revision: source.report_revision }) })
    if (!response.ok) throw new Error('Import failed ' + response.status)
    return (await response.json()).data.path
  }, interviewSource)
  await page.goto(path)
  const question = '什么行为算一次有效活跃？'
  await expect(page.getByText(question, { exact: true })).toBeVisible()

  let dropRead = false
  await page.route('**/api/agent/chat/getMessage?*', async route => {
    if (!dropRead) return route.fallback()
    dropRead = false
    await route.fulfill({ status: 503, json: { message: 'synthetic transient read failure' } })
  })
  await page.route('**/api/agent/chat/call', async route => {
    const original = new URL(route.request().url())
    const response = await route.fetch({ url: apiOrigin + original.pathname, headers: { ...route.request().headers(), origin: 'http://127.0.0.1:5197' } })
    expect(await response.text()).toContain('[DONE]')
    dropRead = true
    await route.abort('failed')
  }, { times: 1 })

  const answer = '当天至少完成一次练习的用户算活跃。'
  const editor = page.getByPlaceholder('给 ai小助手 发送消息')
  await editor.fill(answer)
  await editor.press('Enter')
  await expect(page.getByRole('button', { name: '重新读取对话' })).toBeVisible()
  await expect(page).toHaveURL(new RegExp(path + '$'))
  await page.getByRole('button', { name: '重新读取对话' }).click()
  await expect(page.getByText('你已经说清了衡量标准。', { exact: true })).toBeVisible()
  await expect(page.getByText(answer, { exact: true })).toHaveCount(1)
  await expect(page.getByRole('button', { name: '重试本轮' })).toHaveCount(0)
})

test('官网入口打开独立学习工作区并保留主要功能导航', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto('/')
  await page.getByRole('navigation', { name: '主要功能', exact: true }).getByRole('link', { name: 'Agent学习' }).click()
  await expect(page).toHaveURL(/\/agent-learning$/)
  await expect(page.getByTestId('path-sidebar')).toBeVisible()
  await expect(page.getByRole('status', { name: '学习规划保存状态' })).toHaveText('学习记录已保存')
  for (const [label, href] of [['AI简历优化', '/resume'], ['AI模拟面试', '/interview'], ['AI网申投递', '/applications'], ['我的工作台', '/workspace']]) {
    await expect(page.getByRole('navigation', { name: '主要功能', exact: true }).getByRole('link', { name: label, exact: true })).toHaveAttribute('href', href)
  }
  expect(errors).toEqual([])
})

test('首次打开学习助手只建立一个浏览器身份', async ({ page }) => {
  const before = Number(storage.db.prepare('SELECT COUNT(*) AS count FROM clients').get().count)
  await page.goto('/agent-learning/chat')
  await expect(page.getByRole('combobox', { name: '聊天模型' })).toHaveValue('deepseek-flash')
  await expect(page.getByText('创建 API Key', { exact: true })).toHaveCount(0)
  await expect.poll(() => Number(storage.db.prepare('SELECT COUNT(*) AS count FROM clients').get().count) - before).toBe(1)
})

test('切换对话和页面后按会话恢复输入草稿，发送后清空', async ({ page }) => {
  await page.goto('/agent-learning/chat')
  const sessions = await page.evaluate(async () => {
    await fetch('/api/agent/session')
    return Promise.all(['草稿会话甲', '草稿会话乙'].map(async session_title => {
      const result = await fetch('/api/agent/chat/addSession', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ user_id: 1, session_title }),
      })
      return (await result.json()).data.session_uuid as string
    }))
  })
  await page.goto(`/agent-learning/chat/${sessions[0]}`)
  const composer = page.getByPlaceholder('给 ai小助手 发送消息')
  const draft = '第一行草稿\n第二行继续写'
  await composer.fill(draft)
  await page.evaluate(() => {
    const original = File.prototype.arrayBuffer
    const gate = new Promise<void>(resolve => {
      Object.assign(window, { finishDraftRead: resolve })
    })
    File.prototype.arrayBuffer = async function () {
      if (this.name === '甲的资料.txt') await gate
      return original.call(this)
    }
  })
  await page.getByLabel('选择附件文件').setInputFiles({
    name: '甲的资料.txt', mimeType: 'text/plain', buffer: Buffer.from('草稿中的合成附件。'),
  })
  const attachment = page.getByRole('button', { name: '移除 甲的资料.txt' })
  await expect(page.getByText('正在读取附件…')).toBeVisible()
  await page.getByRole('button', { name: '草稿会话乙', exact: true }).click()
  await expect(composer).toHaveValue('')
  await expect(attachment).toHaveCount(0)
  await composer.fill('乙的草稿')
  await page.evaluate(() => (window as Window & { finishDraftRead: () => void }).finishDraftRead())
  await page.getByRole('button', { name: '草稿会话甲', exact: true }).click()
  await expect(composer).toHaveValue(draft)
  await expect(attachment).toBeVisible()

  await page.getByRole('button', { name: '开启新对话' }).click()
  await expect(composer).toHaveValue('')
  await composer.fill('新对话的草稿')
  await page.getByRole('link', { name: '学习规划', exact: true }).click()
  await page.getByRole('link', { name: '学习助手', exact: true }).click()
  await expect(composer).toHaveValue('新对话的草稿')
  await page.getByRole('button', { name: '草稿会话乙', exact: true }).click()
  await expect(composer).toHaveValue('乙的草稿')
  await page.getByRole('button', { name: '草稿会话甲', exact: true }).click()
  await expect(composer).toHaveValue(draft)
  await expect(attachment).toBeVisible()
  await page.reload()
  await expect(composer).toHaveValue(draft)
  await expect(attachment).toHaveCount(0)
  await composer.press('Enter')
  await expect(page.getByText('Agent 使用工具完成任务。', { exact: true })).toBeVisible()
  await expect(composer).toHaveValue('')
  await page.reload()
  await expect(composer).toHaveValue('')
  await page.getByRole('button', { name: '开启新对话' }).click()
  await expect(composer).toHaveValue('新对话的草稿')
})

test('普通新对话和项目新对话各自保留草稿', async ({ page }) => {
  await page.goto('/agent-learning/chat')
  const composer = page.getByPlaceholder('给 ai小助手 发送消息')
  await composer.fill('普通新对话草稿')
  for (const name of ['草稿项目甲', '草稿项目乙']) {
    await page.getByRole('button', { name: '添加项目' }).click()
    await page.getByRole('textbox', { name: '项目名称' }).fill(name)
    await page.getByRole('button', { name: '创建项目' }).click()
    await expect(page.getByRole('heading', { name: `在「${name}」中开始对话` })).toBeVisible()
    await expect(composer).toHaveValue('')
    await composer.fill(`${name}的草稿`)
  }
  await page.getByRole('button', { name: '开启新对话' }).click()
  await expect(composer).toHaveValue('普通新对话草稿')
  for (const name of ['草稿项目甲', '草稿项目乙']) {
    await page.getByRole('region', { name: `${name}项目` }).getByRole('button', { name: '新建对话' }).click()
    await expect(composer).toHaveValue(`${name}的草稿`)
  }
})

test('笔记可创建、编辑、保存并在刷新后恢复', async ({ page }) => {
  const externalEditorRequests: string[] = []
  page.on('request', request => { if (/cdn\.jsdelivr|unpkg/.test(request.url())) externalEditorRequests.push(request.url()) })
  await page.goto('/agent-learning')
  await expect(page.getByRole('status', { name: '学习规划保存状态' })).toHaveText('学习记录已保存')
  await page.getByRole('button', { name: '新建笔记', exact: true }).click()
  const title = page.locator('input').filter({ visible: true }).first()
  await title.fill('合成 Agent 笔记')
  await title.press('Enter')
  const editor = page.locator('.vditor-ir pre.vditor-reset[contenteditable="true"]')
  await expect(editor).toBeVisible()
  await editor.fill('Agent 学习测试内容')
  await expect(page.getByRole('status', { name: '学习规划保存状态' })).toHaveText('学习记录已保存')
  await expect.poll(() => page.evaluate(async () => {
    const data = await (await fetch('/api/agent/growth/workspace')).json()
    return data.data.files.some((file: { name: string; content?: string }) => file.name === '合成 Agent 笔记' && file.content?.includes('Agent 学习测试内容'))
  })).toBe(true)
  await page.reload()
  await expect(page.locator('.vditor-ir')).toContainText('Agent 学习测试内容')
  await page.getByRole('button', { name: '切换到阅读模式' }).click()
  await expect(page.getByTestId('path-reading-view')).toContainText('Agent 学习测试内容')
  expect(externalEditorRequests).toEqual([])
})

test('知识图谱、搜索与权限面板能从原有入口使用', async ({ page }) => {
  await page.goto('/agent-learning')
  await page.getByRole('button', { name: '知识图谱', exact: true }).click()
  await expect(page.getByTestId('knowledge-graph').locator('canvas')).toBeVisible()
  await page.getByRole('button', { name: '搜索', exact: true }).click()
  await page.getByPlaceholder('输入并开始搜索…').fill('学习概况')
  await expect(page.getByTestId('path-sidebar')).toContainText('学习概况')
  await page.getByRole('button', { name: 'Agent 权限', exact: true }).click()
  await expect(page.getByTestId('path-sidebar')).toContainText('权限')
})

test('学习助手发送、多轮历史、引用和刷新恢复贯通', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto('/agent-learning/chat')
  const input = page.getByPlaceholder('给 ai小助手 发送消息')
  await input.fill('什么是 Agent')
  await input.press('Enter')
  await expect(page).toHaveURL(/\/agent-learning\/chat\/[a-f0-9-]+$/)
  await expect(page.locator('.markdown-body')).toContainText('Agent 使用工具完成任务。')
  await page.getByRole('button', { name: '引用', exact: true }).click()
  await expect.poll(() => page.evaluate(async () => {
    const data = await (await fetch('/api/agent/growth/workspace')).json()
    return data.data?.files.some((file: { content?: string }) => file.content?.includes('Agent 使用工具完成任务。'))
  })).toBe(true)
  await page.reload()
  await expect(page.locator('.markdown-body')).toContainText('Agent 使用工具完成任务。')
  await expect(page.getByText('什么是 Agent', { exact: true }).first()).toBeVisible()
  await page.getByPlaceholder('给 ai小助手 发送消息').fill('继续解释工具调用')
  await page.getByPlaceholder('给 ai小助手 发送消息').press('Enter')
  await expect(page.locator('.markdown-body')).toHaveCount(2)
  await expect(page.getByRole('button', { name: '引用', exact: true }).last()).toBeEnabled()
  await page.getByRole('navigation', { name: 'Agent 学习功能' }).getByRole('link', { name: '学习规划' }).click()
  await expect(page.getByTestId('path-sidebar')).toContainText('引用收藏')
  expect(errors).toEqual([])
})

test('学习页小屏导航可滚动且页面无横向溢出', async ({ page }) => {
  for (const width of [1440, 768, 390]) {
    await page.setViewportSize({ width, height: 900 })
    await page.goto('/agent-learning')
    await expect(page.getByRole('navigation', { name: 'Agent 学习功能' })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  }
})

test('Vite 文件服务阻止下载学习后端和私有数据', async ({ request }) => {
  for (const url of [
    '/@fs/D:/knownai/agent-learning/server/app.ts',
    '/@fs/D:/knownai/agent-learning/server/.local/model-secret',
    '/@fs/D:/knownai/node_modules/@knowvia/agent-learning/server/server.ts',
  ]) {
    const response = await request.get(url)
    expect(response.status()).toBe(403)
  }
})
