import { test, expect } from '@playwright/test'

test('模拟面试从官网入口加载同源页面并支持返回首页', async ({ page }) => {
  await page.route('**/mock-interview/api/health', route => route.fulfill({ json: { ok: true } }))
  await page.route('**/mock-interview/setup', route => route.fulfill({
    contentType: 'text/html', body: '<html lang="zh-CN"><body><h1>准备模拟面试</h1></body></html>',
  }))
  await page.goto('/')
  await page.getByRole('navigation', { name: '主要功能' }).getByRole('link', { name: 'AI模拟面试', exact: true }).click()
  await expect(page).toHaveURL(/\/interview$/)
  await expect(page.getByRole('navigation', { name: '主要功能' }).getByRole('link', { name: 'AI模拟面试', exact: true })).toHaveAttribute('aria-current', 'page')
  const frame = page.locator('iframe[title="模拟面试练习"]')
  await expect(frame).toHaveAttribute('src', '/mock-interview/setup')
  await expect(frame).toHaveAttribute('allow', 'microphone; autoplay')
  await expect(page.frameLocator('iframe').getByRole('heading', { name: '准备模拟面试' })).toBeVisible()
  await page.getByRole('link', { name: '返回 KNOWVIA 首页' }).click()
  await expect(page).toHaveURL(/\/$/)
})

test('面试服务暂不可用时可重试，错误响应不会加载面试页面', async ({ page }) => {
  let available = false
  await page.route('**/mock-interview/api/health', route => route.fulfill({
    status: available ? 200 : 503, json: available ? { ok: true } : { error: 'unavailable' },
  }))
  await page.route('**/mock-interview/setup', route => route.fulfill({
    contentType: 'text/html', body: '<html lang="zh-CN"><body><h1>准备模拟面试</h1></body></html>',
  }))
  await page.goto('/interview')
  await expect(page.getByRole('alert')).toContainText('暂时无法连接模拟面试')
  await expect(page.locator('iframe')).toHaveCount(0)
  available = true
  await page.getByRole('button', { name: '重新连接' }).click()
  await expect(page.frameLocator('iframe').getByRole('heading', { name: '准备模拟面试' })).toBeVisible()
})
