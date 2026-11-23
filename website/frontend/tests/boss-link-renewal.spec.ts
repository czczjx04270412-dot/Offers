import { expect, test, type Page } from '@playwright/test'
import { expectReaderLog } from './read-job-diagnostics'

async function setup(page: Page) {
  await page.route('**/api/catalog/v1/jobs**', route => route.fulfill({ json: { items: [], total: 0, page: 1, pageSize: 20 } }))
  await page.addInitScript(() => {
    Math.random = () => 0
    const state = { fresh: false, denyRenewal: false, calls: [] as { command: string; page?: number; jobId?: string; securityId?: string }[] }
    Object.assign(window, { renewalTest: state })
    window.addEventListener('message', event => {
      const r = event.data
      if (r?.channel !== 'knowvia-jobs-request') return
      // Application receipts label cached rows independently of job list and detail reads.
      if (r.command !== 'READ_BOSS_APPLICATIONS') state.calls.push({ command: r.command, page: r.payload?.page, jobId: r.payload?.jobId, securityId: r.payload?.securityId })
      let data: unknown = {}, error = '', platformAccess: unknown
      if (r.command === 'PING') data = { installed: true, version: '0.13.9', background_read: true, browser_running: false }
      if (r.command === 'PREPARE') data = { ready: true }
      if (r.command === 'FETCH_PAGE') {
        if (state.denyRenewal) {
          error = 'BOSS 提示请求较频繁，已暂停读取，请稍后再恢复。'
          platformAccess = { state: 'rate_limited', httpStatus: 429 }
        } else data = { hasMore: false, jobs: (state.fresh ? ['first', 'second', 'new-only'] : ['first', 'second']).map(id => ({
          encryptJobId: id, securityId: `${id}-${state.fresh ? 'new' : 'old'}`, jobName: `Agent开发实习-${id}`,
          brandName: `合成企业-${id}`, cityName: '深圳', jobDegree: '本科', jobType: 4,
          ...(state.fresh ? { postDescription: '更新访问参数不应覆盖原岗位正文' } : {}),
        })) }
      }
      if (r.command === 'FETCH_DETAIL') {
        if (r.payload.securityId === 'second-old') {
          error = 'BOSS 暂时限制了访问，请打开平台查看提示，处理后恢复读取。'
          platformAccess = { state: 'verification_required', httpStatus: 200, businessCode: 37 }
        } else data = { postDescription: `已核对的原始正文-${r.payload.jobId}`, graduateYear: '2027', applicationDeadline: '2027-06-30' }
      }
      window.postMessage({ channel: 'knowvia-jobs-response', version: 1, id: r.id, ok: !error, data, error, platformAccess }, location.origin)
    })
  })
  await page.goto('/applications?source=boss')
  await page.getByLabel('岗位或公司关键词').fill('Agent开发实习')
  await page.getByRole('button', { name: '搜索岗位', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '请前往 BOSS 完成安全验证' })
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: '稍后处理' }).click()
  await expect(page.getByText('请在 BOSS 查看访问提示。', { exact: true })).toBeVisible()
  expect(await page.evaluate(() => (window as any).renewalTest.calls.filter((c: any) => c.command === 'FETCH_DETAIL')))
    .toEqual(expect.arrayContaining([expect.objectContaining({ securityId: 'first-old' }), expect.objectContaining({ securityId: 'second-old' })]))
}

async function cached(page: Page) {
  return page.evaluate(() => new Promise<any>((resolve, reject) => {
    const open = indexedDB.open('knowvia-job-search', 1)
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const db = open.result
      const read = db.transaction('searches', 'readonly').objectStore('searches').get('latest')
      read.onerror = () => { db.close(); reject(read.error) }
      read.onsuccess = () => { db.close(); resolve(read.result) }
    }
  }))
}

test('已到末页时续取临时链接，保留已读详情并合并新发现岗位', async ({ page }) => {
  await setup(page)
  await page.reload()
  await expect(page.getByRole('table').locator('tbody tr')).toHaveCount(2)
  expect(await page.evaluate(() => (window as any).renewalTest.calls.filter((c: any) => c.command !== 'PING'))).toHaveLength(0)
  await page.evaluate(() => { (window as any).renewalTest.fresh = true })
  await page.getByRole('button', { name: '恢复读取', exact: true }).click()
  await expectReaderLog(page, { details: { complete: 3, unread: 0 } })
  await expect(page.getByRole('table').locator('tbody tr')).toHaveCount(3)
  await expect(page.getByRole('table')).toContainText('new-only')
  const calls = await page.evaluate(() => (window as any).renewalTest.calls.filter((c: any) => c.command !== 'PING'))
  expect(calls.map((c: any) => c.command)).toEqual(['PREPARE', 'FETCH_PAGE', 'FETCH_DETAIL', 'FETCH_DETAIL'])
  expect(calls[1].page).toBe(1)
  expect(calls.slice(2)).toEqual(expect.arrayContaining([expect.objectContaining({ jobId: 'second', securityId: 'second-new' })]))
  const saved = await cached(page)
  expect(saved.run).toMatchObject({ state: 'done', raw_count: 2, recovered_count: 1, found: 3, pages_read: 1, next_page: 2 })
  expect(saved.seen).toHaveLength(3)
  expect(saved.jobs.find((j: any) => j.id.includes('first'))).toMatchObject({
    description: '已核对的原始正文-first', detail_security_id: 'first-new', detail_state: 'complete',
  })
  await page.reload()
  await expectReaderLog(page, { event: 'cache_restored', details: { complete: 3, unread: 0 } })
  expect(await page.evaluate(() => (window as any).renewalTest.calls.filter((c: any) => c.command !== 'PING'))).toHaveLength(0)
})

test('BOSS续取链接被拒绝时停止，不用旧访问参数重试详情或清空缓存', async ({ page }) => {
  await setup(page)
  const previous = await cached(page)
  await page.evaluate(() => { (window as any).renewalTest.denyRenewal = true; (window as any).renewalTest.calls.length = 0 })
  await page.getByRole('button', { name: '恢复读取', exact: true }).click()
  await expect(page.getByText('请求较频繁，请稍后恢复读取。', { exact: true })).toBeVisible()
  const calls = await page.evaluate(() => (window as any).renewalTest.calls.filter((c: any) => c.command !== 'PING'))
  expect(calls.map((c: any) => c.command)).toEqual(['FETCH_PAGE'])
  const saved = await cached(page)
  expect(saved.jobs).toEqual(previous.jobs)
  expect(saved.run).toMatchObject({ raw_count: 2, pages_read: 1, next_page: 2 })
})
