import { expect, test, type Page } from '@playwright/test'
import { expectCompletedDetails } from './read-job-diagnostics'
import type { CatalogJobDetail, CatalogJobSummary } from '../../../ai-job-application/catalog/contracts/search'
import { catalogApplication, catalogDate, catalogQuery, emptyCatalogFilters, matchesSessionJob, safeCatalogHref } from '../../../ai-job-application/consumer/src/catalogViewModel'
import { normalizeJob } from '../../../ai-job-application/consumer/src/model'

const firstId = '11111111-1111-4111-8111-111111111111'
const secondId = '22222222-2222-4222-8222-222222222222'
const summary: CatalogJobSummary = {
  id: firstId, sourceId: 'synthetic-enterprise', sourceKind: 'enterprise', company: '合成官网公司', title: '官网产品经理',
  employmentType: 'unknown', recruitmentChannel: 'social', locationRaw: '深圳', cityCodes: ['440300'], educationRaw: null,
  minimumDegree: null, salaryRaw: null, salary: null, publishedAt: null, deadlineAt: null,
  sourceUpdatedAt: { raw: '2026年11月8日', value: '2026-11-08', precision: 'day', timezone: null },
  recruitmentStatus: 'open', lastVerifiedAt: '2026-11-09T00:00:00Z',
}
const detail: CatalogJobDetail = {
  ...summary, sourceJobId: 'official-123', responsibilities: '产品需求分析\n<script>window.catalogInjected = true</script>',
  requirements: '熟悉产品设计。\n<img src=x onerror="window.catalogInjected = true">', applicationInstructions: null,
  sourceUrl: 'https://careers.example.test/jobs', detailUrl: 'https://careers.example.test/jobdesc.html?postId=official-123&lang=zh-cn',
  applyUrl: null, applicationMethod: 'unknown',
}
async function fixture(page: Page, options: { total?: number; detail?: CatalogJobDetail } = {}) {
  const requests: URL[] = []
  await page.addInitScript(() => {
    const win = window as unknown as { bossCommands: string[] }
    win.bossCommands = []
    window.addEventListener('message', event => { if (event.data?.channel === 'knowvia-jobs-request') win.bossCommands.push(event.data.command) })
  })
  await page.route('**/api/catalog/v1/jobs**', async route => {
    const url = new URL(route.request().url())
    if (url.pathname.endsWith('/jobs')) {
      requests.push(url)
      const pageNo = Number(url.searchParams.get('page'))
      await route.fulfill({ json: { items: [{ ...summary, ...(pageNo === 2 ? { id: secondId, title: '第二页官网岗位' } : {}) }], total: options.total ?? 1, page: pageNo, pageSize: 20 } })
    } else await route.fulfill({ json: { item: { ...(options.detail ?? detail), id: url.pathname.split('/').pop() } } })
  })
  return requests
}
const bossCommands = (page: Page) => page.evaluate(() => (window as unknown as { bossCommands: string[] }).bossCommands)

test('默认勾选全部，未读取平台时直接查询数据库且没有浏览器命令', async ({ page }) => {
  const requests = await fixture(page)
  await page.goto('/applications')
  await expect(page.getByRole('button', { name:'全部', exact:true })).toHaveAttribute('aria-pressed','true')
  await expect(page.getByRole('table')).toContainText('官网产品经理')
  await expect(page.getByText('找到 1 个岗位 · 数据库 1 个 · 本次 BOSS 读取 0 个')).toBeVisible()
  expect(Object.fromEntries(requests[0].searchParams)).toEqual({page:'1',pageSize:'20'})
  await page.getByLabel('岗位或公司关键词').fill('产品')
  await page.getByRole('button', { name:'搜索岗位',exact:true }).click()
  await page.getByLabel('工作城市').selectOption('440300')
  await expect.poll(()=>requests.at(-1)!.searchParams.get('city')).toBe('440300')
  expect(requests.at(-1)!.searchParams.get('q')).toBe('产品')
  expect(await bossCommands(page)).toEqual([])
  await page.setViewportSize({width:390,height:844})
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true)
  await page.screenshot({path:test.info().outputPath('all-sources-mobile.png'),fullPage:true})
})

