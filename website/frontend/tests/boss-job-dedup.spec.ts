import { expect, test, type Page } from '@playwright/test'

async function setup(page: Page) {
  await page.addInitScript(() => {
    const state = { detailIds: [] as string[], writtenIds: [] as string[], fail: '', closed: '', abortWriteId: '', holdDetail: false }
    Object.assign(window, { dedupTest: state })
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (value, key) {
      const request = put.call(this, value, key)
      if (Array.isArray(key) && key[0] === 'boss-completed-job') {
        this.transaction.addEventListener('complete', () => state.writtenIds.push(String(key[1])))
        if (key[1] === state.abortWriteId) this.transaction.abort()
      }
      return request
    }
    window.addEventListener('message', async event => {
      const req = event.data
      if (req?.channel !== 'knowvia-jobs-request') return
      let data: unknown = {}, error = ''
      if (req.command === 'PING') data = { installed: true, version: '0.13.19', background_read: true }
      if (req.command === 'FETCH_PAGE') {
        const ids = req.payload.keyword === 'Agent开发' ? ['a'] : ['a', 'b']
        data = { hasMore: false, jobs: ids.map(id => ({
          encryptJobId: id, jobName: '开发岗 ' + id, brandName: '同一家测试企业',
          securityId: req.payload.keyword + '-' + id,
        })) }
      }
      if (req.command === 'FETCH_DETAIL') {
        const id = req.payload.jobId as string
        state.detailIds.push(id)
        if (state.holdDetail) await new Promise(resolve => window.addEventListener('releaseDetail', resolve, { once: true }))
        if (id === state.fail) error = '合成详情读取失败'
        data = id === state.closed ? { jobClosed: true }
          : { postDescription: '负责开发 Agent 的工具调用模块。岗位 ' + id, graduateYear: 2027, applicationDeadline: '2027-06-30' }
      }
      window.postMessage({ channel: 'knowvia-jobs-response', version: 1, id: req.id, ok: !error, error, data }, location.origin)
    })
  })
  await page.goto('/applications?source=boss')
}

async function search(page: Page, word: string, expected = word === 'Agent开发' ? 1 : 2) {
  await page.getByLabel('岗位或公司关键词').fill(word)
  await page.evaluate(() => { Math.random = () => 0 })
  await page.getByRole('button', { name: '搜索岗位', exact: true }).click()
  await expect(page.locator('tbody tr')).toHaveCount(expected)
  await expect.poll(() => page.evaluate(keyword => {
    const log = JSON.parse(localStorage.getItem('knowvia-job-reader-log') || '[]')
    return log.some((row: any) => row.event === 'read_finished' && row.attemptedKeyword === keyword)
  }, word)).toBe(true)
}
const activity = (page: Page) => page.evaluate(() => (window as any).dedupTest)

test('跨关键词和日期，同公司已收录 A 只复用，新编号 B 只处理一次', async ({ page }) => {
  await setup(page)
  await search(page, 'Agent开发')
  expect(await activity(page)).toMatchObject({ detailIds: ['a'], writtenIds: ['/job_detail/a.html'] })
  await page.reload()
  await page.clock.setFixedTime(new Date(Date.now() + 86400000))
  await search(page, '后端开发')
  expect(await activity(page)).toMatchObject({ detailIds: ['b'], writtenIds: ['/job_detail/b.html'] })
  await expect(page.getByRole('link', { name: '开发岗 a' })).toHaveAttribute('href', /securityId=/)
})

test('详情成功确认关闭后移除岗位，继续补全其它岗位并跨关键词保留关闭结论', async ({ page }) => {
  await setup(page)
  await page.evaluate(() => { (window as any).dedupTest.closed = 'a' })
  await search(page, '后端开发', 1)
  await expect(page.getByText('已确认 1 个职位关闭，已从岗位列表移除。')).toBeVisible()
  await expect(page.getByRole('link', { name: '开发岗 b' })).toBeVisible()
  expect(await activity(page)).toMatchObject({ detailIds: ['a', 'b'], writtenIds: ['/job_detail/b.html'] })
  await page.reload()
  await search(page, '服务端开发', 1)
  await expect(page.getByRole('link', { name: '开发岗 a' })).toHaveCount(0)
  expect((await activity(page)).detailIds).toEqual([])
})

test('失败岗位仍可处理，已成功的同公司岗位跳过；旧查询缓存可补建编号索引', async ({ page }) => {
  await setup(page)
  await page.evaluate(() => { (window as any).dedupTest.fail = 'b' })
  await search(page, '后端开发')
  expect(await activity(page)).toMatchObject({ detailIds: ['a', 'b'], writtenIds: ['/job_detail/a.html'] })
  await page.evaluate(() => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open('knowvia-job-search', 1)
    open.onsuccess = () => {
      const db = open.result, tx = db.transaction('searches', 'readwrite'), store = tx.objectStore('searches')
      store.delete('boss-completed-jobs-index-v1')
      store.delete(['boss-completed-job', '/job_detail/a.html'])
      tx.oncomplete = () => { db.close(); resolve() }
      tx.onabort = () => reject(tx.error)
    }
  }))
  await page.reload()
  await search(page, '服务端开发')
  expect((await activity(page)).detailIds).toEqual(['b'])
  expect((await activity(page)).writtenIds.sort()).toEqual(['/job_detail/a.html', '/job_detail/b.html'])
})

test('本地保存事务失败的岗位保留待处理，刷新后可单独收录', async ({ page }) => {
  await setup(page)
  await page.evaluate(() => { (window as any).dedupTest.abortWriteId = '/job_detail/b.html' })
  await search(page, '后端开发')
  expect(await activity(page)).toMatchObject({ detailIds: ['a', 'b'], writtenIds: ['/job_detail/a.html'] })
  await page.reload()
  await search(page, '服务端开发')
  expect(await activity(page)).toMatchObject({ detailIds: ['b'], writtenIds: ['/job_detail/b.html'] })
})

test('两个标签页同时遇到同一岗位，只发出一次详情请求并收录一次', async ({ page, context }) => {
  const second = await context.newPage()
  await Promise.all([setup(page), setup(second)])
  await page.evaluate(() => { (window as any).dedupTest.holdDetail = true })
  const firstSearch = search(page, 'Agent开发')
  await expect.poll(async () => (await activity(page)).detailIds).toEqual(['a'])
  const secondSearch = search(second, '后端开发')
  await expect(second.locator('tbody tr')).toHaveCount(2)
  await expect.poll(() => second.evaluate(async () =>
    (await navigator.locks.query()).pending?.some(lock => lock.name === 'knowvia:boss:detail:/job_detail/a.html')
  )).toBe(true)
  await page.evaluate(() => window.dispatchEvent(new Event('releaseDetail')))
  await Promise.all([firstSearch, secondSearch])
  expect(await activity(page)).toMatchObject({ detailIds: ['a'], writtenIds: ['/job_detail/a.html'] })
  expect(await activity(second)).toMatchObject({ detailIds: ['b'], writtenIds: ['/job_detail/b.html'] })
})
