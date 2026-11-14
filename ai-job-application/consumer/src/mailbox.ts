export interface MailBinding { id: string; provider: 'qq' | '163' | 'gmail'; address: string; state: string; error: string; synced: string }
export interface MailSession { identityMode: 'authenticated' | 'local-browser'; gmailConfigured: boolean }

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
  const headers: Record<string, string> = authorization ? { Authorization: `Bearer ${authorization}` } : {}
  const status = await fetch('/api/applications/v1/status', { credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(10000) })
  if (!status.ok) throw new Error('邮箱服务未连接，请启动 applications:api。')
  const service = await status.json() as { token: string }
  const response = await fetch('/api/applications/v1/mailbox/session', { credentials: 'same-origin', cache: 'no-store', headers, signal: AbortSignal.timeout(10000) })
  const session = await response.json() as MailSession & { error?: string }
  if (!response.ok) throw new Error(session.error || '邮箱用户身份校验失败。')
  return { token: service.token, session }
}
export async function mailRequest<T = unknown>(path: string, payload?: unknown): Promise<T> {
  const currentOwner = localStorage.getItem('token')
  if (currentOwner !== handshakeOwner) { handshake = null; handshakeOwner = currentOwner }
  if (!handshake) {
    handshake = connect().catch(error => { handshake = null; throw error })
  }
  const { token, session } = await handshake
  if (path === '/session') return session as T
  const authorization = localStorage.getItem('token')
  let response: Response
  try {
    response = await fetch(`/api/applications/v1/mailbox${path}`, {
      method: payload === undefined ? 'GET' : 'POST', credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(60000),
      headers: { 'Content-Type': 'application/json', 'X-Knowvia-Mail-Token': token, ...(authorization ? { Authorization: `Bearer ${authorization}` } : {}) },
      ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
    })
  } catch { throw new Error(path === '/send' ? '发送结果待确认，请先查询发送结果。' : '邮箱服务连接中断，请稍后重试。') }
  const result = await response.json() as T & { error?: string }
  if (!response.ok) {
    if ([401, 403].includes(response.status)) handshake = null
    throw new MailRequestError(result.error || '邮箱请求未成功。', response.status)
  }
  return result
}
export async function mailAttachment(file: File) {
  if (!file.size || file.size > 10 * 1024 * 1024 || !/\.(pdf|docx?)$/i.test(file.name)) throw new Error('请选择10MB以内的 PDF 或 Word 简历附件。')
  const bytes = new Uint8Array(await file.arrayBuffer())
  let binary = ''
  for (let index = 0; index < bytes.length; index += 32768) binary += String.fromCharCode(...bytes.subarray(index, index + 32768))
  return { filename: file.name, base64: btoa(binary) }
}
