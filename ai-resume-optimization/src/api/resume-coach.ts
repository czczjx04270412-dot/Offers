import store from '@/shared/store'
import { applyResumeCollection, loadUserResumes, resumeSaveQueue, setActiveResume } from '@resume/store/resumeStore'
import { confirmOptimization, setOptimizationJob, setOptimizationResult } from '@resume/store/optimizationStore'
import { changedContent, type ResumeChange } from '@resume/api/resume-optimization'
import { measureResumeLayout } from '@resume/lib/download-resume-pdf'
import { createResumeSnapshot, targetKey } from '@resume/api/resume-ai-document'
import { normalizeResumes } from '@resume/utils/resumePersistence'
import { getStore } from '@resume/utils/store'
import type { ResumeData } from '@resume/types/resume'

async function loadWorkspace(signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted()
  const uid = getStore('userId')
  if (!uid) throw new Error('请先打开简历工作区，再应用已确认的内容。')
  const state = store.getState().resume
  if (state.storageUserId === uid && state.loadRequestId) {
    // Share the native load already in progress; a second thunk is deduplicated.
    await new Promise<void>((resolve, reject) => {
      const finish = (error?: unknown) => {
        unsubscribe()
        signal?.removeEventListener('abort', abort)
        if (error) reject(error)
        else resolve()
      }
      const abort = () => finish(signal?.reason || new Error('恢复已取消'))
      const check = () => {
        const current = store.getState().resume
        if (getStore('userId') !== uid || current.storageUserId !== uid) finish(new Error('当前账号已切换'))
        else if (!current.loadRequestId) finish()
      }
      const unsubscribe = store.subscribe(check)
      signal?.addEventListener('abort', abort, { once: true })
      check()
    })
  } else if (state.storageUserId !== uid || !state.loaded || state.revision === null) {
    await store.dispatch(loadUserResumes(uid)).unwrap()
  }
  signal?.throwIfAborted()
  const loaded = store.getState().resume
  if (getStore('userId') !== uid || loaded.storageUserId !== uid) throw new Error('当前账号已切换')
  if (!loaded.loaded || loaded.loadRequestId || loaded.revision === null) {
    throw new Error(loaded.syncError || '简历工作区尚未加载完成，请重试。')
  }
  return uid
}

async function saveWorkspace(uid: string, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted()
  await resumeSaveQueue.flush(uid)
  signal?.throwIfAborted()
  if (getStore('userId') !== uid || store.getState().resume.storageUserId !== uid) throw new Error('当前账号已切换')
  const saved = resumeSaveQueue.peek(uid)
  // flush resolves after failures too: only a saved queue permits navigation.
  if (saved?.status !== 'saved' || saved.pending) throw new Error(saved?.message || '简历尚未保存成功，请重试。')
}

/** Existing native editor content owns recovery, even if the coaching task was deleted. */
export async function hasCoachedResume(id: string, signal?: AbortSignal): Promise<boolean> {
  await loadWorkspace(signal)
  return store.getState().resume.resumes.some(resume => resume.id === id)
}

