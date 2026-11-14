import { useEffect, useState } from 'react'

export const interviewStatuses = {
  prep: '准备中',
  ready: '待开始',
  rejected: '未开始',
  error: '异常结束',
  complete: '已完成',
  no_answers: '未作答',
} as const

export interface InterviewRecord {
  session_id: string
  status: keyof typeof interviewStatuses
  created_at: string | null
  company: string | null
  job_title: string | null
  overall_score: number | null
}

function parseHistory(value: unknown): { items: InterviewRecord[]; has_more: boolean } {
  if (
    !value ||
    typeof value !== 'object' ||
    !('items' in value) ||
    !Array.isArray(value.items) ||
    !('has_more' in value) ||
    typeof value.has_more !== 'boolean'
  ) {
    throw new Error('面试记录格式异常，请稍后重试。')
  }
  const items = value.items.map((item: unknown): InterviewRecord => {
    if (!item || typeof item !== 'object') throw new Error('面试记录格式异常，请稍后重试。')
    const row = item as Record<string, unknown>
    const nullableText = (field: unknown) => field === null || typeof field === 'string'
    if (
      typeof row.session_id !== 'string' ||
      !/^sess_[a-f0-9]{32}$/.test(row.session_id) ||
      typeof row.status !== 'string' ||
      !Object.hasOwn(interviewStatuses, row.status) ||
      !nullableText(row.created_at) ||
      !nullableText(row.company) ||
      !nullableText(row.job_title) ||
      !(
        row.overall_score === null ||
        (typeof row.overall_score === 'number' && Number.isFinite(row.overall_score))
      )
    ) {
      throw new Error('面试记录格式异常，请稍后重试。')
    }
    return row as unknown as InterviewRecord
  })
  return { items, has_more: value.has_more }
}

// The existing interview service owns access control, paging and report data.
export function useInterviewHistory(enabled = true) {
  const [items, setItems] = useState<InterviewRecord[]>([])
  const [offset, setOffset] = useState(0)
  const [attempt, setAttempt] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [hasMore, setHasMore] = useState(false)

  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 12_000)
    setLoading(true)
    setError('')
    if (offset === 0) {
      setItems([])
      setHasMore(false)
    }
    async function load() {
      try {
        const response = await fetch(`/mock-interview/api/sessions?offset=${offset}`, {
          cache: 'no-store',
          credentials: 'same-origin',
          signal: controller.signal,
        })
        if (response.status === 401) throw new Error('请先登录模拟面试，再读取你的面试记录。')
        if (response.status === 403) throw new Error('当前环境尚未开放面试历史访问。')
        if (!response.ok) throw new Error('暂时无法读取面试记录，请确认模拟面试服务已启动后重试。')
        const data = parseHistory(await response.json())
        if (cancelled) return
        setItems((previous) =>
          Array.from(
            new Map(
              [...(offset === 0 ? [] : previous), ...data.items].map((item) => [
                item.session_id,
                item,
              ]),
            ).values(),
          ),
        )
        setHasMore(data.has_more)
      } catch (failure) {
        if (!cancelled)
          setError(
            controller.signal.aborted
              ? '读取面试记录超时，请重试。'
              : failure instanceof Error
                ? failure.message
                : '暂时无法读取面试记录，请重试。',
          )
      } finally {
        clearTimeout(timeout)
        if (!cancelled) setLoading(false)
      }
    }
    void load()
    return () => {
      cancelled = true
      clearTimeout(timeout)
      controller.abort()
    }
  }, [enabled, offset, attempt])

  return {
    items,
    loading: enabled && loading,
    error,
    hasMore,
    refresh: () => {
      setOffset(0)
      setAttempt((value) => value + 1)
    },
    retry: () => setAttempt((value) => value + 1),
    loadMore: () => setOffset((value) => value + 50),
  }
}

export function reportPath(id: string) {
  return `/mock-interview/report/${encodeURIComponent(id)}`
}

export function formatRecordDate(value: string | null) {
  const date = value ? new Date(value) : null
  return date && Number.isFinite(date.getTime())
    ? new Intl.DateTimeFormat('zh-CN', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      }).format(date)
    : '时间未记录'
}
