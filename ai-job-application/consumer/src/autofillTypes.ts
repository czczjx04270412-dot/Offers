import type { ApplicationMaterialKind } from './applicationMaterials'

export interface AutofillEducation {
  id: string
  school: string
  major: string
  degree: string
  startDate: string
  endDate: string
}

export interface AutofillExperience {
  kind: 'internship' | 'work' | 'project'
  name: string
  role: string
  startDate: string
  endDate: string
  description: string
  link: string
}

export interface AutofillProfile {
  experienceMatches?: { jobId: string; siteName: string; sourceName: string }[]
  name: string
  phone: string
  email: string
  age: string
  birthDate: string
  education: AutofillEducation[]
  experiences?: AutofillExperience[]
}

export interface AutofillResumeChoice {
  id: string
  title: string
  revision: string
}

export interface AutofillProfileProvider {
  prepare?: (resumeId: string) => Promise<void>
  choices: () => { ownerId: string; activeId: string | null; resumes: AutofillResumeChoice[] }
  read: (resumeId: string) => { ownerId: string; revision: string; profile: AutofillProfile }
  subscribe: (listener: () => void) => () => void
}

export interface AutofillTarget {
  jobId: string
  title: string
  company: string
  jobUrl: string
}

export type AutofillFieldStatus = 'filled' | 'existing' | 'missing' | 'ambiguous' | 'conflict' | 'unsupported' | 'invalid'
export interface AutofillFieldResult {
  siteName?: string
  field: string
  status: AutofillFieldStatus
  message: string
}

export interface ApplicationFieldQuestion {
  label: string
  type: 'text' | 'date' | 'number' | 'email' | 'tel' | 'url' | 'select' | 'textarea'
  options: string[]
}
export interface ApplicationFieldAnswer { index: number; value: string }
export type ApplicationRecoveryOutcome = 'manual' | 'unconfigured' | 'unavailable' | 'still_blocked'
export interface ApplicationTechnicalBlocker {
  field: string
  reason: 'field_readback'
  outcome?: ApplicationRecoveryOutcome
}
export interface ApplicationRecoveryDecision {
  outcome: ApplicationRecoveryOutcome | 'retry_form' | 'pending'
  attempted: boolean
}
export interface ApplicationDecisionResult {
  action: 'open_job' | 'inspect_page' | 'enter_form' | 'read_fields' | 'fill' | 'await_user' | 'prepare_verification' |
    'use_auxiliary' | 'prepare_confirmation' | 'retry_read' | 'manual'
  source: 'main' | 'rules'
}
export interface ApplicationNavigationEvidence {
  phase: 'navigation'
  live?: true
  reason: 'job_detail' | 'intermediate_redirect' | 'loading_timeout' | 'form_unrecognized' | 'read_error'
  readRetries: number
  receiptRead?: 'not_visible' | 'unavailable'
  page?: { hasApplicationEntry: boolean; hasLogin: boolean; editableFields: number; hasDialog: boolean }
}
export type ApplicationVerificationStage = 'ready' | 'challenge' | 'sms_sent' | 'code_error' | 'challenge_closed'
export interface ApplicationDecision {
  id: string
  evidence: { live?: true } & (ApplicationNavigationEvidence | { phase: 'start' } |
    { phase: 'form'; basic: number; education: number; supported: boolean; resumeSections?: ('internship' | 'work' | 'project')[];
      section?: 'basic' | 'education' | 'internship' | 'work' | 'project' | 'portfolio' | 'award' | 'certificate' | 'step' } |
    { phase: 'verification'; channel?: 'phone' | 'email'; stage?: ApplicationVerificationStage; countryCode?: boolean; needsConsent?: boolean } |
    { phase: 'technical' } | { phase: 'review'; verified: number })
  result?: ApplicationDecisionResult
}

export type ApplicationPrompt = { id: string; origin: string; label: string } & (
  { kind: 'verification'; canRequestCode: boolean; canVerify: boolean; needsConsent?: boolean; stage?: ApplicationVerificationStage } |
  { kind: 'field'; options: string[]; questions?: ApplicationFieldQuestion[] } | { kind: 'confirm_submit' })
export type ApplicationAnswer = { action: 'request_code' | 'submit' | 'skip_job' | 'refill_job' } |
  { action: 'continue_job'; experienceMatch?: { siteName: string; sourceName: string } } | { action: 'verify' | 'answer'; value: string } |
  { action: 'answer_fields' | 'fill_matches'; answers: ApplicationFieldAnswer[] } |
  { action: 'omit_material'; kind: ApplicationMaterialKind } |
  { action: 'fill_material'; kind: ApplicationMaterialKind; material: {
    id: string; title: string; url: string; description: string; attachment?: { name: string; type: string; base64: string } } } |
  { action: 'recover'; blocker: ApplicationTechnicalBlocker; outcome: Exclude<ApplicationRecoveryDecision['outcome'], 'pending'>; attempted: boolean } |
  { action: 'agent_decision'; result: ApplicationDecisionResult }

export interface ApplicationObservation {
  lastWorkerAt?: number
  lastObservedAt?: number
  pageIssue?: 'page_closed' | 'wrong_destination' | 'read_error' | 'submission_rejected'
  awaitingPage?: boolean
  reconnecting?: boolean
  contactStatus?: 'verified' | 'user_edit' | 'country_required' | 'missing' | 'unconfirmed'
  contactVerifiedAt?: number
}
export interface AutofillJobResult extends ApplicationObservation {
  materials?: { id: string; kinds: ApplicationMaterialKind[]; requiredKinds?: ApplicationMaterialKind[];
    absences?: Partial<Record<ApplicationMaterialKind, { completed: boolean; message: string }>>;
    results?: { id: string; completed: boolean; message: string }[] }
  jobId: string
  title: string
  company: string
  system?: 'moka' | 'feishu' | 'beisen'
  state: 'queued' | 'opening' | 'waiting_login' | 'waiting_form' | 'filling' | 'filled' | 'needs_attention' | 'failed' | 'cancelled' | 'submitted'
  message: string
  fields: AutofillFieldResult[]
  prompt?: ApplicationPrompt
  drafts?: { promptId: string; answers: ApplicationFieldAnswer[] }
  pendingSubmission?: boolean
  receiptSource?: 'job_detail'
  waitingForSlot?: boolean
  technicalBlocker?: ApplicationTechnicalBlocker
  agent?: ApplicationDecision
  auxiliaryAttempted?: boolean
  attempt?: number
  readRetries?: number
}

export interface AutofillTaskStatus {
  syncFailed?: boolean
  taskId: string
  state: 'running' | 'finished' | 'cancelled'
  jobs: AutofillJobResult[]
  watchingSubmission?: boolean
  version?: number
  assistantVersion?: string
  progressDetails?: true
  backgroundAgent?: boolean
}
