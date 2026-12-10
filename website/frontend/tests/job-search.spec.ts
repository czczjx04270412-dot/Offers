import { expect, test, type Page } from '@playwright/test'
import { expectCompletedDetails, expectReaderLog } from './read-job-diagnostics'
import { classifyCompany, companyReferences } from '../../../ai-job-application/consumer/src/companies'
import { applyJobDetails, compareSalaryDescending, effectiveFilters, initialFilters, matchesJob, normalizeJob, jobLink, parseSalary, legacyBossKeyword } from '../../../ai-job-application/consumer/src/model'

const sample = { encryptJobId: 'synthetic-1', jobName: 'AI 产品实习生', brandName: '腾讯', salaryDesc: '200-300元/天',
  cityName: '深圳', jobDegree: '本科', jobExperience: '在校', brandIndustry: '互联网', securityId: 'synthetic-security', lid: 'synthetic-lid' }

async function mockExtension(page: Page, mode: 'normal' | 'blocked' | 'repeated' | 'duplicate-gap' | 'empty-unknown' | 'page-boundary' | 'slow' | 'detail-blocked' | 'detail-slow' | 'detail-warning' | 'detail-local-error' | 'metadata-pause' | 'legacy' | 'legacy-lost' | 'legacy-gone' | 'campus' | 'campus-page-blocked' | 'missing-link' | 'invalid-page' | 'invalid-later-page' | 'resume-list' | 'resume-detail' | 'dynamic' | 'dynamic-blocked' = 'normal', deterministicPacing = true) {
  await page.addInitScript(({ sample, mode, deterministicPacing }) => {
    if (deterministicPacing) Math.random = () => 0
    const win = window as unknown as { requests: { command: string; payload: Record<string, unknown> }[] }
    win.requests = []
    let opened = false
    let lostOnce = false
    let blockedOnce = false
    let searchReady = true
    window.addEventListener('message', event => {
      const message = event.data
      if (message?.channel !== 'knowvia-jobs-request') return
      if (mode === 'legacy') window.postMessage({ channel: 'knowvia-jobs-response', version: 1, id: message.id,
        ok: false, error: '扩展连接已断开，请刷新官网后重试。' }, location.origin)
      win.requests.push({ command: message.command, payload: message.payload })
      let data: unknown = {}, error = '', platformAccess: { state: string } | undefined
      if (message.command === 'PING') data = { installed: true, browser_running: opened, search_ready: searchReady, rendered_metadata: mode.startsWith('dynamic'), version: mode.startsWith('legacy') || mode === 'blocked' ? '0.3.0' : undefined }
      if (message.command === 'OPEN_BOSS') { opened = true; data = { message: '已在当前浏览器打开 BOSS。' } }
      if (message.command === 'PREPARE') { searchReady = true; data = { ready: true } }
      if (message.command === 'FETCH_DETAIL') {
        data = { jobType: 4, postDescription: '每周4天，可长期实习。' }
        if (mode === 'resume-list' || mode === 'resume-detail') data = { jobType: 4, graduateYear: 2027, applicationDeadline: '2027.06.30' }
        if (mode === 'resume-detail' && message.payload.jobId === 'resume-next' && !blockedOnce) {
          blockedOnce = true; searchReady = false; error = 'BOSS 提示当前访问环境异常（业务码 37），已暂停读取。'
          platformAccess = { state: 'verification_required' }
        }
        if (mode === 'resume-detail' && blockedOnce && !searchReady && !error) error = 'BOSS 搜索标签页已离开搜索页面。'
        if (mode === 'detail-blocked') {
          error = 'BOSS 暂未允许读取详情，请检查登录或验证提示。'
          platformAccess = { state: 'verification_required' }
        }
        if (mode === 'detail-warning' && message.payload.jobId === 'synthetic-1') {
          data = { jobType: 4, postDescription: '每周4天，可长期实习。', detailWarning: '岗位正文已读取，届数与截止时间所在的详情页未能读取。' }
        }
        if (mode === 'detail-local-error' && message.payload.jobId === 'synthetic-1') error = '该岗位详情与列表不一致。'
        if (mode === 'metadata-pause') data = { postDescription: '已取得正文', graduateYear: 2027,
          detailWarning: 'BOSS 提示请求较频繁，已暂停读取，请稍后再恢复。', detailAccess: { state: 'rate_limited', httpStatus: 429 } }
        if (mode === 'detail-slow') data = { jobType: 4, postDescription: '面向2027届。' }
        if (mode === 'dynamic-blocked') data = { jobType: 4, applicationDeadline: '2027.06.30' }
        if (mode === 'campus') data = message.payload.jobId === 'experienced'
          ? { jobType: 0, jobTypeName: '社招' }
          : { jobType: 0, postDescription: '面向2027届应届毕业生。' }
        if (mode === 'campus-page-blocked') data = { jobType: 0, graduateYear: '毕业时间：2027年', applicationDeadline: '2027.06.30' }
      }
      if (message.command === 'READ_METADATA') {
        data = { graduateYear: '毕业时间：2027年', applicationDeadline: '2027.06.30' }
        if (mode === 'dynamic-blocked') error = 'BOSS 详情转入其他页面，已暂停读取。'
      }
      if (message.command === 'FETCH_PAGE') {
        const pageNo = message.payload.page
        if (mode === 'blocked' && pageNo > 1) error = 'BOSS 暂未允许读取，请检查登录或验证提示。'
        data = { hasMore: pageNo < 3 || mode === 'repeated' || mode === 'page-boundary', jobs: pageNo === 1 || mode === 'repeated' || (mode === 'duplicate-gap' && pageNo === 2) ? [sample,
          { ...sample, encryptJobId: 'lower', jobName: '大专测试岗位', jobDegree: '大专' },
          { ...sample, encryptJobId: 'unknown', jobName: '未披露测试岗位', jobDegree: '' },
        ] : [{ ...sample, encryptJobId: `synthetic-${pageNo}`, jobName: `第${pageNo}页岗位` }] }
        if (mode === 'empty-unknown' && pageNo === 2 && !blockedOnce) {
          data = { hasMore: null, jobs: [] }
          blockedOnce = true
        }
        if (mode === 'resume-list' && pageNo === 3 && !blockedOnce) {
          blockedOnce = true; error = 'BOSS 提示当前访问环境异常（业务码 37），已暂停读取。'
        }
        if (mode === 'resume-detail') data = { hasMore: false, jobs: [sample, { ...sample, encryptJobId: 'resume-next', jobName: '中断后补全的岗位' }] }
        if (mode === 'detail-warning' && pageNo === 1) {
          (data as { jobs: unknown[] }).jobs.push({ ...sample, encryptJobId: 'same-page-next', jobName: '同页后续岗位' })
        }
        if (mode === 'missing-link' && pageNo === 1) {
          (data as { jobs: unknown[] }).jobs.unshift({ jobName: '缺失链接的条目', jobUrl: 'https://www.zhipin.com/' })
        }
        if (mode === 'invalid-page' || (mode === 'invalid-later-page' && pageNo > 1)) {
          data = { hasMore: true, jobs: [{ jobName: '缺失链接的条目', jobUrl: 'https://www.zhipin.com/' }] }
        }
        if (mode === 'campus') data = { hasMore: false, jobs: [
          { ...sample, jobName: '产品助理', jobType: 0, jobExperience: '应届生' },
          { ...sample, encryptJobId: 'experienced', jobName: '产品经理', jobType: 0, jobExperience: '3-5年' },
          { ...sample, encryptJobId: 'intern', jobName: '产品经理', jobType: 4, jobExperience: '在校/应届' },
          { ...sample, encryptJobId: 'body-campus', jobName: '正文披露的产品岗', jobType: 0, jobExperience: '' },
          { ...sample, encryptJobId: 'no-degree', jobName: '未披露学历的岗位', jobDegree: '', jobTypeName: '校招' },
        ] }
        if (mode === 'campus-page-blocked') {
          data = { hasMore: true, jobs: [{ ...sample, jobName: '合成校招技术岗', jobType: 0, jobExperience: '在校/应届' }] }
          if (pageNo > 1) error = 'BOSS 暂未允许读取，请在 BOSS 标签页检查登录或验证提示。'
        }
        if (mode === 'legacy-lost' || mode === 'legacy-gone') {
          data = { hasMore: pageNo < 4, jobs: [{ ...sample, encryptJobId: `synthetic-${pageNo}` }] }
          if (pageNo === 4 && (!lostOnce || mode === 'legacy-gone')) {
            lostOnce = true
            error = '请先点击「连接 BOSS」，在当前浏览器完成登录。'
          }
        }
      }
      setTimeout(() => window.postMessage({ channel: 'knowvia-jobs-response', version: 1, id: message.id,
        ok: !error, data, error, platformAccess }, location.origin), (mode === 'slow' && message.command === 'FETCH_PAGE') || (mode === 'detail-slow' && message.command === 'FETCH_DETAIL') ? 3000 : 5)
    })
  }, { sample, mode, deterministicPacing })
}
async function start(page: Page, pages = '1') {
  await page.goto('/applications?source=boss')
  await page.getByRole('button', { name: '连接 BOSS', exact: true }).click()
  await expect(page.getByText('当前浏览器已连接')).toBeVisible()
  await page.getByLabel('岗位或公司关键词').fill('AI产品经理实习')
  await page.getByRole('combobox', { name: '学历要求', exact: true }).selectOption('本科')
  await page.getByLabel('读取页数', { exact: true }).selectOption(pages)
  await page.getByRole('button', { name: '搜索岗位', exact: true }).click()
}

