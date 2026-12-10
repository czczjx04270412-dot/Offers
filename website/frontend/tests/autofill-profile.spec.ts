import { expect, test } from '@playwright/test'
import path from 'node:path'
import { buildAutofillProfile } from '../src/app/jobAutofill'
import { DEFAULT_RESUME_DATA } from '../../../ai-resume-optimization/src/types/resume'

test('从导入简历投影最小表单字段，逐段保留可见教育与日期精度', () => {
  const resume = {
    ...structuredClone(DEFAULT_RESUME_DATA),
    sourceText: '原始全文',
    basic: {
      ...DEFAULT_RESUME_DATA.basic, name: ' 林小橙 ', phone: ' 13800138000 ', email: ' example@example.test ',
      age: ' 23 ', birthDate: ' 2002年11月 ', photo: 'private-photo',
    },
    education: [
      { id: 'undergrad', school: ' 测试大学 ', major: ' 金融学 ', degree: ' 本科 ', startDate: ' 2020 ', endDate: ' 2024-06 ' },
      { id: 'grad', school: '测试研究院', major: '', degree: '硕士', startDate: '2024年9月', endDate: '至今', visible: true },
      { id: 'hidden', school: '隐藏学校', visible: false },
    ],
  }
  const profile = buildAutofillProfile(resume)
  expect(profile).toEqual({
    name: '林小橙', phone: '13800138000', email: 'example@example.test', age: '23', birthDate: '2002年11月',
    education: [
      { id: 'undergrad', school: '测试大学', major: '金融学', degree: '本科', startDate: '2020', endDate: '2024-06' },
      { id: 'grad', school: '测试研究院', major: '', degree: '硕士', startDate: '2024年9月', endDate: '至今' },
    ],
  })
  profile.education[0].school = '已修改'
  expect(resume.education[0].school).toBe(' 测试大学 ')
})

test('可选模块关闭、缺少和部分解析均遵循最小字段语义', () => {
  const empty = { name: '', phone: '', email: '', age: '', birthDate: '', education: [] }
  const resume = { basic: { name: '测试姓名' }, education: [{ id: 'ed', school: '学校' }] }
  expect(buildAutofillProfile({})).toEqual(empty)
  expect(buildAutofillProfile({ ...resume, menuSections: [] })).toEqual(empty)
  expect(buildAutofillProfile({ ...resume, menuSections: [{ id: 'basic', enabled: true }] }))
    .toEqual({ ...empty, name: '测试姓名' })
  expect(buildAutofillProfile({ ...resume, menuSections: [{ id: 'education', enabled: true }] }))
    .toEqual({ ...empty, education: [{ id: 'ed', school: '学校', major: '', degree: '', startDate: '', endDate: '' }] })
})

test('并行核对拒绝过期草稿，切换账号后不显示或读取上一账号模板', async ({ page, context }, info) => {
  await context.route('**/api/applications/v1/**', route => route.fulfill({ json: { bindings: [], state: 'disconnected' } }))
  await page.goto('/workspace/resumes')
  await page.getByLabel('上传投递简历模板').setInputFiles(path.join(info.config.rootDir, 'fixtures/original-resume.docx'))
  const reviewLink = page.locator('li').filter({ hasText: 'original-resume.docx' }).getByRole('link')
  await reviewLink.click()
  await expect(page.getByLabel('姓名', { exact: true })).toBeVisible()
  const templateId = new URL(page.url()).searchParams.get('template')!
  const second = await context.newPage()
  await second.goto(page.url())
  await second.getByLabel('姓名', { exact: true }).fill('新版姓名')
  await second.getByRole('button', { name: '确认并保存' }).click()
  await expect(second.getByRole('status').filter({ hasText: '已保存核对后的投递资料。' })).toBeVisible()
  await page.getByLabel('姓名', { exact: true }).fill('过期姓名')
  await page.getByRole('button', { name: '确认并保存' }).click()
  await expect(page.getByRole('alert').filter({ hasText: '模板已更新' })).toBeVisible()
  // The preview always supplies one local user. Switch only this isolated test's Redux identity.
  const previousOwner = await page.evaluate(async () => {
    const storePath = '/src/shared/store/index.ts'
    const { default: store } = await import(storePath)
    const before = store.getState()
    store.replaceReducer(() => ({ ...before, user: { userId: 'synthetic-other-owner' } }))
    return before.user.userId as string
  })
  await expect(page.getByText('当前账号下找不到这个模板，请从列表中重新选择。')).toBeVisible()
  const attempt = await page.evaluate(async (id) => {
    const providerPath = '/@fs/D:/knownai/ai-job-application/consumer/src/autofillProfiles.ts'
    const provider = (await import(providerPath)).autofillProfiles()
    let error = ''
    try { provider.read(id) } catch (cause) { error = (cause as Error).message }
    return { choices: provider.choices(), error }
  }, templateId)
  expect(attempt.choices).toEqual({ ownerId: 'synthetic-other-owner', resumes: [], activeId: null })
  expect(attempt.error).toContain('不存在')
  expect(previousOwner).toBe('local-resume-preview')
  await page.reload()
  await expect(page.getByLabel('姓名', { exact: true })).toHaveValue('新版姓名')
})