test('全部、企业官网和人社按数据库来源检索，保留城市与关键词且重置页码', async ({ page }) => {
  const requests = await fixture(page,{total:21})
  await page.goto('/applications')
  await page.getByLabel('岗位或公司关键词').fill('产品')
  await page.getByLabel('工作城市').selectOption('440300')
  await page.getByRole('button',{name:'下一页',exact:true}).click()
  await expect(page.getByText('结果页 2 / 2')).toBeVisible()
  await page.getByRole('button',{name:'企业官网',exact:true}).click()
  await expect.poll(()=>Object.fromEntries(requests.at(-1)!.searchParams)).toEqual({q:'产品',city:'440300',sourceKind:'enterprise',page:'1',pageSize:'20'})
  await page.getByRole('button',{name:'人社',exact:true}).click()
  await expect.poll(()=>requests.at(-1)!.searchParams.get('sourceKind')).toBe('announcement')
  await page.getByRole('button',{name:'全部',exact:true}).click()
  await expect.poll(()=>requests.at(-1)!.searchParams.has('sourceKind')).toBe(false)
  await expect(page.getByLabel('岗位或公司关键词')).toHaveValue('产品')
  expect(await bossCommands(page)).toEqual([])
})

test('全部合并已读取BOSS岗位，数据库优先分页，统一筛选且不重新采集', async ({ page }) => {
  await fixture(page); await controlledBoss(page,'detail')
  await page.goto('/applications?source=boss')
  await page.evaluate(()=>(window as unknown as {releaseBoss:()=>void}).releaseBoss())
  await page.getByLabel('岗位或公司关键词').fill('产品')
  await page.getByLabel('读取页数',{exact:true}).selectOption('1')
  await page.getByRole('button',{name:'搜索岗位',exact:true}).click()
  await expectCompletedDetails(page, 2)
  await page.route('**/api/catalog/v1/jobs?**',route=>{
    const url=new URL(route.request().url()), pageNo=Number(url.searchParams.get('page'))
    const all = Array.from({length:21},(_,index)=>({...summary,id:`${(index+1).toString(16).padStart(8,'0')}-1111-4111-8111-111111111111`,title:`数据库岗位${index+1}`}))
    const jobs = url.searchParams.get('q') ? [] : all
    return route.fulfill({json:{items:jobs.slice((pageNo-1)*20,pageNo*20),total:jobs.length,page:pageNo,pageSize:20}})
  })
  await page.getByRole('button',{name:'全部',exact:true}).click()
  await expect(page.getByText('找到 23 个岗位 · 数据库 21 个 · 本次 BOSS 读取 2 个')).toBeVisible()
  await expect(page.getByRole('table').locator('tbody tr')).toHaveCount(20)
  await expect(page.getByRole('table')).not.toContainText('保留的BOSS岗位')
  const before=await bossCommands(page)
  await page.getByRole('button',{name:'下一页',exact:true}).click()
  await expect(page.getByRole('table').locator('tbody tr')).toHaveCount(3)
  await expect(page.getByRole('table')).toContainText('数据库岗位21')
  await expect(page.getByRole('table')).toContainText('保留的BOSS岗位1')
  await expect(page.getByRole('link',{name:'前往 BOSS',exact:true}).first()).toHaveAttribute('href',/job_detail\/held-1\.html/)
  await page.getByLabel('岗位或公司关键词').fill('保留')
  await page.getByRole('button',{name:'搜索岗位',exact:true}).click()
  await expect(page.getByRole('table').locator('tbody tr')).toHaveCount(2)
  await page.getByLabel('工作城市').selectOption('440300')
  await page.getByRole('combobox',{name:'学历要求',exact:true}).selectOption('bachelor')
  await expect(page.getByRole('table').locator('tbody tr')).toHaveCount(2)
  await page.route('**/api/catalog/v1/jobs?**',route=>route.fulfill({status:503,json:{error:{code:'CATALOG_UNAVAILABLE'}}}))
  await page.getByRole('button',{name:'搜索岗位',exact:true}).click()
  await expect(page.getByRole('alert')).toBeVisible()
  await expect(page.getByRole('table').locator('tbody tr')).toHaveCount(2)
  await expect(page.getByText('数据库查询尚未完成',{exact:false})).toBeVisible()
  expect(await bossCommands(page)).toEqual(before)
})