test('严格学历要求、行业、招聘类型；不再对标题精确二次过滤', () => {
  const job = normalizeJob(sample)!
  const query = { ...initialFilters, keyword: 'AI产品经理实习', education: '本科', industry: '互联网', job_type: '实习' }
  expect(matchesJob(job, query)).toBe(true)
  for (const degree of ['大专', '硕士', '学历不限', '']) expect(matchesJob({ ...job, education: degree }, query)).toBe(false)
  expect(matchesJob({ ...job, industry: '' }, query)).toBe(false)
  expect(matchesJob({ ...job, job_type: '' }, query)).toBe(false)
  expect(matchesJob(job, { ...query, salary_min: '250', salary_unit: '天' })).toBe(true)
  expect(matchesJob(job, { ...query, salary_min: '8000', salary_unit: '月' })).toBe(false)
})

test('BOSS Agent 开发按职责分流，旧缓存恢复时重算匹配且不重爬', async ({ page }) => {
  const base = { jobType: 4, brandName: '合成企业', securityId: 'fixture', graduateYear: 2027, applicationDeadline: '2027-06-30' }
  const jobs = [
    { ...base, encryptJobId: 'engineering', jobName: 'Agent 开发工程师', postDescription: '负责 Agent 模块开发' },
    { ...base, encryptJobId: 'operations', jobName: 'AI Agent 产品运营实习生' },
    { ...base, encryptJobId: 'generic', jobName: 'Python 后端开发实习生' },
    { ...base, encryptJobId: 'tools', jobName: '软件实习生' },
  ]
  await page.addInitScript(jobs => {
    Math.random = () => 0
    const calls: string[] = []
    Object.assign(window, { agentSearchCalls: calls })
    window.addEventListener('message', event => {
      const r = event.data
      if (r?.channel !== 'knowvia-jobs-request') return
      let data: unknown = {}
      if (r.command === 'PING') data = { installed: true, background_read: true, search_ready: true }
      if (r.command === 'FETCH_PAGE') { calls.push('list:' + r.payload.keyword); data = { jobs, hasMore: false } }
      if (r.command === 'FETCH_DETAIL') {
        calls.push('detail:' + r.payload.jobId)
        data = { postDescription: r.payload.jobId === 'generic' ? '岗位职责：开发并维护智能体的工具调用接口。' : '岗位职责：开发普通后台。任职要求：会使用 AI Agent 工具。' }
      }
      window.postMessage({ channel: 'knowvia-jobs-response', version: 1, id: r.id, ok: true, data }, location.origin)
    })
  }, jobs)
  await page.goto('/applications?source=boss')
  await page.getByLabel('岗位或公司关键词').fill('Agent开发')
  await page.getByRole('button', { name: '搜索岗位', exact: true }).click()
  const table = page.getByRole('table')
  await expect(table).toContainText('Python 后端开发实习生')
  await expectReaderLog(page, { event: 'read_finished' })
  await expect(table.locator('tbody tr')).toHaveCount(2)
  expect(await page.evaluate(() => (window as any).agentSearchCalls.slice().sort())).toEqual(['detail:generic', 'detail:tools', 'list:Agent开发'])

  // The old reader persisted every platform result as a match, before JD enrichment.
  await page.evaluate(oldJobs => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open('knowvia-job-search', 1)
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const db = open.result, tx = db.transaction('searches', 'readwrite'), store = tx.objectStore('searches')
      const get = store.get('latest')
      get.onsuccess = () => store.put({ ...get.result, jobs: oldJobs, pending: [], excluded: [], run: { ...get.result.run, found: oldJobs.length } }, 'latest')
      tx.oncomplete = () => { db.close(); resolve() }
      tx.onabort = () => reject(tx.error)
    }
  }), jobs.map(raw => normalizeJob(raw)!))
  await page.reload()
  await expect(table).toContainText('Agent 开发工程师')
  await expect(table.locator('tbody tr')).toHaveCount(1)
  await page.getByRole('button', { name: '查看未匹配岗位' }).click()
  await expect(table.getByRole('row').filter({ hasText: 'Python 后端开发实习生' })).toContainText('岗位职责待核实')
  await expect(table.getByRole('row').filter({ hasText: 'AI Agent 产品运营实习生' })).toContainText('岗位职责不符合')
  expect(await page.evaluate(() => (window as any).agentSearchCalls)).toEqual([])
})

test('月薪筛选按可比金额保留日薪实习岗位，区间重叠且不改薪资原文', () => {
  const query = { ...initialFilters, job_type: '实习', salary_min: '4000', salary_max: '8000', salary_unit: '月' }
  for (const salary of ['200-300元/天', '300-500元/日', '25-35元/小时', '6-8万/年', '4-8K·13薪', '4000元/月']) {
    const job = normalizeJob({ ...sample, salaryDesc: salary })!
    expect(matchesJob(job, query), salary).toBe(true)
    expect(job.salary).toBe(salary)
  }
  for (const salary of ['80-150元/天', '500元/天', '10000元/月', '面议']) {
    expect(matchesJob(normalizeJob({ ...sample, salaryDesc: salary })!, query), salary).toBe(false)
  }
  const dailyQuery = { ...query, salary_min: '200', salary_max: '300', salary_unit: '天' }
  expect(matchesJob(normalizeJob({ ...sample, salaryDesc: '5-6K' })!, dailyQuery)).toBe(true)
  expect(matchesJob(normalizeJob({ ...sample, salaryDesc: '8K' })!, dailyQuery)).toBe(false)
})

test('月薪筛选输入4000至8000后展示日薪实习岗位，筛选控件直接显示', async ({ page }) => {
  await mockExtension(page)
  await page.goto('/applications?source=boss')
  await page.getByRole('button', { name: '连接 BOSS', exact: true }).click()
  await expect(page.getByText('当前浏览器已连接')).toBeVisible()
  await expect(page.getByRole('button', { name: '更多筛选', exact: true })).toHaveCount(0)
  await expect(page.getByRole('combobox', { name: '经验要求', exact: true })).toBeVisible()
  await page.getByLabel('岗位或公司关键词').fill('AI产品经理实习')
  await page.getByRole('combobox', { name: '学历要求', exact: true }).selectOption('本科')
  await page.getByLabel('最低薪资').fill('4000')
  await page.getByLabel('最高薪资').fill('8000')
  await page.getByLabel('读取页数', { exact: true }).selectOption('1')
  await page.getByRole('button', { name: '搜索岗位', exact: true }).click()
  await expect(page.getByRole('table').getByText('200-300元/天', { exact: true })).toBeVisible()
  await expect(page.getByRole('table').locator('tbody tr')).toHaveCount(1)
  await expectCompletedDetails(page, 1)
})

