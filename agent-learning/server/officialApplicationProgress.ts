import { z } from 'zod'
import { officialTechnicalBlocker, recoveryOutcome } from './officialApplicationRecovery'
import { applicationAction, applicationDecision, applicationDecisionEvidence, navigationEvidence, verificationStage, type ApplicationDecisionEvidence, type ApplicationDecisionResult } from './officialApplicationDecisionContract'

const jobState = z.enum(['queued', 'opening', 'waiting_login', 'waiting_form', 'filling', 'filled',
  'needs_attention', 'failed', 'cancelled', 'submitted'])

// Only codes cross the persistence and model boundary. Page text, field values,
// verification codes and live card handles stay with the plugin.
const details = z.object({
  lastWorkerAt: z.number().int().positive().safe().optional(),
  lastObservedAt: z.number().int().positive().safe().optional(),
  pageIssue: z.enum(['page_closed', 'wrong_destination', 'read_error', 'submission_rejected']).optional(),
  awaitingPage: z.literal(true).optional(),
  reconnecting: z.boolean().optional(),
  contactStatus: z.enum(['verified', 'user_edit', 'country_required', 'missing', 'unconfirmed']).optional(),
  contactVerifiedAt: z.number().int().positive().safe().optional(),
  step: z.enum(['queued', 'open_website', 'check_login', 'read_form', 'fill_form', 'review_form', 'verify_receipt', 'complete']),
  pauseReason: z.enum(['login_required', 'verification_required', 'missing_info', 'confirmation_required',
    'manual_review_required', 'technical_blocker', 'receipt_unconfirmed']).optional(),
  attempts: z.array(z.enum(['auxiliary_attempted', 'submit_attempted'])).min(1).max(2)
    .refine(items => new Set(items).size === items.length).optional(),
  nextAction: z.enum(['verify', 'supply_info', 'confirm_submit', 'open_website', 'check_receipt']).optional(),
  receipt: z.enum(['confirmed', 'unknown']).optional(),
  receiptSource: z.literal('job_detail').optional(),
  attempt: z.number().int().positive().safe().optional(),
  readRetries: z.number().int().min(1).max(3).optional(),
  agent: applicationDecision.optional(),
  blocker: officialTechnicalBlocker.extend({ outcome: recoveryOutcome.optional() }).optional(),
}).strict()

const jobProgress = z.object({
  jobId: z.string().regex(/^[\w-]{1,100}$/),
  state: jobState,
  details: details.optional(),
}).strict().refine(({ state, details }) => {
  if (!details) return true // Existing extensions and historical snapshots use only the state.
  if (details.agent && (details.receipt || !(
    (details.agent.evidence.phase === 'start' && ['queued', 'needs_attention'].includes(state)) ||
    (details.agent.evidence.phase === 'form' && ['waiting_form', 'filling', 'needs_attention'].includes(state)) ||
    (details.agent.evidence.phase === 'navigation' && ['waiting_form', 'opening', 'needs_attention'].includes(state)) ||
    (details.agent.evidence.phase === 'verification' && state === 'waiting_login') ||
    (details.agent.evidence.phase === 'technical' && state === 'needs_attention' && details.blocker) ||
    (details.agent.evidence.phase === 'review' && state === 'filled')
  ))) return false
  if (details.blocker && (state !== 'needs_attention' || details.pauseReason !== 'technical_blocker')) return false
  if (details.receiptSource && state !== 'submitted') return false
  if (state === 'submitted') return details.receipt === 'confirmed' && details.step === 'complete' &&
    !details.nextAction && !details.pauseReason
  if (details.receipt === 'confirmed') return false
  if (details.receipt === 'unknown') return details.step === 'verify_receipt' &&
    details.pauseReason === 'receipt_unconfirmed' && details.nextAction === 'check_receipt'
  return details.step !== 'verify_receipt' && details.nextAction !== 'check_receipt' &&
    details.pauseReason !== 'receipt_unconfirmed'
})

