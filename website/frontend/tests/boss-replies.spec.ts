import { expect, test } from '@playwright/test'
import {
  readBossReplies,
  createFollowup,
} from '../../../ai-job-application/consumer/extension/followup.js'

test('BOSS 联系人与消息详情分别读取，只有明确的 HR 发言被识别为回复', async ({
  page,
}) => {
  const requests: { path: string; method: string; body: string | null }[] = []
  await page.route('https://www.zhipin.com/**', (route) => {
    const request = route.request()
    const url = new URL(request.url())
    requests.push({
      path: url.pathname,
      method: request.method(),
      body: request.postData(),
    })
    if (url.pathname.endsWith('geekFilterByLabel'))
      return route.fulfill({
        json: {
          code: 0,
          zpData: {
            friendList: [
              {
                friendId: 2001,
                friendSource: 0,
                brandName: '未投递合成企业',
                jobName: '开发实习生',
              },
              {
                friendId: 2002,
                friendSource: 0,
                brandName: '自己发言合成企业',
                jobName: '产品实习生',
              },
              { friendId: 2003, friendSource: 0 },
              { friendId: 2004, friendSource: 0 },
              { friendId: 100, friendSource: 0 },
              { friendId: 2005, friendSource: 2 },
            ],
          },
        },
      })
    if (url.pathname.endsWith('getGeekFriendList.json'))
      return route.fulfill({
        json: {
          code: 0,
          zpData: {
            result: [
              {
                uid: 2001,
                friendSource: 0,
                encryptBossId: 'boss-one',
                encryptJobId: 'reply-job',
                unreadMsgCount: 1,
                lastMessageInfo: {
                  msgId: 'reply-one',
                  fromId: 2001,
                  showText: '合成回复',
                },
              },
              {
                uid: 2002,
                friendSource: 0,
                lastMessageInfo: {
                  msgId: 'self-one',
                  fromId: 9001,
                  showText: '合成自己的消息',
                },
              },
              {
                uid: 2003,
                friendSource: 0,
                lastMessageInfo: {
                  msgId: 'system-one',
                  fromId: 0,
                  showText: '合成系统卡片',
                },
              },
              { uid: 2004, friendSource: 0, unreadMsgCount: 3 },
              {
                uid: 2999,
                friendSource: 0,
                lastMessageInfo: {
                  msgId: 'unrelated',
                  fromId: 2999,
                  showText: '不属于本次联系人',
                },
              },
            ],
          },
        },
      })
    return route.fulfill({
      contentType: 'text/html',
      body: '<script>window._PAGE={userId:"9001"}</script><p>合成普通岗位页</p>',
    })
  })
  await page.goto('https://www.zhipin.com/web/geek/job')
  const result = await page.evaluate(readBossReplies)
  expect(result.error).toBeUndefined()
  expect(result.accountId).toBe('9001')
  expect(result.replies.filter((row: any) => row.lastIsHr)).toEqual([
    expect.objectContaining({
      id: '2001-0',
      jobId: 'reply-job',
      company: '未投递合成企业',
      title: '开发实习生',
      version: 'reply-one',
      unread: true,
    }),
  ])
  const detail = requests.find((row) =>
    row.path.endsWith('getGeekFriendList.json'),
  )!
  expect(detail.method).toBe('POST')
  expect(new URLSearchParams(detail.body!).get('friendIds')).toBe(
    '2001,2002,2003,2004',
  )
  expect(requests.some((row) => /chat|send|exchange/iu.test(row.path))).toBe(
    false,
  )
  expect(JSON.stringify(result)).not.toContain('合成回复')
})

