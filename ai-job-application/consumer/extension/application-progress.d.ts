import type { AutofillJobResult } from '../src/autofillTypes'
import type { ApplicationProgress, ApplicationProgressDetails } from '../src/officialApplicationAgent'
export function savedJobProgress(job: AutofillJobResult): ApplicationProgressDetails
export function canReconnectApplication(progress: ApplicationProgress | null): boolean
