const storageKey = 'knowvia-job-reader-log'
const historyLimit = 40

export function writeReaderDiagnostic(fields: Record<string, unknown>) {
  const entry = { at: new Date().toISOString(), ...fields }
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) || '[]')
    const history: unknown[] = Array.isArray(saved) ? saved.slice(1 - historyLimit) : []
    localStorage.setItem(storageKey, JSON.stringify([...history, entry]))
  } catch { /* Console output remains available if browser storage is unavailable. */ }
  if (fields.event === 'failed' || fields.event === 'storage_failed') console.warn('[Knowvia 岗位读取]', entry)
  else console.debug('[Knowvia 岗位读取]', entry)
}
