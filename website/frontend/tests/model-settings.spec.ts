import { expect, test } from '@playwright/test'
import { useOfficialAgentService } from './helpers/officialAgentService'

test('工作台保存主模型后可聊天，千问语音配置可独立保存和移除', async ({ context, page }) => {
  process.env.MODEL_CONFIG_SECRET = 'synthetic-workbench-model-settings'
  const providersUsed: string[] = []
  const catalog = Promise.withResolvers<Response>()
  await useOfficialAgentService(context, {
    fetchModelCatalog: async () => catalog.promise,
    invoke: async ({ provider, modelName, res }) => {
      providersUsed.push(`${provider.canonicalName}/${modelName}`)
      res.type('text/event-stream').end('data: {"content":"主模型已完成合成回复"}\n\ndata: [DONE]\n\n')
      return { fullContent: '主模型已完成合成回复', reasoningContent: '', sources: [] }
    },
  })

  await page.goto('/workspace')
  await page.getByRole('link', { name: '模型设置' }).click()
  await expect(page).toHaveURL(/\/workspace\/models$/)
  const main = page.getByRole('region', { name: '主模型', exact: true })
  const auxiliary = page.getByRole('region', { name: '辅助模型', exact: true })
  const speech = page.getByRole('region', { name: '语音识别', exact: true })

  await expect(page.getByText('默认文本模型', { exact: true })).toHaveCount(0)
  await expect(main.getByText('必选。用于简历优化、Agent 学习、网申和模拟面试的文本任务。')).toHaveCount(0)
  await expect(auxiliary.getByText('若主模型无多模态功能，则辅助模型需要添加多模态模型。')).toBeVisible()
  await expect(main.getByLabel('模型厂商')).toHaveCount(0)
  await expect(main.getByLabel('供应商').locator('option[value]:not([value=""])')).toHaveCount(8)
  await main.getByLabel('供应商').selectOption('Anthropic')
  await main.getByLabel('API 密钥').fill('synthetic-anthropic-unsaved')
  await main.getByLabel('供应商').selectOption('OpenAI')
  await expect(main.getByLabel('API 密钥')).toHaveValue('')
  await main.getByLabel('API 密钥').fill('synthetic-openai-workbench')
  const saveMain = main.getByRole('button', { name: '保存主模型' })
  await saveMain.click()
  try {
    await expect(saveMain).toBeDisabled()
    await page.getByRole('button', { name: '刷新数据' }).click()
    await expect(main.getByLabel('API 密钥')).toHaveValue('synthetic-openai-workbench')
  } finally {
    catalog.resolve(Response.json({ data: ['gpt-6-luna', 'gpt-6.2-sol', 'gpt-5.6-luna', 'gpt-5.5', 'gpt-4.1-mini'].map(id => ({ id })) }))
  }
  await expect(main.getByText('已保存 · OpenAI', { exact: true })).toBeVisible()
  await expect(main.getByLabel('API 密钥')).toHaveValue('')
  await expect(auxiliary.getByText('未配置', { exact: true })).toBeVisible()
  await expect(speech.getByText('未配置', { exact: true })).toBeVisible()

  await page.goto('/agent-learning/chat')
  const model = page.getByRole('combobox', { name: '聊天模型' })
  await expect(model.locator('option')).toHaveText(['GPT-6.2 Sol', 'GPT-6 Luna'])
  await model.selectOption('gpt-6.2-sol')
  const composer = page.getByPlaceholder('给 ai小助手 发送消息')
  await composer.fill('你好')
  await composer.press('Enter')
  await expect(page.getByText('主模型已完成合成回复')).toBeVisible()
  expect(providersUsed).toEqual(['OpenAI/gpt-6.2-sol'])

  await page.goto('/workspace/models')
  await expect(main.getByText('已保存 · OpenAI', { exact: true })).toBeVisible()
  await expect(speech.getByRole('combobox')).toHaveCount(0)
  await speech.getByLabel('API 密钥').fill('synthetic-qwen-speech-only')
  await speech.getByRole('button', { name: '保存语音识别' }).click()
  await expect(speech.getByText('语音识别已保存')).toBeVisible()
  await page.reload()
  await expect(speech.getByText('已保存 · 千问（Qwen） / paraformer-realtime-v2')).toBeVisible()
  await speech.getByRole('button', { name: '移除语音识别' }).click()
  await expect(speech.getByText('未配置', { exact: true })).toBeVisible()
  await expect(main.getByText('已保存 · OpenAI', { exact: true })).toBeVisible()
  await expect(auxiliary.getByText('未配置', { exact: true })).toBeVisible()
})

