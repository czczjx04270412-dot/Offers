import { parseApplications } from './applications'
import { useCallback, useEffect, useRef, useState } from 'react'
import { bridge } from '@jobs/bridge'
import { useAppSelector } from '@/shared/store/hooks'
import { mailRequest, subscribeMailboxUpdates } from '@jobs/mailbox'

export const followupPlatforms = [
  { id: 'boss', name: 'BOSS直聘', logo: 'boss.ico' },
  { id: 'liepin', name: '猎聘', logo: 'liepin.ico' },
  { id: 'shixiseng', name: '实习僧', logo: 'shixiseng.ico' },
  { id: 'email', name: '邮箱', logo: '' },
] as const
export type FollowupPlatform = (typeof followupPlatforms)[number]['id']
export interface FollowupRecord {
  id: string
  company: string
  title: string
  appliedAt: string
  resumeName: string
  replyVersion: string
  hasNewReply: boolean
  chatUrl: string
  mailboxAddress?: string
  status: string
}
export interface FollowupBinding {
  state: string
  error?: string
  enabled?: boolean
  syncing?: boolean
  snapshot?: { accountId: string; syncedAt: string; records: FollowupRecord[] }
}
const allowedHosts = new Set([
  'www.zhipin.com',
  'www.liepin.com',
  'www.shixiseng.com',
  'resume.shixiseng.com',
  'mail.qq.com',
  'wx.mail.qq.com',
  'mail.163.com',
  'mail.google.com',
])
export function conversationUrl(record: FollowupRecord) {
  try {
    const url = new URL(record.chatUrl)
    return url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !url.port &&
      allowedHosts.has(url.hostname)
      ? url.href
      : null
  } catch {
    return null
  }
}

