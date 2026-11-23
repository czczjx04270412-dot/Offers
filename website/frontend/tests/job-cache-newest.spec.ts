import { chromium, expect, test, type Page } from '@playwright/test'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { applyJobDetails, initialFilters, normalizeJob } from '../../../ai-job-application/consumer/src/model'
import { compareJobTimeDescending, normalizeJobTime } from '../../../ai-job-application/consumer/src/jobTime'

async function installReader(page: Page, appliedPagination = false) {
  await page.addInitScript(appliedPagination => {
    const win = window as any
    win.cacheTestReads = []
    window.addEventListener('message', event => {
      const m = event.data
      if (m?.channel !== 'knowvia-jobs-request') return
      win.cacheTestReads.push(m)
      let data: any = {}
      let error = m.command === 'PREPARE' && m.payload.keyword === '失败查询' ? '合成首屏失败' : ''
      if (m.command === 'PING') data = { installed:true,browser_running:win.cacheTestConnected !== false,search_ready:true }
      if (m.command === 'PREPARE') data = { ready:true }
      if (m.command === 'FETCH_PAGE') data = { hasMore:false,jobs:[
        {encryptJobId:`cache-${m.payload.keyword === "缓存甲" ? "a" : "b"}-old`,jobName:`${m.payload.keyword}旧岗位`,brandName:'合成企业',salaryDesc:'30-40K',jobDegree:'本科',graduateYear:2027,applicationDeadline:'2027-06-30',publishTime:'2026-10-01 09:00:00'},
        {encryptJobId:`cache-${m.payload.keyword === "缓存甲" ? "a" : "b"}-new`,jobName:`${m.payload.keyword}新岗位`,brandName:'合成企业',salaryDesc:'10-20K',jobDegree:'本科',graduateYear:2027,applicationDeadline:'2027-06-30',publishTime:'2026-11-10 09:00:00'},
      ] }
      if (m.command === 'READ_BOSS_APPLICATIONS') data = { accountId: 'synthetic-account', jobIds: ['cache-a-old'] }
      if (appliedPagination && m.command === 'FETCH_PAGE') data = { hasMore: false, jobs: Array.from({ length: 22 }, (_, i) => ({
        encryptJobId: `archive-${i}`, jobName: `档案岗位 #${String(i).padStart(2, '0')}`, brandName: `企业${String(i).padStart(2, '0')}`,
        salaryDesc: `${80 - i}-${90 - i}K`, updated_at: new Date(Date.UTC(2026, 10, 25 - i)).toISOString(),
        graduateYear: 2027, applicationDeadline: '2027-06-30', postDescription: '合成详情',
      })) }
      if (appliedPagination && m.command === 'READ_BOSS_APPLICATIONS') data = {
        accountId: 'synthetic-account', jobIds: ['archive-0'],
        greetingJobIds: sessionStorage.getItem('synthetic-greeting-sent') ? ['archive-1'] : [],
      }
      if (appliedPagination && m.command === 'SEND_GREETING') {
        sessionStorage.setItem('synthetic-greeting-sent', '1')
        data = { state: 'sent', message: '合成发送成功' }
      }
      if (appliedPagination && m.command === 'READ_BOSS_APPLICATIONS' && (win.failAppliedRead
        || (!m.payload.cachedOnly && sessionStorage.getItem('synthetic-greeting-sent')))) error = '合成投递记录读取失败'
      if (m.command === 'FETCH_PAGE' && win.updateFixture) {
        if (m.payload.page === 1) data = { hasMore: true, jobs: [
          ...data.jobs.slice(0,1),
          {encryptJobId:'increment-new',jobName:'增量新发布',publishTime:new Date(Date.now()+1000).toISOString()},
          {encryptJobId:'increment-undated',jobName:'首次发现未披露时间'},
          {encryptJobId:'increment-old',jobName:'早于上次读取',publishTime:'2020-01-01'},
        ] }
        else if (!win.finishUpdate) {
          window.postMessage({channel:'knowvia-jobs-response',version:1,id:m.id,ok:false,error:'合成平台要求核对'},location.origin)
          return
        } else data.hasMore = true // Whole page overlaps older cached jobs.
      }
      window.postMessage({channel:'knowvia-jobs-response',version:1,id:m.id,ok:!error,data,error},location.origin)
    })
  }, appliedPagination)
}

