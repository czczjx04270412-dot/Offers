import { useEffect, useState } from 'react'
import { bridge } from './bridge'
import { greetingOwner, greetingSentEvent } from './greetings'

interface AppliedSnapshot {
  accountId?: string
  jobIds?: string[]
  greetingJobIds?: string[]
  records?: { jobId: string; status: string; evidence: string }[]
}

const empty = new Set<string>()

export function useAppliedBossJobs(enabled: boolean) {
  const owner = enabled ? greetingOwner() : ''
  const [result, setResult] = useState({ owner: '', keys: empty })
  useEffect(() => {
    if (!owner) return
    let current = true
    let request = 0
    async function read(force: boolean, cachedOnly = false) {
      if (!current) return
      const version = ++request
      try {
        const snapshot = await bridge<AppliedSnapshot>('READ_BOSS_APPLICATIONS', { forResults: true, userId: owner, force, cachedOnly })
        if (!current || version !== request || greetingOwner() !== owner) return
        // Older extensions return the full confirmed delivery snapshot.
        const delivered = snapshot.jobIds ?? snapshot.records?.filter(row =>
          row.status === 'applied' && row.evidence === 'boss-deliver-list').map(row => row.jobId) ?? []
        const ids = snapshot.accountId ? [...delivered, ...(snapshot.greetingJobIds || [])] : []
        setResult({ owner, keys: new Set(ids.filter(id => typeof id === 'string' && /^[\w-]{1,100}$/.test(id)).map(id => `boss:/job_detail/${id}.html`)) })
      } catch {
        if (current && version === request) setResult({ owner, keys: empty })
      }
    }
    const onFocus = () => { void read(true) }
    const onSent = () => { void read(false, true) }
    queueMicrotask(() => { void read(false) })
    window.addEventListener('focus', onFocus)
    window.addEventListener(greetingSentEvent, onSent)
    return () => {
      current = false
      window.removeEventListener('focus', onFocus)
      window.removeEventListener(greetingSentEvent, onSent)
    }
  }, [owner])
  return result.owner === owner ? result.keys : empty
}