test('BOSS缓存筛选只采用明确字段，未知用工类型不冒充全职',()=>{
  const job=normalizeJob({encryptJobId:'filter-fixture',jobName:'产品研发',brandName:'合成公司',cityName:'深圳',jobDegree:'本科及以上',jobType:4})!
  expect(matchesSessionJob(job,{...emptyCatalogFilters,q:'合成公司',city:'440300',degree:'bachelor',employmentType:'internship'})).toBe(true)
  expect(matchesSessionJob(job,{...emptyCatalogFilters,degree:'master'})).toBe(false)
  expect(matchesSessionJob(job,{...emptyCatalogFilters,employmentType:'full_time'})).toBe(false)
  expect(matchesSessionJob(job,{...emptyCatalogFilters,recruitmentChannel:'campus'})).toBe(false)
  expect(matchesSessionJob({...job, industry:'银行'},{...emptyCatalogFilters,industry:'金融'})).toBe(true)
  expect(matchesSessionJob({...job, industry:'软件与信息技术'},{...emptyCatalogFilters,industry:'互联网'})).toBe(true)
  expect(matchesSessionJob({...job, industry:''},{...emptyCatalogFilters,industry:'金融'})).toBe(false)
  expect(catalogQuery({...emptyCatalogFilters,industry:'金融',q:'产品经理'},1,'all').industry?.split(',')).toContain('银行')
})

test('读取新平台岗位前先连接，全部查询不代替平台登录',async({page})=>{
  await fixture(page)
  await page.addInitScript(()=>{
    let connected=false
    window.addEventListener('message',event=>{
      const message=event.data
      if(message?.channel!=='knowvia-jobs-request')return
      if(message.command==='OPEN_BOSS')connected=true
      const data=message.command==='PING'?{installed:true,browser_running:connected,version:'0.4.6'}
        :message.command==='FETCH_PAGE'?{jobs:[],hasMore:false}:{message:'已打开合成BOSS搜索页'}
      setTimeout(()=>window.postMessage({channel:'knowvia-jobs-response',version:1,id:message.id,ok:true,data},location.origin),5)
    })
  })
  await page.goto('/applications')
  await expect(page.getByRole('table')).toBeVisible()
  expect(await bossCommands(page)).toEqual([])
  await page.getByRole('button',{name:'BOSS直聘',exact:true}).click()
  await page.getByLabel('岗位或公司关键词').fill('产品')
  await page.getByRole('button',{name:'搜索岗位',exact:true}).click()
  await expect(page.getByRole('alert')).toContainText('请先点击“连接 BOSS”')
  expect(await bossCommands(page)).not.toContain('PREPARE')
  await page.getByRole('button',{name:'连接 BOSS',exact:true}).click()
  await expect(page.getByText('当前浏览器已连接',{exact:true})).toBeVisible()
  await page.getByRole('button',{name:'搜索岗位',exact:true}).click()
  await expect.poll(()=>bossCommands(page)).toContain('FETCH_PAGE')
})

