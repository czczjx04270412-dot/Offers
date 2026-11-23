/** Shared wire types only; safe for frontend import type. */
import type { ResumeLayout } from '../../ai-resume-optimization/src/lib/resume-layout.mjs'
export type CareerResume = Record<string, any>
export type CareerStatus = 'MATCHED' | 'PARTIAL' | 'NOT_SHOWN' | 'MISMATCH'
export interface CareerAssessment { status: CareerStatus; reason: string; evidence: { blockId: string; quote: string }[] }
export interface CareerRequirement {
  id: string; label: string; category: 'HARD' | 'SKILL' | 'EXPERIENCE' | 'SOFT'; priority: 'REQUIRED' | 'PREFERRED'; jdEvidence: string
  before: CareerAssessment; after: CareerAssessment; weight?: number
}
export interface CareerTarget { blockId: string; section: 'education' | 'experience' | 'projects' | 'skills' | 'selfEvaluation' | 'custom'; itemId?: string; customSectionId?: string; text: string }
export interface CareerJobFocus { jdQuote: string; ruleIds: string[]; question: string }
export interface CareerRoleRule { id: string; title: string; content: string }
export interface CareerWikiDimension { id: string; evidence: string; ruleIds: string[]; weight?: number; fullEvidence?: string[] }
export interface CareerJobWiki { revision: string; ruleCards: CareerRoleRule[]; jobScopes: { quote: string; ruleIds: string[] }[] }
export type LoadCareerJobWiki = (jd: string, quotes: string[]) => Promise<CareerJobWiki | CareerRoleRule[] | undefined>
export type LoadCareerGuidance = (direction: { id: string; role: string; references: string[] }) => Promise<{
  guidance: string[]; ruleCards: CareerRoleRule[]; revision?: string; dimensions?: CareerWikiDimension[]
} | undefined>
export interface CareerFactGapInput { factGapId: string; category: 'MISSING_METRIC' | 'MISSING_CONTEXT' | 'MISSING_DATE' | 'MISSING_RESPONSIBILITY' | 'OTHER'; description: string; relatedBlockId: string | null; jobFocus?: CareerJobFocus }
export interface ResumeDirectionSuggestion { directionId: string; blockId: string; quote: string }
export type ProductReviewStage = 'position' | 'education' | 'experience' | 'project' | 'strengths' | 'skills' | 'other'
export interface GeneralResumeReview { label: string; dimensionId?: string; question?: string; hint?: string; rewrite?: string; keepReason?: string; needsReview?: boolean; autoPlan?: boolean; lastIssue?: string; savedAnswerId?: string; savedQuestion?: CareerQuestion; retriedAnswer?: boolean; productStage?: ProductReviewStage; evidence?: { blockId: string; quote: string }[] }
export interface CareerFactGap { id: string; category: CareerFactGapInput['category']; description: string; relatedBlockId: string | null; source: 'factGaps' | 'questions'; jobFocus?: CareerJobFocus; generalReview?: GeneralResumeReview }
export interface CareerSnapshotInput { layout?: ResumeLayout; resume: CareerResume; document: Record<string, any>; targets: CareerTarget[] }
export interface CareerCreateRequest extends CareerSnapshotInput { jobDescription: string; requirements: CareerRequirement[]; questions?: unknown[]; factGaps?: CareerFactGapInput[]; jobFocused?: boolean; originalResume?: CareerResume; originalDocument?: Record<string, any>; guidedAgenda?: boolean }
export interface CareerEvidence { turnId: string; quote: string }
export interface CareerFact { id: string; text: string; requirementId: string; evidence: CareerEvidence[]; resumeEvidence?: { blockId: string; quote: string } }
export interface CareerDraft { id: string; blockId: string; requirementId: string; text: string; factIds: string[]; status: 'pending' | 'confirmed'; confirmedText?: string; confirmedAt?: string }
/** requirementId is the interview topic key: a requirement ID or an independent factGaps[].id; fact gaps never enter score requirements. */
export interface CareerQuestion { requirementId: string; text: string; hints: string[]; kind?: 'requirement' | 'fact_gap' | 'supplement'; factGapId?: string; blockId?: string; scopeVersion?: 'active-topic-v1' | 'active-topic-v2'; otherProject?: boolean; followups?: number; generalFollowup?: boolean; productFollowups?: number }
export interface CareerMessage { id: string; role: 'user' | 'assistant'; content: string; action?: 'answer' | 'explain' | 'hint' | 'skip' | 'no_experience' | 'confirm' | 'revisit' | 'finish'; createdAt: string; partial?: boolean; reviewedDraftId?: string; requestId?: string; topicId?: string }
export interface CareerPendingOperation {
  operation: 'start' | 'direction' | 'turn' | 'confirm' | 'reassess' | 'finish' | 'learning'
  revision: number; requestId: string; mode?: 0 | 1
  action?: CareerTurnRequest['action']; answer?: string; requirementId?: string
  draftId?: string; text?: string; learningId?: string
  directionId?: string
  userMessageId?: string; assistantMessageId?: string
}
export interface CareerScore { version: 'weighted-requirements-v1'; value: number; unknown: number; hardMismatch: number; matched: number; partial: number; total: number }
export interface CareerChange { blockId: string; before: string; after: string; draftId: string; evidence: CareerEvidence[]
  scoreReview?: { before: number; after: number; edits: number; rows: { label: string; before: number; after: number; weight?: number; reason: string; standards?: string[] }[] }
}
export interface CareerLearning { id: string; requirementId: string; title: string; exercise: string; fileId?: string }
export interface CareerTask {
  sessionUuid?: string; projectId?: string; pendingOperation?: CareerPendingOperation | null
  id: string; revision: number; resumeVersion: number; sourceKey: string; title: string; createdAt: string; updatedAt: string
  status: 'interviewing' | 'draft_ready' | 'learning' | 'closing' | 'completed'
  startedAt?: string
  /** Only an explicit or model-interpreted no-more-additions answer creates this immutable version. */
  layout?: ResumeLayout
  finalResume?: CareerResume; finalResumeVersion?: number; finalizedAt?: string
  finalSelectionVersion?: 1 | 2 | 3
  finalBudget?: number
  finalAssessment?: { score: CareerScore; requirements: CareerRequirement[] }
  /** Additional user-provided topics never become scored JD requirements. */
  supplementTopics?: { id: string; label: string }[]
  originalResume: CareerResume; currentResume: CareerResume; document: Record<string, any>; targets: CareerTarget[]; jobDescription: string
  requirements: CareerRequirement[]; originalScore: CareerScore; score: CareerScore; reassessment: 'current' | 'pending'
  scoredResumeVersion?: number
  scoreFeedback?: { delta: number; gained: { label: string; reason: string }[] }
  factGaps: CareerFactGap[]
  jobFocused?: boolean
  guidedAgenda?: boolean
  roleRules?: CareerRoleRule[]
  jobWiki?: Pick<CareerJobWiki, 'revision' | 'jobScopes'>
  general?: { suggestions: ResumeDirectionSuggestion[]; productReview?: boolean; sectionReview?: true; directionRating?: { version?: 2 | 3 | 4; resumeVersion?: number; original: CareerScore; current: CareerScore; assessments: CareerRequirement[] }; direction?: {
    id: string; label: string; guidance: string[]; revision?: string; dimensions?: CareerWikiDimension[]
  } }
  messages: CareerMessage[]; question: CareerQuestion | null; facts: CareerFact[]; drafts: CareerDraft[]; changes: CareerChange[]; learning: CareerLearning[]; completedRequirementIds: string[]; skippedRequirementIds: string[]
}
export type CareerTaskSummary = Pick<CareerTask, 'id' | 'revision' | 'title' | 'createdAt' | 'updatedAt' | 'status' | 'score' | 'originalScore' | 'sourceKey' | 'resumeVersion'>
export interface CareerStartRequest { revision: number; requestId: string; mode?: 0 | 1 }
export interface CareerFinishRequest { revision: number; requestId: string }
export interface CareerTurnRequest { revision: number; requestId: string; answer?: string; action: 'answer' | 'hint' | 'skip' | 'no_experience' | 'revisit' | 'retry_review'; requirementId?: string; mode?: 0 | 1 }
export interface CareerConfirmRequest { revision: number; requestId: string; draftId: string; text: string; edited?: boolean }
export interface CareerLearningRequest { revision: number; requestId: string; learningId: string }
export interface CareerReassessRequest { revision: number; requestId: string; mode?: 0 | 1 }
/** POST create, GET detail, POST start/turn/confirm/finish/learning return { data: CareerTask }. GET list returns { data: CareerTaskSummary[] }. Errors {message}, 409 may include current task. */
export interface CareerStartResult { reflection: string; question: CareerQuestion | null }
export interface CareerModelResult {
  reflection: string; question: CareerQuestion | null; decision: 'followup' | 'explain' | 'sufficient' | 'no_experience' | 'finish'
  facts: Omit<CareerFact, 'id'>[]
  draft?: { blockId: string; requirementId: string; text: string; factIndexes: number[] }
  assessments?: { requirementId: string; assessment: CareerAssessment }[]
}
