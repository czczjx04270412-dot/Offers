import { expect, test } from '@playwright/test'
import path from 'node:path'

const moduleUrl = '/@fs/' + path.resolve(import.meta.dirname,
  '../../../ai-job-application/consumer/src/applicationMaterials.ts').replaceAll('\\', '/')

test('网申资料支持连续添加、编辑、刷新和删除，附件只在 IndexedDB 保存', async ({ page }) => {
  await page.goto('/workspace/materials')
  await expect(page.getByRole('link', { name: '网申资料库' })).toHaveAttribute('aria-current', 'page')
  await expect(page.getByRole('heading', { name: '还没有网申资料' })).toBeVisible()
  const list = page.getByRole('region', { name: '已保存资料' })
  await page.getByRole('button', { name: '新增资料' }).click()
  await page.getByLabel('资料名称').fill('合成作品')
  await page.getByLabel('链接（选填）').fill('https://example.test/portfolio')
  await page.getByLabel('说明（选填）').fill('测试作品说明')
  await page.getByRole('button', { name: '保存资料' }).click()
  await expect(list.getByRole('link', { name: 'https://example.test/portfolio' })).toHaveAttribute('href', 'https://example.test/portfolio')
  await page.getByRole('button', { name: '新增资料' }).click()
  await page.getByLabel('资料类型').selectOption('certificate')
  await page.getByLabel('资料名称').fill('合成证书')
  await page.locator('input[type=file]').setInputFiles({
    name: '合成证书.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\nmock certificate\n%%EOF'),
  })
  await page.getByRole('button', { name: '保存资料' }).click()
  await expect(list.getByRole('listitem')).toHaveCount(2)
  await page.reload()
  const row = list.getByRole('listitem').filter({ has: page.getByRole('heading', { name: '合成证书' }) })
  await expect(row).toContainText('合成证书.pdf')
  await row.getByRole('button', { name: '编辑' }).click()
  await page.getByLabel('资料名称').fill('更新后的证书')
  await page.getByRole('button', { name: '保存资料' }).click()
  const updated = list.getByRole('listitem').filter({ hasText: '更新后的证书' })
  await expect(updated).toContainText('合成证书.pdf')
  expect(await page.evaluate(async url => {
    const api = await import(url)
    const owner = 'local-resume-preview'
    const record = (await api.listApplicationMaterials(owner)).find((item: { kind: string }) => item.kind === 'certificate')
    const entry = await api.readApplicationMaterial(owner, record.id)
    return [entry.file.name, entry.file.type, await entry.file.text(), JSON.stringify(localStorage).includes('合成证书')]
  }, moduleUrl)).toEqual(['合成证书.pdf', 'application/pdf', '%PDF-1.4\nmock certificate\n%%EOF', false])
  await updated.getByRole('button', { name: '删除', exact: true }).click()
  await updated.getByRole('button', { name: '确认删除' }).click()
  await expect(list.getByRole('listitem')).toHaveCount(1)
  await page.setViewportSize({ width: 320, height: 850 })
  await page.getByRole('button', { name: '新增资料' }).click()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('多标签编辑冲突保留他人修改，资料与附件按账号隔离，附件替换失败可重试', async ({ page, context }) => {
  await page.goto('/workspace/materials')
  const id = await page.evaluate(async url => {
    const api = await import(url)
    const entry = await api.saveApplicationMaterial('local-resume-preview', {
      kind: 'award', title: '合成奖项', url: '', description: '', file: new File(['jpg'], 'award.jpg', { type: 'image/jpeg' }),
    })
    return entry.id as string
  }, moduleUrl)
  const second = await context.newPage()
  await second.goto('/workspace/materials')
  const row = page.getByRole('listitem').filter({ hasText: '合成奖项' })
  await row.getByRole('button', { name: '编辑' }).click()
  await page.getByLabel('资料名称').fill('未保存的旧版')
  const otherRow = second.getByRole('listitem').filter({ hasText: '合成奖项' })
  await otherRow.getByRole('button', { name: '编辑' }).click()
  await second.getByLabel('资料名称').fill('新版获奖经历')
  await second.getByRole('button', { name: '保存资料' }).click()
  await expect(page.getByRole('heading', { name: '新版获奖经历' })).toBeVisible()
  await page.getByRole('button', { name: '保存资料' }).click()
  await expect(page.getByRole('alert')).toContainText('已更新')
  await page.getByRole('button', { name: '取消' }).click()
  expect(await page.evaluate(async ({ url, id }) => {
    const api = await import(url)
    await api.deleteApplicationMaterial('other-synthetic-user', id)
    const rows = await api.listApplicationMaterials('other-synthetic-user')
    const otherFile = await api.readApplicationMaterialFile('other-synthetic-user', id)
    const own = await api.readApplicationMaterial('local-resume-preview', id)
    return [rows.length, Boolean(otherFile), own.record.title, own.file.name]
  }, { url: moduleUrl, id })).toEqual([0, false, '新版获奖经历', 'award.jpg'])
  await page.getByRole('listitem').getByRole('button', { name: '编辑' }).click()
  await page.locator('input[type=file]').setInputFiles({
    name: 'large.png', mimeType: 'image/png', buffer: Buffer.alloc(5 * 1024 * 1024 + 1),
  })
  await page.getByRole('button', { name: '保存资料' }).click()
  await expect(page.getByRole('alert')).toContainText('最多 5 MB')
  await page.locator('input[type=file]').setInputFiles({
    name: 'unsupported.txt', mimeType: 'text/plain', buffer: Buffer.from('test'),
  })
  await page.getByRole('button', { name: '保存资料' }).click()
  await expect(page.getByRole('alert')).toContainText('支持 PDF')
  await page.getByRole('button', { name: '移除附件' }).click()
  await page.getByRole('button', { name: '保存资料' }).click()
  await expect(otherRow).toHaveCount(0)
  await expect(second.getByRole('listitem')).not.toContainText('award.jpg')
  expect(await page.evaluate(async ({ url, id }) =>
    Boolean(await (await import(url)).readApplicationMaterialFile('local-resume-preview', id)),
  { url: moduleUrl, id })).toBe(false)
})
