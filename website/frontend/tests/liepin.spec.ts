import { chromium, expect, test } from '@playwright/test'
import { cp, mkdtemp, rm } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { parseLiepinDocument } from '../../../ai-job-application/consumer/extension/liepin-page.js'
import { liepinParameters, liepinSearchForm, liepinData, liepinJobs } from '../../../ai-job-application/consumer/extension/liepin.js'
import { initialFilters, matchesJob, normalizeJob } from '../../../ai-job-application/consumer/src/model'
import { platformJobLink, platformJobId } from '../../../ai-job-application/consumer/src/platforms'
import { platformJobTargets, selectedApplicationTargets } from '../../../ai-job-application/consumer/src/jobActions'
import { sessionRow } from '../../../ai-job-application/consumer/src/catalogViewModel'

const options = {
  dqs: [{ name: '广东', code: '050', children: [{ name: '深圳', code: '050090' }] }], hotCities: [],
  educations: [{ name: '本科', code: '040' }], workExperiences: [{ name: '实习生', code: 'int' }, { name: '应届生', code: '010' }],
}
const query = { keyword: 'Agent', city: '深圳', degree: '本科', job_type: '实习', page: 1 }

function searchResponse(currentPage: number) {
  const jobs = Array.from({ length: 2 }, (_, offset) => {
    const id = currentPage * 2 + offset + 1
    return { job: { jobId: String(id), jobKind: offset ? '1' : '2', title: id === 2 ? 'Java开发实习' : id === 4 ? '普通软件开发' : 'Agent开发实习' + id,
      link: `https://www.liepin.com/${offset ? 'a' : 'job'}/${id}.shtml`, salary: offset ? '200-300元/天' : '20-30k·14薪',
      dq: '深圳-南山区', requireEduLevel: '本科', requireWorkYears: '在校', jobCardTags: ['实习', '本科'] },
      comp: { compName: '合成企业' + id, compIndustry: '人工智能' }, privateAccount: 'must-not-leave-source' }
  })
  return { flag: 1, data: { pagination: { currentPage, pageSize: 2, totalPage: 2 }, data: { jobCardList: jobs },
    passThroughData: { privateAccount: 'must-not-leave-source' } } }
}

function detailFixture(url: string) {
  const id = Number(new URL(url).pathname.match(/(\d+)\.shtml$/)![1])
  const body = id === 4 ? '岗位职责：开发普通软件。任职要求：会使用AI编程助手。' : '岗位职责：开发Agent系统的工具调用模块。毕业时间：2027年 招聘截止日期：2027.06.30'
  return `<h1>合成岗位</h1><div data-selector="job-intro-content">${body}</div>
    <script type="application/ld+json">{"@type":"JobPosting","url":"${url}","datePosted":"2026-11-12"}</script>`
}

test('猎聘企业与猎头链接、身份和字段按平台隔离', () => {
  for (const family of ['job', 'a']) {
    const url = `https://www.liepin.com/${family}/123.shtml?pgRef=synthetic`
    expect(platformJobLink(url, 'liepin')).toBe(url)
    expect(platformJobId(url, 'liepin')).toBe(`${family}/123`)
    expect(() => liepinParameters({ jobId: `${family}/123`, url }, true)).not.toThrow()
    const job = normalizeJob({ platform: 'liepin', jobUrl: url, jobName: 'Agent开发实习', salaryDesc: '200-300元/天',
      jobDegree: '本科', jobTypeName: '实习', postDescription: '毕业时间：2027年 招聘截止日期：2027.06.30', detailRead: true })!
    expect(job).toMatchObject({ platform: 'liepin', graduate_year: '2027', deadline: '2027-06-30', detail_state: 'complete' })
    expect(platformJobTargets([job])[0]).toMatchObject({ platform: 'liepin', jobId: `${family}/123` })
    expect(selectedApplicationTargets([sessionRow(job)])[0]).toMatchObject({ platform: 'liepin', jobId: `${family}/123` })
    expect(sessionRow(job).linkLabel).toBe('前往 猎聘')
  }
  for (const url of ['https://www.liepin.com/', 'https://evil.test/job/123.shtml',
    'https://www.liepin.com:444/job/123.shtml', 'https://www.liepin.com/job/a.shtml']) expect(platformJobLink(url, 'liepin')).toBeUndefined()
  expect(() => liepinParameters({ jobId: 'job/123', url: 'https://www.liepin.com/a/123.shtml' }, true)).toThrow()
  const job = normalizeJob({ platform: 'liepin', jobUrl: 'https://www.liepin.com/job/123.shtml', jobName:'Java开发',
    postDescription:'岗位职责：开发普通后台系统。任职要求：会使用AI Agent工具。', detailRead:true })!
  expect(matchesJob(job, { ...initialFilters, keyword:'Agent开发' })).toBe(false)
})