function fixture() {
  const storage: Record<string, any> = {}
  const state = {
    applications: {
      accountId: 'account-one',
      syncedAt: '2026-11-23T00:00:00Z',
      complete: true,
      records: [] as any[],
    } as any,
    replies: { accountId: 'account-one', replies: [] as any[] } as any,
  }
  const service = createFollowup({
    storage: {
      local: {
        get: async (key: string | null) =>
          structuredClone(key ? { [key]: storage[key] } : storage),
        set: async (values: any) => {
          Object.assign(storage, structuredClone(values))
        },
      },
    },
    tabs: {
      query: async () => [{ id: 4, incognito: false, status: 'complete' }],
    },
    scripting: {
      executeScript: async ({ func }: any) => [
        {
          result: structuredClone(
            func.name === 'readBossApplications'
              ? state.applications
              : state.replies,
          ),
        },
      ],
    },
  } as any)
  const sender = {
    url: 'http://127.0.0.1:5197/workspace/applications',
    tab: { incognito: false },
  }
  const input = { userId: 'synthetic-user', platform: 'boss' }
  return {
    state,
    storage,
    read: () => service.handle('READ_FOLLOWUP', sender, input),
    ack: (binding: any, record: any) =>
      service.handle('ACK_FOLLOWUP', sender, {
        ...input,
        accountId: binding.snapshot.accountId,
        recordId: record.id,
        replyVersion: record.replyVersion,
      }),
  }
}

test('临时断线不抹掉已核实回复，恢复后本人最新发言也不会丢掉旧回复', async () => {
  const f = fixture()
  f.state.replies.replies = [reply()]
  const first = await f.read()
  await f.ack(first, first.snapshot.records[0])
  f.state.applications = { error: '连接中断' }
  f.state.replies = { error: '连接中断' }
  const offline = await f.read()
  expect(offline.state).toBe('error')
  expect(offline.snapshot.records).toHaveLength(1)
  f.state.replies = {
    accountId: 'account-one',
    replies: [reply('hr-one', { lastIsHr: false, version: 'self-message' })],
  }
  const recovered = await f.read()
  expect(recovered.snapshot.records[0]).toMatchObject({
    replyVersion: 'reply-one',
    hasNewReply: false,
  })
})
const reply = (id = 'hr-one', overrides = {}) => ({
  id,
  jobId: 'unapplied-job',
  company: '未投递合成企业',
  title: '合成开发岗位',
  version: 'reply-one',
  lastIsHr: true,
  unread: true,
  ...overrides,
})

test('没有投递记录也收录 HR 回复，自己发言和未确认来源不新增跟进', async () => {
  const f = fixture()
  f.state.replies.replies = [
    reply(),
    reply('self', { lastIsHr: false }),
    reply('unknown', { lastIsHr: undefined }),
  ]
  const binding = await f.read()
  expect(binding.snapshot.records).toHaveLength(1)
  expect(binding.snapshot.records[0]).toMatchObject({
    status: 'reply',
    hasNewReply: true,
    appliedAt: '',
    resumeName: '',
  })
})

test('投递读取失败不挡住 HR 回复，点击查看后保留记录，新版本再次提醒', async () => {
  const f = fixture()
  f.state.applications = { accountId: 'account-one', error: '投递暂不可读取' }
  f.state.replies.replies = [reply()]
  let binding = await f.read()
  expect(binding.state).toBe('connected')
  expect(binding.snapshot.records[0].hasNewReply).toBe(true)
  expect(binding.error).toContain('投递暂不可读取')
  await f.ack(binding, binding.snapshot.records[0])
  binding = await f.read()
  expect(binding.snapshot.records[0].hasNewReply).toBe(false)
  f.state.replies.replies[0].version = 'reply-two'
  binding = await f.read()
  expect(binding.snapshot.records[0].hasNewReply).toBe(true)
})

test('HR 回复记录在本人随后发言或平台列表暂缺时保留，已查看不误亮', async () => {
  const f = fixture()
  f.state.replies.replies = [reply()]
  let binding = await f.read()
  await f.ack(binding, binding.snapshot.records[0])
  f.state.replies.replies = [
    reply('hr-one', { lastIsHr: false, version: 'self-two' }),
  ]
  binding = await f.read()
  expect(binding.snapshot.records).toHaveLength(1)
  expect(binding.snapshot.records[0]).toMatchObject({
    replyVersion: 'reply-one',
    hasNewReply: false,
  })
  f.state.replies.replies = []
  expect((await f.read()).snapshot.records).toHaveLength(1)
})

