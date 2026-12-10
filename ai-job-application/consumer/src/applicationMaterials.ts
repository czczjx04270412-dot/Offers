export const applicationMaterialKindLabels = {
  portfolio: '作品',
  award: '获奖经历',
  certificate: '证书',
} as const
export type ApplicationMaterialKind = keyof typeof applicationMaterialKindLabels

export interface ApplicationMaterial {
  id: string
  kind: ApplicationMaterialKind
  title: string
  url: string
  description: string
  attachment?: { name: string; type: string; size: number }
  revision: string
}

export interface ApplicationMaterialDraft {
  id?: string
  revision?: string
  kind: ApplicationMaterialKind
  title: string
  url: string
  description: string
  /** undefined keeps the existing attachment. null removes it. */
  file?: File | null
}

const fileTypes: Record<string, string> = {
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
}
export const materialFileAccept = Object.keys(fileTypes).map(ext => '.' + ext).join(',')
export const materialFileByteLimit = 5 * 1024 * 1024
export const materialFieldLimits = { title: 120, url: 2048, description: 2000 } as const
const databaseName = 'knowvia-application-materials'

async function copyAttachment(file: File) {
  if (file.name.length > 255 || /[\\/\u0000-\u001f]/.test(file.name)) throw new Error('请缩短附件名称或移除特殊字符。')
  const extension = /\.([a-z0-9]+)$/i.exec(file.name)?.[1].toLowerCase() || ''
  const type = fileTypes[extension]
  if (!Object.hasOwn(fileTypes, extension) || (file.type && file.type !== type)) {
    throw new Error('附件支持 PDF、PNG、JPG 和 WebP 文件。')
  }
  if (!file.size) throw new Error('附件为空，请重新选择文件。')
  if (file.size > materialFileByteLimit) throw new Error('单个附件最多 5 MB，请选择较小的文件。')
  // Preserve the selected bytes even if the original file is later moved or edited.
  return new File([await file.arrayBuffer()], file.name, { type, lastModified: file.lastModified })
}

function normalizeFields(draft: ApplicationMaterialDraft) {
  const title = draft.title.trim()
  const url = draft.url.trim()
  const description = draft.description.trim()
  if (!Object.hasOwn(applicationMaterialKindLabels, draft.kind)) throw new Error('请重新选择资料类型。')
  if (!title || title.length > materialFieldLimits.title) throw new Error('请填写 1 至 120 字的资料名称。')
  if (url && (!/^https?:\/\//i.test(url) || !URL.canParse(url))) {
    throw new Error('请填写以 https:// 或 http:// 开头的完整链接。')
  }
  if (url) {
    const address = new URL(url)
    if (address.username || address.password) throw new Error('请移除资料链接中内嵌的账号和密码。')
  }
  if (url.length > materialFieldLimits.url) throw new Error('资料链接过长。')
  if (description.length > materialFieldLimits.description) throw new Error('说明最多 2000 字。')
  return { kind: draft.kind, title, url, description }
}

interface StoredMaterial extends ApplicationMaterial { ownerId: string; updatedAt: number }

function publicRecord({ ownerId: _ownerId, updatedAt: _updatedAt, ...record }: StoredMaterial): ApplicationMaterial {
  return record
}

function resultOf<T>(request: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

async function transact<T>(
  ownerId: string, mode: IDBTransactionMode,
  operation: (records: IDBObjectStore, files: IDBObjectStore) => Promise<T>,
) {
  if (!ownerId.trim()) throw new Error('请先选择工作台账号。')
  const opening = indexedDB.open(databaseName, 1)
  opening.onupgradeneeded = () => {
    const records = opening.result.createObjectStore('records', { keyPath: ['ownerId', 'id'] })
    records.createIndex('ownerId', 'ownerId')
    opening.result.createObjectStore('files')
  }
  const db = await resultOf(opening)
  try {
    const tx = db.transaction(['records', 'files'], mode)
    const completed = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve()
      tx.onabort = () => reject(tx.error || new Error('资料存储中断，请重试。'))
    })
    const result = operation(tx.objectStore('records'), tx.objectStore('files')).catch((error: unknown) => {
      try { tx.abort() } catch { /* Request failures can abort first. */ }
      throw error
    })
    return (await Promise.all([result, completed]))[0]
  } finally {
    db.close()
  }
}