async function search(page: Page, keyword: string) {
  await page.getByLabel('岗位或公司关键词').fill(keyword)
  await page.evaluate(() => { Math.random = () => 0 })
  await page.getByRole('button',{name:'搜索岗位',exact:true}).click()
}

test('新查询首屏失败保留已读岗位，刷新仍保留旧缓存', async ({page}) => {
  await installReader(page)
  await page.goto('/applications?source=boss')
  await search(page,'缓存甲')
  await expect(page.getByRole('table')).toContainText('缓存甲旧岗位')
  await search(page,'失败查询')
  await expect(page.getByText('读取未完成，可重试。当前显示上次搜索的岗位。',{exact:true})).toBeVisible()
  await expect(page.getByRole('table')).toContainText('缓存甲旧岗位')
  await page.reload()
  await expect(page.getByRole('table')).toContainText('缓存甲旧岗位')
  await search(page,'失败查询')
  await expect(page.getByRole('button',{name:'恢复本次搜索'})).toBeVisible()
  expect(await page.evaluate(()=>(window as any).cacheTestReads.filter((m:any)=>['PREPARE','FETCH_PAGE'].includes(m.command)))).toEqual([])
})

test('按条件恢复多个查询缓存，同条件搜索复用，显式读取最新才重新访问平台', async ({page}) => {
  await installReader(page)
  await page.goto('/applications?source=boss')
  await search(page,'缓存甲')
  await expect(page.getByRole('table')).toContainText('缓存甲旧岗位')
  await search(page,'缓存乙')
  await expect(page.getByRole('table')).toContainText('缓存乙旧岗位')
  await page.evaluate(()=>(window as any).cacheTestReads=[])
  await page.getByLabel('历史搜索').selectOption({ label:'缓存甲 · 全国' })
  await expect(page.getByRole('table')).toContainText('缓存甲旧岗位')
  expect(await page.evaluate(()=>(window as any).cacheTestReads.filter((m:any)=>['PREPARE','FETCH_PAGE'].includes(m.command)))).toEqual([])
  await page.getByRole('button',{name:'读取最新',exact:true}).click()
  await expect.poll(()=>page.evaluate(()=>(window as any).cacheTestReads.filter((m:any)=>m.command==='FETCH_PAGE').length)).toBe(1)
})

test('增量更新合并旧结果，失败保留时间和页码，恢复只读中断页', async ({page}) => {
  test.setTimeout(60000)
  await installReader(page)
  await page.goto('/applications?source=boss')
  await page.getByLabel('岗位或公司关键词').fill('缓存甲')
  await page.evaluate(() => { Math.random = () => 0 })
  await search(page,'缓存甲')
  const table = page.getByRole('table')
  await expect(table).toContainText('缓存甲旧岗位')
  await expect(page.getByRole('button',{name:'停止读取'})).toHaveCount(0)
  const checkedAt = await page.locator('time').getAttribute('datetime')
  await page.evaluate(() => { (window as any).cacheTestReads=[]; (window as any).updateFixture=true })
  await page.getByRole('button',{name:'读取最新',exact:true}).click()
  await expect(table).toContainText('增量新发布')
  await expect(table).toContainText('首次发现未披露时间')
  await expect(table).not.toContainText('早于上次读取')
  await expect(page.getByRole('button',{name:'恢复读取',exact:true})).toBeVisible()
  const pages = () => page.evaluate(()=>(window as any).cacheTestReads.filter((m:any)=>m.command==='FETCH_PAGE').map((m:any)=>m.payload.page))
  expect(await pages()).toEqual([1,2])
  await expect(page.locator('time')).toHaveAttribute('datetime',checkedAt!)
  await page.reload()
  await expect(table).toContainText('缓存甲新岗位')
  await expect(table).toContainText('增量新发布')
  await page.evaluate(() => { Math.random=()=>0; (window as any).updateFixture=true; (window as any).finishUpdate=true })
  await search(page,'缓存甲')
  await expect(page.getByRole('button',{name:'恢复读取',exact:true})).toBeVisible()
  expect(await pages()).toEqual([])
  await page.getByRole('button',{name:'恢复读取',exact:true}).click()
  await expect(page.locator('time')).not.toHaveAttribute('datetime',checkedAt!)
  expect(await pages()).toEqual([2])
  await expect(table.locator('tbody tr')).toHaveCount(4)
})

