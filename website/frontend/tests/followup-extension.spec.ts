import { test, expect, chromium } from '@playwright/test'
import { cp, mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

test('实际扩展从普通岗位页读取跟进，点击外部会话确认回复且重进后保持已查看', async ({}, testInfo) => {
  const profile = await mkdtemp(path.join(os.tmpdir(), 'knowvia-followup-'))
  const extension = path.join(profile, 'extension')
  await cp(path.resolve(import.meta.dirname, '../../../ai-job-application/consumer/extension'), extension, { recursive: true })
  const context = await chromium.launchPersistentContext(path.join(profile, 'browser'), {
    channel: process.platform === 'win32' ? 'msedge' : 'chromium', headless: true,
    ignoreDefaultArgs: ['--disable-extensions'], args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  })
  let version = 'reply-1'
  const requests: string[] = []
  try {
    await context.route('https://www.zhipin.com/**', route => {
      const url = new URL(route.request().url())
      requests.push(route.request().method() + ' ' + url.pathname)
      if (url.pathname.includes('geekDeliverList')) return route.fulfill({ json: { code: 0, zpData: { hasMore: false, cardList: Array.from({ length: 11 }, (_, index) => ({ encryptJobId: `job-${index}`, jobName: `合成岗位${index}`, brandName: '合成企业' })) } } })
      if (url.pathname.includes('geekFilterByLabel')) return route.fulfill({ json: { code: 0, zpData: { friends: [{ uniqueId: 'hr-one', friendId: 2000, encryptJobId: 'job-0', lastMsgId: version, lastIsSelf: false, unreadCount: 1 }] } } })
      return route.fulfill({ contentType: 'text/html', body: '<script>window._PAGE={userId:"synthetic-account"}</script><p>合成普通岗位页</p>' })
    })
    const boss = await context.newPage()
    await boss.goto('https://www.zhipin.com/web/geek/job')
    await context.route('https://resume.shixiseng.com/**', route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<script>
      window.$nuxt={$store:{state:{isLogin:true,userInfo:{uuid:'synthetic-shixiseng'}}},$proxyApi:{my:{getDeliverdList:async params=>({code:100,total:params.stype==='delivered'?1:0,msg:params.stype==='delivered'?[{uuid:'delivery-one',deliver_status:'delivered',time:1794528000,intern:{company_name:'实习僧合成企业',intern_name:'实习僧合成岗位'}}]:[]})}}};
    </script>` }))
    const shixiseng = await context.newPage()
    await shixiseng.goto('https://resume.shixiseng.com/my/delivered')
    const page = await context.newPage()
    await page.route('**/api/applications/v1/**', route => route.fulfill({ json: { token: 'synthetic', ready: true, identityMode: 'local-browser', state: 'disconnected' } }))
    await page.goto('http://127.0.0.1:5197/workspace/applications')
    const group = page.locator('details').first()
    const shixisengGroup = page.locator('details').nth(2)
    await expect(shixisengGroup.locator('summary')).toContainText('1 条记录')
    await shixisengGroup.locator('summary').click()
    await expect(shixisengGroup.getByRole('table')).toContainText('实习僧合成企业')
    await expect(group.getByLabel('BOSS直聘有新回复')).toBeVisible()
    expect(requests.some(value => value.endsWith('/web/geek/chat'))).toBe(false)
    await group.locator('summary').click()
    await expect(group.locator('tbody tr')).toHaveCount(10)
    await group.getByRole('button', { name: '下一页' }).click()
    await expect(group.locator('tbody tr')).toHaveCount(1)
    await group.getByRole('button', { name: '上一页' }).click()
    const popupPromise = page.waitForEvent('popup')
    await group.locator('tbody tr').first().getByRole('link', { name: '前往聊天' }).click()
    const popup = await popupPromise
    await expect(group.getByLabel('BOSS直聘有新回复')).toHaveCount(0)
    await popup.close()
    await page.getByRole('navigation', { name: '工作台分区' }).getByRole('link', { name: '简历优化记录' }).click()
    await page.getByRole('navigation', { name: '工作台分区' }).getByRole('link', { name: '投递跟进' }).click()
    await expect(group.locator('summary')).toContainText('11 条记录')
    await expect(group.getByLabel('BOSS直聘有新回复')).toHaveCount(0)
    version = 'reply-2'
    await group.locator('summary').click()
    await group.getByRole('button', { name: '同步记录' }).click()
    await expect(group.getByLabel('BOSS直聘有新回复')).toBeVisible()
    await testInfo.attach('read-only-requests', { body: JSON.stringify(requests), contentType: 'application/json' })
    expect(requests.every(value => value.startsWith('GET '))).toBe(true)
    await expect(page.getByRole('textbox', { name: '消息内容' })).toHaveCount(0)
  } finally {
    await context.close()
    if (!path.resolve(profile).startsWith(path.join(os.tmpdir(), 'knowvia-followup-'))) throw new Error('Unexpected temporary profile')
    await rm(profile, { recursive: true, force: true })
  }
})