async function bodyDigests(texts: string[]) {
  const encoder = new TextEncoder()
  return new Map(await Promise.all(Array.from(new Set(texts), async text => {
    const hash = await crypto.subtle.digest('SHA-256', encoder.encode(text))
    return [text, Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')] as const
  })))
}

/** Restore a confirmed task through the existing editor and undo entry points. */
export async function applyCoachedResume(originalValue: unknown, confirmedValue: unknown, jobDescription: string,
  confirmedDrafts: { blockId: string; status: string; confirmedText?: string }[] = [],
  { signal, restoreOnly = false, taskId }: { signal?: AbortSignal; restoreOnly?: boolean; taskId?: string } = {}): Promise<string> {
  const original = normalizeResumes([originalValue])[0]
  const confirmed = normalizeResumes([confirmedValue])[0]
  if (!original || !confirmed || original.id !== confirmed.id) throw new Error('任务中的简历版本无法恢复，请重新打开任务。')
  const uid = await loadWorkspace(signal)
  signal?.throwIfAborted()
  const state = store.getState().resume
  const current = state.resumes.find(resume => resume.id === original.id)
  // Opening existing content neither writes the workspace nor guesses which
  // coaching round produced it. Only explicit applies create undo metadata.
  if (restoreOnly && current) return current.id
  const before = new Map([...createResumeSnapshot(original).targets.values()].map(target => [targetKey(target), target]))
  const changes: ResumeChange[] = []
  const confirmedTargets = createResumeSnapshot(confirmed).targets
  const currentTargets = new Map(current ? [...createResumeSnapshot(current).targets.values()].map(target => [targetKey(target), target]) : [])
  const receipt = current?.coachingApplication
  const receipts = { ...(receipt?.resumeId === original.id ? receipt.targets : {}) }
  const hashes = taskId ? await bodyDigests([...before.values(), ...confirmedTargets.values(), ...currentTargets.values()].map(t => t.text)) : new Map<string, string>()
  signal?.throwIfAborted()
  const latest = store.getState().resume
  if (uid !== getStore('userId') || latest.storageUserId !== uid || latest.resumes !== state.resumes) {
    throw new Error('编辑器内容已变化，请重新应用。')
  }
  const historyByTarget = new Map<string, Set<string>>()
  for (const version of confirmedDrafts) {
    if (version.status !== 'confirmed' || typeof version.confirmedText !== 'string') continue
    const target = confirmedTargets.get(version.blockId)
    if (!target) continue
    const key = targetKey(target)
    const values = historyByTarget.get(key) || new Set<string>()
    values.add(version.confirmedText)
    historyByTarget.set(key, values)
  }
  for (const target of confirmedTargets.values()) {
    const key = targetKey(target)
    const previous = before.get(key)
    if (!previous) throw new Error('任务中的简历结构发生变化，请基于当前简历重新分析。')
    const lastApplied = receipts[key]
    const previouslySelected = taskId && lastApplied?.taskId === taskId && lastApplied.after !== hashes.get(previous.text)
    if (previous.text !== target.text || historyByTarget.has(key) || previouslySelected) changes.push({ section: target.section, itemId: target.itemId,
      customSectionId: target.customSectionId, before: previous.text, after: target.text, reason: '根据已确认的补充经历整理。' })
  }
  let next: ResumeData = confirmed
  if (current) {
    for (const change of changes) {
      const key = targetKey(change)
      const text = currentTargets.get(key)?.text
      const prior = receipts[key]
      const digest = text !== undefined && hashes.get(text)
      const knownSelection = digest && taskId && prior?.taskId === taskId && (prior.after === digest || prior.before === digest)
      if (text === undefined || (text !== change.before && text !== change.after && !historyByTarget.get(key)?.has(text) && !knownSelection)) {
        throw new Error('编辑器中这段经历已有新的修改。请先核对当前简历，再基于最新内容继续优化。')
      }
      change.before = text
    }
    next = changes.some(change => change.before !== change.after) ? changedContent(current, changes) : current
  }
  // Store only the two fingerprints involved in the most recent write for
  // this target. The second one recognizes an ordinary single-round undo.
  let receiptChanged = false
  if (taskId) {
    for (const change of changes) {
      const key = targetKey(change)
      const after = hashes.get(change.after)!
      if (receipts[key]?.taskId === taskId && receipts[key].after === after && change.before === change.after) continue
      receipts[key] = { taskId, before: hashes.get(change.before)!, after }
      receiptChanged = true
    }
  }
  const bodyChanged = next !== current
  if (receiptChanged) next = { ...next, coachingApplication: { resumeId: original.id, targets: receipts } }
  if (!bodyChanged && !receiptChanged) {
    await saveWorkspace(uid, signal)
    return next.id
  }
  if (bodyChanged && !restoreOnly) {
    await measureResumeLayout(next, signal)
    const currentState = store.getState().resume
    if (uid !== getStore('userId') || currentState.storageUserId !== uid || currentState.resumes !== latest.resumes) {
      throw new Error('编辑器内容已变化，请重新应用。')
    }
  }
  if (restoreOnly) {
    resumeSaveQueue.enqueue(uid, { resumes: [...state.resumes, next] }, latest.revision)
    await saveWorkspace(uid, signal)
    store.dispatch(applyResumeCollection({ uid, data: resumeSaveQueue.peek(uid)!.savedData! }))
    store.dispatch(setActiveResume(next.id))
    return next.id
  }
  store.dispatch(applyResumeCollection({ uid: state.storageUserId,
    data: { resumes: [...state.resumes.filter(resume => resume.id !== next.id), next] } }))
  // Collection replacement is excluded from automatic edit saving, so the
  // programmatic apply must enter the same queue explicitly.
  resumeSaveQueue.enqueue(uid, { resumes: store.getState().resume.resumes }, latest.revision)
  store.dispatch(setActiveResume(next.id))
  if (bodyChanged) {
    store.dispatch(setOptimizationJob({ id: next.id, text: jobDescription || store.getState().optimization.sessions[next.id]?.jobDescription || '' }))
    store.dispatch(setOptimizationResult({ id: next.id, completed: {
      original: current || original, optimized: next, result: { changes, questions: [] }, confirmed: false,
    } }))
    store.dispatch(confirmOptimization(next.id))
  }
  await saveWorkspace(uid, signal)
  return next.id
}