test('实习岗位使用 BOSS 数字类型，普通标题不误删，非实习不因标题含实习而混入', () => {
  const intern = normalizeJob({ ...sample, jobName: 'AI产品经理', jobExperience: '', jobType: 4 })!
  const fullTime = normalizeJob({ ...sample, jobName: 'AI产品经理（有实习经历优先）', jobExperience: '1-3年', jobType: 0 })!
  expect(intern.job_type).toBe('实习')
  expect(fullTime.job_type).not.toBe('实习')
  expect(matchesJob(intern, { ...initialFilters, keyword: 'AI产品经理实习' })).toBe(true)
  expect(matchesJob(fullTime, { ...initialFilters, keyword: 'AI产品经理实习' })).toBe(false)
  expect(effectiveFilters({ ...initialFilters, keyword: 'AI产品经理实习' }).job_type).toBe('实习')
  expect(effectiveFilters({ ...initialFilters, keyword: 'AI产品经理实习', job_type: '社招' }).job_type).toBe('社招')
})

test('届数从明确标签及岗位正文提取，不从当前年份、公司成立或项目年份猜测', () => {
  expect(normalizeJob({ ...sample, jobLabels: ['2027届', '本科'] })?.graduate_year).toBe('2027')
  expect(normalizeJob({ ...sample, postDescription: '面向26/27届在校学生，每周4天。' })?.graduate_year).toBe('2026/2027')
  expect(normalizeJob({ ...sample, postDescription: '面向2026-2028届毕业生。' })?.graduate_year).toBe('2026/2027/2028')
  expect(normalizeJob({ ...sample, postDescription: '公司2020年成立，2027年启动新产品。' })?.graduate_year).toBe('')
  const details = applyJobDetails(normalizeJob(sample)!, { postDescription: '面向26/27届', updatedTime: '2026-11-06' })
  expect(details.deadline).toBe('')
  expect(matchesJob(details, { ...initialFilters, graduate_year: '2027' })).toBe(true)
  expect(applyJobDetails(normalizeJob(sample)!, { jobType: 0 }).job_type).not.toBe('实习')
})

test('毕业时间前缀与独立校招信息栏可解析，截止时间不取发布或更新日期', () => {
  const job = normalizeJob(sample)!
  const details = applyJobDetails(job, { graduateYear: '毕业时间：2027年', applicationDeadline: '2027.06.30',
    postDescription: '用户研究，产品规划。', publishTime: '2026-10-01', updatedTime: '2026-11-08' })
  expect(details.graduate_year).toBe('2027')
  expect(details.deadline).toBe('2027-06-30')
  expect(matchesJob(details, { ...initialFilters, graduate_year: '2027' })).toBe(true)
  expect(applyJobDetails(job, { postDescription: '毕业时间：2026-2028年。招聘截止日期：2027年6月30日' }))
    .toMatchObject({ graduate_year: '2026/2027/2028', deadline: '2027-06-30' })
  expect(applyJobDetails(job, { postDescription: '公司成立于2020年，招聘截止日期：2027.06.30' }))
    .toMatchObject({ graduate_year: '', deadline: '2027-06-30' })
  expect(applyJobDetails(job, { postDescription: '毕业时间：2027年，公司成立于2020-01-01，报名开始时间：2026-11-01。',
    publishTime: '2026-11-07', updatedTime: '2026-11-08' })).toMatchObject({ graduate_year: '2027', deadline: '' })
  for (const date of ['2027.02.30', '2027-13-01', '2027', '0']) {
    expect(applyJobDetails(job, { applicationDeadline: date }).deadline).toBe('')
  }
})

test('毕业时间与截止日期兼容BOSS标签中夹入的平台文字', () => {
  const job = normalizeJob(sample)!
  expect(applyJobDetails(job, {
    graduateYear: '毕业时来自BOSS直聘间：2026年',
    applicationDeadline: '2026.10.31',
  })).toMatchObject({ graduate_year: '2026', deadline: '2026-10-31' })
  expect(applyJobDetails(job, { graduateYear: '2026 年' }).graduate_year).toBe('2026')
  expect(applyJobDetails(job, { postDescription: '毕业时\u200b间：2026年，招聘截止日来自BOSS直聘期：2026.10.31' }))
    .toMatchObject({ graduate_year: '2026', deadline: '2026-10-31' })
})

test('校招标题缺少届字也识别年份，明确毕业要求优先于标题年份', () => {
  for (const title of ['【2027校招】合成技术岗', '2027 校招产品岗', '2026/2027校招研发岗']) {
    const job = normalizeJob({ ...sample, jobName: title, jobType: 0, jobExperience: '在校/应届' })!
    expect(job.graduate_year).toBe(title.includes('/') ? '2026/2027' : '2027')
    expect(matchesJob(job, { ...initialFilters, graduate_year: '2027', job_type: '校招' })).toBe(true)
  }
  const job = normalizeJob({ ...sample, jobName: '【2026校招】合成技术岗', jobType: 0 })!
  expect(applyJobDetails(job, { graduateYear: '毕业时间：2027年' }).graduate_year).toBe('2027')
  expect(applyJobDetails(job, { postDescription: '面向2027届毕业生' }).graduate_year).toBe('2027')
  const disclosed = normalizeJob({ ...sample, jobName: '【2026校招】合成技术岗', graduateYear: 2027 })!
  expect(applyJobDetails(disclosed, { postDescription: '负责产品规划。' }).graduate_year).toBe('2027')
  for (const title of ['2027项目研发岗', '2027年春招研发岗', '合成校招技术岗']) {
    expect(normalizeJob({ ...sample, jobName: title })?.graduate_year).toBe('')
  }
})

test('列表被拒绝后立即暂停，保留前页结果，不再请求详情', async ({ page }) => {
  await mockExtension(page, 'campus-page-blocked')
  await page.goto('/applications?source=boss')
  await page.getByLabel('岗位或公司关键词').fill('合成技术岗')
  await page.getByRole('group', { name: '招聘类型' }).getByRole('button', { name: '校招', exact: true }).click()
  await page.getByLabel('读取页数', { exact: true }).selectOption('3')
  await page.getByRole('button', { name: '搜索岗位', exact: true }).click()
  await expectReaderLog(page, { event: 'failed', stage: 'list', page: 2 })
  const cells = page.getByRole('table').locator('tbody tr').first().locator('td')
  await expect(cells.nth(7)).toHaveText('未知')
  await expect(cells.nth(8)).toHaveText('未知')
  await expectReaderLog(page, { details: { unread: 1 } })
  const commands = await page.evaluate(() => (window as unknown as { requests: { command: string }[] }).requests
    .filter(r => ['FETCH_PAGE', 'FETCH_DETAIL'].includes(r.command)).map(r => r.command))
  expect(commands).toEqual(['FETCH_PAGE', 'FETCH_PAGE'])
})

test('BOSS 优先读到列表末页，再补详情，保留一个搜索任务', async ({ page }) => {
  await mockExtension(page, 'detail-slow'); await start(page, '3')
  await expect.poll(() => page.evaluate(() => (window as unknown as { requests: { command: string }[] }).requests.some(r => r.command === 'FETCH_DETAIL'))).toBe(true)
  const commands = await page.evaluate(() => (window as unknown as { requests: { command: string }[] }).requests
    .filter(r => ['FETCH_PAGE', 'FETCH_DETAIL'].includes(r.command)).map(r => r.command))
  expect(commands.slice(0, 4)).toEqual(['FETCH_PAGE', 'FETCH_PAGE', 'FETCH_PAGE', 'FETCH_DETAIL'])
  await expect(page.locator('button[type="submit"]')).toBeDisabled()
  await page.getByLabel('岗位排序').selectOption('company')
  await page.getByRole('button', { name: '停止读取', exact: true }).click()
  await expect(page.getByRole('table').locator('tbody tr')).toHaveCount(3)
})

test('列表中断后先从失败页续读，然后补详情', async ({ page }) => {
  await mockExtension(page, 'resume-list'); await start(page, '3')
  await expectReaderLog(page, { event: 'failed', stage: 'list', page: 3 })
  await expect(page.locator('main')).not.toContainText('业务码')
  await expect(page.getByRole('table').locator('tbody tr td:nth-child(8)')).toHaveText(['未知', '未知'])
  await page.getByRole('button', { name: '恢复读取', exact: true }).click()
  await expectReaderLog(page, { endConfirmed: true })
  await expect(page.getByRole('table').locator('tbody tr')).toHaveCount(3)
  const commands = await page.evaluate(() => (window as unknown as { requests: {command:string;payload:Record<string,unknown>}[] }).requests)
  expect(commands.filter(r=>r.command==='FETCH_PAGE').map(r=>r.payload.page)).toEqual([1,2,3,3,1,2])
  expect(commands.filter(r=>r.command==='FETCH_DETAIL').map(r=>r.payload.jobId)).toEqual(['synthetic-1','synthetic-2','synthetic-3'])
  expect(commands.filter(r=>r.command==='PREPARE')).toHaveLength(1)
})

