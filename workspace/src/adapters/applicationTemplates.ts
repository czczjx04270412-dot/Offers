import { useSyncExternalStore } from 'react'
import store from '@/shared/store'
import { buildAutofillProfile } from '@/app/jobAutofill'
import type { AutofillProfile, AutofillProfileProvider } from '@jobs/autofillTypes'

export interface ApplicationTemplate {
  id: string
  filename: string
  title: string
  updatedAt: string
  revision: string
  profile: AutofillProfile
  needsReview: boolean
}

interface StoredTemplate extends ApplicationTemplate {
  ownerId: string
  nameKey: string
  contentHash: string
  file: File
}

interface TemplateCollection {
  ownerId: string
  ready: boolean
  templates: ApplicationTemplate[]
  error: string
}

const databaseName = 'knowvia-application-templates'
const listeners = new Set<() => void>()
let snapshot: TemplateCollection = { ownerId: '', ready: false, templates: [], error: '' }
let generation = 0
let channel: BroadcastChannel | undefined

function publish(next: TemplateCollection) {
  snapshot = next
  listeners.forEach(listener => listener())
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

function currentOwner() { return store.getState().user.userId }

function checkOwner(ownerId: string) {
  if (!ownerId || ownerId !== currentOwner()) throw new Error('当前账号已变更，请重新选择简历模板。')
}

function resultOf<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

async function transact<T>(mode: IDBTransactionMode, action: (templates: IDBObjectStore) => Promise<T>): Promise<T> {
  const opening = indexedDB.open(databaseName, 1)
  opening.onupgradeneeded = () => {
    const templates = opening.result.createObjectStore('templates', { keyPath: ['ownerId', 'id'] })
    templates.createIndex('ownerId', 'ownerId')
    templates.createIndex('byFilename', ['ownerId', 'nameKey'], { unique: true })
  }
  const database = await resultOf(opening)
  try {
    const transaction = database.transaction('templates', mode)
    const completed = new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve()
      transaction.onabort = () => reject(transaction.error || new Error('模板存储操作中断，请重试。'))
    })
    const operation = action(transaction.objectStore('templates')).catch((error: unknown) => {
      try { transaction.abort() } catch { /* A failed request can already have aborted the transaction. */ }
      throw error
    })
    const [result] = await Promise.all([operation, completed])
    return result
  } finally {
    database.close()
  }
}

async function reloadTemplates() {
  const ownerId = currentOwner()
  const version = ++generation
  if (snapshot.ownerId !== ownerId) publish({ ownerId, ready: false, templates: [], error: '' })
  if (!ownerId) return
  try {
    const records: StoredTemplate[] = await transact('readonly', templates => resultOf(templates.index('ownerId').getAll(ownerId)))
    if (version !== generation || ownerId !== currentOwner()) return
    const templates = records.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map(
      ({ id, filename, title, updatedAt, revision, profile, needsReview }) =>
        ({ id, filename, title, updatedAt, revision, profile, needsReview }),
    )
    publish({ ownerId, ready: true, templates, error: '' })
  } catch {
    if (version === generation && ownerId === currentOwner()) {
      publish({ ownerId, ready: false, templates: [], error: '无法读取投递简历模板，请检查浏览器存储权限后刷新。' })
    }
  }
}

export function initializeApplicationTemplates() {
  const unsubscribe = store.subscribe(() => {
    if (currentOwner() !== snapshot.ownerId) void reloadTemplates()
  })
  // Only an invalidation crosses tabs. The receiving tab reads its own account's templates.
  const onStorage = (event: StorageEvent) => {
    if (event.key === databaseName) void reloadTemplates()
  }
  if (typeof BroadcastChannel === 'function') {
    channel = new BroadcastChannel(databaseName)
    channel.onmessage = event => {
      if (event.data === currentOwner()) void reloadTemplates()
    }
  } else {
    window.addEventListener('storage', onStorage)
  }
  import.meta.hot?.dispose(() => {
    unsubscribe()
    channel?.close()
    window.removeEventListener('storage', onStorage)
  })
  return reloadTemplates()
}

