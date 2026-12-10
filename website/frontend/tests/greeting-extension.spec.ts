import { test, expect, chromium, type Page } from '@playwright/test'
import { cp, mkdtemp, realpath, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { createGreetingSender, sendBossGreeting } from '../../../ai-job-application/consumer/extension/greetings.js'

const root = path.resolve(import.meta.dirname, '../../..').replaceAll('\\', '/')

test('BOSS 沟通按钮只计一次，独立入口有歧义时不点击', async ({ page }) => {
  const address = 'https://www.zhipin.com/job_detail/wrapped-greeting.html'
  const wrappedButton = '<div class="btn btn-startchat-wrap"><a class="btn btn-startchat" href="javascript:;">立即沟通</a></div>'
  let actions = wrappedButton
  await page.route('https://www.zhipin.com/**', route => route.request().url() !== address
    ? route.abort() : route.fulfill({ contentType: 'text/html; charset=utf-8', body: `
    <div class="job-banner">${actions}</div>
    <script>
      window._PAGE = {userId: 'synthetic-account'};
      document.querySelector('.job-banner').addEventListener('click', event => {
        document.body.dataset.clicked = event.target.className;
        event.target.textContent = '继续沟通';
      });
    </script>` }))
  const identity = { jobId: 'wrapped-greeting', accountId: 'synthetic-account', operationId: 'synthetic-operation' }
  const open = () => page.evaluate(sendBossGreeting, { ...identity, phase: 'open' })
  await page.goto(address)
  expect(await open()).toMatchObject({ state: 'opened' })
  await expect(page.locator('body')).toHaveAttribute('data-clicked', 'btn btn-startchat')
  expect(await page.evaluate(sendBossGreeting, { ...identity, phase: 'contact-status' })).toEqual({ contacted: true })

  actions = wrappedButton + '<div class="btn">立即沟通</div>'
  await page.reload()
  expect(await open()).toMatchObject({ state: 'failed', diagnostic: 'entry_unavailable' })
  await expect(page.locator('body')).not.toHaveAttribute('data-clicked', /./)

  actions = wrappedButton.replace('btn-startchat-wrap', 'btn-startchat-wrap disabled')
  await page.reload()
  expect(await open()).toMatchObject({ state: 'failed', diagnostic: 'entry_unavailable' })
  await expect(page.locator('body')).not.toHaveAttribute('data-clicked', /./)
})

test('聊天地址清理后只认当前岗位，同一 HR 切换岗位或账号均不能发送', async ({ page }) => {
  const identity = { jobId: 'position-a', accountId: 'account-a', operationId: 'fixture' }
  await page.route('https://www.zhipin.com/**', route => route.fulfill({ contentType: 'text/html', body: `
    <div class="chat-conversation"><header>same HR</header><textarea id="chat-input"></textarea><button>send</button></div>
    <script>window._PAGE = {userId:'account-a'};
      document.querySelector('.chat-conversation').__vue__ = { conversation$: { encryptJobId:'position-a' } };
      history.replaceState(null, '', '/web/geek/chat');</script>` }))
  await page.goto('https://www.zhipin.com/web/geek/chat?jobId=position-a&id=same-hr')
  const probe = () => page.evaluate(sendBossGreeting, { ...identity, phase: 'probe' })
  expect(await probe()).toMatchObject({ state: 'ready' })
  await page.evaluate(() => { (document.querySelector('.chat-conversation') as any).__vue__.conversation$.encryptJobId = 'position-b' })
  expect(await probe()).toMatchObject({ state: 'review', diagnostic: 'conversation_unconfirmed' })
  expect(await page.evaluate(sendBossGreeting, { ...identity, phase: 'send', text: 'fixture' })).toMatchObject({ state: 'template_not_sent', diagnostic: 'conversation_unconfirmed' })
  await expect(page.locator('textarea')).toHaveValue('')
  await page.evaluate(() => { (document.querySelector('.chat-conversation') as any).__vue__.conversation$ = {}; })
  expect(await probe()).toMatchObject({ state: 'review' })
  await page.locator('header').evaluate(node => {
    node.innerHTML = '<a href="/web/geek/chat?id=same-hr&jobId=position-a">current job</a>'
  })
  expect(await probe()).toMatchObject({ state: 'ready' })
  await page.locator('header a').evaluate(node => node.setAttribute('href', '/web/geek/chat?id=same-hr&jobId=position-b'))
  expect(await probe()).toMatchObject({ state: 'review' })
  await page.goto('https://www.zhipin.com/web/geek/chat?jobId=position-b&id=same-hr')
  expect(await probe()).toMatchObject({ state: 'review' })
  await page.evaluate(() => { (window as any)._PAGE.userId = 'account-b' })
  expect(await probe()).toMatchObject({ diagnostic: 'account_unconfirmed' })
})

test('结果状态复用旧发送回执，切换账号时只认当前账号的记录', async () => {
  const sender = { url: 'http://127.0.0.1:5197/applications', tab: { incognito: false } }
  const owner = 'http://127.0.0.1:5197:user-a:false'
  const receipts = [
    { jobId: 'legacy-sent', accountId: 'boss-a', state: 'sent' },
    { jobId: 'pending', accountId: 'boss-a', state: 'unknown' },
    { jobId: 'confirmed-contact', owner, accountId: 'boss-a', state: 'template_not_sent', contactConfirmed: true },
    { jobId: 'other-owner', owner: owner.replace('user-a', 'user-b'), accountId: 'boss-a', state: 'sent', updatedAt: '2026-11-20T04:00:00Z' },
    { jobId: 'other-contact', owner: owner.replace('user-a', 'user-b'), accountId: 'boss-a', state: 'template_not_sent', contactConfirmed: true },
    { jobId: 'new-sent', owner, accountId: 'boss-b', state: 'sent', updatedAt: '2026-11-20T05:00:00Z' },
  ]
  const greetings = createGreetingSender({ storage: { local: { get: async (key: string) => ({ [key]: receipts }) } } })
  const applied = { accountId: 'boss-a', jobIds: ['official'], syncedAt: '2026-11-20T03:00:00Z' }
  expect(await greetings.resultJobs(sender, 'user-a', applied, 'boss-a')).toMatchObject({
    accountId: 'boss-a', jobIds: ['official'], greetingJobIds: ['legacy-sent', 'confirmed-contact'],
  })
  expect(await greetings.resultJobs(sender, 'user-a', applied, undefined)).toMatchObject({
    accountId: 'boss-b', jobIds: [], greetingJobIds: ['new-sent'],
  })
})

async function send(page: Page, jobId: string, text = '合成招呼内容', operationId: string = randomUUID(), reviewTabId?: number, batchId?: string, retryUnsent = false) {
  return page.evaluate(
    async ({ module, jobId, text, operationId, reviewTabId, batchId, retryUnsent }) => {
      const { bridge } = await import(module)
      return bridge('SEND_GREETING', {
        operationId, reviewTabId, batchId, retryUnsent, userId: 'synthetic-knowvia-user',
        text,
        job: {
          platform: 'boss',
          jobId,
          company: '合成企业',
          title: '合成岗位',
          jobUrl: `https://www.zhipin.com/job_detail/${jobId}.html`,
        },
      })
    },
    {
      module: `/@fs/${root}/ai-job-application/consumer/src/bridge.ts`,
      jobId,
      text, operationId, reviewTabId, batchId, retryUnsent,
    },
  )
}
test('实际扩展仅在独立岗位页发送首次招呼，送达确认和未知结果均阻止重复发送', async ({}, testInfo) => {
  test.setTimeout(230000)
  const tempRoot = await realpath(os.tmpdir())
  const profile = await mkdtemp(path.join(tempRoot, 'knowvia-greeting-'))
  const extension = path.join(profile, 'extension')
  await cp(
    path.join(root, 'ai-job-application/consumer/extension'),
    extension,
    { recursive: true },
  )
  const context = await chromium.launchPersistentContext(
    path.join(profile, 'browser'),
    {
      channel: process.platform === 'win32' ? 'msedge' : 'chromium',
      headless: true,
      ignoreDefaultArgs: ['--disable-extensions'],
      args: [
        `--disable-extensions-except=${extension}`,
        `--load-extension=${extension}`,
        '--host-resolver-rules=MAP www.zhipin.com 127.0.0.1',
      ],
    },
  )
  const worker =
    context.serviceWorkers()[0] || (await context.waitForEvent('serviceworker'))
  // Keep extension-created fixture tabs blank until Playwright has attached routing.
  await worker.evaluate(() => {
    const create = chrome.tabs.create.bind(chrome.tabs)
    chrome.tabs.create = async (options) => {
      const tab = await create({ ...options, url: 'about:blank' })
      if ((globalThis as any).autoReleasePooledFixture) {
        await new Promise(resolve => setTimeout(resolve, 350))
        return chrome.tabs.update(tab.id, { url: options.url })
      }
      await new Promise<void>((resolve) => {
        const releases = ((globalThis as any).releaseGreetingFixtures ??= new Map())
        releases.set(tab.id, resolve)
      })
      return chrome.tabs.update(tab.id, { url: options.url })
    }
  })
  const delivered: { jobId: string; text: string }[] = []
  const promptActions: { jobId: string; action: string }[] = []
  const promptJobs = ['native-prompt', 'native-prompt-restore']
  const officialText = '您好，看到您的招聘信息，我很感兴趣，希望可以进一步沟通。'
  let verificationCleared = false
  let releaseSlow!: () => void
  const waitForSlow = new Promise<void>(resolve => { releaseSlow = resolve })
  let releaseFirstTwo!: () => void
  const holdFirstTwo = new Promise<void>(resolve => { releaseFirstTwo = resolve })
  try {
    await context.route('https://www.zhipin.com/**', async (route) => {
      const url = new URL(route.request().url())
      if (url.pathname === '/synthetic-greeting-prompt-action') {
        promptActions.push(route.request().postDataJSON())
        return route.fulfill({ json: { ok: true } })
      }
      if (url.pathname === '/synthetic-greeting-send') {
        const input = route.request().postDataJSON()
        delivered.push(input)
        if (input.jobId === 'parallel-slow') await waitForSlow
        if (/^native-pool-[01]$/.test(input.jobId)) await holdFirstTwo
        return route.fulfill({ json: { ok: true } })
      }
      const jobId = url.pathname.split('/').pop()!.replace('.html', '')
      const chatFixture = url.pathname === '/web/geek/chat' && url.searchParams.get('fixture')
      if (chatFixture === 'native-pool-same-tab' && url.searchParams.has('jobId'))
        return route.fulfill({ contentType: 'text/html', body: "<script>location.replace('/web/geek/chat?fixture=native-pool-same-tab')</script>" })
      if (['native-chat-ok', 'native-chat-child', 'native-chat-other', 'native-pool-child', 'native-pool-same-tab', ...promptJobs].includes(chatFixture || '')) {
        const headerJob = chatFixture === 'native-chat-other' ? 'unselected-position' : chatFixture
        let header = `<header data-encrypt-job-id="${chatFixture}"><a href="/job_detail/${headerJob}.html">合成岗位</a></header>`
        if (chatFixture === 'native-pool-child')
          header = `<header data-encrypt-job-id="${chatFixture}">合成岗位</header>`
        if (chatFixture === 'native-pool-same-tab')
          header = '<header>合成岗位</header><script>document.currentScript.parentElement.__vue__={conversation$:{encryptJobId:"native-pool-same-tab"}}</script>'
        if (promptJobs.includes(chatFixture || ''))
          header = `<header><span data-encrypt-job-id="${chatFixture}">合成岗位</span></header>`
        return route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<script>window._PAGE={userId:'synthetic-account'}</script>
          <div class="chat-conversation">${header}
          <div class="message-list"><div class="chat-job"><a href="/job_detail/quoted-job.html">消息里提到的其他岗位</a></div></div>
          <div id="chat-input" contenteditable="true" style="height:30px"></div><button id="submit">发送</button></div>
          <script>document.querySelector('#submit').onclick=async()=>{
            const text=document.querySelector('#chat-input').innerText;
            await fetch('/synthetic-greeting-send',{method:'POST',body:JSON.stringify({jobId:${JSON.stringify(chatFixture)},text})});
            const row=document.createElement('p');row.className='item-myself';row.textContent=text;
            const status=document.createElement('span');status.className='message-status';status.textContent='送达';
            row.append(status);document.querySelector('.chat-conversation').append(row);};</script>` })
      }
      if (jobId === 'pending.png') {
        await waitForSlow
        return route.fulfill({ status: 404 })
      }
      if (jobId === 'reviewable' && !verificationCleared)
        return route.fulfill({ contentType: 'text/html; charset=utf-8', body: "<script>location.replace('/web/passport/zp/security.html')</script>" })
      if (url.pathname === '/web/passport/zp/security.html' || url.pathname === '/')
        return route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<p>合成平台页面</p>' })
      if (promptJobs.includes(jobId) || jobId === 'native-chat-other') {
        const restore = jobId === 'native-prompt-restore'
        return route.fulfill({ contentType: 'text/html; charset=utf-8', body: `
          <script>window._PAGE={userId:'synthetic-account'}</script>
          <div class="job-banner"><div class="btn btn-startchat-wrap"><button class="btn" id="start">${restore ? '继续沟通' : '立即沟通'}</button></div></div>
          <div role="dialog" ${restore ? '' : 'hidden'}>
            <h2>已向<strong>BOSS</strong>发送消息</h2>
            <p>${officialText}</p>
            <footer><div class="btn"><button id="stay">留在此页</button></div><div class="btn"><button id="advance">继续沟通</button></div></footer>
          </div>
          <script>
            const jobId=${JSON.stringify(jobId)};
            const start=document.querySelector('#start');
            const record=action=>fetch('/synthetic-greeting-prompt-action',{method:'POST',body:JSON.stringify({jobId,action})});
            start.onclick=async()=>{
              if(start.textContent==='继续沟通') { await record('job-banner'); return; }
              await record('default-greeting');
              start.textContent='继续沟通';
              document.querySelector('[role="dialog"]').hidden=false;
            };
            document.querySelector('#stay').onclick=()=>record('stay');
            document.querySelector('#advance').onclick=async()=>{
              await record('continue');
              location.assign('/web/geek/chat?fixture='+jobId);
            };
          </script>` })
      }
      if (jobId.startsWith('native-')) {
        return route.fulfill({
          contentType: 'text/html; charset=utf-8',
          body: `<script>window._PAGE={userId:'synthetic-account'}</script>
            <button id="start">${['native-restore', 'native-audit-history', 'native-audit-unsent'].includes(jobId) ? '继续沟通' : '立即沟通'}</button>
            ${jobId === 'native-audit-error' ? '<aside class="job-recommend"><button>继续沟通</button></aside>' : ''}
            <div class="dialog-wrap startchat-dialog" hidden>
              <div class="startchat-content"><div class="left"><div class="message"><ul class="message-list"></ul></div>
              <div class="edit-area"><textarea class="input-area" placeholder="请简短描述您的问题"></textarea>
              <div class="send-message disable">发送</div></div></div></div></div>
            <script>
              const dialog=document.querySelector('.startchat-dialog'), editor=dialog.querySelector('textarea');
              const button=dialog.querySelector('.send-message'), messages=dialog.querySelector('.message-list');
              function append(text, state) {
                const li=document.createElement('li'); li.className='message-item';
                const status=document.createElement('span'); status.className='status success'; status.textContent=state;
                const body=document.createElement('p'); body.className='text'; body.textContent=text;
                li.append(status,body); messages.append(li); return status;
              }
              start.onclick=()=>{
                const id=${JSON.stringify(jobId)};
                if(id==='native-pool-child'){
                  const popup=window.open('','_blank');
                  setTimeout(()=>{if(popup)popup.location.href='/web/geek/chat?fixture='+id},150);return;
                }
                if(id==='native-pool-same-tab'){location.assign('/web/geek/chat?fixture='+id+'&jobId='+id);return;}
                if(id==='native-pool-late'){setTimeout(()=>{dialog.hidden=false;append(${JSON.stringify(officialText)},'已发送')},47000);return;}
                if(id==='native-chat-child'){window.open('/web/geek/chat?fixture='+id,'_blank');return;}
                if(id.startsWith('native-chat-')){location.assign('/web/geek/chat?fixture='+id);return;}
                if(id==='native-gate'||id.startsWith('native-pool-gate-')){location.assign('/web/passport/zp/security.html');return;}
                dialog.hidden=false; start.textContent='继续沟通';
                if(['native-draft','native-reselect'].includes(${JSON.stringify(jobId)}))editor.value='用户已有草稿';
                if(id==='native-draft')append(${JSON.stringify(officialText)},'已发送');
                else if(id!=='native-empty')setTimeout(()=>append(${JSON.stringify(officialText)},'已发送'),90);};
              editor.oninput=()=>button.classList.toggle('disable',!editor.value.trim());
              button.onclick=async()=>{
                if(button.classList.contains('disable'))return;
                const text=editor.value;editor.value='';button.classList.add('disable');
                await fetch('/synthetic-greeting-send',{method:'POST',body:JSON.stringify({jobId:${JSON.stringify(jobId)},text})});
                if(${JSON.stringify(jobId)}==='native-no-ack') {
                  messages.innerHTML=messages.innerHTML;
                  return;
                }
                const status=append(text,'发送中');
                setTimeout(()=>{status.textContent='已发送'},100);
              };
            </script>`,
        })
      }
      if (['confirmed-closed-early', 'confirmed-closed-late', 'missing-greeting-entry'].includes(jobId)) {
        const notice = '<button disabled>该职位已关闭，暂不可沟通</button>'
        const earliest = jobId === 'confirmed-closed-early' ? notice : ''
        const later = jobId === 'confirmed-closed-late'
        return route.fulfill({
          contentType: 'text/html; charset=utf-8',
          body: '<h1>合成岗位</h1><div class="job-banner"><div class="op-btn">' + earliest + '</div></div>'
            + '<div class="job-sec-text">测试说明：该职位已关闭</div>'
            + '<script>let scheduled=false;Object.defineProperty(window,"_PAGE",{get(){'
            + (later ? 'if(!scheduled){scheduled=true;setTimeout(()=>document.querySelector(".op-btn").innerHTML='
                + JSON.stringify(notice) + ',200);}' : '')
            + 'return {userId:"synthetic-account"};}});</script>',
        })
      }
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<script>window._PAGE={userId:'synthetic-account'};if(location.pathname.includes('parallel-slow'))history.replaceState(null,'',location.pathname+'?normalized=1')</script>
        <h1>合成岗位</h1><button id="start">${jobId === 'existing' ? '继续沟通' : '立即沟通'}</button>
        ${jobId === 'parallel-slow' ? '<img src="/pending.png">' : ''}
        <div class="chat-box" style="display:none"><div id="chat-input" contenteditable="true" style="min-height:40px"></div><button id="send">发送</button></div>
        <script>
          document.querySelector('#start').onclick=()=>document.querySelector('.chat-box').style.display='block';
          document.querySelector('#send').onclick=async()=>{
            const text=document.querySelector('#chat-input').innerText;
            await fetch('/synthetic-greeting-send',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({jobId:${JSON.stringify(jobId)},text})});
            const item=document.createElement('div');item.className='item-myself';
            const content=document.createElement('span');content.textContent=text;item.append(content);
            const status=document.createElement('span');status.className='message-status';status.textContent=${JSON.stringify(jobId === 'uncertain' ? '' : '送达')};item.append(status);
            document.querySelector('.chat-box').append(item);document.querySelector('#chat-input').textContent='';
          };
        </script>`,
      })
    })
    const userTab = await context.newPage()
    await userTab.goto('https://www.zhipin.com/web/geek/chat')
    const page = await context.newPage()
    await page.goto('/workspace/greetings')
    async function startFixtures(inputs: { jobId: string; text?: string; operationId?: string }[]) {
      const routes: Promise<void>[] = []
      const observePage = (opened: Page) => routes.push(opened.route('**/*', route => route.fallback()))
      context.on('page', observePage)
      const results = inputs.map(({ jobId, text, operationId }) => send(page, jobId, text, operationId))
      await expect
        .poll(() =>
          worker.evaluate(
            () => (globalThis as any).releaseGreetingFixtures?.size ?? 0,
          ),
        )
        .toBe(inputs.length)
      await expect.poll(() => routes.length).toBe(inputs.length)
      context.off('page', observePage)
      await Promise.all(routes)
      await worker.evaluate(() => {
        const releases = (globalThis as any).releaseGreetingFixtures
        for (const release of releases.values()) release()
        releases.clear()
      })
      return results
    }
    async function sendFixture(jobId: string, text?: string) {
      return (await startFixtures([{ jobId, text }]))[0]
    }
    expect(await sendFixture('first')).toMatchObject({ state: 'sent' })
    expect(await sendFixture('first')).toMatchObject({
      state: 'already_contacted',
    })
    expect(await sendFixture('existing')).toMatchObject({
      state: 'already_contacted',
    })
    expect(
      await sendFixture('uncertain', '这里写了送达，但平台尚未确认'),
    ).toMatchObject({ state: 'unknown' })
    expect(await sendFixture('uncertain')).toMatchObject({ state: 'unknown' })
    await expect.poll(() => delivered.length).toBe(2)
    expect(delivered.map((item) => item.jobId)).toEqual(['first', 'uncertain'])
    for (const id of ['confirmed-closed-early', 'confirmed-closed-late']) {
      expect(await sendFixture(id)).toMatchObject({
        state: 'failed', reason: 'job_closed', message: expect.stringContaining('确认该职位已关闭'),
      })
    }
    const unconfirmed = await sendFixture('missing-greeting-entry')
    expect(unconfirmed).toMatchObject({ state: 'failed', diagnostic: 'entry_unavailable' })
    expect(unconfirmed).not.toHaveProperty('reason')
    expect(delivered.map((item) => item.jobId)).toEqual(['first', 'uncertain'])
    const [slow, fast] = await startFixtures([{ jobId: 'parallel-slow' }, { jobId: 'parallel-fast' }])
    expect(await fast).toMatchObject({ state: 'sent' })
    await expect.poll(() => delivered.some(item => item.jobId === 'parallel-slow')).toBe(true)
    releaseSlow()
    expect(await slow).toMatchObject({ state: 'sent' })
    const sent = await worker.evaluate(async () => {
      const records = (await chrome.storage.local.get('knowvia-greeting-receipts'))['knowvia-greeting-receipts']
      return records.filter(item => item.state === 'sent').map(item => item.jobId).sort()
    })
    expect(sent).toEqual(['first', 'parallel-fast', 'parallel-slow'])
    const personalText = '您好，我对合成公司的产品实习岗位很感兴趣。\n期待交流。'
    await worker.evaluate(async () => {
      const key = 'knowvia-greeting-receipts'
      const records = (await chrome.storage.local.get(key))[key]
      records.push({ accountId: 'synthetic-account', jobId: 'native-restore', operationId: 'legacy', state: 'template_not_sent' })
      records.push({ accountId: 'synthetic-account', jobId: 'native-prompt-restore', operationId: 'legacy', state: 'template_not_sent' })
      await chrome.storage.local.set({ [key]: records })
    })
    // The old job tab is gone, but BOSS still offers the exact job's existing conversation.
    expect(await sendFixture('native-restore', personalText)).toMatchObject({ state: 'sent' })
    expect(await sendFixture('native-restore', personalText)).toMatchObject({ state: 'already_contacted' })
    expect(await sendFixture('native-prompt', personalText)).toMatchObject({ state: 'sent' })
    expect(await sendFixture('native-prompt', personalText)).toMatchObject({ state: 'already_contacted' })
    expect(await sendFixture('native-prompt-restore', personalText)).toMatchObject({ state: 'sent' })
    expect(promptActions).toEqual([
      { jobId: 'native-prompt', action: 'default-greeting' },
      { jobId: 'native-prompt', action: 'continue' },
      { jobId: 'native-prompt-restore', action: 'continue' },
    ])
    expect(await sendFixture('native-chat-ok', personalText)).toMatchObject({ state: 'sent' })
    expect(await sendFixture('native-chat-child', personalText)).toMatchObject({ state: 'sent' })
    const mismatchedAt = Date.now()
    expect(await sendFixture('native-chat-other', personalText)).toMatchObject({
      state: 'template_not_sent', contactConfirmed: true, stage: 'editor', diagnostic: 'conversation_unconfirmed',
    })
    expect(Date.now() - mismatchedAt).toBeLessThan(30_000)
    expect(await sendFixture('native-gate', personalText)).toMatchObject({ state: 'needs_review', reason: 'verification', pause: true })
    expect(await sendFixture('native-empty', personalText)).toMatchObject({ state: 'sent' })
    expect(await sendFixture('native-normal', personalText)).toMatchObject({ state: 'sent' })
    expect(await sendFixture('native-normal', personalText)).toMatchObject({ state: 'already_contacted' })
    expect(await sendFixture('native-same', officialText)).toMatchObject({ state: 'sent' })
    const draftOperation = randomUUID()
    const [draftAttempt] = await startFixtures([{ jobId: 'native-draft', text: personalText, operationId: draftOperation }])
    const draftReceipt = await draftAttempt
    expect(draftReceipt).toMatchObject({ state: 'template_not_sent', contactConfirmed: true, reviewTabId: expect.any(Number) })
    const diagnostic = await worker.evaluate(async () => {
      const { 'knowvia-greeting-receipts': records } = await chrome.storage.local.get('knowvia-greeting-receipts')
      return records.find(item => item.jobId === 'native-draft')
    })
    expect(diagnostic).toMatchObject({ state: 'template_not_sent', contactConfirmed: true, stage: 'existing_draft', updatedAt: expect.any(String) })
    expect(JSON.stringify(diagnostic)).not.toContain(personalText)
    const draftTab = context.pages().find(tab => tab.url().endsWith('/native-draft.html'))!
    await expect(draftTab.locator('textarea')).toHaveValue('用户已有草稿')
    await draftTab.locator('textarea').fill('')
    const draftBatch = randomUUID()
    expect(await send(page, 'native-draft', personalText, randomUUID(), draftReceipt.reviewTabId, draftBatch, true)).toMatchObject({ state: 'unknown' })
    expect(await send(page, 'native-draft', personalText, draftOperation, draftReceipt.reviewTabId, draftBatch, true)).toMatchObject({ state: 'sent' })
    expect(await send(page, 'native-draft', personalText, draftOperation, draftReceipt.reviewTabId, draftBatch, true)).toMatchObject({ state: 'unknown' })
    expect(await send(page, 'native-draft', personalText, draftOperation, draftReceipt.reviewTabId)).toMatchObject({ state: 'already_contacted' })
    expect(await sendFixture('native-reselect', personalText)).toMatchObject({ state: 'template_not_sent' })
    const retainedTab = context.pages().find(tab => tab.url().endsWith('/native-reselect.html'))!
    await retainedTab.locator('textarea').fill('')
    await worker.evaluate(async () => {
      const key = 'knowvia-greeting-receipts'
      const records = (await chrome.storage.local.get(key))[key]
      const legacy = records.find(item => item.jobId === 'native-reselect')
      delete legacy.stage
      delete legacy.updatedAt
      await chrome.storage.local.set({ [key]: records })
    })
    expect(await send(page, 'native-reselect', personalText)).toMatchObject({ state: 'sent' })
    expect(await sendFixture('native-no-ack', '您好')).toMatchObject({ state: 'unknown', contactConfirmed: true })
    expect(await sendFixture('native-no-ack', '您好')).toMatchObject({ state: 'unknown', contactConfirmed: true })
    expect(delivered.filter(item => item.jobId.startsWith('native-'))).toEqual([
      {jobId: 'native-restore', text: personalText},
      {jobId: 'native-prompt', text: personalText},
      {jobId: 'native-prompt-restore', text: personalText},
      {jobId: 'native-chat-ok', text: personalText},
      {jobId: 'native-chat-child', text: personalText},
      {jobId: 'native-empty', text: personalText}, {jobId: 'native-normal', text: personalText},
      {jobId: 'native-draft', text: personalText}, {jobId: 'native-reselect', text: personalText},
      {jobId: 'native-no-ack', text: '您好'},
    ])
    const operationId = randomUUID()
    const [attempt] = await startFixtures([{ jobId: 'reviewable', operationId }])
    const review = await attempt
    expect(review).toMatchObject({ state: 'needs_review', reason: 'verification', pause: true, reviewTabId: expect.any(Number) })
    const resume = () => send(page, 'reviewable', undefined, operationId, review.reviewTabId)
    expect(await resume()).toMatchObject({ state: 'needs_review', reviewTabId: review.reviewTabId })
    expect(await send(page, 'another-job', undefined, operationId, review.reviewTabId)).toMatchObject({ state: 'failed' })
    const visitOnReviewTab = async (path: string) => {
      const url = 'https://www.zhipin.com' + path
      await worker.evaluate(async ({ id, url }) => { await chrome.tabs.update(id, { url }) }, { id: review.reviewTabId, url })
      await expect.poll(() => worker.evaluate(async id => {
        const tab = await chrome.tabs.get(id)
        return tab.status === 'complete' && !tab.pendingUrl ? tab.url : undefined
      }, review.reviewTabId)).toBe(url)
    }
    await page.bringToFront()
    const focus = await page.evaluate(async ({ module, operationId, reviewTabId }) => {
      const { bridge } = await import(module)
      return bridge('FOCUS_GREETING', { jobId: 'reviewable', operationId, reviewTabId })
    }, { module: `/@fs/${root}/ai-job-application/consumer/src/bridge.ts`, operationId, reviewTabId: review.reviewTabId })
    expect(focus).toEqual({ focused: true })
    expect(await worker.evaluate(async id => (await chrome.tabs.get(id)).active, review.reviewTabId)).toBe(true)
    await visitOnReviewTab('/')
    expect(await resume()).toMatchObject({ state: 'needs_review', reason: 'home' })
    await visitOnReviewTab('/job_detail/wrong-job.html')
    expect(await resume()).toMatchObject({ state: 'needs_review', reason: 'other_job' })
    expect(delivered.some(item => item.jobId === 'reviewable' || item.jobId === 'wrong-job')).toBe(false)
    verificationCleared = true
    await visitOnReviewTab('/job_detail/reviewable.html')
    expect(await resume()).toMatchObject({ state: 'sent' })
    expect(await resume()).toMatchObject({ state: 'already_contacted' })
    expect(delivered.filter(item => item.jobId === 'reviewable')).toHaveLength(1)
    await worker.evaluate(async id => { await chrome.tabs.remove(id) }, review.reviewTabId)
    expect(await resume()).toMatchObject({ state: 'failed', message: expect.stringContaining('已关闭') })
    expect(userTab.url()).toBe('https://www.zhipin.com/web/geek/chat')
    await worker.evaluate(() => { (globalThis as any).autoReleasePooledFixture = true })
    const oldReview = await context.newPage()
    const redirected = await context.newPage()
    await oldReview.goto('https://www.zhipin.com/web/passport/zp/security.html?old-review')
    await redirected.goto('https://www.zhipin.com/?redirected-job')
    await worker.evaluate(async ({ ownerUrl, reviewUrl, redirectedUrl }) => {
      const tabs = await chrome.tabs.query({})
      const owner = tabs.find(tab => tab.url === ownerUrl)!
      const review = tabs.find(tab => tab.url === reviewUrl)!
      const displaced = tabs.find(tab => tab.url === redirectedUrl)!
      await chrome.storage.session.set({
        'knowvia-greeting-tabs': [review, displaced].map(tab => ({
          tabId: tab.id, owner: owner.id, windowId: owner.windowId, path: '/job_detail/old-job.html', review: tab === review,
        })),
        ['knowvia-greeting-review:' + review.id]: { owner: owner.id, operationId: 'previous-operation', jobId: 'old-job' },
      })
    }, { ownerUrl: page.url(), reviewUrl: oldReview.url(), redirectedUrl: redirected.url() })
    const batchId = randomUUID()
    const targets = [...Array.from({ length: 8 }, (_, i) => 'native-pool-' + i), 'native-pool-child', 'native-pool-same-tab', 'native-pool-late']
    const before = new Set(context.pages())
    const created = new Set<Page>()
    context.on('page', tab => created.add(tab))
    const consume = async () => {
      for (let job = targets.shift(); job; job = targets.shift()) {
        expect(await send(page, job, '合成模板 ' + job, randomUUID(), undefined, batchId)).toMatchObject({ state: 'sent' })
      }
    }
    const work = Promise.allSettled(Array.from({ length: 2 }, consume))
    try {
      await expect.poll(() => delivered.filter(item => /^native-pool-[01]$/.test(item.jobId)).length, { timeout: 10000 }).toBe(2)
      expect(await send(page, 'native-pool-overflow', personalText, randomUUID(), undefined, batchId)).toMatchObject({ state: 'queued' })
    } finally {
      releaseFirstTwo()
      for (const result of await work) if (result.status === 'rejected') throw result.reason
    }
    expect(created.size).toBe(3)
    const batchMessages = delivered.filter(item => item.jobId.startsWith('native-pool-'))
    expect(new Set(batchMessages.map(item => item.jobId)).size).toBe(11)
    expect(batchMessages).toHaveLength(11)
    for (const item of batchMessages) expect(item.text).toBe('合成模板 ' + item.jobId)
    expect(oldReview.url()).toBe('https://www.zhipin.com/web/passport/zp/security.html?old-review')
    expect(redirected.url()).toBe('https://www.zhipin.com/?redirected-job')
    const statuses = await page.evaluate(async module => {
      const { bridge } = await import(module)
      return bridge('READ_BOSS_APPLICATIONS', { forResults: true, cachedOnly: true, userId: 'synthetic-knowvia-user' })
    }, `/@fs/${root}/ai-job-application/consumer/src/bridge.ts`)
    expect(statuses.greetingJobIds).toEqual(expect.arrayContaining(batchMessages.map(item => item.jobId)))
    expect(statuses.greetingJobIds).toEqual(expect.arrayContaining(['native-chat-other', 'native-no-ack']))
    expect(statuses.greetingJobIds).not.toContain('uncertain')
    const afterSyncFailure = await page.evaluate(async module => {
      const { bridge } = await import(module)
      return bridge('READ_BOSS_APPLICATIONS', { forResults: true, force: true, userId: 'synthetic-knowvia-user' })
    }, `/@fs/${root}/ai-job-application/consumer/src/bridge.ts`)
    expect(afterSyncFailure.greetingJobIds).toEqual(expect.arrayContaining(batchMessages.map(item => item.jobId)))
    await page.evaluate(async ({ module, batchId }) => {
      const { bridge } = await import(module)
      await bridge('FINISH_GREETING_BATCH', { batchId })
    }, { module: `/@fs/${root}/ai-job-application/consumer/src/bridge.ts`, batchId })
    const isNativePopup = (tab: Page) => tab.url().endsWith('/web/geek/chat?fixture=native-pool-child')
    await expect.poll(() => context.pages().filter(tab => !before.has(tab) && !isNativePopup(tab)).length).toBe(0)
    for (const tab of context.pages().filter(tab => !before.has(tab) && isNativePopup(tab))) await tab.close()
    await worker.evaluate(async () => {
      const key = 'knowvia-greeting-receipts'
      const saved = (await chrome.storage.local.get(key))[key] || []
      const rows = [['native-audit-history', 'unknown'], ['native-audit-new', 'unknown'],
        ['native-audit-unsent', 'template_not_sent'], ['native-audit-error', 'template_not_sent']]
      await chrome.storage.local.set({ [key]: [...saved, ...rows.map(([jobId, state]) => ({
        accountId: 'synthetic-account', jobId, state, updatedAt: new Date().toISOString(),
      }))] })
    })
    const audit = await page.evaluate(async module => {
      const { bridge } = await import(module)
      const jobs = ['native-audit-history', 'native-audit-new', 'native-audit-unsent', 'native-audit-error'].map(jobId =>
        ({ jobId, jobUrl: `https://www.zhipin.com/job_detail/${jobId}.html` }))
      return bridge('VERIFY_BOSS_CONTACTS', { userId: 'synthetic-knowvia-user', jobs })
    }, `/@fs/${root}/ai-job-application/consumer/src/bridge.ts`)
    expect(audit).toEqual({ checked: 4, confirmed: ['native-audit-history', 'native-audit-unsent'], remaining: 2, pause: '' })
    expect(delivered.some(item => item.jobId.startsWith('native-audit-'))).toBe(false)
    const afterAudit = await page.evaluate(async module => {
      const { bridge } = await import(module)
      return bridge('READ_BOSS_APPLICATIONS', { forResults: true, cachedOnly: true, userId: 'synthetic-knowvia-user' })
    }, `/@fs/${root}/ai-job-application/consumer/src/bridge.ts`)
    expect(afterAudit.greetingJobIds).toEqual(expect.arrayContaining(['native-audit-history', 'native-audit-unsent']))
    expect(afterAudit.greetingJobIds).not.toContain('native-audit-error')
    const retained = await worker.evaluate(async () => {
      const key = 'knowvia-greeting-receipts'
      return (await chrome.storage.local.get(key))[key].filter(item => ['native-audit-history', 'native-audit-unsent'].includes(item.jobId))
    })
    expect(retained).toMatchObject([
      { jobId: 'native-audit-history', state: 'unknown', contactConfirmed: true },
      { jobId: 'native-audit-unsent', state: 'template_not_sent', contactConfirmed: true },
    ])
    const heldBatch = randomUUID()
    const held = await Promise.all(Array.from({ length: 2 }, (_, id) => send(page, 'native-pool-gate-' + id, personalText, randomUUID(), undefined, heldBatch)))
    for (const result of held) expect(result).toMatchObject({ state: 'needs_review', reason: 'verification', pause: true, reviewTabId: expect.any(Number) })
    expect(new Set(held.map(result => result.reviewTabId)).size).toBe(2)
    const heldState = await worker.evaluate(async ids => {
      const key = 'knowvia-greeting-tabs'
      const keys = ids.map(id => 'knowvia-greeting-review:' + id)
      const values = await chrome.storage.session.get([key, ...keys])
      return { slots: values[key].length, reviews: keys.filter(key => values[key]).length }
    }, held.map(result => result.reviewTabId))
    expect(heldState).toEqual({ slots: 0, reviews: 2 })
    expect(context.pages().filter(tab => !before.has(tab))).toHaveLength(2)
    await page.screenshot({
      path: testInfo.outputPath('greeting-settings-extension.png'),
      fullPage: true,
    })
  } catch (error) {
    const worker = context.serviceWorkers()[0]
    const tabs = worker
      ? await worker.evaluate(async () => chrome.tabs.query({}))
      : []
    await testInfo.attach('synthetic-tabs.json', {
      body: JSON.stringify({
        tabs,
        delivered,
        pages: context.pages().map((page) => page.url()),
      }),
      contentType: 'application/json',
    })
    throw error
  } finally {
    releaseSlow()
    await context.close()
    const resolved = await realpath(profile)
    if (
      path.dirname(resolved) !== tempRoot ||
      !path.basename(resolved).startsWith('knowvia-greeting-')
    )
      throw new Error('Unexpected temporary browser path')
    await rm(resolved, { recursive: true, force: true })
  }
})