test('末页详情中断且搜索页关闭后，恢复连接并只处理未完成项', async ({ page }) => {
  await mockExtension(page, 'resume-detail'); await start(page, '3')
  await expectReaderLog(page, { stopReason: 'error' })
  await page.getByRole('dialog').getByRole('button', {name:'稍后处理'}).click()
  await page.getByRole('button', { name:'恢复读取', exact:true }).click()
  await expectCompletedDetails(page, 2)
  await expect(page.getByRole('table').locator('tbody tr td:nth-child(8)')).toHaveText(['2027届','2027届'])
  const commands = await page.evaluate(() => (window as unknown as {requests:{command:string;payload:Record<string,unknown>}[]}).requests)
  expect(commands.filter(r=>r.command==='FETCH_PAGE').map(r=>r.payload.page)).toEqual([1,1])
  expect(commands.filter(r=>r.command==='FETCH_DETAIL').map(r=>r.payload.jobId)).toEqual(['synthetic-1','resume-next','resume-next'])
  expect(commands.filter(r=>r.command==='PREPARE')).toHaveLength(2)
  await expect(page.getByRole('button', {name:'恢复读取',exact:true})).toHaveCount(0)
})

test('常规详情缺少毕业信息时自动读取渲染页面，字段补齐无需额外点击', async ({ page }) => {
  await mockExtension(page, 'dynamic'); await start(page)
  await expect(page.getByRole('table').locator('tbody tr td').nth(7)).toHaveText('2027届')
  await expect(page.getByRole('table').locator('tbody tr td').nth(8)).toHaveText('2027-06-30')
  const commands = await page.evaluate(() => (window as unknown as {requests:{command:string}[]}).requests.map(r=>r.command))
  expect(commands.filter(command=>command==='READ_METADATA')).toHaveLength(1)
})

test('渲染页受阻时保留常规详情已读字段，暂停并等待用户恢复', async ({ page }) => {
  await mockExtension(page, 'dynamic-blocked'); await start(page)
  await expectReaderLog(page, { stopReason: 'error' })
  await expect(page.getByRole('table').locator('tbody tr td').nth(7)).toHaveText('未知')
  await expect(page.getByRole('table').locator('tbody tr td').nth(8)).toHaveText('2027-06-30')
  await expect(page.getByRole('button', { name:'恢复读取', exact:true })).toBeVisible()
  const commands = await page.evaluate(() => (window as unknown as {requests:{command:string}[]}).requests.map(r=>r.command))
  expect(commands.filter(command=>command==='READ_METADATA')).toHaveLength(1)
  expect(commands.filter(command=>command==='FETCH_DETAIL')).toHaveLength(1)
})

test('已披露字段不重复补全，跨页去重，届数筛选等待详情核实后展示', async ({ page }) => {
  await page.addInitScript(sample => {
    const win = window as unknown as { requests: { command: string; payload: Record<string, unknown> }[] }
    win.requests = []
    window.addEventListener('message', event => {
      const message = event.data
      if (message?.channel !== 'knowvia-jobs-request') return
      win.requests.push({ command: message.command, payload: message.payload })
      let data: unknown = {}
      if (message.command === 'PING') data = { installed: true, browser_running: true }
      if (message.command === 'FETCH_PAGE') {
        const disclosed = { ...sample, jobType: 0, jobExperience: '应届生', graduateYear: 2027, applicationDeadline: '2027.06.30', postDescription: '已披露的岗位正文。' }
        data = { hasMore: message.payload.page === 1, jobs: message.payload.page === 1 ? [disclosed,
          { ...disclosed, encryptJobId: 'missing-year', jobName: '等待届数确认的岗位', graduateYear: '' },
          { ...disclosed, encryptJobId: 'missing-deadline', jobName: '待补截止时间的岗位', applicationDeadline: '' },
        ] : [disclosed] }
      }
      if (message.command === 'FETCH_DETAIL') data = { jobType: 0, graduateYear: 2027, applicationDeadline: '2027.06.30' }
      setTimeout(() => window.postMessage({ channel: 'knowvia-jobs-response', version: 1, id: message.id, ok: true, data }, location.origin), message.command === 'FETCH_DETAIL' ? 1500 : 5)
    })
  }, sample)
  await page.goto('/applications?source=boss')
  await page.getByLabel('岗位或公司关键词').fill('产品 校招')
  await page.getByRole('group', { name: '招聘类型' }).getByRole('button', { name: '校招', exact: true }).click()
  await page.getByLabel('毕业届数').selectOption('2027')
  await page.getByLabel('读取页数', { exact: true }).selectOption('3')
  await page.getByRole('button', { name: '搜索岗位', exact: true }).click()
  await expect(page.getByRole('table').getByText('腾讯', { exact: true })).toHaveCount(2)
  await expect(page.getByRole('table').getByText('等待届数确认的岗位')).toHaveCount(0)
  await expectCompletedDetails(page, 3, 15000)
  await expect(page.getByRole('table').getByText('等待届数确认的岗位')).toBeVisible()
  await page.getByLabel('岗位排序').selectOption('source')
  const requests = await page.evaluate(() => (window as unknown as { requests: { command: string; payload: Record<string, unknown> }[] }).requests)
  expect(requests.filter(r => r.command === 'FETCH_PAGE').map(r => r.payload.page)).toEqual([1, 2])
  expect(requests.filter(r => r.command === 'FETCH_DETAIL').map(r => r.payload)).toEqual([
    expect.objectContaining({ jobId: 'missing-deadline', needsGraduation: false, needsDeadline: true }),
    expect.objectContaining({ jobId: 'missing-year', needsGraduation: true, needsDeadline: false }),
  ])
})

test('校招识别明确应届要求，普通岗位名不漏掉，也不混入实习或社招', () => {
  const candidate = { ...sample, jobName: '产品助理', jobType: 0, jobExperience: '应届毕业生' }
  expect(normalizeJob(candidate)?.job_type).toBe('校招')
  expect(normalizeJob({ ...candidate, jobExperience: '在校/应届' })?.job_type).toBe('校招')
  expect(normalizeJob({ ...candidate, jobExperience: '1-3年' })?.job_type).toBe('')
  expect(normalizeJob({ ...candidate, jobTypeName: '社招' })?.job_type).toBe('社招')
  expect(normalizeJob({ ...candidate, jobType: 4 })?.job_type).toBe('实习')
  expect(normalizeJob({ ...candidate, jobType: undefined, jobName: '产品实习生' })?.job_type).toBe('实习')
  expect(normalizeJob({ ...candidate, jobName: '产品经理（非校招）', jobExperience: '3-5年' })?.job_type).toBe('')
  expect(legacyBossKeyword({ ...initialFilters, job_type: '校招', keyword: '产品' })).toBe('产品 校招')
  expect(legacyBossKeyword({ ...initialFilters, job_type: '校招', keyword: '产品 应届生' })).toBe('产品 应届生')
})

test('校招搜索保留原始关键词，正文补全可纳入岗位，未匹配候选刷新后可核对', async ({ page }) => {
  await mockExtension(page, 'campus')
  await page.goto('/applications?source=boss')
  await page.getByLabel('岗位或公司关键词').fill('产品')
  await page.getByRole('combobox', { name: '学历要求', exact: true }).selectOption('本科')
  await page.getByRole('group', { name: '招聘类型' }).getByRole('button', { name: '校招', exact: true }).click()
  await page.getByRole('button', { name: '搜索岗位', exact: true }).click()
  await expectCompletedDetails(page, 2)
  await expect(page.getByRole('table').locator('tbody tr')).toHaveCount(2)
  await expect(page.getByRole('table')).toContainText('产品助理')
  await expect(page.getByRole('table')).toContainText('正文披露的产品岗')
  const queries = await page.evaluate(() => (window as unknown as { requests: { command: string; payload: { keyword: string } }[] })
    .requests.filter(r => ['PREPARE', 'FETCH_PAGE'].includes(r.command)).map(r => r.payload.keyword))
  expect(queries).toEqual(['产品', '产品'])
  await page.reload()
  await expectReaderLog(page, { event: 'cache_restored', candidates: { matched: 2, uncertain: 1, excluded: 2 } })
  await page.getByRole('button', { name: '查看未匹配岗位' }).click()
  await expect(page.getByRole('table').locator('tbody tr')).toHaveCount(3)
  await expect(page.getByRole('table').getByText('学历待核实', { exact: false })).toBeVisible()
  await expect(page.getByRole('table').getByText('招聘类型不符合', { exact: false })).toHaveCount(2)
})