test('猎聘后台搜索编码来自平台条件，招聘类型不混用招聘方类型', () => {
  expect(liepinSearchForm(query, options)).toMatchObject({ key: 'Agent', dq: '050090', eduLevel: '040',
    workYearCode: 'int', jobKind: '', currentPage: 0, pageSize: 40 })
  expect(liepinSearchForm({ ...query, page: 2, job_type: '校招' }, options)).toMatchObject({ workYearCode: '010', currentPage: 1 })
  expect(liepinSearchForm({ ...query, city: '全国', degree: '', job_type: '' }, undefined)).toMatchObject({ dq: '410' })
  expect(() => liepinSearchForm({ ...query, city: '不存在' }, options)).toThrow('未提供所选')
  expect(() => liepinSearchForm(query, { ...options, workExperiences: [] })).toThrow('未提供所选')
})

test('猎聘后台响应字段白名单、严格页码、正常空结果与拒绝状态', () => {
  const first = liepinJobs(liepinData(searchResponse(0)), query)
  expect(first.jobs).toHaveLength(2)
  expect(first.hasMore).toBe(true)
  expect(first.jobs[0]).toMatchObject({ platform: 'liepin', salaryDesc: '20-30k·14薪', jobTypeName: '实习' })
  expect(JSON.stringify(first)).not.toContain('must-not-leave-source')
  expect(liepinJobs(liepinData(searchResponse(1)), { ...query, page: 2 }).hasMore).toBe(false)
  expect(() => liepinJobs(liepinData(searchResponse(0)), { ...query, page: 2 })).toThrow('分页格式')
  expect(() => liepinJobs({ ...searchResponse(0).data, pagination: { currentPage: null, pageSize: 40, totalPage: 0 } }, query)).toThrow('分页格式')
  expect(liepinJobs({ pagination: { currentPage: 0, pageSize: 40, totalPage: 0 }, data: { jobCardList: [] } }, query))
    .toEqual({ jobs: [], hasMore: false })
  expect(() => liepinData({ flag: 0, code: '-1401' })).toThrow('尚未登录或登录已失效')
  expect(() => liepinData({ flag: 0 })).toThrow('后台读取已暂停')
})

test('猎聘静态详情解析当前岗位的届数截止时间，脚本和推荐岗位保持隔离', async ({ page }) => {
  await page.goto('http://127.0.0.1:5197/')
  const url = 'https://www.liepin.com/job/1.shtml'
  const html = detailFixture(url) + '<aside>推荐岗位：毕业时间：2029年</aside><script>window.remoteExecuted=true</script>'
  const detail = await page.evaluate(parseLiepinDocument, { html, url })
  expect(detail).toMatchObject({ postDescription: expect.stringContaining('2027年'), publishTime: '2026-11-12' })
  expect(JSON.stringify(detail)).not.toContain('2029')
  expect(await page.evaluate(() => (window as any).remoteExecuted)).toBeUndefined()
  expect(await page.evaluate(parseLiepinDocument, { url, html: '<div class="job-title-box">合成校招岗位</div><dd data-selector="job-intro-content">岗位描述</dd><script type="application/ld+json">{"@type":"JobPosting","validThrough":"2027-06-30"}</script>' }))
    .toMatchObject({ postDescription: '岗位描述', applicationDeadline: '2027-06-30' })
})

test('猎聘登录、访问限制、空正文和其他岗位的结构化日期分别处理', async ({ page }) => {
  await page.goto('http://127.0.0.1:5197/')
  const url = 'https://www.liepin.com/a/123.shtml'
  for (const html of ['<p>请完成安全验证</p>', '<h1>岗位</h1><div class="job-description">登录查看完整内容</div>',
    '<h1>岗位</h1><div class="job-description"></div>', '<h1>只有标题</h1>']) {
    expect(await page.evaluate(parseLiepinDocument, { html, url })).toHaveProperty('error')
  }
  expect(await page.evaluate(parseLiepinDocument, { url, html: '<h1>岗位</h1><div class="job-description">明确正文</div><script type="application/ld+json">{"@type":"JobPosting","url":"https://evil.test/a/123.shtml","datePosted":"2026-01-01"}</script>' }))
    .toEqual({ postDescription: '明确正文' })
})

