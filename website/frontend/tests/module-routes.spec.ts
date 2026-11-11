import { test, expect } from '@playwright/test'

for (const feature of [
  { path: '/interview-assistant', title: '辅助面试' },
]) {
  test(`${feature.title}原有占位路径可直接打开并返回官网`, async ({ page }) => {
    await page.goto(feature.path)
    await expect(page.getByRole('heading', { name: feature.title, exact: true })).toBeVisible()
    await expect(page.getByText('功能正在准备中', { exact: true })).toBeVisible()
    const navigation = page.getByRole('navigation', { name: '主要功能' })
    const entries = [
      ['AI简历优化', '/resume'], ['AI辅助面试', '/interview-assistant'],
      ['AI模拟面试', '/interview'], ['AI网申投递', '/applications'],
    ] as const
    for (const width of [1440, 1024, 768, 390, 320]) {
      await page.setViewportSize({ width, height: 900 })
      await expect(navigation).toBeVisible()
      for (const [name, href] of entries) await expect(navigation.getByRole('link', { name, exact: true })).toHaveAttribute('href', href)
      await expect(navigation.getByRole('link', { name: 'AI辅助面试', exact: true })).toHaveAttribute('aria-current', 'page')
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    }
    await page.setViewportSize({ width: 1440, height: 1050 })
    await page.getByRole('link', { name: '返回 KNOWVIA 首页', exact: true }).click()
    await expect(page).toHaveURL(/\/$/)
    await expect(page.getByRole('navigation', { name: '主要功能' })).toBeVisible()
  })
}