test('官网岗位直接跳转准确链接，学历和缺失字段使用统一展示', async ({ page }) => {
  await fixture(page, { detail: { ...detail, educationRaw: '计算机相关专业，本科及以上学历。', minimumDegree: 'bachelor' } })
  await page.goto('/applications?source=catalog')
  await expect(page.getByRole('table')).toContainText('官网产品经理')
  await expect(page.getByText('当前已收录岗位中找到 1 个岗位')).toBeVisible()
  await expect(page.getByRole('button', { name: '连接 BOSS', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '人社', exact: true })).toBeEnabled()
  const cells = page.getByRole('table').locator('tbody tr').first().locator('td')
  await expect(cells.nth(7)).toHaveText('未知'); await expect(cells.nth(8)).toHaveText('未知')
  const link = page.getByRole('table').getByRole('link', { name: '前往官网', exact: true })
  await expect(link).toHaveAttribute('href', detail.detailUrl!)
  await expect(link).toHaveAttribute('target', '_blank'); await expect(link).toHaveAttribute('rel', 'noopener noreferrer')
  await expect(page.getByRole('button', { name: '查看详情' })).toHaveCount(0)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.locator('body')).not.toContainText('window.catalogInjected')
  await page.context().route('https://careers.example.test/**', route => route.fulfill({ contentType: 'text/html', body: '<title>合成官网岗位</title>' }))
  const popupPromise = page.waitForEvent('popup'); await link.click(); const popup = await popupPromise
  await expect(popup).toHaveURL(detail.detailUrl!); await popup.close()
  expect(await bossCommands(page)).toEqual([])
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.getByRole('article')).toBeVisible()
  await expect(page.getByRole('article').getByRole('link', { name: '前往官网', exact: true })).toHaveAttribute('href', detail.detailUrl!)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('日期仍保留原始精度，合法时间戳可格式化展示', () => {
  const publishedAt = { raw: '1778586427289', value: '2026-05-12T11:47:07Z', precision: 'second', timezone: 'UTC' } as const
  expect(catalogDate(publishedAt)).toBe('2026-05-12')
  expect(catalogDate({ ...publishedAt, value: '2026-02-30T11:47:07Z' })).toBe(publishedAt.raw)
  expect(catalogDate({ raw: '2026年11月8日', value: '2026-11-08', precision: 'day', timezone: null })).toBe('2026年11月8日')
})

test('官网筛选使用六位行政码、独立用工和招聘渠道，分页与条件保持一致', async ({ page }) => {
  const requests = await fixture(page, { total: 21 })
  await page.goto('/applications?source=catalog')
  await expect(page.getByRole('table')).toBeVisible()
  await page.getByLabel('岗位或公司关键词').fill('AI 产品')
  await page.getByRole('button', { name: '搜索岗位', exact: true }).click()
  await expect(page.getByText('当前查询：', { exact: false })).toContainText('AI 产品')
  await page.getByLabel('工作城市').selectOption('440300')
  await page.getByRole('combobox', { name: '学历要求', exact: true }).selectOption('master')
  await page.getByRole('combobox', { name: '用工类型', exact: true }).selectOption('full_time')
  await page.getByRole('combobox', { name: '招聘渠道', exact: true }).selectOption('social')
  await expect(page.getByRole('button', { name: '下一页', exact: true })).toBeEnabled()
  await page.getByRole('button', { name: '下一页', exact: true }).click()
  await expect(page.getByRole('table')).toContainText('第二页官网岗位')
  const last = requests.filter(url => url.pathname.endsWith('/jobs')).at(-1)!
  expect(Object.fromEntries(last.searchParams)).toEqual({ q: 'AI 产品', city: '440300', degree: 'master', employmentType: 'full_time', recruitmentChannel: 'social', sourceKind: 'enterprise', page: '2', pageSize: '20' })
  await page.getByRole('combobox', { name: '学历要求', exact: true }).selectOption('unknown')
  await expect(page.getByText('结果页 1 / 2')).toBeVisible()
  expect(requests.at(-1)!.searchParams.get('degree')).toBe('unknown')
  await page.getByRole('button', { name: '清除条件', exact: true }).click()
  await expect.poll(() => Object.fromEntries(requests.at(-1)!.searchParams)).toEqual({ sourceKind: 'enterprise', page: '1', pageSize: '20' })
  await expect(page.getByRole('combobox', { name: '行业', exact: true })).toBeEnabled()
  await expect(page.getByRole('combobox', { name: '岗位排序', exact: true })).toHaveCount(0)
  expect(await bossCommands(page)).toEqual([])
})

