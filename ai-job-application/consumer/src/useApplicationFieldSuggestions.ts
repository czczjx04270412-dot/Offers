import { useEffect, useRef, useState } from 'react'
import { answerApplicationPrompt, applyApplicationDecision, requestApplicationDecision, requestApplicationRecovery,
  suggestApplicationFields, type ApplicationSession } from './officialApplicationAgent'
import type { ApplicationFieldAnswer, AutofillTaskStatus } from './autofillTypes'

export function useApplicationFieldSuggestions(session: ApplicationSession | undefined, status: AutofillTaskStatus | undefined, enabled: boolean) {
  const [drafts, setDrafts] = useState<Record<string, { promptId: string; answers: ApplicationFieldAnswer[] }>>({})
  const [applying, setApplying] = useState<Record<string, string>>({})
  const attempted = useRef(new Map<string, Set<string>>())
  const pending = useRef(new Map<string, AbortController>())
  const live = useRef({ status, enabled })

  useEffect(() => { live.current = { status, enabled } }, [status, enabled])
  function cancelSuggestions() {
    for (const request of pending.current.values()) request.abort()
    pending.current.clear()
  }
  useEffect(() => () => {
    for (const request of pending.current.values()) request.abort()
    pending.current.clear()
  }, [])

  useEffect(() => {
    if (!session || !status || status.backgroundAgent || !enabled || status.state === 'cancelled') return
    function runFor(jobId: string, action: (signal: AbortSignal) => Promise<void>) {
      const controller = new AbortController()
      pending.current.set(jobId, controller)
      void action(controller.signal).catch(() => { /* Keep the current task available for manual recovery. */ }).finally(() => {
        if (pending.current.get(jobId) === controller) pending.current.delete(jobId)
      })
    }
    for (const job of status.jobs) {
      if (pending.current.has(job.jobId)) continue
      const saved = session.progress?.jobs.find(row => row.jobId === job.jobId)
      const gate = job.agent
      if (gate && !gate.result) {
        if (saved?.details?.agent?.id !== gate.id) continue
        runFor(job.jobId, async signal => {
          const result = await requestApplicationDecision(session, job.jobId, gate.id, signal)
          const current = live.current.status?.jobs.find(row => row.jobId === job.jobId)?.agent
          if (signal.aborted || !live.current.enabled || 'pending' in result || current?.id !== gate.id || current.result) return
          await applyApplicationDecision(session, job.jobId, gate.id, result, signal)
        })
        continue
      }
      if (status.state !== 'running' || job.state !== 'needs_attention') continue
      const blocker = job.technicalBlocker
      if (blocker && !blocker.outcome) {
        if (saved?.details?.blocker?.field !== blocker.field ||
          (gate && (gate.result?.action !== 'use_auxiliary' || saved.details.agent?.result?.action !== 'use_auxiliary'))) continue
        runFor(job.jobId, async signal => {
          const result = await requestApplicationRecovery(session, job.jobId, blocker, signal)
          const current = live.current.status?.jobs.find(row => row.jobId === job.jobId)?.technicalBlocker
          if (signal.aborted || !live.current.enabled || result.outcome === 'pending' ||
            current?.field !== blocker.field || current.outcome) return
          await answerApplicationPrompt(session, job.jobId, blocker.field, { action: 'recover', blocker,
            outcome: result.outcome, attempted: result.attempted }, signal)
        })
        continue
      }
      const prompt = job.prompt
      if (prompt?.kind !== 'field' || !prompt.questions?.length) continue
      if (saved?.details?.nextAction !== 'supply_info') continue
      const signature = JSON.stringify([prompt.questions, session.modelSelection])
      const seen = attempted.current.get(job.jobId) ?? new Set()
      if (seen.has(signature) || seen.size >= 8) continue
      seen.add(signature)
      attempted.current.set(job.jobId, seen)
      runFor(job.jobId, async signal => {
        const result = await suggestApplicationFields(session, job.jobId, prompt, signal)
        if (signal.aborted || !live.current.enabled ||
          live.current.status?.jobs.find(row => row.jobId === job.jobId)?.prompt?.id !== prompt.id) return
        if (result.matches.length) {
          setApplying(before => ({ ...before, [job.jobId]: prompt.id }))
          try {
            await answerApplicationPrompt(session, job.jobId, prompt.id, { action: 'fill_matches', answers: result.matches }, signal)
            return
          } catch {
            setApplying(before => ({ ...before, [job.jobId]: '' }))
          }
        }
        if (!signal.aborted && result.drafts.length)
          setDrafts(before => ({ ...before, [job.jobId]: { promptId: prompt.id, answers: result.drafts } }))
      })
    }
  }, [session, status, enabled])

  return { drafts, applying, cancelSuggestions }
}
