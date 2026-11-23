import type { ResumeLayout } from '@resume/lib/resume-layout.mjs'
import type { ResumeData } from '@resume/types/resume'
import { createResumeSnapshot, resumeSnapshotHash, targetKey, type ResumeChangeTarget } from '@resume/api/resume-ai-document'

export interface ResumeChange extends ResumeChangeTarget {
  before: string
  after: string
  reason: string
}

export interface OptimizationResult {
  changes: ResumeChange[]
  questions: string[]
  factGaps?: ResumeFactGap[]
  jobFocused?: boolean
  reviewSummary?: ResumeReviewSummary
}

export interface ResumeFactGap {
  factGapId: string; category: 'OTHER' | 'MISSING_METRIC' | 'MISSING_CONTEXT' | 'MISSING_DATE' | 'MISSING_RESPONSIBILITY'
  description: string; relatedBlockId: string | null
  jobFocus?: { jdQuote: string; ruleIds: string[]; question: string }
}

export interface ResumeReviewSummary {
  reviewedUnits: number; changedUnits: number; retainedUnits: number; protectedUnits?: number;
  substantiveUnits?: number; minorUnits?: number; unmetUnits?: number;
}

export function contentFingerprint(resume: ResumeData): string {
  return JSON.stringify([resume.id, resume.templateId, resume.globalSettings, resume.menuSections, resume.basic, resume.education, resume.experience, resume.projects, resume.skillContent, resume.selfEvaluationContent, resume.customData])
}

export function changedContent(resume: ResumeData, changes: ResumeChange[], undo = false): ResumeData {
  const next = structuredClone(resume)
  const targets = new Map(Array.from(createResumeSnapshot(next).targets.values(), target => [targetKey(target), target]))
  for (const change of changes) {
    const expected = undo ? change.after : change.before
    const replacement = undo ? change.before : change.after
    const target = targets.get(targetKey(change))
    if (target?.text === expected) { target.apply(replacement); target.text = replacement }
  }
  next.updatedAt = new Date().toISOString()
  return next
}

function validateResult(value: unknown, resume: ResumeData): OptimizationResult {
  if (!value || typeof value !== 'object') throw new Error('优化结果无法读取，请重试。')
  const result = value as Record<string, unknown>
  if (!Array.isArray(result.changes) || result.changes.length > 100) throw new Error('优化结果格式不完整，请重试。')
  const seen = new Set<string>()
  const targets = new Map(Array.from(createResumeSnapshot(resume).targets.values(), target => [targetKey(target), target]))
  const changes = result.changes.map((value: unknown) => {
    if (!value || typeof value !== 'object') throw new Error('优化建议格式不完整，请重试。')
    const change = value as ResumeChange & { needsConfirmation?: boolean }
    if (!['education', 'experience', 'projects', 'skills', 'selfEvaluation', 'custom'].includes(change.section)
      || typeof change.before !== 'string' || typeof change.after !== 'string' || (!change.before.trim() && !change.after.trim())
      || change.after.length > 20_000 || typeof change.reason !== 'string' || change.needsConfirmation === true) {
      throw new Error('这次修改包含需要核实的内容，请补充信息后重试。')
    }
    const key = targetKey(change)
    if (seen.has(key)) throw new Error('优化结果包含重复修改，请重试。')
    seen.add(key)
    const original = targets.get(key)?.text
    if (original === undefined || original !== change.before) throw new Error('优化结果与当前简历版本不一致，请重新优化。')
    return { section: change.section, itemId: change.itemId, customSectionId: change.customSectionId, before: change.before, after: change.after, reason: change.reason }
  })
  const questions = Array.isArray(result.questions) ? result.questions.filter((question): question is string => typeof question === 'string').slice(0, 100) : []
  const factGaps = Array.isArray(result.factGaps) ? result.factGaps.flatMap((value): ResumeFactGap[] => {
    if (!value || typeof value !== 'object') return []
    const gap = value as Record<string, unknown>
    if (typeof gap.factGapId !== 'string' || typeof gap.category !== 'string' || typeof gap.description !== 'string') return []
    if (!['OTHER', 'MISSING_METRIC', 'MISSING_CONTEXT', 'MISSING_DATE', 'MISSING_RESPONSIBILITY'].includes(gap.category)) return []
    const focus = gap.jobFocus as Partial<NonNullable<ResumeFactGap['jobFocus']>> | undefined
    return [{ factGapId: gap.factGapId, category: gap.category as ResumeFactGap['category'], description: gap.description,
      relatedBlockId: typeof gap.relatedBlockId === 'string' ? gap.relatedBlockId : null,
      ...(focus && typeof focus.jdQuote === 'string' && typeof focus.question === 'string' && Array.isArray(focus.ruleIds) &&
        focus.ruleIds.every(id => typeof id === 'string') ? { jobFocus: { jdQuote: focus.jdQuote, question: focus.question, ruleIds: focus.ruleIds } } : {}) }]
  }).slice(0, 100) : undefined
  return { changes, questions, ...(factGaps ? { factGaps } : {}) }
}