for (const mode of ['legacy-lost', 'legacy-gone'] as const) {
  test(`旧助手第4页丢失绑定时停止，手动恢复才重读第4页：${mode}`, async ({ page }) => {
    await mockExtension(page, mode); await start(page, '5')
    await expectReaderLog(page, { event: 'failed', stage: 'list', page: 4 })
    await expect(page.getByRole('table').locator('tbody tr')).toHaveCount(3)
    const requests = () => page.evaluate(() => (window as unknown as { requests: { command: string; payload: { page?: number } }[] }).requests)
    const stopped = await requests()
    expect(stopped.filter(r => r.command === 'PREPARE')).toHaveLength(1)
    expect(stopped.filter(r => r.command === 'FETCH_PAGE').map(r => r.payload.page)).toEqual([1, 2, 3, 4])
    expect(stopped.filter(r => r.command === 'FETCH_DETAIL')).toHaveLength(0)
    await page.getByRole('button', { name: '恢复读取', exact: true }).click()
    await expect.poll(async () => (await requests()).filter(r => r.command === 'FETCH_PAGE').slice(0,5).map(r => r.payload.page)).toEqual([1, 2, 3, 4, 4])
    if (mode === 'legacy-lost') await expectCompletedDetails(page, 4)
    else {
      await expect(page.getByRole('button', { name: '恢复读取', exact: true })).toBeVisible()
      expect((await requests()).filter(r => r.command === 'FETCH_PAGE')).toHaveLength(5)
    }
  })
}

test('搜索自动补全详情，无需额外点击，未提供字段明确标注', async ({ page }) => {
  await mockExtension(page); await start(page)
  await expect(page.getByRole('columnheader', { name: '截止时间', exact: true })).toBeVisible()
  await expect(page.getByRole('table').locator('tbody tr td').nth(7)).toHaveText('未知')
  await expect(page.getByRole('table').locator('tbody tr td').nth(8)).toHaveText('未知')
  await expect(page.getByRole('table')).not.toContainText('等待自动读取')
  await expect(page.getByRole('columnheader', { name: '发布 / 更新' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '补全本页详情' })).toHaveCount(0)
  await expectCompletedDetails(page, 1)
  await expect(page.getByRole('button', { name: '继续读取', exact: true })).toBeVisible()
})

test('旧助手误报未连接时，搜索自动重连而不要求用户更新或再次点连接', async ({ page }) => {
  await mockExtension(page, 'legacy')
  await page.goto('/applications?source=boss')
  await page.getByLabel('岗位或公司关键词').fill('AI产品经理实习')
  await page.getByRole('combobox', { name: '学历要求', exact: true }).selectOption('本科')
  await page.getByLabel('读取页数', { exact: true }).selectOption('1')
  await page.getByRole('button', { name: '搜索岗位', exact: true }).click()
  await expectCompletedDetails(page, 1)
  await expect(page.getByRole('alert')).toHaveCount(0)
  const commands = await page.evaluate(() => (window as unknown as { requests: { command: string }[] }).requests.map(r => r.command))
  expect(commands.filter(command => command === 'OPEN_BOSS')).toHaveLength(1)
  expect(commands.indexOf('OPEN_BOSS')).toBeLessThan(commands.indexOf('PREPARE'))
})

test('自动读取详情被阻止时保留岗位与错误状态，不自动循环', async ({ page }) => {
  await mockExtension(page, 'detail-blocked'); await start(page, '3')
  await expect(page.getByRole('table').locator('tbody tr td').nth(7)).toHaveText('未知')
  await expect(page.getByRole('table').locator('tbody tr td').nth(8)).toHaveText('未知')
  await expectReaderLog(page, { stopReason: 'error' })
  await expect(page.getByRole('table').locator('tbody tr')).toHaveCount(3)
  await expect(page.getByRole('button', { name: '补全本页详情' })).toHaveCount(0)
  const commands = await page.evaluate(() => (window as unknown as { requests: { command: string }[] }).requests.filter(r => r.command === 'FETCH_DETAIL'))
  expect(commands).toHaveLength(1)
  const pages = await page.evaluate(() => (window as unknown as { requests: { command: string }[] }).requests.filter(r => r.command === 'FETCH_PAGE'))
  expect(pages).toHaveLength(3)
})

test('补充信息页未读到时保留已读正文和明确届数，区分于请求失败', () => {
  const job = applyJobDetails(normalizeJob(sample)!, { jobType: 4, postDescription: '面向2027届学生。',
    detailWarning: '岗位正文已读取，届数与截止时间所在的详情页未能读取。' })
  expect(job).toMatchObject({ detail_state: 'partial', graduate_year: '2027', deadline: '', description: '面向2027届学生。' })
})

for (const pagesPerRound of ['3', '1']) {
  test(`补充信息页未读到不阻断同页岗位和后续翻页，不重复请求失败页：每轮${pagesPerRound}页`, async ({ page }) => {
    await mockExtension(page, 'detail-warning'); await start(page, pagesPerRound)
    if (pagesPerRound === '1') {
      await expect(page.getByRole('button', { name: '继续读取', exact: true })).toBeVisible()
      await page.getByRole('button', { name: '继续读取', exact: true }).click()
      await expect(page.getByRole('table').getByText('第2页岗位')).toBeVisible()
      await expect(page.getByRole('button', { name: '继续读取', exact: true })).toBeVisible()
      await page.getByRole('button', { name: '继续读取', exact: true }).click()
    }
    await expectReaderLog(page, { endConfirmed: true }, 20_000)
    const rows = page.getByRole('table').locator('tbody tr')
    await expect(rows).toHaveCount(4)
    await expectReaderLog(page, { details: { partial: 1 } })
    await expect(rows.first().locator('td').nth(7)).toHaveText('未知')
    await expect(rows.first().locator('td').nth(8)).toHaveText('未知')
    await expect(page.getByText('读取未完成，可重试。')).toHaveCount(0)
    const requests = await page.evaluate(() => (window as unknown as { requests: { command: string; payload: Record<string, unknown> }[] }).requests)
    expect(requests.filter(r => r.command === 'FETCH_PAGE').map(r => r.payload.page)).toEqual([1, 2, 3])
    expect(requests.filter(r => r.command === 'FETCH_DETAIL').map(r => r.payload.jobId))
      .toEqual(['synthetic-1', 'same-page-next', 'synthetic-2', 'synthetic-3'])
  })
}

test('补充信息页被限流时保留正文和届数，停止后续详情请求', async ({ page }) => {
  await mockExtension(page, 'metadata-pause'); await start(page, '3')
  await expectReaderLog(page, { stopReason: 'error' })
  await expect(page.getByRole('table').locator('tbody tr')).toHaveCount(3)
  await expectReaderLog(page, { fields: { descriptions: 1, graduation: 1, deadlines: 0 } })
  await expectReaderLog(page, { event: 'failed', stage: 'metadata', access: 'rate_limited', httpStatus: 429, details: { partial: 1, error: 0 } })
  expect(await page.evaluate(() => (window as unknown as { requests: { command: string }[] }).requests
    .filter(request => request.command === 'FETCH_DETAIL').length)).toBe(1)
  await page.reload()
  await expectReaderLog(page, { event: 'cache_restored', fields: { descriptions: 1, graduation: 1, deadlines: 0 } })
})

test('一个岗位详情出错后，继续读取其他岗位的详情', async ({ page }) => {
  await mockExtension(page, 'detail-local-error'); await start(page, '3')
  await expect(page.getByText('部分岗位详情未读到。')).toBeVisible()
  await expectReaderLog(page, { details: { complete: 2, error: 1 } })
  expect(await page.evaluate(() => (window as unknown as { requests: { command: string }[] }).requests
    .filter(request => request.command === 'FETCH_DETAIL').length)).toBe(3)
})

