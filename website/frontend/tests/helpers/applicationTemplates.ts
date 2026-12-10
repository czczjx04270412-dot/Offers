import { expect, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import path from 'node:path'

const fixture = path.resolve(import.meta.dirname, '../fixtures/original-resume.docx')
export const templateMime = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'

export async function uploadTemplate(page: Page, filename: string) {
  const input = page.getByLabel('上传投递简历模板', { exact: true })
  await expect(page.getByRole('button', { name: /选择简历文件/ })).toBeEnabled()
  await input.setInputFiles({ name: filename, mimeType: templateMime, buffer: await readFile(fixture) })
  await expect(page.getByRole('listitem').filter({ hasText: filename })).toHaveCount(1)
}

type Profile = { name: string; phone?: string; email?: string; education?: {
  school: string; major: string; degree: string; startDate: string; endDate: string
}[] }

export async function reviewTemplate(page: Page, filename: string, profile: Profile) {
  await page.getByRole('listitem').filter({ hasText: filename }).getByRole('link').click()
  const templateId = new URL(page.url()).searchParams.get('template')
  if (!templateId) throw new Error('The selected review link must identify its template.')
  const fields: Record<string, string> = {
    姓名: profile.name, 手机: profile.phone ?? '13800138000', 邮箱: profile.email ?? 'synthetic@example.test',
  }
  const school = profile.education?.[0]
  if (school) {
    if (!await page.getByLabel('学校', { exact: true }).count())
      await page.getByRole('button', { name: '添加教育经历' }).click()
    Object.assign(fields, {
      学校: school.school, 专业: school.major, 学历: school.degree, 入学时间: school.startDate, 毕业时间: school.endDate,
    })
  }
  for (const [label, value] of Object.entries(fields))
    await page.getByLabel(label, { exact: true }).first().fill(value)
  await page.getByRole('button', { name: '确认并保存', exact: true }).click()
  await expect(page.getByRole('region', { name: '我的模板' }).getByRole('status')).toHaveText('已保存核对后的投递资料。')
  return templateId
}

export async function addReviewedTemplate(page: Page, filename: string, profile: Profile) {
  await uploadTemplate(page, filename)
  return reviewTemplate(page, filename, profile)
}