test('主模型和辅助模型按厂商发现中转目录，Agent 可以逐个调用主模型', async ({ context, page }) => {
  process.env.MODEL_CONFIG_SECRET = 'synthetic-workbench-model-settings'
  const calls: string[] = []
  const modelIds = ['openai/gpt-6.2-sol', 'gpt-6-luna']
  await useOfficialAgentService(context, {
    fetchModelCatalog: async url => {
      expect(url).toBe('https://relay.example.com/v1/models')
      return Response.json({ data: [...modelIds, 'anthropic/claude-sonnet-5-5', 'openai/gpt-5.6-luna', 'gpt-4o-audio-preview'].map(id => ({ id })) })
    },
    invoke: async ({ provider, modelName, res }) => {
      calls.push(`${provider.baseUrl} ${modelName}`)
      res.type('text/event-stream').end(`data: ${JSON.stringify({ content: `回复来自 ${modelName}` })}\n\ndata: [DONE]\n\n`)
      return { fullContent: `回复来自 ${modelName}`, reasoningContent: '', sources: [] }
    },
  })
  await page.goto('/workspace/models')
  const main = page.getByRole('region', { name: '主模型', exact: true })
  const auxiliary = page.getByRole('region', { name: '辅助模型', exact: true })
  await main.getByLabel('供应商').selectOption('Relay')
  await expect(main.getByLabel('模型厂商').locator('option[value]:not([value=""])')).toHaveCount(7)
  await expect(main.getByLabel('模型 ID（每行一个）')).toHaveCount(0)
  await expect(main.getByRole('button', { name: '保存主模型' })).toBeDisabled()
  await main.getByLabel('模型厂商').selectOption('OpenAI')
  await main.getByLabel('Base URL').fill('https://relay.example.com/v1')
  await main.getByLabel('API 密钥').fill('synthetic-relay-workbench')
  await main.getByRole('button', { name: '保存主模型' }).click()
  await expect(main.getByText('已保存 · 自定义中转 / OpenAI')).toBeVisible()

  await auxiliary.getByLabel('供应商').selectOption('Relay')
  await auxiliary.getByLabel('模型厂商').selectOption('Anthropic')
  await auxiliary.getByLabel('Base URL').fill('https://relay.example.com/v1')
  await auxiliary.getByLabel('API 密钥').fill('synthetic-relay-auxiliary')
  await auxiliary.getByRole('button', { name: '保存辅助模型' }).click()
  await expect(auxiliary.getByText('已保存 · 自定义中转 / Anthropic')).toBeVisible()
  await page.reload()
  await expect(main.getByLabel('模型厂商')).toHaveValue('OpenAI')
  await expect(auxiliary.getByLabel('模型厂商')).toHaveValue('Anthropic')

  await page.goto('/agent-learning/chat')
  const model = page.getByRole('combobox', { name: '聊天模型' })
  const composer = page.getByPlaceholder('给 ai小助手 发送消息')
  await expect(model.locator('option')).toHaveCount(2)
  const initialModel = await model.inputValue()
  const selected = modelIds.find(id => id !== initialModel)!
  for (const id of modelIds) {
    await model.selectOption(id)
    await composer.fill(`测试 ${id}`)
    await composer.press('Enter')
    await expect(page.getByText(`回复来自 ${id}`)).toBeVisible()
  }
  expect(calls).toEqual(modelIds.map(id => `https://relay.example.com/v1/chat/completions ${id}`))
  await model.selectOption(selected)
  const historyUrl = page.url()
  await page.goto('/workspace/models')
  await page.goBack()
  await expect(page).toHaveURL(historyUrl)
  await expect(model).toHaveValue(selected)
  await page.reload()
  await expect(model).toHaveValue(selected)
  await page.getByRole('button', { name: '开启新对话' }).click()
  await expect(model).toHaveValue(selected)
  // An immediate send after navigation must carry the same selection even while the catalog is loading.
  const resumeCatalog = Promise.withResolvers<void>()
  await page.route('**/api/agent/model-settings/chat-models*', async route => {
    await resumeCatalog.promise
    await route.fallback()
  })
  try {
    await page.reload()
    await composer.fill('在新对话中继续用刚才选的模型')
    await composer.press('Enter')
    await expect(page.getByText(`回复来自 ${selected}`)).toBeVisible()
  } finally {
    resumeCatalog.resolve()
  }
  await expect(model).toHaveValue(selected)
  expect(calls).toHaveLength(3)
  expect(calls.at(-1)).toBe(`https://relay.example.com/v1/chat/completions ${selected}`)
})

test('DeepSeek 官方显示名与 API ID 不会变成两个选项', async ({ context, page }) => {
  process.env.MODEL_CONFIG_SECRET = 'synthetic-workbench-model-settings'
  await useOfficialAgentService(context, {
    fetchModelCatalog: async () => Response.json({ data: [
      { id: 'deepseek-flash', name: 'DeepSeek-V4.1-Flash' },
      { id: 'deepseek-v4-pro', name: 'DeepSeek-V4-Pro' },
    ] }),
  })

  await page.goto('/workspace/models')
  const main = page.getByRole('region', { name: '主模型', exact: true })
  await main.getByLabel('供应商').selectOption('Deepseek')
  await main.getByLabel('API 密钥').fill('synthetic-deepseek-workbench')
  await main.getByRole('button', { name: '保存主模型' }).click()
  await expect(main.getByText('已保存 · DeepSeek', { exact: true })).toBeVisible()

  await page.goto('/agent-learning/chat')
  const picker = page.getByRole('combobox', { name: '聊天模型' })
  await expect(picker.locator('option')).toHaveText(['deepseek-v4-pro', 'deepseek-flash'])
  await expect(picker).toHaveValue('deepseek-flash')
})