test('仅确认投递的岗位常驻灰底且保留绿色岗位链接，移动端一致', async ({page}) => {
  await installReader(page)
  await page.goto('/applications?source=boss')
  await search(page,'缓存甲')
  const row = page.getByRole('row').filter({hasText:'缓存甲旧岗位'})
  const link = row.getByRole('link',{name:'已投递'})
  await expect(link).toHaveAttribute('href',/job_detail\/cache-a-old\.html/)
  await expect(link).toHaveCSS('color','rgb(22, 113, 67)')
  await expect(row).toHaveCSS('background-color','rgb(245, 247, 250)')
  await expect(page.getByRole('row').filter({hasText:'缓存甲新岗位'}).getByRole('link',{name:'前往 BOSS'})).toBeVisible()
  await page.setViewportSize({width:390,height:844})
  await expect(page.getByRole('article').filter({hasText:'缓存甲旧岗位'}).getByRole('link',{name:'已投递'})).toHaveAttribute('href',/cache-a-old\.html/)
})

test('正式投递和已发送招呼在所有排序下都排到最后页，成功回执即时更新', async ({ page }) => {
  await installReader(page, true)
  await page.goto('/applications?source=boss')
  await search(page, '档案岗位')
  const table = page.getByRole('table')
  await expect(table).toContainText('档案岗位 #01')
  await expect(table).not.toContainText('档案岗位 #00')
  await page.evaluate(async modulePath => {
    const { sendGreeting, greetingOwner } = await import(modulePath)
    ;(window as any).failAppliedRead = true
    const draft = { ownerId: greetingOwner(), resumeId: '', revision: '' }
    const target = { operationId: crypto.randomUUID(), job: { jobId: 'archive-1' } }
    const receipt = await sendGreeting(draft, target, '合成招呼', () => false, crypto.randomUUID())
    if (receipt?.state !== 'sent') throw new Error('Missing synthetic sent receipt')
    window.dispatchEvent(new Event('focus'))
  }, `/@fs/${path.resolve(import.meta.dirname, '../../..').replaceAll('\\', '/')}/ai-job-application/consumer/src/greetings.ts`)
  await expect(table).not.toContainText('档案岗位 #01')
  const ordering = page.getByLabel('岗位排序', { exact: true })
  for (const sort of ['salary_desc', 'newest', 'source', 'company']) {
    await ordering.selectOption(sort)
    await expect(table.locator('tbody tr')).toHaveCount(20)
    await expect(table).not.toContainText('档案岗位 #00')
    await expect(table).not.toContainText('档案岗位 #01')
    await page.getByRole('button', { name: '下一页', exact: true }).click()
    await expect(table.locator('tbody tr')).toHaveCount(2)
    await expect(table.getByRole('link', { name: '已投递', exact: true })).toHaveCount(2)
    await expect(table.getByRole('row').filter({ hasText: '档案岗位 #01' }).getByRole('link', { name: '已投递' }))
      .toHaveAttribute('href', /archive-1\.html/)
    await page.getByRole('button', { name: '上一页', exact: true }).click()
  }
  await page.reload()
  await page.getByRole('button', { name: '下一页', exact: true }).click()
  await expect(table.getByRole('link', { name: '已投递', exact: true })).toHaveCount(2)
})