test('BOSS每个列表页独立等待，允许超过十秒，详情沿用自己的间隔', async ({ page }) => {
  await mockExtension(page, 'detail-warning', false)
  await page.addInitScript(() => {
    const win = window as unknown as { pacingDelays: number[] }
    win.pacingDelays = []
    const samples = [0.5, 0.99, 0.75, 0, 0.5, 0.999999]
    Math.random = () => samples[win.pacingDelays.length % samples.length]!
    const schedule = window.setTimeout.bind(window)
    window.setTimeout = ((handler: TimerHandler, delay?: number, ...args: unknown[]) => {
      // The bridge's 1200ms connection timeout keeps its normal timing.
      if (delay !== undefined && [2080, 13816, 4159, 1000, 1500, 2000].includes(delay)) {
        win.pacingDelays.push(delay)
        return schedule(handler, 15, ...args)
      }
      return schedule(handler, delay, ...args)
    }) as typeof window.setTimeout
  })
  await start(page, '3')
  await expectReaderLog(page, { endConfirmed: true })
  expect(await page.evaluate(() => (window as unknown as { pacingDelays: number[] }).pacingDelays))
    .toEqual([2080, 13816, 4159, 1000, 1500, 2000])
  await expect(page.getByRole('table').locator('tbody tr')).toHaveCount(4)
})

for (const phase of ['page', 'detail'] as const) {
  test(`随机抖动等待期间停止会取消计时器和后续请求-${phase}`, async ({ page }) => {
    await mockExtension(page, phase === 'page' ? 'normal' : 'detail-warning')
    await page.addInitScript(phase => {
      Math.random = () => phase === 'page' ? 0.5 : 0
      const win = window as unknown as { readerTimers: Set<number>; cancelledWaits: number }
      win.readerTimers = new Set()
      win.cancelledWaits = 0
      const schedule = window.setTimeout.bind(window)
      const cancel = window.clearTimeout.bind(window)
      window.setTimeout = ((handler: TimerHandler, delay?: number, ...args: unknown[]) => {
        if (delay !== undefined && delay !== 1200 && delay >= 1000 && delay <= 3000) {
          const id = schedule(handler, 20000, ...args)
          win.readerTimers.add(id)
          return id
        }
        return schedule(handler, delay, ...args)
      }) as typeof window.setTimeout
      window.clearTimeout = ((id?: number) => {
        if (id !== undefined && win.readerTimers.delete(id)) win.cancelledWaits++
        cancel(id)
      }) as typeof window.clearTimeout
    }, phase)
    await start(page, phase === 'page' ? '3' : '1')
    await expect.poll(() => page.evaluate(() => (window as unknown as { readerTimers: Set<number> }).readerTimers.size)).toBe(1)
    const commands = () => page.evaluate(() => (window as unknown as { requests: { command: string }[] }).requests
      .filter(request => ['FETCH_PAGE', 'FETCH_DETAIL', 'READ_METADATA'].includes(request.command)).map(request => request.command))
    const before = await commands()
    await page.getByRole('button', { name: '停止读取' }).click()
    await expect(page.getByText('读取已暂停。', { exact: true })).toBeVisible()
    expect(await page.evaluate(() => ({ pending: (window as unknown as { readerTimers: Set<number> }).readerTimers.size,
      cancelled: (window as unknown as { cancelledWaits: number }).cancelledWaits }))).toEqual({ pending: 0, cancelled: 1 })
    expect(await commands()).toEqual(before)
  })
}

test('停止自动补全丢弃在途详情，保留已搜索的岗位和继续读取状态', async ({ page }) => {
  await mockExtension(page, 'detail-slow'); await start(page)
  await expect.poll(() => page.evaluate(() => (window as unknown as { requests: { command: string }[] }).requests.some(r => r.command === 'FETCH_DETAIL'))).toBe(true)
  await expect(page.getByRole('table')).toContainText('AI 产品实习生')
  await page.getByRole('button', { name: '停止读取' }).click()
  await page.waitForTimeout(3500)
  await expect(page.getByRole('table').locator('tbody tr td').nth(7)).toHaveText('未知')
  await expect(page.getByRole('table')).not.toContainText('2027届')
  await expect(page.getByRole('button', { name: '继续读取', exact: true })).toBeVisible()
  await page.getByRole('button', { name: '继续读取', exact: true }).click()
  await expectCompletedDetails(page, 2, 15000)
  await expect(page.getByRole('table').locator('tbody tr td:nth-child(8)')).toHaveText(['2027届', '2027届'])
  const commands = await page.evaluate(() => (window as unknown as { requests: { command: string }[] }).requests
    .filter(r => ['FETCH_PAGE', 'FETCH_DETAIL'].includes(r.command)).map(r => r.command))
  // The new page precedes the link refresh. Both complete before details resume.
  expect(commands).toEqual(['FETCH_PAGE', 'FETCH_DETAIL', 'FETCH_PAGE', 'FETCH_PAGE', 'FETCH_DETAIL', 'FETCH_DETAIL'])
})

test('薪资保留原文，识别金额区间、周期和额外薪数，不把年薪或日薪当月薪', () => {
  const salaries = [
    ['200-300元/天', { min: 200, max: 300, unit: '天' }],
    ['300元/日', { min: 300, max: 300, unit: '天' }],
    ['8-12K·13薪', { min: 8000, max: 12000, unit: '月' }],
    ['10-15K 14薪', { min: 10000, max: 15000, unit: '月' }],
    ['1.5万-2万元/月', { min: 15000, max: 20000, unit: '月' }],
    ['20-30万/年', { min: 200000, max: 300000, unit: '年' }],
    ['50元/小时', { min: 50, max: 50, unit: '小时' }],
    ['6,000－8,000元/月', { min: 6000, max: 8000, unit: '月' }],
    ['3000-5000元', { min: 3000, max: 5000, unit: '月' }],
  ] as const
  for (const [salary, range] of salaries) {
    expect(parseSalary(salary)).toEqual(range)
    expect(normalizeJob({ ...sample, salaryDesc: salary })?.salary).toBe(salary)
  }
  for (const salary of ['', '面议', '薪资面议', '300-200元/天', '100-200美元/天', '底薪3000+提成', '13薪']) expect(parseSalary(salary)).toBeNull()
  expect(matchesJob(normalizeJob({ ...sample, salaryDesc: '300元/日' })!, { ...initialFilters, salary_min: '250', salary_unit: '天' })).toBe(true)
})

test('薪资按可比上限、下限降序，原文及相同薪资的来源顺序不变，未知最后', () => {
  const salaries = ['面议', '8-10K·13薪', '400-500元/天', '20-30万/年', '9-10K/月', '50元/小时', '500元/日', '']
  expect(salaries.map(salary => ({ salary })).sort(compareSalaryDescending).map(job => job.salary)).toEqual([
    '20-30万/年', '500元/日', '400-500元/天', '9-10K/月', '8-10K·13薪', '50元/小时', '面议', '',
  ])
  const tied = [{ salary: '10K', id: 'first' }, { salary: '10K/月', id: 'second' }]
  expect(tied.sort(compareSalaryDescending).map(job => job.id)).toEqual(['first', 'second'])
})

