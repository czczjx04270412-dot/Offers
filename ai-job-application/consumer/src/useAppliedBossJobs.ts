import { useEffect, useState } from 'react'
import { bridge } from './bridge'
import { greetingOwner, greetingSentEvent, type GreetingSentDetail } from './greetings'

interface AppliedSnapshot {
  accountId?: string
  jobIds?: string[]
  greetingJobIds?: string[]
  records?: { jobId: string; status: string; evidence: string }[]
}

const empty = new Set<string>()
const validJobId = (id: unknown): id is string => typeof id === 'string' && /^[\w-]{1,100}$/.test(id)
const bossResultKey = (id: string) => `boss:/job_detail/${id}.html`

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
        if (current && version === request && greetingOwner() === owner && snapshot.accountId) {
          // Older extensions return the full confirmed delivery snapshot.
          const delivered = snapshot.jobIds ?? snapshot.records?.filter(row =>
            row.status === 'applied' && row.evidence === 'boss-deliver-list').map(row => row.jobId) ?? []
          const ids = [...delivered, ...(snapshot.greetingJobIds || [])]
          setResult({ owner, keys: new Set(ids.filter(validJobId).map(bossResultKey)) })
        }
      } catch { /* A read failure provides no new evidence about prior confirmations. */ }
      return current && version === request
    }
    const onFocus = () => { void read(true) }
    const onSent = (event: Event) => {
      const { detail } = event as CustomEvent<GreetingSentDetail>
      if (detail?.ownerId === owner && greetingOwner() === owner && validJobId(detail.jobId)) {
        const key = bossResultKey(detail.jobId)
        setResult(previous => ({ owner, keys: new Set([...(previous.owner === owner ? previous.keys : empty), key]) }))
      }
      void read(false, true)
    }
    queueMicrotask(async () => {
      if (!current || request !== 0) return
      if (await read(false, true)) void read(false)
    })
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
