function progressDetails(job) {
  if (job.state === 'submitted') return { step: 'complete', receipt: 'confirmed',
    ...(job.receiptSource && { receiptSource: job.receiptSource }) }
  if (job.pendingSubmission) return {
    step: 'verify_receipt', pauseReason: 'receipt_unconfirmed', attempts: ['submit_attempted'],
    nextAction: 'check_receipt', receipt: 'unknown',
  }
  if (job.waitingForSlot && ['opening', 'waiting_form'].includes(job.state)) return { step: 'queued' }
  switch (job.state) {
    case 'queued': return { step: 'queued' }
    case 'opening': return { step: 'open_website' }
    case 'waiting_login':
      return job.prompt?.kind === 'verification'
        ? { step: 'check_login', pauseReason: 'verification_required', nextAction: 'verify' }
        : { step: 'check_login', pauseReason: 'login_required', nextAction: 'open_website' }
    case 'waiting_form': return { step: 'read_form' }
    case 'filling': return { step: 'fill_form' }
    case 'needs_attention':
      if (job.technicalBlocker) return { step: 'review_form', pauseReason: 'technical_blocker',
        ...((!job.agent || job.agent.result?.action === 'manual' || job.technicalBlocker.outcome) &&
          { nextAction: 'open_website' }), blocker: job.technicalBlocker }
      return job.prompt?.kind === 'field'
        ? { step: 'review_form', pauseReason: 'missing_info', nextAction: 'supply_info' }
        : { step: 'review_form', pauseReason: 'manual_review_required', nextAction: 'open_website' }
    case 'filled':
      if (job.agent && !job.agent.result) return { step: 'review_form' }
      return job.prompt?.kind === 'confirm_submit'
        ? { step: 'review_form', pauseReason: 'confirmation_required', nextAction: 'confirm_submit' }
        : { step: 'review_form', pauseReason: 'manual_review_required', nextAction: 'open_website' }
    case 'cancelled':
    case 'failed': return { step: 'complete' }
  }
}

export function savedJobProgress(job) {
  const details = progressDetails(job)
  if (job.agent) details.agent = job.agent
  if (job.auxiliaryAttempted) details.attempts = [...(details.attempts ?? []), 'auxiliary_attempted']
  if (job.attempt) details.attempt = job.attempt
  if (job.readRetries) details.readRetries = job.readRetries
  if (job.lastWorkerAt) details.lastWorkerAt = job.lastWorkerAt
  if (job.lastObservedAt) details.lastObservedAt = job.lastObservedAt
  if (job.pageIssue) details.pageIssue = job.pageIssue
  if (job.awaitingPage && job.state === 'needs_attention') details.awaitingPage = true
  if (job.reconnecting) details.reconnecting = true
  if (job.contactStatus) details.contactStatus = job.contactStatus
  if (job.contactVerifiedAt) details.contactVerifiedAt = job.contactVerifiedAt
  return details
}
export function canReconnectApplication(progress) {
  const canObserve = job => ['queued', 'opening', 'waiting_login', 'waiting_form', 'filling', 'filled', 'needs_attention'].includes(job.state);
  return progress?.state === 'running' && Array.isArray(progress.jobs) && progress.jobs.some(canObserve) &&
    progress.jobs.every(job => (canObserve(job) || ['submitted', 'failed', 'cancelled'].includes(job.state)) &&
      job.details?.receipt !== 'unknown' && (job.state === 'submitted' ||
        (!job.details?.receipt && !job.details?.attempts?.includes('submit_attempted'))));
}