test('自动补全超过20个岗位、继续读取不重复补全，跨页薪资排序与手机一致', async ({ page }) => {
  await page.addInitScript(({ sample }) => {
    // Only shorten reader pacing in this synthetic fixture, not network replies or UI polling.
    Math.random = () => 0
    const schedule = window.setTimeout.bind(window)
    window.setTimeout = ((handler: TimerHandler, delay?: number, ...args: unknown[]) => schedule(handler, delay === 1000 ? 15 : delay, ...args)) as typeof window.setTimeout
    const win = window as unknown as { detailRequests: string[] }
    win.detailRequests = []
    let opened = false
    window.addEventListener('message', event => {
      const message = event.data
      if (message?.channel !== 'knowvia-jobs-request') return
      let data: unknown = {}
      if (message.command === 'PING') data = { installed: true, browser_running: opened }
      if (message.command === 'OPEN_BOSS') { opened = true; data = { message: '已在当前浏览器打开 BOSS。' } }
      if (message.command === 'PREPARE') data = { ready: true }
      if (message.command === 'FETCH_DETAIL') {
        win.detailRequests.push(message.payload.jobId)
        data = { jobType: 4, postDescription: '面向2027届学生', updatedTime: '2026-11-06' }
      }
      if (message.command === 'FETCH_PAGE') {
        data = { hasMore: message.payload.page === 1, jobs: message.payload.page === 1
          ? [...Array.from({ length: 20 }, (_, index) => ({ ...sample, encryptJobId: `salary-${index}`, jobName: `薪资测试岗位${index}`, salaryDesc: `${index + 1}K/月` })),
            { ...sample, encryptJobId: 'negotiable', jobName: '面议岗位', salaryDesc: '面议' }]
          : [{ ...sample, encryptJobId: 'highest', jobName: '最高薪岗位', salaryDesc: '1.5-2万/月·13薪' },
            { ...sample, encryptJobId: 'daily', jobName: '日薪岗位', salaryDesc: '400-500元/天' },
            { ...sample, encryptJobId: 'salary-0', jobName: '薪资测试岗位0', salaryDesc: '1K/月' }] }
      }
      setTimeout(() => window.postMessage({ channel: 'knowvia-jobs-response', version: 1, id: message.id, ok: true, data }, location.origin), 5)
    })
  }, { sample })
  await start(page, '1')
  await expect(page.getByLabel('岗位排序')).toHaveValue('salary_desc')
  const table = page.getByRole('table')
  const rows = table.locator('tbody tr')
  await expect(table.getByRole('columnheader', { name: '薪资', exact: true })).toHaveAttribute('aria-sort', 'descending')
  await expect(rows.first().locator('td').nth(1)).toHaveText('20K/月')
  await expectCompletedDetails(page, 21)
  await page.getByRole('button', { name: '继续读取', exact: true }).click()
  await expect(page.getByText('23 个岗位', { exact: true })).toBeVisible()
  await expectCompletedDetails(page, 23)
  const detailIds = await page.evaluate(() => (window as unknown as { detailRequests: string[] }).detailRequests)
  expect(detailIds).toHaveLength(23)
  expect(new Set(detailIds).size).toBe(23)
  expect(detailIds[0]).toBe('salary-19')
  await expect(rows.nth(1).locator('td').nth(1)).toHaveText('1.5-2万/月·13薪')
  await expect(rows.nth(11).locator('td').nth(1)).toHaveText('400-500元/天')
  await expect(rows).toHaveCount(20)
  await page.getByRole('button', { name: '下一页', exact: true }).click()
  await expect(rows.locator('td:nth-child(2)')).toHaveText(['2K/月', '1K/月', '面议'])
  await expect(rows.locator('td:nth-child(8)')).toHaveText(['2027届', '2027届', '2027届'])
  await expect(rows).not.toContainText(['等待自动读取', '等待自动读取', '等待自动读取'])
  await page.getByRole('button', { name: '上一页', exact: true }).click()
  await expect(rows.first().locator('td').nth(1)).toHaveText('20K/月')
  await page.screenshot({ path: '../.local-preview/job-search-salary-desktop.png', fullPage: true })
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.getByRole('article').nth(0)).toContainText('20K/月')
  await expect(page.getByRole('article').nth(1)).toContainText('1.5-2万/月·13薪')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.screenshot({ path: '../.local-preview/job-search-salary-mobile.png', fullPage: true })
  await page.setViewportSize({ width: 1440, height: 1050 })
  await page.getByLabel('岗位排序').selectOption('source')
  await expect(rows.first().locator('td').nth(1)).toHaveText('1K/月')
  await expect(page.getByText('当前显示上次搜索的岗位。', { exact: true })).toHaveCount(0)
})
test('企业标签可重叠，不误认同名代理商，剩余企业标记待核实', () => {
  expect(classifyCompany('西门子（中国）有限公司', '').tags).toEqual(expect.arrayContaining(['大厂', '外企']))
  expect(classifyCompany('腾讯', '').tags).toContain('大厂')
  expect(classifyCompany('腾讯广告代理测试公司', '').tags).not.toContain('大厂')
  expect(classifyCompany('测试公司', '').label).toContain('待核实')
  expect(classifyCompany('测试公司', '其他').label).toContain('待核实')
  expect(classifyCompany('地方国企测试', '国有企业').tags).toContain('国企')
  expect(classifyCompany('绿的谐波', '').tags).toEqual(['中厂', '专精'])
})

test('企业参考名录的别名无冲突、来源可追溯', () => {
  const owners = new Map<string, string>()
  for (const company of companyReferences) {
    expect(company.tags.length).toBeGreaterThan(0)
    expect(company.focus).toBeTruthy()
    expect(new URL(company.source).protocol).toBe('https:')
    for (const alias of [company.name, ...company.aliases]) {
      const key = alias.normalize('NFKC').replace(/\s+/g, '').toLowerCase()
      expect(owners.get(key) ?? company.name, `${alias} 不应指向两个企业`).toBe(company.name)
      owners.set(key, company.name)
      expect(classifyCompany(alias, '').reference?.name).toBe(company.name)
    }
  }
})
test('详情链接保留准确岗位与参数，拒绝主页和恶意域名', () => {
  const job = normalizeJob(sample)!
  expect(job.url).toBe('https://www.zhipin.com/job_detail/synthetic-1.html?securityId=synthetic-security&lid=synthetic-lid')
  const exact = 'https://www.zhipin.com/job_detail/actual.html?ka=search_list_1'
  expect(normalizeJob({ ...sample, jobUrl: exact })?.url).toBe(exact)
  for (const url of ['https://www.zhipin.com/', 'https://evil.example/job_detail/a.html', 'javascript:alert(1)', 'https://attacker@www.zhipin.com/job_detail/a.html']) expect(jobLink(url)).toBeUndefined()
})

test('缺失链接：无效的首选地址不遮挡有效详情地址，异常条目安全返回空', () => {
  const exact = 'https://www.zhipin.com/job_detail/fallback.html?securityId=fixture'
  expect(normalizeJob({ ...sample, encryptJobId: '', jobUrl: 'https://www.zhipin.com/', url: exact })?.url).toBe(exact)
  for (const raw of [null, undefined, [], 'invalid', { jobUrl: 'https://www.zhipin.com/' }]) {
    expect(normalizeJob(raw)).toBeNull()
  }
})

test('缺失链接：单条异常不丢弃整页，后续页和自动详情仍读取', async ({ page }) => {
  await mockExtension(page, 'missing-link'); await start(page, '3')
  const table = page.getByRole('table')
  await expect(table.getByText('AI 产品实习生', { exact: true })).toBeVisible()
  await expect(table.getByText('第3页岗位', { exact: true })).toBeVisible()
  await expect(table.locator('tbody tr')).toHaveCount(3)
  await expectCompletedDetails(page, 3)
  await expectReaderLog(page, { skipped: 1 })
  await expect(page.getByRole('heading', { name: '没有符合条件的岗位' })).toHaveCount(0)
  const links = await table.getByRole('link', { name: '前往 BOSS', exact: true }).evaluateAll(anchors => anchors.map(anchor => (anchor as HTMLAnchorElement).href))
  expect(links).toHaveLength(3)
  expect(links.every(link => new URL(link).pathname.startsWith('/job_detail/'))).toBe(true)
})

test('缺失链接：整页不可用时明确显示读取失败，不归因于筛选条件', async ({ page }) => {
  await mockExtension(page, 'invalid-page'); await start(page, '3')
  await expect(page.getByRole('heading', { name: '本次岗位读取未完成' })).toBeVisible()
  await expect(page.getByRole('heading', { name: '没有符合条件的岗位' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '清除筛选条件', exact: true })).toHaveCount(0)
  const commands = await page.evaluate(() => (window as unknown as { requests: { command: string }[] }).requests.map(r => r.command))
  expect(commands.filter(command => command === 'FETCH_PAGE')).toHaveLength(1)
  expect(commands.filter(command => command === 'FETCH_DETAIL')).toHaveLength(0)
})