export const officialApplicationProgress = z.object({
  version: z.number().int().positive().safe(),
  assistantVersion: z.string().regex(/^\d{1,5}(\.\d{1,5}){1,3}$/).optional(),
  state: z.enum(['running', 'finished', 'cancelled']),
  jobs: z.array(jobProgress).min(1).max(50),
}).strict()

export type OfficialApplicationProgressDetails = z.infer<typeof details>
export type OfficialApplicationProgressSnapshot = z.infer<typeof officialApplicationProgress>

type ActivityEntry = { version: number; assistantVersion?: string; state: z.infer<typeof jobState>;
  agent?: { phase: ApplicationDecisionEvidence['phase']; result?: ApplicationDecisionResult;
    navigation?: z.infer<typeof navigationEvidence>; verificationStage?: z.infer<typeof verificationStage> } } &
  Pick<OfficialApplicationProgressDetails, 'step' | 'pauseReason' | 'attempts' | 'receipt' | 'receiptSource' | 'attempt' | 'readRetries' | 'pageIssue' | 'reconnecting' | 'contactStatus'>
export type OfficialApplicationActivity = { jobId: string; entries: ActivityEntry[] }[]

const historyStep = z.object({
  state: jobState, step: details.shape.step.optional(),
  phase: z.custom<ApplicationDecisionEvidence['phase']>(value => applicationDecisionEvidence.optionsMap.has(value)).optional(),
  action: applicationAction.optional(), verificationStage: verificationStage.optional(),
  reason: navigationEvidence.shape.reason.optional(), readRetries: navigationEvidence.shape.readRetries.optional(),
  receipt: details.shape.receipt,
})
export type ApplicationHistoryStep = z.infer<typeof historyStep>

export function recentApplicationHistory(activity: OfficialApplicationActivity, jobId: string): ApplicationHistoryStep[] {
  const entries = activity.find(item => item.jobId === jobId)?.entries ?? []
  const recent: ApplicationHistoryStep[] = []
  const observations = new Set<string>()
  const decisions = new Set<string>()
  // The newest entry is the current gate. Read backwards to keep its six most recent distinct predecessors.
  for (let i = entries.length - 2; i >= 0 && recent.length < 6; i--) {
    const { state, step, agent, receipt } = entries[i]
    const parsed = historyStep.safeParse({ state, step, receipt, phase: agent?.phase, action: agent?.result?.action,
      verificationStage: agent?.verificationStage, reason: agent?.navigation?.reason, readRetries: agent?.navigation?.readRetries })
    if (!parsed.success) continue
    const { action, ...observation } = parsed.data
    const key = JSON.stringify(observation)
    const decision = JSON.stringify(parsed.data)
    if (decisions.has(decision) || (!action && observations.has(key))) continue
    recent.push(parsed.data)
    observations.add(key)
    decisions.add(decision)
  }
  return recent.reverse()
}

export function recordApplicationActivity(activity: OfficialApplicationActivity, checkpoint: OfficialApplicationProgressSnapshot | null) {
  if (!checkpoint) return activity
  const previous = new Map(activity.map(item => [item.jobId, item.entries]))
  return checkpoint.jobs.map(({ jobId, state, details }) => {
    const entries = previous.get(jobId) ?? []
    const observed = { state, assistantVersion: checkpoint.assistantVersion, step: details?.step, pauseReason: details?.pauseReason, attempts: details?.attempts,
      receipt: details?.receipt, receiptSource: details?.receiptSource, attempt: details?.attempt, readRetries: details?.readRetries,
      pageIssue: details?.pageIssue, reconnecting: details?.reconnecting, contactStatus: details?.contactStatus,
      agent: details?.agent && { phase: details.agent.evidence.phase, result: details.agent.result,
        ...(details.agent.evidence.phase === 'navigation' && { navigation: details.agent.evidence }),
        ...(details.agent.evidence.phase === 'verification' && details.agent.evidence.stage &&
          { verificationStage: details.agent.evidence.stage }) } }
    const { version: _version, ...last } = entries.at(-1) ?? {}
    return { jobId, entries: JSON.stringify(last) === JSON.stringify(observed)
      ? entries : [...entries.slice(-23), { version: checkpoint.version, ...observed }] }
  })
}
