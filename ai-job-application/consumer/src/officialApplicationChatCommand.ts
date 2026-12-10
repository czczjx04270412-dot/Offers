import type { ChatApplicationCommand, ChatApplicationResult } from '@learning/types/chat'
import { AutofillBindingLostError, currentAutofillTaskId } from './autofillClient'
import { canResumeApplicationMonitoring, readApplicationSession, refreshApplicationSession, resumeApplicationMonitoring, respondToApplication, retryApplicationSession,
  type ApplicationSession } from './officialApplicationAgent'

async function connectedTask(session: ApplicationSession, allowRestore: boolean) {
  if (currentAutofillTaskId() === session.operationId) {
    try { return { update: await refreshApplicationSession(session), restored: false } }
    catch (error) { if (!(error instanceof AutofillBindingLostError)) throw error }
  }
  if (!allowRestore) return
  return { update: await resumeApplicationMonitoring(session), restored: true }
}

export async function executeApplicationChatCommand(session: ApplicationSession, command: ChatApplicationCommand, results: ChatApplicationResult[]) {
  let current = await readApplicationSession(session.sessionId)
  let update: Awaited<ReturnType<typeof refreshApplicationSession>> | undefined
  for (const [i, jobId] of command.jobIds.entries()) {
    const expected = command.expected[i]
    const saved = current.progress?.jobs.find(job => job.jobId === jobId)
    if (!saved || saved.state !== expected.state || (saved.details?.attempt ?? 0) !== expected.attempt ||
      current.progress?.state === 'cancelled' || saved.details?.receipt || saved.details?.attempts?.includes('submit_attempted')) {
      results[i].status = 'ineligible'
      continue
    }
    let monitoringRestored = false
    if (saved.state === 'failed' && ['retry', 'refill'].includes(command.action)) {
      results[i].status = 'unconfirmed'
      update = await retryApplicationSession(current, [jobId], expected.attempt)
    } else {
      const canRestore = ['continue', 'refill', 'prefill_phone'].includes(command.action) && canResumeApplicationMonitoring(current.progress)
      results[i].status = 'unavailable'
      const connection = await connectedTask(current, canRestore)
      if (!connection) {
        if (command.action !== 'skip' && !canResumeApplicationMonitoring(current.progress)) results[i].status = 'manual_review'
        continue
      }
      update = connection.update
      monitoringRestored = connection.restored
      const live = update.status.jobs.find(job => job.jobId === jobId)
      if (monitoringRestored && live && live.state !== expected.state) {
        // Reopening the original site can move it past the saved login gate.
        // Report the newly observed state and let the worker inspect that page.
        current = update.session
        results[i] = { jobId, status: 'observed', state: live.state, monitoringRestored,
          ...(command.action === 'prefill_phone' && { contactStatus: live.contactStatus ?? 'unconfirmed' }) }
        continue
      }
      if (!live || update.status.state !== 'running' || live.state !== expected.state || (live.attempt ?? 0) !== expected.attempt ||
        live.pendingSubmission || ['submitted', 'failed', 'cancelled'].includes(live.state) ||
        command.action === 'retry' || (command.action === 'prefill_phone' && live.state !== 'waiting_login')) {
        results[i].status = 'ineligible'
        continue
      }
      results[i].status = 'unconfirmed'
      const action = { skip: 'skip_job', refill: 'refill_job', continue: 'continue_job', prefill_phone: 'continue_job' } as const
      update = await respondToApplication(update.session, jobId, jobId, { action: action[command.action] })
    }
    current = update.session
    const observed = update.status.jobs.find(job => job.jobId === jobId)
    if (observed) results[i] = { jobId, status: 'observed', state: observed.state, ...(monitoringRestored && { monitoringRestored }),
      ...(command.action === 'prefill_phone' && { contactStatus: observed.contactStatus ?? 'unconfirmed' }) }
  }
  if (update) return update
  throw new Error('当前任务或岗位步骤不支持本次操作，请查看岗位卡。')
}