test('同岗位不同 HR 分别保留，回复随后关联正式投递时不重复且查看状态保留', async () => {
  const f = fixture()
  f.state.replies.replies = [reply('hr-one'), reply('hr-two')]
  let binding = await f.read()
  expect(binding.snapshot.records).toHaveLength(2)
  await f.ack(binding, binding.snapshot.records[0])
  f.state.applications.records = [
    {
      jobId: 'unapplied-job',
      company: '未投递合成企业',
      title: '合成开发岗位',
      status: 'applied',
      evidence: 'boss-deliver-list',
      appliedAt: '2026-11-23T01:00:00Z',
      resumeName: '开发.pdf',
    },
  ]
  binding = await f.read()
  expect(binding.snapshot.records).toHaveLength(2)
  expect(
    binding.snapshot.records.filter((row: any) => row.status === 'applied'),
  ).toHaveLength(1)
  expect(
    binding.snapshot.records.find((row: any) => row.replyId === 'hr-one')
      .hasNewReply,
  ).toBe(false)
  expect(
    binding.snapshot.records.find((row: any) => row.replyId === 'hr-two')
      .hasNewReply,
  ).toBe(true)
})

test('账号不一致或要求重新登录时不混用投递与回复', async () => {
  const f = fixture()
  f.state.replies.replies = [reply()]
  await f.read()
  f.state.replies.accountId = 'account-two'
  let binding = await f.read()
  expect(binding.state).toBe('needs-login')
  expect(binding.snapshot).toBeUndefined()
  f.state.replies = { requiresLogin: true, error: '请先登录 BOSS' }
  binding = await f.read()
  expect(binding.state).toBe('needs-login')
  expect(binding.snapshot).toBeUndefined()
})

test('新回复到达期间的旧版本确认不会清掉新绿点，首次已读回复也收录', async () => {
  const f = fixture()
  f.state.replies.replies = [reply('hr-one', { unread: false })]
  const old = await f.read()
  expect(old.snapshot.records[0].hasNewReply).toBe(true)
  f.state.replies.replies[0].version = 'new-version'
  await f.read()
  await f.ack(old, old.snapshot.records[0])
  const current = await f.read()
  expect(current.snapshot.records[0]).toMatchObject({
    replyVersion: 'new-version',
    hasNewReply: true,
  })
})

test('消息详情失败仍保留正式投递，旧联系人误建的回复不当作已核实消息', async () => {
  const f = fixture()
  f.state.applications.records = [
    {
      jobId: 'applied-one',
      company: '正式投递企业',
      title: '合成岗位',
      status: 'applied',
      evidence: 'boss-deliver-list',
    },
  ]
  f.state.replies.replies = [reply()]
  const first = await f.read()
  const key = Object.keys(f.storage).find((value) =>
    value.startsWith('followup:'),
  )!
  f.storage[key].snapshot.records.push({
    id: 'reply-unverified',
    status: 'reply',
    evidence: 'boss-friend-list',
    replyVersion: 'unverified',
    hasNewReply: true,
  })
  f.state.replies = { accountId: 'account-one', error: '消息详情暂不可用' }
  const current = await f.read()
  expect(current.state).toBe('connected')
  expect(current.error).toContain('消息详情暂不可用')
  expect(current.snapshot.records).toHaveLength(2)
  expect(
    current.snapshot.records.some((row: any) => row.status === 'applied'),
  ).toBe(true)
  expect(
    current.snapshot.records.find((row: any) => row.status === 'reply')
      .replyVersion,
  ).toBe(
    first.snapshot.records.find((row: any) => row.status === 'reply')
      .replyVersion,
  )
})