export function listApplicationMaterials(ownerId: string): Promise<ApplicationMaterial[]> {
  return transact(ownerId, 'readonly', async records => {
    const rows: StoredMaterial[] = await resultOf(records.index('ownerId').getAll(ownerId))
    return rows.sort((a, b) => b.updatedAt - a.updatedAt).map(publicRecord)
  })
}

export function readApplicationMaterial(ownerId: string, id: string): Promise<{ record: ApplicationMaterial; file?: File } | undefined> {
  return transact(ownerId, 'readonly', async (records, files) => {
    const key = [ownerId, id]
    const row: StoredMaterial | undefined = await resultOf(records.get(key))
    if (!row) return undefined
    const file: File | undefined = row.attachment ? await resultOf(files.get(key)) : undefined
    if (row.attachment && !file) throw new Error('本地附件读取失败，请在工作台重新选择文件。')
    return { record: publicRecord(row), file }
  })
}

export async function readApplicationMaterialFile(ownerId: string, id: string) {
  return (await readApplicationMaterial(ownerId, id))?.file
}

// Notify the current page and other tabs only after the IndexedDB transaction commits.
function changed(ownerId: string) {
  const eventKey = databaseName + ':' + ownerId
  window.dispatchEvent(new Event(eventKey))
  try { localStorage.setItem(eventKey, crypto.randomUUID()) } catch { /* Local notifications remain available. */ }
}

export function subscribeApplicationMaterials(ownerId: string, listener: () => void): () => void {
  const eventKey = databaseName + ':' + ownerId
  const onStorage = (event: StorageEvent) => { if (event.key === eventKey) listener() }
  window.addEventListener(eventKey, listener)
  window.addEventListener('storage', onStorage)
  return () => {
    window.removeEventListener(eventKey, listener)
    window.removeEventListener('storage', onStorage)
  }
}

export async function saveApplicationMaterial(ownerId: string, draft: ApplicationMaterialDraft): Promise<ApplicationMaterial> {
  const fields = normalizeFields(draft)
  const file = draft.file ? await copyAttachment(draft.file) : draft.file
  const record = await transact(ownerId, 'readwrite', async (records, files) => {
    const id = draft.id ?? crypto.randomUUID()
    const key = [ownerId, id]
    const existing: StoredMaterial | undefined = draft.id ? await resultOf(records.get(key)) : undefined
    if (draft.id && !existing) throw new Error('这条资料已被删除，请重新添加。')
    if (draft.revision && draft.revision !== existing?.revision) throw new Error('这条资料已更新，请取消后重新编辑。')
    let attachment = existing?.attachment
    if (file) {
      await resultOf(files.put(file, key))
      attachment = { name: file.name, type: file.type, size: file.size }
    } else if (file === null) {
      await resultOf(files.delete(key))
      attachment = undefined
    }
    const row: StoredMaterial = { ...fields, ownerId, id, attachment, updatedAt: Date.now(), revision: crypto.randomUUID() }
    await resultOf(records.put(row))
    return publicRecord(row)
  })
  changed(ownerId)
  return record
}

export async function deleteApplicationMaterial(ownerId: string, id: string, revision?: string) {
  await transact(ownerId, 'readwrite', async (records, files) => {
    const key = [ownerId, id]
    if (revision) {
      const row: StoredMaterial | undefined = await resultOf(records.get(key))
      if (row && row.revision !== revision) throw new Error('这条资料已更新，请重新核对后删除。')
    }
    await resultOf(files.delete(key))
    await resultOf(records.delete(key))
  })
  changed(ownerId)
}
