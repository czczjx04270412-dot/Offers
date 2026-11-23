type RequestOptions = {
  url: string
  method: string
  data?: unknown
  params?: Record<string, unknown>
  adapter?: string
  fetchOptions?: { keepalive?: boolean; signal?: AbortSignal }
}

let sessionReady: Promise<void> | undefined
export function ensureLearningSession(): Promise<void> {
  if (!sessionReady) {
    const initSession = async () => {
      const response = await fetch('/api/agent/session', { credentials: 'same-origin' })
      if (!response.ok) throw new Error('学习服务暂时无法连接')
    }
    const establishSession = async () => {
      // The interview report uses the same lock when establishing browser ownership.
      if (navigator.locks) await navigator.locks.request('knowvia-learning-session', initSession)
      else await initSession()
    }
    sessionReady = establishSession().catch(error => {
      sessionReady = undefined
      throw error
    })
  }
  return sessionReady
}

export default async function httpInstance<T = any>(options: RequestOptions): Promise<T> {
  // Establish the cookie once before parallel history/configuration requests.
  await ensureLearningSession()
  const url = new URL('/api/agent' + options.url, location.origin)
  for (const [key, value] of Object.entries(options.params || {})) {
    if (value !== undefined && value !== null) url.searchParams.set(key, String(value))
  }
  const response = await fetch(url, {
    method: options.method.toUpperCase(),
    headers: { 'Content-Type': 'application/json' },
    body: options.data === undefined ? undefined : JSON.stringify(options.data),
    keepalive: options.fetchOptions?.keepalive,
    signal: options.fetchOptions?.signal,
    credentials: 'same-origin',
  })
  const payload = await response.json()
  if (!response.ok) {
    const error = new Error(payload.message || '学习服务暂时无法连接')
    // Preserve the original save queue's revision-conflict contract.
    throw Object.assign(error, { response: { status: response.status, data: payload } })
  }
  return payload as T
}
