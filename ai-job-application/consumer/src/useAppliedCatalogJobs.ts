import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { autofillProfiles } from './autofillProfiles'
import { catalogJobId } from './catalogClient'
import { mailRequest } from './mailbox'
import { bridge } from './bridge'
import { officialReceiptChannel } from './autofillClient'

const emptyIds: string[] = []
const readOwner = () => autofillProfiles().choices().ownerId

export function useAppliedCatalogJobs(enabled: boolean) {
  const owner = useSyncExternalStore(autofillProfiles().subscribe, readOwner)
  const [saved, setSaved] = useState({ owner: '', ids: emptyIds })
  const remember = useCallback((ownerId: string, jobIds: string[]) => {
    if (!jobIds.length || readOwner() !== ownerId) return
    setSaved(previous => {
      const ids = previous.owner === ownerId ? previous.ids : emptyIds
      const merged = [...new Set([...ids, ...jobIds])]
      return previous.owner === ownerId && ids.length === merged.length ? previous : { owner: ownerId, ids: merged }
    })
  }, [])
  useEffect(() => {
    if (!enabled || !owner) return
    let active = true
    function merge(result: { jobIds?: unknown }) {
      if (active && Array.isArray(result.jobIds))
        remember(owner, result.jobIds.filter(id => typeof id === 'string' && catalogJobId.test(id)))
    }
    function restoreOfficial() {
      void bridge<{ jobIds?: unknown }>('AUTOFILL_APPLIED', { userId: owner }).then(merge).catch(() => {})
    }
    function restore() {
      void mailRequest<{ jobIds?: unknown }>('/applied-jobs').then(merge).catch(() => {})
      restoreOfficial()
    }
    let channel: BroadcastChannel | undefined
    try {
      if (typeof BroadcastChannel === 'function') {
        channel = new BroadcastChannel(officialReceiptChannel)
        channel.onmessage = event => { if (event.data === 'updated') restoreOfficial() }
      }
    } catch { /* Reopening or focusing the list also refreshes receipts. */ }
    restore()
    window.addEventListener('focus', restore)
    return () => {
      active = false
      channel?.close()
      window.removeEventListener('focus', restore)
    }
  }, [enabled, owner, remember])
  const confirm = useCallback((ownerId: string, jobId: string) => {
    if (catalogJobId.test(jobId)) remember(ownerId, [jobId])
  }, [remember])
  return [enabled && saved.owner === owner ? saved.ids : emptyIds, confirm] as const
}
