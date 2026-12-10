import { Annotation, END, START, StateGraph } from '@knowvia/official-workflow-runtime'
import type { OfficialApplicationProgressSnapshot } from './officialApplicationProgress'
import { allowedApplicationActions, applicationAction, type ApplicationAction, type ApplicationDecisionEvidence,
  type ApplicationDecisionResult } from './officialApplicationDecisionContract'

type JobProgress = OfficialApplicationProgressSnapshot['jobs'][number]
const JobWorkflow = Annotation.Root({
  previous: Annotation<JobProgress | undefined>(),
  observation: Annotation<JobProgress>(),
  checkpoint: Annotation<JobProgress | null>(),
  plan: Annotation<{ evidence: ApplicationDecisionEvidence; invoke: (allowed: ApplicationAction[]) => Promise<unknown> } | undefined>(),
  decision: Annotation<ApplicationDecisionResult | undefined>(),
})

function nextStep({ previous, observation, plan }: typeof JobWorkflow.State) {
  if (plan) return 'decide_next_action'
  if ((observation.details?.attempt ?? 0) !== (previous?.details?.attempt ?? 0)) return 'retry'
  if (previous?.state === 'submitted' || previous?.state === 'failed' || previous?.state === 'cancelled')
    return 'finished'
  if (previous?.details?.receipt === 'unknown' || observation.details?.receipt === 'unknown')
    return 'check_receipt'
  if (observation.details?.step === 'queued') return 'advance'
  if (observation.details?.nextAction || ['waiting_login', 'needs_attention', 'filled'].includes(observation.state))
    return 'await_user'
  return 'advance'
}

// Side effects run in the tab-bound extension. Each invocation consumes only the
// new observation and the last SQLite checkpoint. Waiting nodes end this turn and
// resume on a later observation, without holding a worker or serializing answers.
const workflow = new StateGraph(JobWorkflow)
  .addNode('decide_next_action', async ({ plan }) => {
    if (!plan) return {}
    const evidence = plan.evidence
    // An unidentified redirect has no job-bound document to inspect. Allow the site
    // three reads to finish redirecting before handing the page back to the user.
    const allowed: ApplicationAction[] = evidence.phase === 'navigation' && evidence.live &&
      evidence.reason === 'intermediate_redirect' && !evidence.page && evidence.readRetries < 3
      ? ['retry_read'] : allowedApplicationActions(evidence)
    try {
      const output = applicationAction.safeParse(await plan.invoke(allowed))
      if (output.success && allowed.includes(output.data)) return { decision: { action: output.data, source: 'main' as const } }
    } catch { /* An unavailable model leaves live events waiting at the same gate. */ }
    return {}
  })
  .addNode('advance', ({ observation }) => ({ checkpoint: observation }))
  .addNode('await_user', ({ observation }) => ({ checkpoint: observation }))
  .addNode('retry', ({ previous, observation }) => ({
    checkpoint: previous?.state === 'failed' && !previous.details?.receipt && !previous.details?.attempts?.includes('submit_attempted') &&
      observation.details?.attempt === (previous.details?.attempt ?? 0) + 1 &&
      !observation.details.attempts?.includes('submit_attempted') &&
      (observation.state === 'submitted'
        ? observation.details.receipt === 'confirmed' && observation.details.receiptSource === 'job_detail'
        : !observation.details.receipt && observation.state !== 'cancelled') ? observation : null,
  }))
  .addNode('check_receipt', ({ previous, observation }) => {
    if (previous?.details?.receipt === 'unknown' && observation.state !== 'submitted' &&
      observation.details?.receipt !== 'unknown') return { checkpoint: null }
    return { checkpoint: observation }
  })
  .addNode('finished', ({ previous, observation }) => ({
    checkpoint: previous?.state === observation.state ? observation : null,
  }))
  .addConditionalEdges(START, nextStep)
  .addEdge('decide_next_action', END)
  .addEdge('advance', END)
  .addEdge('await_user', END)
  .addEdge('retry', END)
  .addEdge('check_receipt', END)
  .addEdge('finished', END)
  .compile()

export async function planOfficialApplication(plan: NonNullable<typeof JobWorkflow.State.plan>) {
  return (await workflow.invoke({ plan })).decision
}

export async function advanceOfficialApplication(
  previous: OfficialApplicationProgressSnapshot | null,
  observation: OfficialApplicationProgressSnapshot,
): Promise<OfficialApplicationProgressSnapshot | null> {
  if (previous?.state === 'cancelled' && observation.state !== 'cancelled') return null
  const jobs = await Promise.all(observation.jobs.map(async (job, index) => {
    const saved = previous?.jobs[index]
    if (saved && JSON.stringify(saved) === JSON.stringify(job)) return saved
    return (await workflow.invoke({ previous: saved, observation: job })).checkpoint
  }))
  if (jobs.some(job => job === null)) return null
  return { ...observation, jobs: jobs.filter(job => job !== null) }
}