test('最新排序使用岗位日期并保存选择，旧缓存没有日期仍可打开', async ({page}) => {
  await installReader(page)
  await page.goto('/applications?source=boss')
  await search(page,'缓存甲')
  await expect(page.getByRole('table')).toContainText('缓存甲旧岗位')
  await page.getByLabel('岗位排序',{exact:true}).selectOption('newest')
  await expect(page.getByRole('table').locator('tbody tr').first()).toContainText('缓存甲新岗位')
  await page.reload()
  await expect(page.getByLabel('岗位排序',{exact:true})).toHaveValue('newest')
  await expect(page.getByRole('table').locator('tbody tr').first()).toContainText('缓存甲新岗位')
  expect(await page.evaluate(()=>(window as any).cacheTestReads.filter((m:any)=>['PREPARE','FETCH_PAGE'].includes(m.command)))).toEqual([])
})

test('存储层阻止零条失败覆盖已有结果', async ({page}) => {
  await page.goto('/applications?source=boss')
  const job=normalizeJob({encryptJobId:'cache-legacy',jobName:'旧格式缓存岗位',graduateYear:2027,applicationDeadline:'2027-06-30'})!
  const saved={version:1,savedAt:new Date().toISOString(),query:{...initialFilters,keyword:'缓存'},jobs:[job],pending:[],seen:[job.id],sourceEnd:'source_end',
    run:{state:'done',message:'完成',found:1,raw_count:1,skipped_count:0,pages_read:1,next_page:2,stop_reason:'source_end'}}
  const result=await page.evaluate(async saved=>{
    const cache=await import('/@fs/D:/knownai/ai-job-application/consumer/src/jobCache.ts')
    await cache.saveJobCache(saved)
    await cache.saveJobCache({...saved,jobs:[],seen:[],sourceEnd:null,run:{...saved.run,state:'error',found:0,raw_count:0,pages_read:0,next_page:1,stop_reason:'error'}})
    return (await cache.loadJobCache())?.jobs.map((job:any)=>job.title)
  },saved)
  expect(result).toEqual(['旧格式缓存岗位'])
})

test('时间排序仅使用有效岗位日期，详情更新保留已有日期', () => {
  expect(normalizeJobTime('2026-11-10 09:30:00')).toBe('2026-11-10T01:30:00.000Z')
  expect(normalizeJobTime('2026年11月10日')).toBe('2026-11-09T16:00:00.000Z')
  expect(normalizeJobTime('2026-11-10T09:30:00+08:00')).toBe('2026-11-10T01:30:00.000Z')
  const timestamp=Date.parse('2026-11-10T01:30:00.000Z')
  expect(normalizeJobTime(timestamp)).toBe('2026-11-10T01:30:00.000Z')
  expect(normalizeJobTime(timestamp/1000)).toBe('2026-11-10T01:30:00.000Z')
  for (const value of ['', '未知', '刚刚活跃', '2026-02-30', '2026-11-10 99:00:00', 0]) expect(normalizeJobTime(value)).toBe('')
  const job=(id:string,dates:Record<string,unknown>)=>normalizeJob({encryptJobId:id,jobName:id,...dates})!
  const old=job('old',{publishTime:'2026-10-01'})
  const newest=job('newest',{publishTime:'2026-10-01',updateTime:'2026-11-10'})
  const recent=job('recent',{publishTime:'2026-11-01'})
  const unknown=job('unknown',{})
  expect([unknown,old,recent,newest].sort(compareJobTimeDescending).map(job=>job.id))
    .toEqual(['/job_detail/newest.html','/job_detail/recent.html','/job_detail/old.html','/job_detail/unknown.html'])
  expect(applyJobDetails(newest,{postDescription:'合成正文'})).toMatchObject({published_at:newest.published_at,updated_at:newest.updated_at})
})

