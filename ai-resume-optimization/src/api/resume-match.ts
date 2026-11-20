import type { ResumeData } from '@resume/types/resume'
import { createResumeSnapshot, resumeSnapshotHash } from '@resume/api/resume-ai-document'

export type MatchStatus = 'MATCHED' | 'PARTIAL' | 'NOT_SHOWN' | 'MISMATCH'
export interface MatchAssessment {
  status: MatchStatus
  reason: string
  evidence: { blockId: string; quote: string }[]
}
export interface RequirementMatch {
  id: string
  label: string
  category: 'HARD' | 'SKILL' | 'EXPERIENCE' | 'SOFT'
  priority: 'REQUIRED' | 'PREFERRED'
  jdEvidence: string
  before: MatchAssessment
  after: MatchAssessment
}

async function readMatchResponse(response: Response, onRepair: (attempt: number) => void) {
  if (!response.headers.get('Content-Type')?.includes('application/x-ndjson')) return response.json().catch(() => null)
  const interrupted = '岗位分析的连接已中断，请重试分析。基础优化稿已保留。'
  if (!response.body) throw new Error(interrupted)
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ''
  try {
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) throw new Error(interrupted)
      buffer += chunk.value
      let end: number
      while ((end = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, end)
        buffer = buffer.slice(end + 1)
        let event
        try { event = JSON.parse(line) } catch { throw new Error(interrupted) }
        if (event?.type === 'result') return event.result
        if (event?.type === 'error') return { error: event.error }
        if (event?.type !== 'repair' || ![1, 2].includes(event.attempt)) throw new Error(interrupted)
        onRepair(event.attempt)
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}

export async function matchResume(original: ResumeData, optimized: ResumeData, jobDescription: string, signal: AbortSignal,
  onRepair: (attempt: number) => void): Promise<RequirementMatch[]> {
  const before = createResumeSnapshot(original).document
  const after = createResumeSnapshot(optimized).document
  const [sourceSnapshotHash, optimizedSnapshotHash] = await Promise.all([resumeSnapshotHash(before), resumeSnapshotHash(after)])
  const requestId = crypto.randomUUID()
  signal.throwIfAborted()
  const response = await fetch('/api/resume/match', { method: 'POST', credentials: 'same-origin', signal,
    headers: { 'Content-Type': 'application/json', Accept: 'application/x-ndjson' },
    body: JSON.stringify({ requestId, jobDescription, sourceSnapshotHash, optimizedSnapshotHash, resumeDocument: before, optimizedDocument: after }),
  })
  const value = await readMatchResponse(response, onRepair)
  if (!response.ok || value?.error) throw new Error(typeof value?.error?.message === 'string' ? value.error.message.slice(0, 500) : '岗位匹配暂时未完成，请重试分析。')
  if (!value || value.requestId !== requestId || value.sourceSnapshotHash !== sourceSnapshotHash || value.optimizedSnapshotHash !== optimizedSnapshotHash
    || !Array.isArray(value.requirements) || value.requirements.length > 40) throw new Error('岗位匹配与当前简历版本不一致，请重试分析。')
  const ids = new Set<string>()
  const validAssessment = (assessment: MatchAssessment, document: typeof before) => {
    if (!assessment || !['MATCHED', 'PARTIAL', 'NOT_SHOWN', 'MISMATCH'].includes(assessment.status)
      || typeof assessment.reason !== 'string' || !assessment.reason.trim() || !Array.isArray(assessment.evidence) || assessment.evidence.length > 4) return false
    const blocks = document.sections.flatMap(section => section.blocks)
    return (assessment.status === 'NOT_SHOWN') === (assessment.evidence.length === 0)
      && assessment.evidence.every(item => typeof item?.quote === 'string' && !!item.quote.trim() && blocks.some(block => block.blockId === item.blockId
        && [block.title, block.subtitle, block.dateRange, block.body].some(text => text?.includes(item.quote))))
  }
  for (const item of value.requirements as RequirementMatch[]) {
    if (!item || typeof item.id !== 'string' || ids.has(item.id) || typeof item.label !== 'string' || !item.label.trim()
      || !['HARD', 'SKILL', 'EXPERIENCE', 'SOFT'].includes(item.category) || !['REQUIRED', 'PREFERRED'].includes(item.priority)
      || typeof item.jdEvidence !== 'string' || !item.jdEvidence.trim() || !jobDescription.includes(item.jdEvidence)
      || !validAssessment(item.before, before) || !validAssessment(item.after, after)
      || (item.category === 'HARD' && item.before.status === 'MISMATCH' && item.after.status !== 'MISMATCH')) {
      throw new Error('岗位匹配缺少可靠的原文依据，请重试分析。')
    }
    ids.add(item.id)
  }
  return value.requirements as RequirementMatch[]
}
