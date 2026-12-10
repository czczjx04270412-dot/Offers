import { chromium, expect, test } from '@playwright/test'
import { access, mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { initialFilters, jobFilterIssues, matchesJob, normalizeJob, type Job } from '../../../ai-job-application/consumer/src/model'
import { isJobPlatform, platformJobLink, platformJobPath, type JobPlatform } from '../../../ai-job-application/consumer/src/platforms'
import { platformJobTargets, requestJobAction, selectedApplicationTargets } from '../../../ai-job-application/consumer/src/jobActions'
import { sessionRow } from '../../../ai-job-application/consumer/src/catalogViewModel'
import { createReader } from '../../../ai-job-application/consumer/src/reader'

const extension = path.resolve(import.meta.dirname, '../../../ai-job-application/consumer/extension')

test('退休平台在模型、读取器和批量操作边界均拒绝，不转换为BOSS', async () => {
  const boss = normalizeJob({ encryptJobId: 'retirement-boss', jobName: '合成BOSS岗位' })!
  expect(boss).toBeTruthy()
  for (const retired of ['zhaopin', '51job']) {
    const platform = retired as JobPlatform
    expect(isJobPlatform(retired)).toBe(false)
    expect(normalizeJob({ platform, encryptJobId: 'retirement-boss', jobName: '旧平台' })).toBeNull()
    expect(platformJobLink(boss.url, platform)).toBeUndefined()
    expect(platformJobPath(platform, '/job_detail/retirement-boss.html')).toBe(false)
    expect(() => createReader(platform)).toThrow('不支持的招聘平台')
    expect(() => platformJobTargets([{ ...boss, platform }])).toThrow('Invalid selected job')
    expect(() => selectedApplicationTargets([{ ...sessionRow(boss), key: `${platform}:${boss.id}` }])).toThrow('Invalid selected job')
    const target = { ...platformJobTargets([boss])[0], platform }
    expect(await requestJobAction({ version: 1, operationId: 'retirement-fixture', action: 'greet',
      selection: { type: 'platform_jobs', jobs: [target] } })).toMatchObject({ status: 'blocked', code: 'INVALID_REQUEST' })
    expect(await requestJobAction({ version: 1, operationId: 'retirement-fixture', action: 'apply',
      selection: { type: 'selected_jobs', jobs: [{ source: 'platform', ...target }] } })).toMatchObject({ status: 'blocked', code: 'INVALID_REQUEST' })
  }
})

test('删除专用脚本和图标，扩展包仅声明支持的平台权限与命令', async () => {
  const manifest = JSON.parse(await readFile(path.join(extension, 'manifest.json'), 'utf8'))
  expect(manifest.host_permissions).not.toContain('https://www.zhaopin.com/*')
  expect(manifest.host_permissions.some((url: string) => /51job/.test(url))).toBe(false)
  for (const name of ['background.js', 'content.js']) {
    expect(await readFile(path.join(extension, name), 'utf8')).not.toMatch(/zhaopin|51job|智联|前程无忧/i)
  }
  for (const file of [path.join(extension, 'zhaopin.js'), path.join(extension, 'zhaopin-page.js'),
    path.resolve(extension, '../../legacy/scraper.py'), path.resolve(extension, '../../legacy/config.yaml'),
    path.resolve(import.meta.dirname, '../public/imgs/job-sources/51job.ico'),
    path.resolve(import.meta.dirname, '../public/imgs/job-sources/zhaopin.jpg')]) {
    await expect(access(file)).rejects.toThrow()
  }
})

test('共享Agent职责匹配保留真实开发岗位，排除只使用工具的职位', () => {
  const query = { ...initialFilters, keyword: 'agent开发' }
  const job = (title: string, description: string) => normalizeJob({ platform: 'liepin',
    jobUrl: 'https://www.liepin.com/job/123.shtml', jobName: title, postDescription: description, detailRead: true })!
  expect(matchesJob(job('java软件开发实习生', '岗位职责：开发仓储Java接口。\n任职要求：熟练使用AI，至少会一种Agent编程。'), query)).toBe(false)
  expect(matchesJob(job('JAVA开发实习生', '岗位职责：设计并实现Agent的工具使用接口，开发Agent的Skills。'), query)).toBe(true)
  expect(matchesJob(job('AI智能体开发', '开发智能体系统。'), query)).toBe(true)
  expect(matchesJob(job('ai实习生', '一、岗位要求\n熟悉Python。\n二、工作职责\n参与AI智能体应用开发与验证。'), query)).toBe(true)
  expect(matchesJob(job('AI安全开发实习生', '岗位要求：能够使用AI Agent辅助学习或开发。\n加分项：有Agent项目经验。'), query)).toBe(false)
  expect(matchesJob(job('产品助理（AI方向）', '岗位职责：参与Agent工作流设计，输出产品需求文档。'), query)).toBe(false)
  const boss = (title: string, description = '') => ({ ...job(title, description), platform: undefined })
  expect(matchesJob(boss('JAVA开发', '普通Java开发'), query)).toBe(false)
  expect(matchesJob(boss('为运营团队开发 Agent 的后端工程师'), query)).toBe(true)
  expect(matchesJob(boss('开发者社区运营（Agent 方向）', '参与搭建 Agent 社区'), query)).toBe(false)
  expect(matchesJob(boss('Agent 产品经理（开发方向）'), query)).toBe(false)
  expect(matchesJob(boss('Python 后端开发', '负责维护智能体的工具调用模块。'), query)).toBe(true)
  expect(matchesJob(boss('Python 后端开发', '负责使用 Agent 工具开发业务系统。'), query)).toBe(false)
  const incomplete = { ...boss('Python 后端开发', '团队负责后端业务'), detail_state: 'partial' as const }
  expect(jobFilterIssues(incomplete, query)).toContainEqual({ field: 'keyword', label: '岗位职责', missing: true })
})

test('旧来源链接归入全部，旧搜索缓存和排序偏好清理且有效缓存保留', async ({ page }, testInfo) => {
  const platformRequests: unknown[] = []
  await page.addInitScript(() => {
    (window as any).retirementReads = []
    window.addEventListener('message', event => {
      const message = event.data
      if (message?.channel !== 'knowvia-jobs-request') return
      ;(window as any).retirementReads.push(message)
      if (message.command === 'PING') window.postMessage({ channel: 'knowvia-jobs-response', version: 1,
        id: message.id, ok: true, data: { installed: true, browser_running: false } }, location.origin)
    })
  })
  await page.route('**/api/catalog/v1/jobs**', route => route.fulfill({ json: { items: [], total: 0, page: 1, pageSize: 20 } }))
  await page.goto('/applications')
  const active = [normalizeJob({ encryptJobId: 'kept-boss', jobName: '保留BOSS岗位' })!,
    normalizeJob({ platform: 'liepin', jobUrl: 'https://www.liepin.com/job/456.shtml', jobName: '保留猎聘岗位' })!]
  await page.evaluate(async ({ jobs, query }) => {
    await new Promise<void>((resolve, reject) => {
      const opening = indexedDB.open('knowvia-job-search', 1)
      opening.onupgradeneeded = () => opening.result.createObjectStore('searches')
      opening.onerror = () => reject(opening.error)
      opening.onsuccess = () => {
        const db = opening.result
        const tx = db.transaction('searches', 'readwrite')
        const store = tx.objectStore('searches')
        for (const [index, key] of ['latest', 'latest:liepin'].entries()) {
          store.put({ version: 1, savedAt: new Date().toISOString(), query, jobs: [jobs[index]], pending: [],
            seen: [jobs[index].id], sourceEnd: 'source_end', run: { state: 'done', message: '', found: 1,
              raw_count: 1, skipped_count: 0, pages_read: 1, next_page: 2, stop_reason: 'source_end' } }, key)
        }
        for (const key of ['latest:zhaopin', 'latest:zhaopin:query:old', 'latest:51job', 'latest:51job:query:old']) store.put({ retired: true }, key)
        store.put({ kept: true }, 'unrelated-record')
        tx.oncomplete = () => { db.close(); resolve() }
        tx.onerror = () => { db.close(); reject(tx.error) }
      }
    })
    localStorage.setItem('knowvia-job-sort:zhaopin', 'newest')
    localStorage.setItem('knowvia-job-sort:51job', 'newest')
    localStorage.setItem('knowvia-job-sort:boss', 'newest')
    localStorage.setItem('knowvia-job-sort:liepin', 'source')
    localStorage.setItem('unrelated-personal-setting', 'keep')
  }, { jobs: active as Job[], query: initialFilters })
  await page.goto('/applications?source=zhaopin')
  await expect(page).toHaveURL(/\/applications$/)
  const sources = page.getByRole('region', { name: '招聘来源' })
  await expect(sources.getByRole('button')).toHaveCount(6)
  await expect(sources.getByRole('button', { name: /智联|前程/ })).toHaveCount(0)
  await expect(page.getByRole('table')).toContainText('保留BOSS岗位')
  await expect(page.getByRole('table')).toContainText('保留猎聘岗位')
  expect(await page.evaluate(async () => {
    const keys = await new Promise<IDBValidKey[]>((resolve, reject) => {
      const opening = indexedDB.open('knowvia-job-search', 1)
      opening.onsuccess = () => {
        const db = opening.result
        const tx = db.transaction('searches', 'readonly')
        const request = tx.objectStore('searches').getAllKeys()
        request.onsuccess = () => resolve(request.result)
        tx.oncomplete = () => db.close()
        tx.onerror = () => reject(tx.error)
      }
    })
    return { keys, preferences: Object.keys(localStorage).filter(key => key.startsWith('knowvia-job-sort:')),
      personal: localStorage.getItem('unrelated-personal-setting') }
  })).toEqual({ keys: ['latest', 'latest:liepin', 'unrelated-record'],
    preferences: expect.arrayContaining(['knowvia-job-sort:boss', 'knowvia-job-sort:liepin']), personal: 'keep' })
  expect(await page.evaluate(() => Object.keys(localStorage).filter(key => /zhaopin|51job/.test(key)))).toEqual([])
  platformRequests.push(...await page.evaluate(() => (window as any).retirementReads.filter((message: any) => message.command !== 'PING')))
  expect(platformRequests).toEqual([])
  await page.goto('/applications?source=51job')
  await expect(page).toHaveURL(/\/applications$/)
  await page.screenshot({ path: testInfo.outputPath('sources-desktop.png'), fullPage: true })
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('sources-mobile.png'), fullPage: true })
})

