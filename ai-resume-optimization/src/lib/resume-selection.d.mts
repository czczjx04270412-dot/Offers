export interface ResumeSelectionOptions {
  jobDescription?: string
  evidence?: readonly string[]
  priorityEvidence?: readonly string[]
  /** Approximate non-whitespace visible characters. Never splits an individual claim. */
  budget?: number
}

export function compactResume<T extends Record<string, any>>(resume: T, options?: ResumeSelectionOptions): T
export function formatEvidenceText(value: string): string
export function compactCareerResume<T extends Record<string, any>>(task: {
  jobDescription?: string
  general?: { direction?: { label: string; guidance: readonly string[] } }
  changes?: readonly { evidence?: readonly { quote: string }[] }[]
  drafts?: readonly { status: string; factIds?: readonly string[] }[]
  facts?: readonly { id: string; text: string }[]
  requirements?: readonly { priority?: string; after?: { status: string; evidence?: readonly { quote: string }[] } }[]
}, resume: T, budget?: number): T
