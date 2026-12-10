import { test, expect } from '@playwright/test'
import path from 'node:path'

const projectRoot = path
  .resolve(import.meta.dirname, '../../..')
  .replaceAll('\\', '/')
const apiUrl = `/@fs/${projectRoot}/ai-resume-optimization/src/api/resume.ts`
const typeUrl = `/@fs/${projectRoot}/ai-resume-optimization/src/types/resume.ts`
const storeUrl = `/@fs/${projectRoot}/ai-resume-optimization/src/store/resumeStore.ts`

test('本机简历事务保留版本冲突，并按用户隔离集合', async ({
  page,
  context,
}) => {
  await page.goto('/workspace/greetings')
  const second = await context.newPage()
  await second.goto('/workspace/greetings')
  const revision = await page.evaluate(
    async (apiUrl) =>
      (await import(apiUrl))
        .getResumesAPI()
        .then((snapshot: any) => snapshot.revision),
    apiUrl,
  )
  const save = (target: typeof page, id: string) =>
    target.evaluate(
      async ({ apiUrl, typeUrl, revision, id }) => {
        const { saveResumesAPI, retainResumesAPI } = await import(apiUrl)
        const { DEFAULT_RESUME_DATA } = await import(typeUrl)
        try {
          const snapshot = await saveResumesAPI(
            {
              resumes: [
                {
                  ...DEFAULT_RESUME_DATA,
                  id,
                  title: id,
                  createdAt: new Date().toISOString(),
                  updatedAt: new Date().toISOString(),
                },
              ],
            },
            revision,
          )
          await retainResumesAPI([id], 'local-resume-preview')
          return { saved: true, revision: snapshot.revision }
        } catch (error: any) {
          return { saved: false, status: error.response?.status }
        }
      },
      { apiUrl, typeUrl, revision, id },
    )
  const result = await Promise.all([
    save(page, 'concurrent-a'),
    save(second, 'concurrent-b'),
  ])
  expect(result.filter((item) => item.saved)).toHaveLength(1)
  expect(result.find((item) => !item.saved)?.status).toBe(409)
  await page.reload()
  expect(
    await page.evaluate(
      async (apiUrl) =>
        (await import(apiUrl))
          .getResumesAPI()
          .then((snapshot: any) => snapshot.data.resumes.length),
      apiUrl,
    ),
  ).toBe(1)
  const other = await page.evaluate(async (apiUrl) => {
    localStorage.setItem('userId', 'synthetic-other-user')
    const snapshot = await (await import(apiUrl)).getResumesAPI()
    localStorage.setItem('userId', 'local-resume-preview')
    return snapshot
  }, apiUrl)
  expect(other).toEqual({ data: null, revision: 0 })
})

test('旧简历迁入后仅保留明确保存的版本，编辑器临时内容刷新后撤回', async ({
  page,
}) => {
  await page.goto('/workspace/greetings')
  await page.evaluate(
    async ({ apiUrl, typeUrl, storeUrl }) => {
      const { DEFAULT_RESUME_DATA } = await import(typeUrl)
      localStorage.setItem(
        'zhitu_resumes_local-resume-preview',
        JSON.stringify([
          {
            ...DEFAULT_RESUME_DATA,
            id: 'legacy-record',
            title: '旧简历',
            createdAt: '2026-11-01',
            updatedAt: '2026-11-01',
          },
        ]),
      )
      await (await import(storeUrl)).flushResumes()
    },
    { apiUrl, typeUrl, storeUrl },
  )
  await page.reload()
  await page.evaluate(
    async ({ apiUrl, storeUrl }) => {
      await (await import(storeUrl)).flushResumes()
      const api = await import(apiUrl)
      const snapshot = await api.getResumesAPI()
      if (snapshot.data.resumes.length !== 1)
        throw new Error('Legacy resume did not migrate')
      const named = { ...snapshot.data.resumes[0], title: 'Agent 开发简历' }
      const updated = await api.saveResumesAPI(
        { resumes: [named] },
        snapshot.revision,
      )
      await api.retainResumesAPI([named.id], 'local-resume-preview')
      await api.saveResumesAPI(
        {
          resumes: [
            { ...named, title: '当前页面临时修改' },
            { ...named, id: 'temporary-record', title: '当前页面临时简历' },
          ],
        },
        updated.revision,
      )
    },
    { apiUrl, storeUrl },
  )
  await page.reload()
  const records = await page.evaluate(
    async (apiUrl) =>
      (await import(apiUrl))
        .getResumesAPI()
        .then((snapshot: any) => snapshot.data.resumes),
    apiUrl,
  )
  expect(
    records.map((resume: { id: string; title: string }) => ({
      id: resume.id,
      title: resume.title,
    })),
  ).toEqual([{ id: 'legacy-record', title: 'Agent 开发简历' }])
})