test('旧版单槽缓存切换到新查询后仍能按原条件恢复', async ({page}) => {
  await page.goto('/applications?source=boss')
  const first=normalizeJob({encryptJobId:'legacy-a',jobName:'迁移前岗位',graduateYear:2027,applicationDeadline:'2027-06-30'})!
  const saved={version:1,savedAt:new Date(Date.now()-1000).toISOString(),query:{...initialFilters,keyword:'旧查询'},jobs:[first],pending:[],seen:[first.id],sourceEnd:'source_end',
    run:{state:'done',message:'完成',found:1,raw_count:1,skipped_count:0,pages_read:1,next_page:2,stop_reason:'source_end'}}
  const result=await page.evaluate(async saved=>{
    const db=await new Promise<IDBDatabase>((resolve,reject)=>{const q=indexedDB.open('knowvia-job-search',1);q.onupgradeneeded=()=>q.result.createObjectStore('searches');q.onsuccess=()=>resolve(q.result);q.onerror=()=>reject(q.error)})
    await new Promise<void>((resolve,reject)=>{const tx=db.transaction('searches','readwrite');tx.objectStore('searches').put(saved,'latest');tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error)})
    db.close()
    const cache=await import('/@fs/D:/knownai/ai-job-application/consumer/src/jobCache.ts')
    await cache.saveJobCache({...saved,savedAt:new Date().toISOString(),query:{...saved.query,keyword:'新查询'}})
    return (await cache.loadJobCache('boss',saved.query))?.jobs.map((job:any)=>job.title)
  },saved)
  expect(result).toEqual(['迁移前岗位'])
})

test('重用查询缓存时即使平台未连接也能展示，失败缓存不阻止重新搜索', async ({page}) => {
  await installReader(page)
  await page.goto('/applications?source=boss')
  await search(page,'缓存甲')
  await expect(page.getByRole('table')).toContainText('缓存甲旧岗位')
  await page.evaluate(() => {
    (window as any).cacheTestReads=[]
    ;(window as any).cacheTestConnected=false
  })
  await search(page,'缓存甲')
  await expect(page.getByRole('table')).toContainText('缓存甲旧岗位')
  expect(await page.evaluate(()=>(window as any).cacheTestReads.filter((m:any)=>['PREPARE','FETCH_PAGE'].includes(m.command)))).toEqual([])
})

test('关闭整个浏览器后同一用户目录恢复岗位与排序，无平台连接也能查看', async () => {
  test.setTimeout(60000)
  const profile=await mkdtemp(path.join(os.tmpdir(),'knowvia-cache-restart-'))
  let context=await chromium.launchPersistentContext(profile,{headless:true,channel:process.platform==='win32'?'msedge':'chromium'})
  try {
    const page=await context.newPage()
    await installReader(page)
    await page.goto('http://127.0.0.1:5197/applications?source=boss')
    await search(page,'缓存甲')
    await expect(page.getByRole('table')).toContainText('缓存甲旧岗位')
    await page.getByLabel('岗位排序',{exact:true}).selectOption('newest')
    await expect(page.getByRole('table').locator('tbody tr').first()).toContainText('缓存甲新岗位')
    await context.close()
    context=await chromium.launchPersistentContext(profile,{headless:true,channel:process.platform==='win32'?'msedge':'chromium'})
    const reopened=await context.newPage()
    await reopened.goto('http://127.0.0.1:5197/applications?source=boss')
    await expect(reopened.getByRole('table')).toContainText('缓存甲旧岗位')
    await expect(reopened.getByLabel('岗位排序',{exact:true})).toHaveValue('newest')
    await expect(reopened.getByRole('table').locator('tbody tr').first()).toContainText('缓存甲新岗位')
  } finally {
    await context.close()
    const resolved=path.resolve(profile)
    if(path.dirname(resolved)===path.resolve(os.tmpdir()) && path.basename(resolved).startsWith('knowvia-cache-restart-')) await rm(resolved,{recursive:true,force:true})
  }
})
