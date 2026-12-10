import { z } from 'zod'

export const applicationAction = z.enum(['open_job', 'inspect_page', 'enter_form', 'read_fields', 'fill', 'await_user',
  'prepare_verification', 'use_auxiliary', 'prepare_confirmation', 'retry_read', 'manual'])
export type ApplicationAction = z.infer<typeof applicationAction>

const count = z.number().int().min(0).max(99)
const live = z.literal(true).optional()
export const verificationStage = z.enum(['ready', 'challenge', 'sms_sent', 'code_error', 'challenge_closed'])
export const navigationEvidence = z.object({
  phase: z.literal('navigation'),
  live,
  reason: z.enum(['job_detail', 'intermediate_redirect', 'loading_timeout', 'form_unrecognized', 'read_error']),
  readRetries: z.number().int().min(0).max(3),
  receiptRead: z.enum(['not_visible', 'unavailable']).optional(),
  page: z.object({ hasApplicationEntry: z.boolean(), hasLogin: z.boolean(),
    editableFields: count, hasDialog: z.boolean() }).strict().optional(),
}).strict()
export const applicationDecisionEvidence = z.discriminatedUnion('phase', [
  z.object({ phase: z.literal('start'), live }).strict(),
  navigationEvidence,
  z.object({ phase: z.literal('form'), live, basic: count, education: count, supported: z.boolean(),
    resumeSections: z.array(z.enum(['internship','work','project'])).max(3).optional(),
    section: z.enum(['basic', 'education', 'internship', 'work', 'project', 'portfolio', 'award', 'certificate', 'step']).optional() }).strict(),
  z.object({ phase: z.literal('verification'), live, stage: verificationStage.optional(), channel: z.enum(['phone', 'email']).optional(),
    countryCode: z.boolean().optional(), needsConsent: z.boolean().optional() }).strict(),
  z.object({ phase: z.literal('technical'), live }).strict(),
  z.object({ phase: z.literal('review'), live, verified: count }).strict(),
])
export type ApplicationDecisionEvidence = z.infer<typeof applicationDecisionEvidence>

export const applicationDecisionResult = z.object({
  action: applicationAction,
  source: z.enum(['main', 'rules']),
}).strict()
export type ApplicationDecisionResult = z.infer<typeof applicationDecisionResult>

export const applicationDecision = z.object({
  id: z.string().uuid(),
  evidence: applicationDecisionEvidence,
  result: applicationDecisionResult.optional(),
}).strict().refine(({ evidence, result }) =>
  (evidence.phase !== 'navigation' || !evidence.receiptRead || evidence.reason === 'job_detail') &&
  (!result || !(evidence.live || evidence.phase === 'start') || result.source === 'main') &&
  (!result || allowedApplicationActions(evidence).includes(result.action)))
export type ApplicationDecision = z.infer<typeof applicationDecision>

export function allowedApplicationActions(evidence: ApplicationDecisionEvidence): ApplicationAction[] {
  switch (evidence.phase) {
    case 'start': return ['open_job', 'manual']
    case 'navigation': {
      if (evidence.readRetries >= 3) return ['manual']
      const allowed: ApplicationAction[] = []
      if (evidence.live && !evidence.page) allowed.push('inspect_page')
      if (evidence.live && evidence.reason === 'job_detail' && evidence.page?.hasApplicationEntry &&
        !evidence.page.hasDialog && !evidence.page.hasLogin && !evidence.page.editableFields &&
        evidence.receiptRead !== 'unavailable') allowed.push('enter_form')
      if (evidence.live && evidence.reason === 'form_unrecognized' && evidence.page && !evidence.page.hasDialog &&
        !evidence.page.hasLogin && evidence.page.editableFields > 0) allowed.push('read_fields')
      return [...allowed, 'retry_read', 'manual']
    }
    case 'form': return evidence.basic === 1 && evidence.supported ? ['fill', 'manual'] : ['manual']
    case 'verification': return evidence.channel && (!evidence.stage || evidence.stage === 'ready')
      ? ['prepare_verification', 'await_user', 'manual'] : ['await_user', 'manual']
    case 'technical': return ['use_auxiliary', 'manual']
    case 'review': return ['prepare_confirmation', 'manual']
  }
}
