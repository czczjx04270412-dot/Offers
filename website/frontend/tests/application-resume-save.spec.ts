import { expect, test } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { DEFAULT_RESUME_DATA } from '../../../ai-resume-optimization/src/types/resume'
import { templateMime, uploadTemplate } from './helpers/applicationTemplates'

const fixtures = path.join(import.meta.dirname, 'fixtures')

test('工作台选择或拖入的文件实时进入官网投递下拉框，刷新后仍在，优化简历不会混入', async ({ page, context }) => {
  await context.addInitScript((resume) => {
    localStorage.setItem('zhitu_resumes_local-resume-preview', JSON.stringify([resume]))
  }, { ...DEFAULT_RESUME_DATA, id: 'optimizer-only', title: '只在优化器出现' })
  await page.goto('/applications?source=catalog')
  const picker = page.getByRole('combobox', { name: '填写简历' })
  await expect(picker.locator('option')).toHaveCount(1)
  await expect(page.getByRole('link', { name: '上传投递简历模板' })).toHaveAttribute('href', '/workspace/resumes')
  const workspace = await context.newPage()
  await workspace.goto('/workspace')
  const panel = workspace.getByRole('region', { name: '投递简历模板', exact: true })
  const chooserEvent = workspace.waitForEvent('filechooser')
  await panel.getByRole('button', { name: /选择简历文件/ }).click()
  const filename = 'AI 产品投递.docx'
  await (await chooserEvent).setFiles({
    name: filename, mimeType: templateMime, buffer: await readFile(path.join(fixtures, 'original-resume.docx')),
  })
  const option = picker.getByRole('option', { name: filename, exact: true })
  await expect(option).toHaveCount(1)
  const id = await option.getAttribute('value')
  await expect(picker).toHaveValue(id!)
  await expect(page.getByRole('link', { name: '核对投递模板' })).toHaveAttribute('href', `/workspace/resumes?template=${encodeURIComponent(id!)}`)
  const pdf = 'Agent 开发.pdf'
  const transfer = await workspace.evaluateHandle(({ bytes, pdf }) => {
    const data = new DataTransfer()
    data.items.add(new File([new Uint8Array(bytes)], pdf, { type: 'application/pdf' }))
    return data
  }, { bytes: [...await readFile(path.join(fixtures, 'original-resume.pdf'))], pdf })
  await panel.getByRole('button', { name: /选择简历文件/ }).dispatchEvent('drop', { dataTransfer: transfer })
  await transfer.dispose()
  await expect(picker.getByRole('option', { name: pdf, exact: true })).toHaveCount(1)
  await expect(picker.locator('option')).toHaveCount(3)
  await expect(picker).not.toContainText('只在优化器出现')
  await page.reload()
  await expect(picker.locator('option')).toHaveCount(3)
  await picker.selectOption({ label: filename })
  await expect(picker).toHaveValue(id!)
  // Same original filename and file bytes, re-uploaded in a second visit.
  await workspace.reload()
  await uploadTemplate(workspace, filename)
  await expect(panel.getByRole('status')).toContainText(filename)
  await expect(panel.getByRole('listitem')).toHaveCount(2)
  await expect(picker).toHaveValue(id!)
  await expect(picker.locator('option')).toHaveCount(3)
})

test('损坏的简历文件显示错误，不进入投递选择器', async ({ page }) => {
  await page.goto('/workspace/resumes')
  await expect(page.getByRole('button', { name: /选择简历文件/ })).toBeEnabled()
  await page.getByLabel('上传投递简历模板').setInputFiles(path.join(fixtures, 'invalid.pdf'))
  await expect(page.getByRole('alert')).toBeVisible()
  await page.goto('/applications?source=catalog')
  await expect(page.getByLabel('填写简历').locator('option')).toHaveCount(1)
})