export function useFollowup(refreshVersion: number) {
  const userId = useAppSelector((state) => state.user.userId)
  const [bindings, setBindings] = useState<
    Partial<Record<FollowupPlatform, FollowupBinding>>
  >({})
  const [loading, setLoading] = useState<
    Partial<Record<FollowupPlatform, boolean>>
  >({})
  const generation = useRef(0)
  const pending = useRef(new Set<FollowupPlatform>())
  const mailboxDirty = useRef(false)
  const read = useCallback(
    async (
      platform: FollowupPlatform,
      force = false,
      connect = false,
      quiet = false,
    ): Promise<void> => {
      if (pending.current.has(platform)) {
        if (platform === 'email') mailboxDirty.current = true
        return
      }
      pending.current.add(platform)
      const request = generation.current
      if (!quiet) setLoading((previous) => ({ ...previous, [platform]: true }))
      try {
        if (platform !== 'email') {
          const support = await bridge<{ followup?: boolean }>('PING')
          if (request !== generation.current) return
          if (!support.followup)
            throw new Error('浏览器助手正在更新，请等待连接恢复后同步。')
        }
        if (platform === 'email' && force) await mailRequest('/sync', {})
        let result =
          platform === 'email'
            ? await mailRequest<FollowupBinding>('/followup')
            : await bridge<FollowupBinding>(
                connect ? 'CONNECT_FOLLOWUP' : 'READ_FOLLOWUP',
                { userId, platform, force },
              )
        if (platform === 'email' && force) {
          if (request === generation.current && result.snapshot) {
            const cached = result
            setBindings((previous) => ({ ...previous, email: cached }))
          }
          for (let attempt = 0; result.syncing && attempt < 15; attempt++) {
            await new Promise((resolve) => setTimeout(resolve, 1000))
            if (request !== generation.current) return
            result = await mailRequest<FollowupBinding>('/followup')
          }
        }
        if (request !== generation.current) return
        if (
          !result ||
          typeof result.state !== 'string' ||
          (result.snapshot && !Array.isArray(result.snapshot.records))
        )
          throw new Error('跟进记录格式异常。')
        if (
          platform === 'boss' &&
          result.state === 'connected' &&
          result.snapshot
        ) {
          try {
            const raw = localStorage.getItem(
              `knowvia-applications-v1:${encodeURIComponent(userId)}:boss:${encodeURIComponent(result.snapshot.accountId)}`,
            )
            if (raw) {
              const previous = parseApplications(JSON.parse(raw))
              if (previous.accountId === result.snapshot.accountId) {
                const history: FollowupRecord[] = previous.records.map(
                  (row) => ({
                    ...row,
                    id: row.jobId,
                    chatUrl: 'https://www.zhipin.com/web/geek/chat',
                    replyVersion: '',
                    hasNewReply: false,
                  }),
                )
                result.snapshot.records = [
                  ...new Map(
                    [...history, ...result.snapshot.records].map((row) => [
                      row.id,
                      row,
                    ]),
                  ).values(),
                ]
              }
            }
          } catch {
            /* Ignore malformed legacy cache and keep validated platform records. */
          }
        }
        setBindings((previous) => ({ ...previous, [platform]: result }))
      } catch (error) {
        if (request === generation.current)
          setBindings((previous) => ({
            ...previous,
            [platform]: {
              ...previous[platform],
              state: 'error',
              error:
                error instanceof Error ? error.message : '同步失败，请重试。',
            },
          }))
      } finally {
        if (request === generation.current) {
          pending.current.delete(platform)
          if (!quiet)
            setLoading((previous) => ({ ...previous, [platform]: false }))
          if (platform === 'email' && mailboxDirty.current) {
            mailboxDirty.current = false
            void read('email', false, false, true)
          }
        }
      }
    },
    [userId],
  )
  useEffect(() => {
    generation.current++
    mailboxDirty.current = false
    pending.current.clear()
    for (const platform of followupPlatforms)
      void read(platform.id, platform.id === 'email')
    const update = () => {
      for (const platform of followupPlatforms) void read(platform.id, true)
    }
    const ready = (event: MessageEvent) => {
      if (
        event.source === window &&
        event.origin === location.origin &&
        event.data?.channel === 'knowvia-jobs-ready' &&
        event.data.version === 1
      ) {
        generation.current++
        pending.current.clear()
        update()
      }
    }
    const timer = setInterval(() => {
      for (const platform of followupPlatforms)
        if (platform.id !== 'email') void read(platform.id, true)
    }, 120000)
    const unsubscribe = subscribeMailboxUpdates(() =>
      read('email', false, false, true),
    )
    const visible = () => {
      if (document.visibilityState === 'visible') void read('email', true)
    }
    window.addEventListener('focus', update)
    document.addEventListener('visibilitychange', visible)
    window.addEventListener('message', ready)
    return () => {
      generation.current++
      mailboxDirty.current = false
      pending.current.clear()
      clearInterval(timer)
      unsubscribe()
      window.removeEventListener('focus', update)
      document.removeEventListener('visibilitychange', visible)
      window.removeEventListener('message', ready)
    }
  }, [read, refreshVersion])
  useEffect(() => {
    setBindings({})
  }, [userId])
  async function acknowledge(
    platform: FollowupPlatform,
    binding: FollowupBinding,
    record: FollowupRecord,
  ) {
    if (!record.hasNewReply || !binding.snapshot) return
    setBindings((previous) => {
      const current = previous[platform]
      if (current?.snapshot?.accountId !== binding.snapshot!.accountId)
        return previous
      return {
        ...previous,
        [platform]: {
          ...current,
          snapshot: {
            ...current.snapshot,
            records: current.snapshot.records.map((row) =>
              row.id === record.id && row.replyVersion === record.replyVersion
                ? { ...row, hasNewReply: false }
                : row,
            ),
          },
        },
      }
    })
    try {
      if (platform === 'email')
        await mailRequest('/ack', {
          recordId: record.id,
          replyVersion: record.replyVersion,
        })
      else
        await bridge('ACK_FOLLOWUP', {
          userId,
          platform,
          accountId: binding.snapshot.accountId,
          recordId: record.id,
          replyVersion: record.replyVersion,
        })
    } catch {
      await read(platform)
    }
  }
  async function disconnect(platform: FollowupPlatform) {
    const result = await bridge<FollowupBinding>('DISCONNECT_FOLLOWUP', {
      userId,
      platform,
    })
    setBindings((previous) => ({ ...previous, [platform]: result }))
  }
  return { bindings, loading, read, acknowledge, disconnect }
}

export const progressLabels: Record<string, string> = {
  applied: '已投递',
  sent: '邮件服务器已接受',
  delivered: '已投递',
  checked: '简历被查看',
  undeter: '初筛',
  written: '笔试',
  notify: '面试',
  reject: '不合适',
  employed: '录用',
  reply: '已查看回复',
  unknown: '发送结果待确认',
  failed: '发送失败',
  pending: '处理中',
}
