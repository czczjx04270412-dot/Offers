export interface MailBinding {
  id: string
  provider: 'qq' | '163' | 'gmail'
  address: string
  state: string
  error: string
  synced: string
}
export interface MailSession {
  identityMode: 'authenticated' | 'local-browser'
  gmailConfigured: boolean
}

export class MailRequestError extends Error {
  readonly status: number
  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}

let handshakeOwner: string | null = null
let handshake: Promise<{ token: string; session: MailSession }> | null = null
async function connect() {
  const authorization = localStorage.getItem('token')
  const headers: Record<string, string> = authorization
    ? { Authorization: `Bearer ${authorization}` }
    : {}
  const status = await fetch('/api/applications/v1/status', {
    credentials: 'same-origin',
    cache: 'no-store',
    signal: AbortSignal.timeout(10000),
  })
  if (!status.ok) throw new Error('邮箱服务未连接，请启动 applications:api。')
  const service = (await status.json()) as { token: string }
  const response = await fetch('/api/applications/v1/mailbox/session', {
    credentials: 'same-origin',
    cache: 'no-store',
    headers,
    signal: AbortSignal.timeout(10000),
  })
  const session = (await response.json()) as MailSession & { error?: string }
  if (!response.ok) throw new Error(session.error || '邮箱用户身份校验失败。')
  return { token: service.token, session }
}
export function mailRequest<T = unknown>(
  path: string,
  payload?: unknown,
): Promise<T> {
  return requestMailbox<T>(path, payload, true)
}

async function requestMailbox<T>(
  path: string,
  payload: unknown,
  reconnect: boolean,
): Promise<T> {
  const { token, session } = await mailboxSession()
  if (path === '/session') return session as T
  const authorization = localStorage.getItem('token')
  let response: Response
  try {
    response = await fetch(`/api/applications/v1/mailbox${path}`, {
      method: payload === undefined ? 'GET' : 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      signal: AbortSignal.timeout(60000),
      headers: {
        'Content-Type': 'application/json',
        'X-Knowvia-Mail-Token': token,
        ...(authorization ? { Authorization: `Bearer ${authorization}` } : {}),
      },
      ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
    })
  } catch {
    throw new Error(
      path === '/send'
        ? '发送结果待确认，请先查询发送结果。'
        : '邮箱服务连接中断，请稍后重试。',
    )
  }
  const result = (await response.json()) as T & { error?: string }
  if (!response.ok) {
    if ([401, 403].includes(response.status)) {
      handshake = null
      // The server rejects authentication before executing the operation.
      // Network failures remain uncertain and must never automatically resend.
      if (reconnect) return requestMailbox<T>(path, payload, false)
    }
    throw new MailRequestError(
      result.error || '邮箱请求未成功。',
      response.status,
    )
  }
  return result
}

async function mailboxSession() {
  const currentOwner = localStorage.getItem('token')
  if (currentOwner !== handshakeOwner) {
    handshake = null
    handshakeOwner = currentOwner
  }
  if (!handshake) {
    handshake = connect().catch((error) => {
      handshake = null
      throw error
    })
  }
  return handshake
}

export function subscribeMailboxUpdates(update: () => void | Promise<void>) {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout>
  let delay = 1000
  async function listen() {
    try {
      const { token } = await mailboxSession()
      if (controller.signal.aborted) return
      const authorization = localStorage.getItem('token')
      const response = await fetch('/api/applications/v1/mailbox/events', {
        credentials: 'same-origin',
        cache: 'no-store',
        signal: controller.signal,
        headers: {
          Accept: 'text/event-stream',
          'X-Knowvia-Mail-Token': token,
          ...(authorization
            ? { Authorization: `Bearer ${authorization}` }
            : {}),
        },
      })
      if ([401, 403].includes(response.status)) handshake = null
      if (
        !response.ok ||
        !response.body ||
        !response.headers.get('content-type')?.startsWith('text/event-stream')
      )
        throw new Error('邮箱实时连接暂不可用。')
      delay = 1000
      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      try {
        while (!controller.signal.aborted) {
          const { value, done } = await reader.read()
          if (done) break
          buffer = (
            buffer + decoder.decode(value, { stream: true })
          ).replaceAll('\r\n', '\n')
          if (buffer.length > 65536) throw new Error('邮箱实时通知格式异常。')
          let end = buffer.indexOf('\n\n')
          while (end >= 0) {
            const event = buffer.slice(0, end)
            buffer = buffer.slice(end + 2)
            if (event.split('\n').some((line) => line.startsWith('data:')))
              await update()
            end = buffer.indexOf('\n\n')
          }
        }
      } finally {
        reader.releaseLock()
      }
    } catch {
      // Read-only event subscriptions reconnect. Delivery operations stay separate.
    }
    if (!controller.signal.aborted) {
      timer = setTimeout(() => {
        void listen()
      }, delay)
      delay = Math.min(delay * 2, 15000)
    }
  }
  void listen()
  return () => {
    clearTimeout(timer)
    controller.abort()
  }
}
export async function mailAttachment(file: File) {
  if (
    !file.size ||
    file.size > 10 * 1024 * 1024 ||
    !/\.(pdf|docx?)$/i.test(file.name)
  )
    throw new Error('请选择10MB以内的 PDF 或 Word 简历附件。')
  const bytes = new Uint8Array(await file.arrayBuffer())
  let binary = ''
  for (let index = 0; index < bytes.length; index += 32768)
    binary += String.fromCharCode(...bytes.subarray(index, index + 32768))
  return { filename: file.name, base64: btoa(binary) }
}