test('缺失链接：后续整页异常时保留前页结果，不误报已读完', async ({ page }) => {
  await mockExtension(page, 'invalid-later-page'); await start(page, '3')
  await expectReaderLog(page, { event: 'failed', stage: 'list', page: 2, reason: 'missing_job_links' })
  await expect(page.getByRole('table').getByText('AI 产品实习生', { exact: true })).toBeVisible()
  await expect(page.getByText('已读到末页。', { exact: true })).toHaveCount(0)
  const pages = await page.evaluate(() => (window as unknown as { requests: { command: string; payload: { page: number } }[] }).requests.filter(r => r.command === 'FETCH_PAGE').map(r => r.payload.page))
  expect(pages).toEqual([1, 2])
})
test('当前浏览器读取本科岗位，真实详情链接，修改条件需重新搜索', async ({ page }) => {
  await mockExtension(page)
  const backendCalls: string[] = []
  page.on('request', request => { if (request.url().includes('/api/jobs')) backendCalls.push(request.url()) })
  await start(page)
  await expect(page.getByRole('table').getByText('AI 产品实习生')).toBeVisible()
  await expect(page.getByRole('table')).not.toContainText('大专测试岗位')
  await expect(page.getByRole('table')).not.toContainText('未披露测试岗位')
  const link = page.getByRole('table').getByRole('link', { name: '前往 BOSS', exact: true })
  await expect(link).toHaveAttribute('href', /job_detail\/synthetic-1\.html\?securityId=synthetic-security&lid=synthetic-lid$/)
  await expect(link).toHaveAttribute('target', '_blank')
  await expect(page.getByRole('button', { name: '继续读取', exact: true })).toBeVisible()
  await page.getByRole('button', { name: '继续读取', exact: true }).click()
  await expect(page.getByRole('table').getByText('第2页岗位')).toBeVisible()
  await page.getByRole('combobox', { name: '学历要求', exact: true }).selectOption('硕士')
  await expect(page.getByText('当前显示上次搜索的岗位。', { exact: true })).toBeVisible()
  await expect(page.getByRole('table').getByText('AI 产品实习生')).toBeVisible()
  const requests = await page.evaluate(() => (window as unknown as { requests: { command: string; payload: { degree?: string; page?: number } }[] }).requests)
  expect(requests.find(r => r.command === 'FETCH_PAGE')?.payload.degree).toBe('203')
  expect(requests.filter(r => r.command === 'FETCH_PAGE').map(r => r.payload.page)).toEqual([1, 2])
  expect(backendCalls).toEqual([])
  await expect(page.getByRole('button', { name: '企业官网', exact: true })).toBeEnabled()
  await expect(page.getByRole('button', { name: '人社', exact: true })).toBeEnabled()
  await expect(page.getByRole('button', { name: /一键投递|AI评分/ })).toHaveCount(0)
  await page.reload()
  await expect(page.getByRole('table')).toContainText('AI 产品实习生')
  await expect(page.getByRole('table')).toContainText('第2页岗位')
  expect(await page.evaluate(() => (window as unknown as { requests: { command: string }[] }).requests
    .filter(request => ['PREPARE', 'FETCH_PAGE', 'FETCH_DETAIL'].includes(request.command)))).toEqual([])
})
test('被平台阻止后保留已读岗位，不显示已读完', async ({ page }) => {
  await mockExtension(page, 'blocked'); await start(page, '3')
  await expectReaderLog(page, { event: 'failed', stage: 'list', page: 2 })
  await expect(page.getByRole('table').getByText('AI 产品实习生')).toBeVisible()
  await expect(page.getByText('已读到末页。', { exact: true })).toHaveCount(0)
  const commands = await page.evaluate(() => (window as unknown as { requests: { command: string }[] }).requests)
  expect(commands.filter(r => r.command === 'PREPARE')).toHaveLength(1)
  expect(commands.filter(r => r.command === 'FETCH_DETAIL')).toHaveLength(0)
  expect(commands.filter(r => ['FETCH_PAGE', 'FETCH_DETAIL'].includes(r.command)).map(r => r.command))
    .toEqual(['FETCH_PAGE', 'FETCH_PAGE'])
})
test('连续重复页暂停并保留待续读页码', async ({ page }) => {
  await mockExtension(page, 'repeated'); await start(page, '3')
  await expect(page.getByText('读取已暂停，可继续读取。')).toBeVisible()
  await expect(page.getByRole('table').locator('tbody tr')).toHaveCount(1)
  await expectReaderLog(page, { stopReason: 'repeated', nextPage: 3, endConfirmed: false })
  await expect(page.getByRole('button', { name: '恢复读取', exact: true })).toBeVisible()
})
test('单个重复页之后仍读取新岗位，并显示平台确认末页', async ({ page }) => {
  await mockExtension(page, 'duplicate-gap'); await start(page, '500')
  await expectReaderLog(page, { endConfirmed: true })
  await expect(page.getByRole('table')).toContainText('第3页岗位')
  await expectReaderLog(page, { candidates: { unique: 4, duplicates: 3 } })
})
test('空页缺少末页信号时在原页暂停，恢复后继续翻页', async ({ page }) => {
  await mockExtension(page, 'empty-unknown'); await start(page, '3')
  await expect(page.getByText('读取已暂停，可继续读取。')).toBeVisible()
  await expectReaderLog(page, { stopReason: 'unconfirmed', nextPage: 2 })
  await page.getByRole('button', { name: '恢复读取', exact: true }).click()
  await expectReaderLog(page, { endConfirmed: true })
  const pages = await page.evaluate(() => (window as unknown as { requests: { command: string; payload: { page?: number } }[] }).requests
    .filter(request => request.command === 'FETCH_PAGE').map(request => request.payload.page))
  expect(pages).toEqual([1, 2, 2, 3])
})
test('恢复接近页码上限的任务，读取第500页并明确停止原因', async ({ page }) => {
  await mockExtension(page, 'page-boundary'); await start(page)
  await expect(page.getByRole('button', { name: '继续读取', exact: true })).toBeVisible()
  await page.evaluate(() => new Promise<void>((resolve, reject) => {
    const opening = indexedDB.open('knowvia-job-search', 1)
    opening.onsuccess = () => {
      const db = opening.result, transaction = db.transaction('searches', 'readwrite')
      const store = transaction.objectStore('searches')
      const saved = store.get('latest')
      saved.onsuccess = () => store.put({ ...saved.result, run: { ...saved.result.run, pages_read: 499, next_page: 500 } }, 'latest')
      transaction.oncomplete = () => { db.close(); resolve() }
      transaction.onerror = () => { db.close(); reject(transaction.error) }
    }
  }))
  await page.reload()
  await expectReaderLog(page, { event: 'cache_restored', nextPage: 500 })
  await page.getByLabel('读取页数').selectOption('500')
  await page.getByRole('button', { name: '继续读取', exact: true }).click()
  await expect(page.getByText('已达到读取上限。')).toBeVisible()
  await expect(page.getByRole('table')).toContainText('第500页岗位')
  await expect(page.getByRole('button', { name: '继续读取', exact: true })).toHaveCount(0)
  const pages = await page.evaluate(() => (window as unknown as { requests: { command: string; payload: { page?: number } }[] }).requests
    .filter(request => request.command === 'FETCH_PAGE').map(request => request.payload.page))
  expect(pages).toEqual([500])
})
test('停止后在途响应不继续加入结果', async ({ page }) => {
  await mockExtension(page, 'slow'); await start(page, '3')
  await expect.poll(() => page.evaluate(() => (window as unknown as { requests: { command: string }[] }).requests.some(r => r.command === 'FETCH_PAGE'))).toBe(true)
  await page.getByRole('button', { name: '停止读取' }).click()
  await expect(page.getByText('读取已暂停。', { exact: true })).toBeVisible()
  await page.waitForTimeout(3500)
  await expect(page.getByRole('table')).toHaveCount(0)
})
test('没有扩展时提供同浏览器安装步骤，不启动独立浏览器', async ({ page }) => {
  await page.goto('/applications?source=boss')
  await expect(page.getByText('先连接你正在使用的浏览器')).toBeVisible()
  await page.getByRole('button', { name: '连接 BOSS', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('当前 Chrome 或 Edge')
  await expect(page.locator('body')).not.toContainText('Firefox')
})
test('手机展示与来源标志，无横向溢出', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockExtension(page); await start(page)
  await expect(page.getByRole('article').getByRole('heading', { name: 'AI 产品实习生' })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  expect(await page.locator('img[alt$="标志"]').evaluateAll(images => images.every(image => (image as HTMLImageElement).naturalWidth > 0))).toBe(true)
  await page.screenshot({ path: '../.local-preview/job-search-extension-mobile.png', fullPage: true })
})