test('直辖市及补充城市按采集端规范行政码查询对应岗位', async ({ page }) => {
  await fixture(page)
  const cities = [['北京', '110000'], ['上海', '310000'], ['天津', '120000'], ['重庆', '500000'], ['长沙', '430100'], ['合肥', '340100'], ['厦门', '350200']] as const
  const queries: string[] = []
  await page.route('**/api/catalog/v1/jobs?**', route => {
    const cityCode = new URL(route.request().url()).searchParams.get('city') || ''
    queries.push(cityCode)
    const match = cities.find(([, code]) => code === cityCode)
    return route.fulfill({ json: { items: match ? [{ ...summary, title: `${match[0]}专属岗位`, locationRaw: match[0], cityCodes: [match[1]] }] : [], total: match ? 1 : 0, page: 1, pageSize: 20 } })
  })
  await page.goto('/applications?source=catalog')
  for (const [city, code] of cities) {
    await page.getByLabel('工作城市').selectOption({ label: city })
    await expect(page.getByRole('table')).toContainText(`${city}专属岗位`)
    expect(queries.at(-1)).toBe(code)
  }
})

test('服务故障与成功空结果分开显示，重试不沿用旧总数', async ({ page }) => {
  await fixture(page)
  await page.goto('/applications?source=catalog'); await expect(page.getByRole('table')).toBeVisible()
  await page.route('**/api/catalog/v1/jobs?**', route => route.fulfill({ status: 503, json: { error: { code: 'CATALOG_UNAVAILABLE', message: 'private internal error' } } }))
  await page.getByRole('button', { name: '搜索岗位', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('官网岗位服务暂不可用')
  await expect(page.getByText('本次查询未完成', { exact: true })).toBeVisible()
  await expect(page.getByRole('table')).toHaveCount(0)
  await expect(page.locator('body')).not.toContainText('找到 0 个岗位')
  await expect(page.locator('body')).not.toContainText('找到 1 个岗位')
  await expect(page.locator('body')).not.toContainText('private internal error')
  await page.route('**/api/catalog/v1/jobs?**', route => route.fulfill({ json: { items: [], total: 0, page: 1, pageSize: 20 } }))
  await page.getByRole('button', { name: '重试查询' }).click()
  await expect(page.getByRole('heading', { name: '当前收录中没有符合条件的岗位' })).toBeVisible()
  await expect(page.getByText('当前已收录岗位中找到 0 个岗位')).toBeVisible()
})

test('新查询取消旧查询，迟到响应不能覆盖新条件的结果', async ({ page }) => {
  await fixture(page)
  let release!: () => void
  let entered!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  const started = new Promise<void>(resolve => { entered = resolve })
  let finished!: () => void
  const completed = new Promise<void>(resolve => { finished = resolve })
  await page.route('**/api/catalog/v1/jobs?**', async route => {
    const url = new URL(route.request().url()); const q = url.searchParams.get('q')
    if (q === '慢查询') { entered(); await held }
    try { await route.fulfill({ json: { items: [{ ...summary, title: q || summary.title }], total: 1, page: 1, pageSize: 20 } }) }
    catch { /* An aborted request has no browser recipient. */ }
    finally { if (q === '慢查询') finished() }
  })
  await page.goto('/applications?source=catalog'); await expect(page.getByRole('table')).toBeVisible()
  await page.getByLabel('岗位或公司关键词').fill('慢查询'); await page.getByRole('button', { name: '搜索岗位', exact: true }).click(); await started
  await page.getByLabel('岗位或公司关键词').fill('最新查询'); await page.getByRole('button', { name: '搜索岗位', exact: true }).click()
  await expect(page.getByRole('table')).toContainText('最新查询')
  release(); await completed
  await expect(page.getByRole('table')).toContainText('最新查询'); await expect(page.getByRole('table')).not.toContainText('慢查询')
})

test('岗位链接读取失败时保留职位行，公告只跳转已确认的原文链接', async ({ page }) => {
  await fixture(page)
  await page.route(`**/api/catalog/v1/jobs/${firstId}`, route => route.fulfill({ status: 404, json: { error: { code: 'JOB_NOT_FOUND' } } }))
  await page.goto('/applications?source=catalog')
  await expect(page.getByRole('table')).toContainText('官网产品经理')
  await expect(page.getByRole('table').locator('tbody tr td').last()).toHaveText('未知')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.route(`**/api/catalog/v1/jobs/${firstId}`, route => route.fulfill({ json: { item: { ...detail, sourceKind: 'announcement', applicationMethod: 'email', applicationInstructions: '请按公告发送材料至 example@example.test。' } } }))
  await page.getByRole('button', { name: '搜索岗位', exact: true }).click()
  await expect(page.getByRole('table').getByRole('link', { name: '前往公告', exact: true })).toHaveAttribute('href', detail.detailUrl!)
  await expect(page.locator('a[href^="mailto:"]')).toHaveCount(0)
})

test('明确申请表单直达申请页，危险协议和账号地址均不可点击', async ({ page }) => {
  const applyUrl = 'https://careers.example.test/apply?job=official-123&lang=zh-cn'
  await fixture(page, { detail: { ...detail, applicationMethod: 'web_form', applyUrl } })
  await page.goto('/applications?source=catalog')
  await expect(page.getByRole('table').getByRole('link', { name: '前往申请', exact: true })).toHaveAttribute('href', applyUrl)
  for (const url of ['javascript:alert(1)', 'http://careers.example.test/job/1', 'https://attacker@careers.example.test/job/1', 'data:text/html,test', '//careers.example.test/job/1']) expect(safeCatalogHref(url)).toBeUndefined()
  expect(catalogApplication({ ...detail, sourceKind: 'announcement', detailUrl: 'http://tj.cma.gov.cn/official-notice.html' })).toEqual({ label: '前往公告', href: 'http://tj.cma.gov.cn/official-notice.html' })
  for (const url of ['http://tj.cma.gov.cn.attacker.test/notice', 'http://user@tj.cma.gov.cn/notice', 'http://tj.cma.gov.cn:8080/notice']) expect(safeCatalogHref(url)).toBeUndefined()
  expect(catalogApplication({ ...detail, detailUrl: null })).toEqual({ label: '未知' })
  expect(catalogApplication({ ...detail, detailUrl: 'javascript:alert(1)' })).toEqual({ label: '未知' })
  for (const method of ['instructions', 'email', 'offline'] as const) expect(catalogApplication({ ...detail, applicationMethod: method, applicationInstructions: '报名原文' })).toEqual({ label: '前往官网', href: detail.detailUrl })
})

async function controlledBoss(page: Page, hold: 'ping' | 'detail') {
  await page.addInitScript(({ hold }) => {
    Math.random = () => 0
    const win = window as unknown as { bossCommands: string[]; releaseBoss: () => void }
    const waiting: (() => void)[] = []; let holding = true
    win.releaseBoss = () => { holding = false; waiting.splice(0).forEach(reply => reply()) }
    window.addEventListener('message', event => {
      const message = event.data
      if (message?.channel !== 'knowvia-jobs-request') return
      let data: unknown = {}
      if (message.command === 'PING') data = { installed: true, browser_running: true, version: '0.4.0' }
      if (message.command === 'OPEN_BOSS') data = { message: '已连接合成 BOSS' }
      if (message.command === 'PREPARE') data = { ready: true }
      if (message.command === 'FETCH_PAGE') data = { hasMore: true, jobs: [1, 2].map(n => ({ encryptJobId: `held-${n}`, jobName: `保留的BOSS岗位${n}`, brandName: '合成BOSS公司', cityName: '深圳', jobDegree: '本科', salaryDesc: '10-20K', jobExperience: '3-5年', securityId: `synthetic-${n}`, brandIndustry: n === 1 ? '银行' : '计算机软件' })) }
      if (message.command === 'FETCH_DETAIL') data = { postDescription: '已读取的完整要求' }
      const reply = () => window.postMessage({ channel: 'knowvia-jobs-response', version: 1, id: message.id, ok: true, data }, location.origin)
      if (holding && message.command === (hold === 'ping' ? 'PING' : 'FETCH_DETAIL')) waiting.push(reply)
      else setTimeout(reply, 5)
    })
  }, { hold })
}

test('连接中切到官网不会继续OPEN_BOSS，官网停留期间无BOSS轮询', async ({ page }) => {
  await fixture(page); await controlledBoss(page, 'ping')
  await page.goto('/applications?source=boss')
  await page.getByRole('button', { name: '连接 BOSS', exact: true }).click()
  await expect.poll(() => bossCommands(page)).toContain('PING')
  await page.getByRole('button', { name: '企业官网', exact: true }).click()
  await expect(page).toHaveURL(/source=catalog/); await expect(page.getByRole('table')).toContainText('官网产品经理')
  const before = await bossCommands(page)
  await page.evaluate(() => (window as unknown as { releaseBoss: () => void }).releaseBoss())
  // Observe beyond the previous 7-second idle polling interval.
  await page.waitForTimeout(7500)
  expect(await bossCommands(page)).toEqual(before)
  expect(before).not.toContain('OPEN_BOSS')
})

test('读取中切换取消后继详情和页队列，回到BOSS可恢复且保留内存岗位', async ({ page }) => {
  await fixture(page); await controlledBoss(page, 'detail')
  await page.goto('/applications?source=boss')
  await page.getByLabel('岗位或公司关键词').fill('产品经理')
  await page.getByLabel('读取页数', { exact: true }).selectOption('1')
  await page.getByRole('button', { name: '搜索岗位', exact: true }).click()
  await expect.poll(() => bossCommands(page)).toContain('FETCH_DETAIL')
  await expect(page.getByRole('table')).toContainText('保留的BOSS岗位1')
  await page.getByRole('button', { name: '企业官网', exact: true }).click()
  await expect(page.getByRole('table')).toContainText('官网产品经理')
  const before = await bossCommands(page)
  await page.evaluate(() => (window as unknown as { releaseBoss: () => void }).releaseBoss())
  await page.waitForTimeout(3500)
  expect(await bossCommands(page)).toEqual(before)
  await page.getByRole('button', { name: 'BOSS直聘', exact: true }).click()
  await expect(page.getByRole('table')).toContainText('保留的BOSS岗位1')
  await expect(page.getByRole('table')).toContainText('保留的BOSS岗位2')
  await expect(page.getByLabel('岗位或公司关键词')).toHaveValue('产品经理')
  await page.getByRole('button', { name: '继续读取', exact: true }).click()
  await expect.poll(async () => (await bossCommands(page)).filter(command => command === 'FETCH_DETAIL').length).toBeGreaterThan(1)
  await expectCompletedDetails(page, 2)
})

for (const source of ['catalog', 'all'] as const) {
  test(`${source} 行业与岗位方向联动检索，分页切换和清除使用一致条件`, async ({ page }) => {
    const requests = await fixture(page)
    const jobs: CatalogJobSummary[] = Array.from({ length: 23 }, (_, index) => ({ ...summary,
      id: `${(index + 1).toString(16).padStart(8, '0')}-1111-4111-8111-111111111111`,
      title: index < 21 ? `金融产品经理${index + 1}` : index === 21 ? '软件产品经理' : '金融软件开发',
      reviewedMetadata: { batchId: 'synthetic-filters', industry: index === 21 ? '软件与信息技术' : '金融',
        companyType: '未知', graduateYear: '未知', graduateStatus: '未知', graduateQuote: null, graduateSourceUrl: null },
    }))
    await page.route('**/api/catalog/v1/jobs?**', route => {
      const url = new URL(route.request().url())
      requests.push(url)
      const industries = url.searchParams.get('industry')?.split(',')
      const keyword = url.searchParams.get('q') || ''
      const matching = jobs.filter(job => (!industries || industries.includes(job.reviewedMetadata!.industry)) && job.title.includes(keyword))
      const pageNo = Number(url.searchParams.get('page'))
      return route.fulfill({ json: { items: matching.slice((pageNo - 1) * 20, pageNo * 20), total: matching.length, page: pageNo, pageSize: 20 } })
    })
    await page.goto(`/applications?source=${source}`)
    await expect(page.getByRole('table').locator('tbody tr')).toHaveCount(20)
    await page.getByRole('combobox', { name: '行业', exact: true }).selectOption('金融')
    await expect.poll(() => requests.at(-1)!.searchParams.get('industry')?.split(',')).toContain('银行')
    await page.getByRole('combobox', { name: '岗位方向', exact: true }).selectOption('产品经理')
    await expect(page.getByLabel('岗位或公司关键词')).toHaveValue('产品经理')
    await expect.poll(() => requests.at(-1)!.searchParams.get('q')).toBe('产品经理')
    await page.getByRole('button', { name: '下一页', exact: true }).click()
    await expect(page.getByRole('table').locator('tbody tr')).toHaveCount(1)
    await expect(page.getByRole('table')).toContainText('金融产品经理21')
    await page.getByRole('combobox', { name: '行业', exact: true }).selectOption('软件与信息技术')
    await expect(page.getByRole('table')).toContainText('软件产品经理')
    expect(requests.at(-1)!.searchParams.get('page')).toBe('1')
    expect(requests.at(-1)!.searchParams.get('q')).toBe('产品经理')
    expect(requests.at(-1)!.searchParams.get('sourceKind')).toBe(source === 'catalog' ? 'enterprise' : null)
    await page.getByRole('button', { name: '清除条件', exact: true }).click()
    await expect(page.getByRole('table').locator('tbody tr')).toHaveCount(20)
    expect(requests.at(-1)!.searchParams.has('industry')).toBe(false)
    expect(requests.at(-1)!.searchParams.has('q')).toBe(false)
    expect(await bossCommands(page)).toEqual([])
  })
}

test('全部来源按行业筛选已缓存的平台岗位，未知行业排除且不重新读取', async ({ page }) => {
  await fixture(page)
  await controlledBoss(page, 'detail')
  await page.goto('/applications?source=boss')
  await page.evaluate(() => (window as any).releaseBoss())
  await page.getByLabel('岗位或公司关键词').fill('产品')
  await page.getByLabel('读取页数', { exact: true }).selectOption('1')
  await page.getByRole('button', { name: '搜索岗位', exact: true }).click()
  await expectCompletedDetails(page, 2)
  await page.route('**/api/catalog/v1/jobs?**', route => route.fulfill({ json: { items: [], total: 0, page: 1, pageSize: 20 } }))
  await page.getByRole('button', { name: '全部', exact: true }).click()
  await expect(page.getByRole('table').locator('tbody tr')).toHaveCount(2)
  const before = (await bossCommands(page)).filter(command => command.startsWith('FETCH_'))
  await page.getByRole('combobox', { name: '行业', exact: true }).selectOption('金融')
  await expect(page.getByRole('table').locator('tbody tr')).toHaveCount(1)
  await expect(page.getByRole('table')).toContainText('保留的BOSS岗位1')
  await page.getByRole('combobox', { name: '行业', exact: true }).selectOption('互联网')
  await expect(page.getByRole('table')).toContainText('保留的BOSS岗位2')
  await page.getByRole('combobox', { name: '行业', exact: true }).selectOption('人工智能')
  await expect(page.getByText('当前收录中没有符合条件的岗位', { exact: true })).toBeVisible()
  expect((await bossCommands(page)).filter(command => command.startsWith('FETCH_'))).toEqual(before)
})