test('联系人超过一批时完整读取消息详情，不仅检查聊天页已渲染的联系人', async ({
  page,
}) => {
  const sizes: number[] = []
  await page.route('https://www.zhipin.com/**', (route) => {
    const url = new URL(route.request().url())
    if (url.pathname.endsWith('geekFilterByLabel'))
      return route.fulfill({
        json: {
          code: 0,
          zpData: {
            friendList: Array.from({ length: 201 }, (_, i) => ({
              friendId: 3000 + i,
              friendSource: 0,
            })),
          },
        },
      })
    if (url.pathname.endsWith('getGeekFriendList.json')) {
      const ids = new URLSearchParams(route.request().postData()!)
        .get('friendIds')!
        .split(',')
      sizes.push(ids.length)
      return route.fulfill({
        json: {
          code: 0,
          zpData: {
            result: ids.map((uid) => ({
              uid,
              friendSource: 0,
              lastMessageInfo: {
                msgId: `msg-${uid}`,
                fromId: uid,
                showText: '合成回复',
              },
            })),
          },
        },
      })
    }
    return route.fulfill({
      contentType: 'text/html',
      body: '<script>window._PAGE={userId:"9001"}</script>',
    })
  })
  await page.goto('https://www.zhipin.com/web/geek/job')
  const result = await page.evaluate(readBossReplies)
  expect(result.error).toBeUndefined()
  expect(result.replies).toHaveLength(201)
  expect(sizes).toEqual([100, 100, 1])
})

test('原始消息读取核对账号切换，未知详情结构明确报错而非当作没有回复', async ({
  page,
}) => {
  let switchAccount = false
  await page.route('https://www.zhipin.com/**', async (route) => {
    const url = new URL(route.request().url())
    if (url.pathname.endsWith('geekFilterByLabel'))
      return route.fulfill({
        json: {
          code: 0,
          zpData: { friendList: [{ friendId: 2001, friendSource: 0 }] },
        },
      })
    if (url.pathname.endsWith('getGeekFriendList.json')) {
      if (switchAccount)
        await page.evaluate(() => {
          ;(window as any)._PAGE.userId = '9002'
        })
      return route.fulfill({ json: { code: 0, zpData: { unknown: [] } } })
    }
    return route.fulfill({
      contentType: 'text/html',
      body: '<script>window._PAGE={userId:"9001"}</script>',
    })
  })
  await page.goto('https://www.zhipin.com/web/geek/job')
  let result = await page.evaluate(readBossReplies)
  expect(result.error).toContain('消息详情格式已变化')
  expect(result.replies).toBeUndefined()
  switchAccount = true
  result = await page.evaluate(readBossReplies)
  expect(result.requiresLogin).toBe(true)
  expect(result.accountId).toBeUndefined()
  expect(result.replies).toBeUndefined()
})

test('BOSS 两种联系人来源分别传入原生参数，消息与企业不会串联', async ({
  page,
}) => {
  await page.route('https://www.zhipin.com/**', (route) => {
    const url = new URL(route.request().url())
    if (url.pathname.endsWith('geekFilterByLabel'))
      return route.fulfill({
        json: {
          code: 0,
          zpData: {
            friendList: [
              {
                friendId: 2001,
                friendSource: 0,
                brandName: '普通来源合成企业',
              },
              {
                friendId: 2001,
                friendSource: 1,
                brandName: '另一来源合成企业',
              },
            ],
          },
        },
      })
    if (url.pathname.endsWith('getGeekFriendList.json')) {
      const body = new URLSearchParams(route.request().postData()!)
      expect(body.get('friendIds')).toBe('2001')
      expect(body.get('dzFriendIds')).toBe('2001')
      return route.fulfill({
        json: {
          code: 0,
          zpData: {
            result: [0, 1].map((friendSource) => ({
              uid: 2001,
              friendSource,
              lastMessageInfo: {
                msgId: `msg-${friendSource}`,
                fromId: 2001,
                showText: '合成回复',
              },
            })),
          },
        },
      })
    }
    return route.fulfill({
      contentType: 'text/html',
      body: '<script>window._PAGE={userId:"9001"}</script>',
    })
  })
  await page.goto('https://www.zhipin.com/web/geek/job')
  const result = await page.evaluate(readBossReplies)
  expect(result.error).toBeUndefined()
  expect(result.replies).toMatchObject([
    { id: '2001-0', company: '普通来源合成企业' },
    { id: '2001-1', company: '另一来源合成企业' },
  ])
})
