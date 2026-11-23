import type { ResumeData } from '@resume/types/resume'
import { normalizeResumes } from '@resume/utils/resumePersistence'
import { getStore } from '@resume/utils/store'
import type { SaveSnapshot } from '@resume/utils/workspaceSaveQueue'

export interface ResumeCollection {
  resumes: ResumeData[]
}
interface ResumeWorkspace {
  snapshot: SaveSnapshot<ResumeCollection>
  retainedRevision: number
  retaining: Promise<void>
}
const databaseName = 'knowvia-resume-workspaces'
const storeName = 'collections'
const workspaces = new Map<string, Promise<ResumeWorkspace>>()

function currentOwner(expected?: string): string {
  const userId = getStore('userId')
  if (!userId || (expected && userId !== expected))
    throw new Error('当前简历用户已变化，请重新读取。')
  return userId
}
function revisionConflict(
  message: string,
  current: SaveSnapshot<ResumeCollection>,
) {
  return Object.assign(new Error(message), {
    response: {
      status: 409,
      data: { message, current: structuredClone(current) },
    },
  })
}
function transact(
  ownerId: string,
  update?: (
    current: SaveSnapshot<ResumeCollection>,
  ) => SaveSnapshot<ResumeCollection>,
): Promise<SaveSnapshot<ResumeCollection>> {
  return new Promise((resolve, reject) => {
    const opening = indexedDB.open(databaseName, 1)
    opening.onupgradeneeded = () => opening.result.createObjectStore(storeName)
    opening.onerror = () =>
      reject(new Error('无法打开本机简历存储，请检查浏览器存储权限。'))
    opening.onsuccess = () => {
      const database = opening.result
      const transaction = database.transaction(
        storeName,
        update ? 'readwrite' : 'readonly',
      )
      const collection = transaction.objectStore(storeName)
      const request = collection.get(ownerId)
      let result: SaveSnapshot<ResumeCollection>
      let failure: unknown
      request.onsuccess = () => {
        try {
          const current = request.result || { data: null, revision: 0 }
          if (
            !Number.isSafeInteger(current.revision) ||
            current.revision < 0 ||
            (current.data !== null && !Array.isArray(current.data?.resumes))
          )
            throw new Error('本机简历数据无法读取，请保留当前页面并重试。')
          currentOwner(ownerId)
          const snapshot: SaveSnapshot<ResumeCollection> = {
            revision: current.revision,
            data: current.data
              ? { resumes: normalizeResumes(current.data.resumes) }
              : null,
          }
          result = update ? update(snapshot) : snapshot
          if (update) collection.put(result, ownerId)
        } catch (error) {
          failure = error
          transaction.abort()
        }
      }
      transaction.oncomplete = () => {
        database.close()
        resolve(structuredClone(result))
      }
      transaction.onabort = () => {
        database.close()
        reject(failure || new Error('本机简历保存中断，请重试。'))
      }
      transaction.onerror = () => {
        failure ||= new Error('本机简历保存失败，请检查浏览器存储空间。')
      }
    }
  })
}
function workspaceFor(
  ownerId: string,
  legacy: ResumeData[] = [],
): Promise<ResumeWorkspace> {
  let workspace = workspaces.get(ownerId)
  if (!workspace) {
    workspace = transact(
      ownerId,
      legacy.length
        ? (current) =>
            current.data === null
              ? {
                  data: { resumes: normalizeResumes(legacy) },
                  revision: current.revision + 1,
                }
              : current
        : undefined,
    ).then((snapshot) => ({
      snapshot,
      retainedRevision: snapshot.revision,
      retaining: Promise.resolve(),
    }))
    workspaces.set(ownerId, workspace)
    void workspace.catch(() => workspaces.delete(ownerId))
  }
  return workspace
}

export async function getResumesAPI(
  legacy: ResumeData[] = [],
): Promise<SaveSnapshot<ResumeCollection>> {
  const ownerId = currentOwner()
  const workspace = await workspaceFor(ownerId, legacy)
  currentOwner(ownerId)
  return structuredClone(workspace.snapshot)
}

// Editor autosaves remain page-scoped. Only an explicit library save retains content.
export async function saveResumesAPI(
  data: ResumeCollection,
  revision: number,
  _keepalive = false,
): Promise<SaveSnapshot<ResumeCollection>> {
  const ownerId = currentOwner()
  const workspace = await workspaceFor(ownerId)
  currentOwner(ownerId)
  if (revision !== workspace.snapshot.revision)
    throw revisionConflict(
      '当前页面的简历版本已更新，请重新读取后再试。',
      workspace.snapshot,
    )
  workspace.snapshot = {
    data: { resumes: normalizeResumes(data.resumes) },
    revision: revision + 1,
  }
  return structuredClone(workspace.snapshot)
}

export async function retainResumesAPI(
  resumeIds: string[],
  ownerId: string,
): Promise<void> {
  currentOwner(ownerId)
  if (!resumeIds.length) return
  const workspace = await workspaceFor(ownerId)
  currentOwner(ownerId)
  const selected = [...new Set(resumeIds)].map((id) => {
    const resume = workspace.snapshot.data?.resumes.find(
      (item) => item.id === id,
    )
    if (!resume) throw new Error('绑定简历已变化，请重新选择后保存。')
    return structuredClone(resume)
  })
  const retain = async () => {
    const saved = await transact(ownerId, (current) => {
      if (current.revision !== workspace.retainedRevision)
        throw revisionConflict(
          '简历库已在其他页面更新，请刷新后重新保存。',
          current,
        )
      const records = new Map(
        (current.data?.resumes || []).map((resume) => [resume.id, resume]),
      )
      for (const resume of selected) records.set(resume.id, resume)
      return {
        data: { resumes: [...records.values()] },
        revision: current.revision + 1,
      }
    })
    workspace.retainedRevision = saved.revision
  }
  const pending = workspace.retaining.then(retain, retain)
  workspace.retaining = pending
  await pending
}
