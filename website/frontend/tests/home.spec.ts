import { test, expect } from '@playwright/test'

test('首页品牌与四个入口统一，简历优化进入现有流程', async ({ page }) => {
  await page.goto('/')
  await expect(page).toHaveTitle('offers · AI 求职助手')
  await expect(page.locator('link[rel="icon"]')).toHaveAttribute('href', '/imgs/offers-icon.png')
  await expect(page.getByRole('img', { name: 'offers', exact: true })).toBeVisible()
  await expect(page.locator('body')).not.toContainText('小橙子')
  const navigation = page.getByRole('navigation', { name: '主要功能' })
  await expect(navigation.getByRole('link', { name: 'AI简历优化', exact: true })).toBeVisible()
  await navigation.getByRole('button', { name: 'AI辅助面试', exact: true }).click()
  await expect(page.getByRole('status')).toHaveText('AI辅助面试暂未开放')
  await expect(navigation.getByRole('link', { name: 'AI模拟面试', exact: true })).toHaveAttribute('href', '/interview')
  await navigation.getByRole('link', { name: 'AI简历优化', exact: true }).click()
  await expect(page).toHaveURL(/\/resume$/)
  await expect(page.getByRole('heading', { name: '上传你的简历', exact: true })).toBeVisible()
  await expect(page.locator('input[type=file]')).toHaveCount(1)
  await expect(page.locator('body')).not.toContainText('小橙子')
  await page.getByRole('link', { name: '返回 offers 首页' }).click()
  await expect(page).toHaveURL(/\/$/)
  await expect(page.getByRole('navigation', { name: '主要功能' })).toBeVisible()
})

test('文字地球支持拖动和键盘，减少动态时停止自动播放', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/')
  const globe = page.getByRole('img', { name: /旋转的文字地球/ })
  const image = () => globe.evaluate((element: HTMLCanvasElement) => element.toDataURL())
  await expect(globe).toBeVisible()
  const initial = await image()
  await globe.focus()
  await globe.press('ArrowRight')
  await expect.poll(image).not.toBe(initial)
  const beforeDrag = await image()
  const box = (await globe.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2 + 90, box.y + box.height / 2 + 15, { steps: 5 })
  await page.mouse.up()
  await expect.poll(image).not.toBe(beforeDrag)
  const still = await image()
  // Wait across several animation frames to verify the user's reduced-motion preference.
  await page.evaluate(() => new Promise<void>(resolve => {
    let frames = 0
    const next = () => { if (++frames === 10) resolve(); else requestAnimationFrame(next) }
    requestAnimationFrame(next)
  }))
  expect(await image()).toBe(still)
})

test('手机首页四个入口可读，能打开上传页并返回首页', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')
  const link = page.getByRole('link', { name: 'AI简历优化', exact: true })
  await expect(link).toBeInViewport()
  await expect(page.getByRole('link', { name: 'AI网申投递', exact: true })).toBeInViewport()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await link.click()
  await expect(page.getByRole('heading', { name: '简历优化', exact: true })).toBeVisible()
  await page.getByRole('link', { name: '返回 offers 首页' }).click()
  await expect(page.getByRole('img', { name: /旋转的文字地球/ })).toBeVisible()
})