function gatewayResult(value: Record<string, unknown>, resume: ResumeData, hash: string, requestId: string): OptimizationResult {
  const result = value.result as Record<string, unknown> | undefined
  if (value.status !== 'COMPLETED' || value.clientRequestId !== requestId || result?.kind !== 'RESUME_OPTIMIZATION'
    || result.sourceSnapshotHash !== hash || !Array.isArray(result.suggestions) || !Array.isArray(result.factGaps)) {
    throw new Error('优化结果与当前请求不一致，请重新优化。')
  }
  const snapshot = createResumeSnapshot(resume)
  const changes: ResumeChange[] = []
  for (const item of result.suggestions) {
    if (!item || typeof item !== 'object') throw new Error('优化建议格式不完整，请重试。')
    const suggestion = item as Record<string, unknown>
    if (suggestion.factGap === true || suggestion.targetField !== 'BODY') continue
    const target = typeof suggestion.targetBlockId === 'string' ? snapshot.targets.get(suggestion.targetBlockId) : undefined
    if (!target || suggestion.beforeText !== target.text || typeof suggestion.afterText !== 'string' || typeof suggestion.rationale !== 'string') {
      throw new Error('优化建议与当前简历内容不一致，请重新优化。')
    }
    changes.push({ section: target.section, itemId: target.itemId, customSectionId: target.customSectionId,
      before: target.text, after: suggestion.afterText, reason: suggestion.rationale })
  }
  const questions = result.factGaps.map(item => item && typeof item === 'object' ? (item as Record<string, unknown>).description : null)
    .filter((text): text is string => typeof text === 'string')
  return validateResult({ changes, questions, factGaps: result.factGaps }, resume)
}

export async function optimizeResume(resume: ResumeData, jobDescription: string, signal: AbortSignal, layout?: ResumeLayout): Promise<OptimizationResult> {
  const endpoint = import.meta.env.VITE_RESUME_OPTIMIZATION_ENDPOINT?.trim()
  if (!endpoint) throw new Error('AI 优化服务尚未接入。你可以先选择模板并调整简历，接入后即可按岗位优化。')
  const url = new URL(endpoint, window.location.origin)
  if (url.origin !== window.location.origin) throw new Error('AI 优化接口需要通过本站的服务端连接。')
  const snapshot = createResumeSnapshot(resume)
  const hash = await resumeSnapshotHash(snapshot.document)
  const requestId = crypto.randomUUID()
  signal.throwIfAborted()
  const response = await fetch(url, {
    method: 'POST', credentials: 'same-origin', signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ requestId, resumeId: resume.id,
      resume: { ...resume, basic: { ...resume.basic, photo: '' }, sourceText: undefined }, jobDescription, layout,
      additionalFacts: { customFields: resume.basic.customFields,
        education: resume.education.map(item => ({ school: item.school, courses: item.courses || '', gpa: item.gpa || '' })),
        projectLinks: resume.projects.filter(item => item.link).map(item => ({ name: item.name, link: item.link })),
      },
      resumeDocument: snapshot.document, sourceSnapshotHash: hash }),
  })
  if (!response.ok) {
    if (response.status === 401) throw new Error('登录状态已失效，请重新登录后再试。')
    if (response.status === 429) throw new Error('请求较多，请稍后重试。')
    const failure = await response.json().catch(() => null)
    if (typeof failure?.error?.message === 'string') throw new Error(failure.error.message.slice(0, 500))
    throw new Error('这次优化没有完成，当前简历已保留，请稍后重试。')
  }
  const result: unknown = await response.json()
  const validated = result && typeof result === 'object' && 'result' in result
    ? gatewayResult(result as Record<string, unknown>, resume, hash, requestId) : validateResult(result, resume)
  if (response.headers.get('X-Resume-Job-Focused') === '1') validated.jobFocused = true
  const counters = ['X-Resume-Reviewed-Units', 'X-Resume-Changed-Units', 'X-Resume-Retained-Units'].map(name => response.headers.get(name))
  const protectedValue = response.headers.get('X-Resume-Protected-Units')
  if (counters.every(value => value === null) && protectedValue === null) return validated
  if (!counters.every(value => value !== null && /^\d+$/.test(value) && Number(value) <= 1000)) {
    throw new Error('优化检查统计无法读取，请重新优化。')
  }
  const [reviewedUnits, changedUnits, retainedUnits] = counters.map(Number) as [number, number, number]
  if (reviewedUnits !== changedUnits + retainedUnits || changedUnits < validated.changes.length
    || (changedUnits > 0 && !validated.changes.length)) throw new Error('优化检查统计与结果不一致，请重新优化。')
  if (protectedValue !== null && (!/^\d+$/.test(protectedValue) || Number(protectedValue) > retainedUnits)) {
    throw new Error('原文保留统计与结果不一致，请重新优化。')
  }
  const qualityValues = ['X-Resume-Substantive-Units', 'X-Resume-Minor-Units', 'X-Resume-Unmet-Units'].map(name => response.headers.get(name))
  let quality: Pick<ResumeReviewSummary, 'substantiveUnits' | 'minorUnits' | 'unmetUnits'> = {}
  if (qualityValues.some(value => value !== null)) {
    if (!qualityValues.every(value => value !== null && /^\d+$/.test(value) && Number(value) <= 1000)) {
      throw new Error('优化质量统计无法读取，请重新优化。')
    }
    const [substantiveUnits, minorUnits, unmetUnits] = qualityValues.map(Number) as [number, number, number]
    if (substantiveUnits + minorUnits !== changedUnits || unmetUnits > Number(protectedValue || 0)) {
      throw new Error('优化质量统计与结果不一致，请重新优化。')
    }
    quality = { substantiveUnits, minorUnits, unmetUnits }
  }
  return { ...validated, reviewSummary: { reviewedUnits, changedUnits, retainedUnits,
    ...(protectedValue !== null ? { protectedUnits: Number(protectedValue) } : {}), ...quality } }
}
