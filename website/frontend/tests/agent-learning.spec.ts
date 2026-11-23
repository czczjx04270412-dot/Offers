import { test, expect } from '@playwright/test'
import { createRequire } from 'node:module'
import { once } from 'node:events'
import type { Server } from 'node:http'
import type { InvokeInterviewCoach } from '../../../agent-learning/server/interviewCoachModel'

const require = createRequire(import.meta.url)
const { createLearningApp } = require('../../../agent-learning/server/dist/app.js')
const { LearningStorage } = require('../../../agent-learning/server/dist/storage.js')
const interviewExample = require('../../../ai-mock-interview/docs/contracts/interview-learning-v1.example.json')
const interviewSource = { ...interviewExample.source, session_id: 'sess_' + 'a'.repeat(32) }
let server: Server
let storage: InstanceType<typeof LearningStorage>
let apiOrigin: string
process.env.MODEL_CONFIG_SECRET = 'synthetic-e2e-learning-secret'

test.beforeAll(async () => {
  storage = new LearningStorage(':memory:')
  server = createLearningApp({
    storage,
    interviewSource: async () => ({
      ...interviewExample, source: interviewSource, selected_task_id: null,
    }),
    defaultModel: { provider: 'Deepseek', apiKey: 'synthetic-e2e-key' },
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
    invoke: async ({ res }: { res: import('node:http').ServerResponse }) => {
      res.setHeader('Content-Type', 'text/event-stream')
      res.write('data: {"content":"Agent 使用工具完成任务。"}\n\n')
      res.end('data: [DONE]\n\n')
      return { fullContent: 'Agent 使用工具完成任务。', reasoningContent: '' }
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
  await expect(page.getByText('DeepSeek-v4', { exact: true })).toBeVisible()
  await expect.poll(() => Number(storage.db.prepare('SELECT COUNT(*) AS count FROM clients').get().count) - before).toBe(1)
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