test('猎聘实际扩展零平台标签读取、过滤职责、翻页补详情、缓存和拒绝后保留结果', async ({}, testInfo) => {
  test.setTimeout(90_000)
  const profile = await mkdtemp(path.join(os.tmpdir(), 'knowvia-liepin-test-'))
  const extension = path.join(profile, 'extension')
  await cp(path.resolve(import.meta.dirname, '../../../ai-job-application/consumer/extension'), extension, { recursive: true })
  const context = await chromium.launchPersistentContext(path.join(profile, 'browser'), {
    headless: true, channel: process.platform === 'win32' ? 'msedge' : 'chromium', ignoreDefaultArgs: ['--disable-extensions'],
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  })
  try {
    const requests: any[] = []
    let denied = false, details = 0, conditionRequests = 0
    await context.route('https://api-c.liepin.com/**', async route => {
      expect(route.request().isNavigationRequest()).toBe(false)
      expect(route.request().headers()['x-fscp-std-info']).toBe(JSON.stringify({ client_id: '40108' }))
      if (new URL(route.request().url()).pathname.endsWith('pc-search-job-cond-init')) {
        conditionRequests++
        expect(route.request().postData()).toBe('selectedDqCode=410')
        await route.fulfill({ json: { flag: 1, data: options } })
      } else {
        const body = route.request().postDataJSON()
        requests.push(body)
        expect(body.data.mainSearchPcConditionForm).toMatchObject({ key: 'Agent', dq: '050090', eduLevel: '040', workYearCode: 'int' })
        await route.fulfill({ json: denied ? { flag: 0, code: '-1401', privateAccount: 'must-not-leave-source' }
          : searchResponse(body.data.mainSearchPcConditionForm.currentPage) })
      }
    })
    await context.route('https://www.liepin.com/**', async route => {
      expect(route.request().isNavigationRequest()).toBe(false)
      details++
      await route.fulfill({ contentType: 'text/html', body: detailFixture(route.request().url()) })
    })
    const page = await context.newPage()
    let createdTabs = 0
    context.on('page', () => { createdTabs++ })
    await page.route('**/api/catalog/v1/jobs**', route => route.fulfill({ json: { items: [], total: 0, page: 1, pageSize: 20 } }))
    await page.goto('http://127.0.0.1:5197/applications?source=liepin')
    await expect(page.getByText('后台读取已就绪', { exact: true })).toBeVisible()
    await page.getByLabel('岗位或公司关键词').fill('agent开发')
    await page.getByRole('combobox', { name: '工作城市', exact: true }).selectOption('深圳')
    await page.getByRole('combobox', { name: '学历要求', exact: true }).selectOption('本科')
    await page.getByRole('group', { name: '招聘类型' }).getByRole('button', { name: '实习', exact: true }).click()
    await page.getByLabel('读取页数').selectOption('3')
    await page.getByRole('button', { name: '搜索岗位', exact: true }).click()
    await expect(page.getByText('已读到 猎聘 本次搜索返回的末页', { exact: false })).toBeVisible({ timeout: 45000 })
    await expect(page.getByRole('table').locator('tbody tr')).toHaveCount(3)
    await expect(page.getByRole('table')).toContainText('Java开发实习')
    await expect(page.getByRole('table')).not.toContainText('普通软件开发')
    await expect(page.getByRole('table')).toContainText('2027届')
    await expect(page.getByRole('table')).toContainText('2027-06-30')
    expect(requests.map(request => request.data.mainSearchPcConditionForm.currentPage)).toEqual([0, 1])
    expect(conditionRequests).toBe(1)
    expect(details).toBe(4)
    expect(createdTabs).toBe(0)
    await expect(page.getByRole('link', { name: '前往 猎聘' }).first()).toHaveAttribute('href', /^https:\/\/www\.liepin\.com\/(job|a)\/\d+\.shtml/)
    await page.reload()
    await expect(page.getByRole('table').locator('tbody tr')).toHaveCount(3)
    expect(requests).toHaveLength(2)
    denied = true
    await page.getByRole('button', { name: '读取最新', exact: true }).click()
    await expect(page.getByText('猎聘尚未登录或登录已失效', { exact: false })).toBeVisible()
    expect(requests).toHaveLength(3)
    expect(details).toBe(4)
    expect(createdTabs).toBe(0)
    await expect(page.getByRole('table').locator('tbody tr')).toHaveCount(3)
    await page.getByRole('button', { name: '全部', exact: true }).click()
    await expect(page.getByText('本次猎聘读取 3 个', { exact: false })).toBeVisible()
    await page.setViewportSize({ width: 390, height: 844 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await page.screenshot({ path: testInfo.outputPath('liepin-background-mobile.png'), fullPage: true })
  } finally {
    await context.close()
    const resolved = path.resolve(profile)
    if (path.dirname(resolved) === path.resolve(os.tmpdir()) && path.basename(resolved).startsWith('knowvia-liepin-test-')) {
      await rm(resolved, { recursive: true, force: true })
    }
  }
})