test('真正扩展拒绝旧命令与旧平台负载，期间不访问平台或新建标签页', async () => {
  test.setTimeout(90_000)
  const profile = await mkdtemp(path.join(os.tmpdir(), 'knowvia-platform-retirement-'))
  const context = await chromium.launchPersistentContext(profile, {
    headless: true, channel: process.platform === 'win32' ? 'msedge' : 'chromium',
    ignoreDefaultArgs: ['--disable-extensions'], args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  })
  try {
    const accessed: string[] = []
    await context.route(/https:\/\/(?:www\.)?(?:zhipin|liepin|zhaopin|51job)\.com\//, route => {
      accessed.push(route.request().url())
      return route.abort()
    })
    const page = await context.newPage()
    await page.goto('http://127.0.0.1:5197/applications?source=boss')
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker')
    const before = context.pages().length
    const result = await worker.evaluate(async () => {
      const chrome = (globalThis as any).chrome
      const tab = (await chrome.tabs.query({})).find((tab: any) => tab.url?.includes('127.0.0.1:5197/applications'))
      const [result] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: async () => {
        const chrome = (globalThis as any).chrome
        const send = (command: string, payload?: object) => chrome.runtime.sendMessage({ channel: 'knowvia-jobs-request', version: 1, command, payload })
        return [await send('PING'), await send('OPEN_ZHAOPIN'),
          await send('PREPARE', { platform: 'zhaopin', keyword: 'Agent' }),
          await send('FETCH_PAGE', { platform: '51job', keyword: 'Agent' })]
      } })
      return result.result
    })
    expect(result[0]).toMatchObject({ ok: true, data: { platforms: ['boss', 'liepin', 'shixiseng'] } })
    expect(result[1]).toMatchObject({ ok: false, error: expect.stringContaining('不支持') })
    for (const response of result.slice(2)) expect(response).toEqual({ ok: false, error: '不支持的招聘平台。' })
    expect(accessed).toEqual([])
    expect(context.pages()).toHaveLength(before)
  } finally {
    await context.close()
    const resolved = path.resolve(profile)
    if (path.dirname(resolved) === path.resolve(os.tmpdir()) && path.basename(resolved).startsWith('knowvia-platform-retirement-')) {
      await rm(resolved, { recursive: true, force: true })
    }
  }
})