async function afterSave(ownerId: string) {
  if (channel) channel.postMessage(ownerId)
  else {
    try { localStorage.setItem(databaseName, crypto.randomUUID()) } catch { /* IndexedDB save already succeeded. */ }
  }
  await reloadTemplates()
  checkOwner(ownerId)
}

async function upload(file: File): Promise<void> {
  const ownerId = currentOwner()
  checkOwner(ownerId)
  const { readResume } = await import('@resume/lib/resume-import')
  const { parsed, bytes } = await readResume(file, new AbortController().signal)
  const hash = await crypto.subtle.digest('SHA-256', bytes)
  const contentHash = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
  const filename = file.name.trim()
  const nameKey = filename.normalize('NFC').toLowerCase()
  await transact('readwrite', async templates => {
    const previous: StoredTemplate | undefined = await resultOf(templates.index('byFilename').get([ownerId, nameKey]))
    checkOwner(ownerId)
    if (previous?.contentHash === contentHash) return
    const id = previous?.id ?? crypto.randomUUID()
    const profile = buildAutofillProfile(parsed.prefill)
    const record: StoredTemplate = {
      ownerId, id, filename, nameKey, contentHash, profile, title: filename,
      file: new File([bytes], filename, { type: file.type, lastModified: file.lastModified }),
      updatedAt: new Date().toISOString(), revision: crypto.randomUUID(), needsReview: parsed.needsReview,
    }
    await resultOf(templates.put(record))
  })
  await afterSave(ownerId)
}

async function saveProfile(id: string, revision: string, profile: AutofillProfile): Promise<void> {
  const ownerId = currentOwner()
  await transact('readwrite', async templates => {
    const current: StoredTemplate | undefined = await resultOf(templates.get([ownerId, id]))
    checkOwner(ownerId)
    if (!current || current.revision !== revision) throw new Error('模板已更新，请重新核对最新版本。')
    const updated: StoredTemplate = {
      ...current, profile: { ...buildAutofillProfile({ basic: profile, education: profile.education }), experiences: profile.experiences },
      needsReview: false, revision: crypto.randomUUID(), updatedAt: new Date().toISOString(),
    }
    await resultOf(templates.put(updated))
  })
  await afterSave(ownerId)
}

export function useApplicationTemplates() {
  const collection = useSyncExternalStore(subscribe, () => snapshot)
  return { ...collection, upload, saveProfile }
}

export const applicationTemplateProvider: AutofillProfileProvider = {
  subscribe,
  async prepare(id) {
    if (snapshot.templates.find(row => row.id === id)?.profile.experiences !== undefined) return
    const ownerId = currentOwner()
    const old: StoredTemplate | undefined = await transact('readonly', templates => resultOf(templates.get([ownerId, id])))
    if (!old) return
    if (old.profile.experiences === undefined) {
      const { readResume } = await import('@resume/lib/resume-import')
      const { parsed } = await readResume(old.file, new AbortController().signal)
      const { experiences } = buildAutofillProfile(parsed.prefill)
      await transact('readwrite', async templates => {
        const current: StoredTemplate | undefined = await resultOf(templates.get([ownerId, id]))
        checkOwner(ownerId)
        if (current?.revision === old.revision && current.profile.experiences === undefined) {
          await resultOf(templates.put({ ...current, profile: { ...current.profile, experiences } }))
        }
      })
    }
    checkOwner(ownerId)
    await reloadTemplates()
  },
  choices() {
    const ownerId = currentOwner()
    const resumes = snapshot.ownerId === ownerId && snapshot.ready
      ? snapshot.templates.map(({ id, title, revision }) => ({ id, title, revision })) : []
    return { ownerId, activeId: null, resumes }
  },
  read(id) {
    const ownerId = currentOwner()
    if (!snapshot.ready || snapshot.ownerId !== ownerId) throw new Error('当前账号的投递简历模板尚未就绪。')
    const template = snapshot.templates.find(row => row.id === id)
    if (!template) throw new Error('所选模板已不存在，请重新选择。')
    if (template.needsReview) throw new Error('请先在工作台的投递简历模板中核对并保存这份简历的填写信息。')
    return { ownerId, revision: template.revision, profile: structuredClone(template.profile) }
  },
}
