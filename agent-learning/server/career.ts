import { createHash, randomUUID } from 'node:crypto'
import { aborted } from 'node:util'
import express, { type Request, type Response } from 'express'
import { z } from 'zod'
import { validateWorkspace } from './growthWorkspace'
import type { LearningStorage } from './storage'
import { invokeCareerModel, type InvokeCareer, type InvokeCareerParams } from './careerModel'
import { createCareerRuntime, type CareerMutation } from './careerRuntime'
import { CareerError, logCareerError, type CareerErrorCode } from './careerErrors'
import { checkCareerNumbers } from './careerNumbers'
import { MetricClarification, readCareerStart, readCareerTurn } from './careerReply'
import { careerExperienceIssue, onlyExperienceDenials } from './careerExperience'
import { endOfReview, updateFinalAssessment, useConfirmedResumeForFinal } from './careerCompatibility'
import { advance, careerInterviewContext, directionFollowupCount, maxDirectionFollowups, nextQuestion, prdContribution, prdDocument, scopeVersion, topicOf } from './careerTopic'
import { readDirectionPlan, readDirectionSuggestions, recoverAgentDirectionReview, resumeDirections, stageGeneralReview } from './careerGeneral'
import { recordDirectionScore } from './careerScoreReceipt'
import { careerReviewStage, isExperienceStage, productStages, resumeReviewStages, sectionReviewAgenda } from './careerProduct'
import { resolveProviderConfig, getModelByMode } from './utils/aiProvider'
import type { CareerAssessment, CareerFactGap, CareerMessage, CareerRequirement, CareerResume, CareerScore, CareerTarget, CareerTask, LoadCareerGuidance, LoadCareerJobWiki } from './career-types'

const text = (max = 10000) => z.string().trim().min(1).max(max)
const assessmentSchema = z.object({ status: z.enum(['MATCHED', 'PARTIAL', 'NOT_SHOWN', 'MISMATCH']), reason: text(2000), evidence: z.array(z.object({ blockId: text(200), quote: text(10000) })).max(8) })
const directionAssessmentSchema = assessmentSchema.extend({ proof: z.array(z.number().int().nonnegative()).max(5).optional().catch(undefined) })
const reassessmentEnvelope = z.object({ assessments: z.array(z.unknown()) })
const reassessmentRow = z.object({ requirementId: text(200), assessment: z.unknown() })
const verdictSchema = z.object({ verdicts: z.array(z.object({ id: text(200), accepted: z.boolean(), reason: text(800) })) })
const missingEvidenceReview = '缺少该项核对结果'

type EvidenceCheck = { id: string; kind: 'question' | 'claim' | 'match' | 'direction_match' | 'direction_full' | 'keep' | 'product_draft' | 'direction_draft'; goal: string; text: string; evidence: string[]; asked?: string[]; blockText?: string; rules?: CareerTask['roleRules']; hint?: string; criteria?: { standard: string; quote: string }[]; previous?: { status: CareerAssessment['status']; evidence: string[]; stillPresent: boolean } }
const requirementSchema = z.object({ id: text(200), label: text(1000), category: z.enum(['HARD', 'SKILL', 'EXPERIENCE', 'SOFT']), priority: z.enum(['REQUIRED', 'PREFERRED']), jdEvidence: text(10000), before: assessmentSchema, after: z.unknown().optional() })
const targetSchema = z.object({ blockId: text(200), section: z.enum(['education', 'experience', 'projects', 'skills', 'selfEvaluation', 'custom']), itemId: text(200).optional(), customSectionId: text(200).optional(), text: z.string().max(50000) })
const mutationSchema = z.object({ revision: z.number().int().nonnegative(), requestId: text(100) })
const { nextGeneralGap } = require('@knowvia/agent-learning/career-agenda') as typeof import('../src/lib/career-agenda.mjs')
const { resumeBodyLimits, resumeLayoutIssue } = require('@knowvia/ai-resume-optimization/layout') as typeof import('../../ai-resume-optimization/src/lib/resume-layout.mjs')
const layoutSchema = z.object({ pages: z.union([z.literal(1), z.literal(2)]), extraChars: z.number().int().min(0).max(180) })
function bodyLimits(task: CareerTask) {
  return task.layout ? resumeBodyLimits(task.layout, task.document.sections.flatMap((section: any) => section.blocks)) : {}
}
const modeSchema = z.union([z.literal(0), z.literal(1)]).default(0)
function fail(message: string, status = 400, code: CareerErrorCode = 'invalid_request'): never { throw new CareerError(status, message, code) }
function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value)
  return result.success ? result.data : fail('请求内容不完整或格式无效')
}
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value))
const now = () => new Date().toISOString()
function canonical(value: any): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']'
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}'
  return JSON.stringify(value)
}
const hash = (value: unknown) => createHash('sha256').update(canonical(value)).digest('hex')
function repairableReply(error: CareerError) {
  if (error.code !== 'provider') return ['invalid_output', 'unverified_claim', 'draft_block', 'unverified_number', 'topic_mismatch'].includes(error.code)
  const cause = error.cause
  if (!cause || typeof cause !== 'object') return false
  const status = 'status' in cause ? Number(cause.status) : 0
  const code = 'code' in cause ? String(cause.code) : ''
  return status === 408 || status >= 500 || ['ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN'].includes(code)
}
function boundedObject(value: unknown, limit = 2_000_000): asserts value is Record<string, any> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || JSON.stringify(value).length > limit) fail('简历数据无效或过大', 400, 'invalid_resume')
  let count = 0
  const walk = (node: any, depth: number) => {
    if (depth > 15 || ++count > 25000) fail('简历结构超出限制', 400, 'invalid_resume')
    if (node && typeof node === 'object') for (const key of Object.keys(node)) {
      if (['__proto__', 'constructor', 'prototype'].includes(key)) fail('简历包含无效字段', 400, 'invalid_resume')
      walk(node[key], depth + 1)
    }
  }
  walk(value, 0)
}
export function careerBody(resume: CareerResume, target: CareerTarget, replacement?: string): string {
  let object: any = resume
  let field: string
  if (target.section === 'skills') field = 'skillContent'
  else if (target.section === 'selfEvaluation') field = 'selfEvaluationContent'
  else {
    const items = target.section === 'custom' ? resume.customData?.[target.customSectionId!] : resume[target.section]
    if (!Array.isArray(items) || !target.itemId) return fail('简历区块不存在', 400, 'invalid_resume')
    const matches = items.filter((item: any) => item?.id === target.itemId)
    if (matches.length !== 1) return fail('简历区块定位不唯一', 400, 'invalid_resume')
    object = matches[0]
    field = target.section === 'experience' ? 'details' : 'description'
  }
  if (object[field] !== undefined && typeof object[field] !== 'string') fail('简历正文格式无效', 400, 'invalid_resume')
  const previous = object[field] || ''
  if (replacement !== undefined) object[field] = replacement
  return previous
}
function blocks(task: Pick<CareerTask, 'document' | 'targets' | 'currentResume'>) {
  return task.document.sections.flatMap((section: any) => section.blocks).map((block: any) => {
    const target = task.targets.find(target => target.blockId === block.blockId)
    return { blockId: block.blockId, title: block.title, subtitle: block.subtitle, dateRange: block.dateRange, body: target ? careerBody(task.currentResume, target) : block.body }
  }) as { blockId: string; title: string | null; subtitle: string | null; dateRange: string | null; body: string }[]
}
function evidenceIssue(assessment: CareerAssessment, available: ReturnType<typeof blocks>) {
  if ((assessment.status === 'NOT_SHOWN') !== (assessment.evidence.length === 0)) return '岗位判断缺少对应原文依据'
  for (const evidence of assessment.evidence) {
    const block = available.find(block => block.blockId === evidence.blockId)
    if (!block || ![block.title, block.subtitle, block.dateRange, block.body].some(value => value?.includes(evidence.quote))) return '岗位判断引用与简历原文不一致'
  }
}
function validateAssessment(assessment: CareerAssessment, available: ReturnType<typeof blocks>) {
  const issue = evidenceIssue(assessment, available)
  if (issue) fail(issue, 400, 'unverified_claim')
}

type ScoreCorrection = {
  issues: { requirementId: string; reason: string }[]
  snippets: { blockId: string; quote: string; newlyConfirmed: boolean }[]
}
function isNewConfirmedQuote(task: CareerTask, blockId: string, quote: string) {
  return task.changes.some(change => change.blockId === blockId && change.evidence.length > 0 && change.after.includes(quote) && !change.before.includes(quote))
}
const assessmentRank = { MATCHED: 2, PARTIAL: 1, NOT_SHOWN: 0, MISMATCH: 0 }
function reassessmentIssue(task: CareerTask, requirement: CareerRequirement, assessment: CareerAssessment, available: ReturnType<typeof blocks>) {
  const issue = evidenceIssue(assessment, available)
  if (issue) return issue
  if (requirement.category === 'HARD' && requirement.priority === 'REQUIRED' && requirement.before.status === 'MISMATCH' && assessment.status !== 'MISMATCH') return '硬性不符不能通过润色消除'
  if (task.jobFocused && assessment.status === 'MATCHED' && /(?:撰写|编写|修改|起草|产出|write|author)/iu.test(requirement.jdEvidence)
    && prdDocument.test(requirement.label) && !assessment.evidence.some(item => prdContribution(item.quote))) return 'PRD 匹配需引用实际撰写或修改的依据'
  if (assessmentRank[assessment.status] > Math.max(assessmentRank[requirement.before.status], assessmentRank[requirement.after.status]) && !assessment.evidence.some(item => isNewConfirmedQuote(task, item.blockId, item.quote))) return '新增匹配判断缺少新确认的经历依据'
}
function repairSnippets(task: CareerTask, requirements: CareerRequirement[], available: ReturnType<typeof blocks>, quotedBlockIds: Set<string>) {
  const snippets: ScoreCorrection['snippets'] = []
  const add = (blockId: string, quote: string) => {
    if (!quote || snippets.some(item => item.blockId === blockId && item.quote === quote)) return
    snippets.push({ blockId, quote, newlyConfirmed: isNewConfirmedQuote(task, blockId, quote) })
  }
  // Restrict corrections to previously cited blocks, blocks named in the rejected
  // rows and changes confirmed for these requirements. A fact-gap confirmation can
  // newly support a requirement without a direct topic association.
  const priorEvidence = requirements.flatMap(item => [...item.after.evidence, ...item.before.evidence])
  for (const item of priorEvidence) {
    quotedBlockIds.add(item.blockId)
    const block = available.find(block => block.blockId === item.blockId)
    if (block && [block.title, block.subtitle, block.dateRange, block.body].some(field => field?.includes(item.quote))) add(item.blockId, item.quote.slice(0, 400))
  }
  const ids = new Set(requirements.map(item => item.id))
  for (const draft of task.drafts) if (draft.status === 'confirmed' && ids.has(draft.requirementId)) quotedBlockIds.add(draft.blockId)
  const scopedBlocks = available.filter(block => quotedBlockIds.has(block.blockId))
  const relevantChanges = scopedBlocks.length ? task.changes.filter(change => quotedBlockIds.has(change.blockId)) : task.changes.slice(-4)
  // Prefer new confirmed sentences even when they occur at the end of a long BODY.
  for (const change of relevantChanges) {
    const block = available.find(item => item.blockId === change.blockId)
    if (!block || !change.evidence.length) continue
    const sentences = block.body.match(/[^。！？!?\n]{1,400}[。！？!?]?/gu) || []
    for (const quote of sentences.filter(sentence => !change.before.includes(sentence)).slice(0, 4)) add(block.blockId, quote.trim())
  }
  const sourceBlocks = scopedBlocks.length || snippets.length ? scopedBlocks : available.slice(0, 8)
  for (const block of sourceBlocks) {
    for (const field of [block.title, block.subtitle, block.dateRange, block.body]) if (field) add(block.blockId, field.slice(0, 400))
  }
  return snippets
}
export function careerScore(requirements: CareerRequirement[]): CareerScore {
  let points = 0, weights = 0
  for (const item of requirements) {
    const weight = item.weight ?? (item.priority === 'REQUIRED' ? 2 : 1)
    weights += weight
    points += weight * (item.after.status === 'MATCHED' ? 1 : item.after.status === 'PARTIAL' ? .5 : 0)
  }
  return { version: 'weighted-requirements-v1', value: weights ? Math.round(points / weights * 100) : 0, unknown: requirements.filter(item => item.after.status === 'NOT_SHOWN').length, hardMismatch: requirements.filter(item => item.category === 'HARD' && item.priority === 'REQUIRED' && item.after.status === 'MISMATCH').length, matched: requirements.filter(item => item.after.status === 'MATCHED').length, partial: requirements.filter(item => item.after.status === 'PARTIAL').length, total: requirements.length }
}
function normalizeFactGaps(input: { jobDescription: string; jobFocused?: boolean; questions?: unknown[]; factGaps?: unknown[] }, targets: CareerTarget[]): CareerFactGap[] {
  const focusSchema = z.object({ jdQuote: text(3000), ruleIds: z.array(z.string().regex(/^(?:PM|DEV|OPS)-\d{2}$/)).max(5), question: text(400) })
  const structured = z.object({ factGapId: text(200), category: z.enum(['MISSING_METRIC', 'MISSING_CONTEXT', 'MISSING_DATE', 'MISSING_RESPONSIBILITY', 'OTHER']), description: text(4000), relatedBlockId: z.string().nullable(), jobFocus: z.unknown().optional() })
  const gaps: CareerFactGap[] = []
  // Optimizer factGaps also contains protected-review diagnostics. They are execution errors, not user facts or interview questions.
  const internal = /fixedPlans|\brewrite\b|\bkeep\b|\bunit-[\w-]+|protected-review|MODEL_FAILURE|未完成本次优化目标|候选改写|事实或结构校验|模型.{0,12}(?:失败|错误|异常)|(?:stack\s*trace|internal\s*error)/i
  const actionable = /[?？]|请|补充|提供|说明|描述|多少|哪些|如何|什么|是否|能否|可否|缺少|缺失|待确认|待核实|\b(?:what|how|which|when|who|describe|provide|missing|clarify)\b/i
  const append = (description: string, category: CareerFactGap['category'], relatedBlockId: string | null, source: CareerFactGap['source'], jobFocus?: CareerFactGap['jobFocus']) => {
    const normalized = description.trim().replace(/\s+/g, ' ')
    if (source === 'questions' && (normalized.length < 4 || normalized.length > 4000 || internal.test(normalized) || !actionable.test(normalized))) return
    if (relatedBlockId && !targets.some(target => target.blockId === relatedBlockId)) return
    const id = 'fact-gap-' + hash([category, normalized, relatedBlockId, jobFocus?.question.trim().replace(/\s+/g, ' ')]).slice(0, 24)
    if (gaps.some(gap => gap.id === id)) return
    gaps.push({ id, category, description: normalized, relatedBlockId, source, ...(jobFocus ? { jobFocus } : {}) })
  }
  for (const raw of input.factGaps || []) {
    const parsed = structured.safeParse(raw)
    if (!parsed.success || /^protected-review-/i.test(parsed.data.factGapId)) continue
    const item = parsed.data
    const focus = focusSchema.safeParse(item.jobFocus)
    const jobFocus = focus.success && input.jobDescription.includes(focus.data.jdQuote) ? focus.data : undefined
    if (input.jobFocused && !jobFocus) continue
    append(item.description, item.category, item.relatedBlockId, 'factGaps', jobFocus)
  }
  // Keep legacy string questions only as fallback. Structured gaps retain their verified block mapping.
  if (!input.jobFocused && !gaps.length) for (const raw of input.questions || []) if (typeof raw === 'string') append(raw, 'OTHER', null, 'questions')
  return gaps
}
function addMessage(task: CareerTask, role: 'user' | 'assistant', content: string, action?: CareerMessage['action']) {
  const pending = task.pendingOperation
  const existing = role === 'user' && pending?.userMessageId && task.messages.find(message => message.id === pending.userMessageId && message.content === content && message.action === action)
  if (existing) {
    if (action === 'answer') existing.requestId ||= pending?.requestId
    return existing
  }
  const message: CareerMessage = { id: role === 'assistant' && pending?.assistantMessageId || randomUUID(), role, content, action, createdAt: now(),
    ...(task.question ? { topicId: task.question.requirementId } : {}),
    ...(role === 'user' && action === 'answer' && pending ? { requestId: pending.requestId } : {}) }
  task.messages.push(message)
  return message
}
function invalidateFinal(task: CareerTask) {
  delete task.finalResume; delete task.finalResumeVersion; delete task.finalizedAt; delete task.finalSelectionVersion
  delete task.finalBudget; delete task.finalAssessment
}
function finalize(task: CareerTask) {
  if (task.drafts.some(draft => draft.status === 'pending')) fail('请先确认当前草稿，再生成最新简历', 409, 'user_action')
  if (task.status !== 'closing' || task.question) fail('请先完成或跳过当前问题，再结束补充', 409, 'user_action')
  task.finalResumeVersion = task.resumeVersion
  task.finalizedAt = now()
  useConfirmedResumeForFinal(task)
  task.status = 'completed'
}
function addLearning(task: CareerTask, requirementId: string) {
  if (task.learning.some(item => item.requirementId === requirementId)) return
  const requirement = topicOf(task, requirementId) || fail('访谈主题不存在')
  const label = requirement.label
  const blockId = task.question?.blockId || requirement.gap?.relatedBlockId
  const title = blocks(task).find(block => block.blockId === blockId)?.title
  const startingPoint = title ? `以「${title}」的一个真实场景开始。` : '先选你能接触的一个项目场景。'
  const exercise = prdDocument.test(label) || /需求文档/u.test(label)
    ? '第一步：选一条现有功能，写清使用者和一个核心流程。\n交付物：一页需求说明。\n完成标准：写清正常流程、一个异常场景，以及研发如何验收。'
    : /竞品|调研|研究/u.test(label)
      ? '第一步：选两个产品，实际操作同一个用户任务。\n交付物：一页对比记录。\n完成标准：给出一条可复查的差异和一条有依据的产品取舍。'
      : /指标|数据|SQL|留存|转化|效率/iu.test(label)
        ? '第一步：挑一条真实用户路径，定义要观察的行为。\n交付物：一张指标表或一条统计查询。\n完成标准：写清统计对象、时间段、去重方式和一条可用的迭代判断。'
        : '第一步：明确一个能完成的小任务，记录用户遇到的一个具体问题。\n交付物：一份可操作的示例或验证记录。\n完成标准：能指出你亲自完成的动作、实际产物和验证结果。'
  task.learning.push({ id: randomUUID(), requirementId, title: `练习：${label}`, exercise: `${startingPoint}\n\n${exercise}\n\n请保留过程和证据，完成后可回来补充简历。` })
}
function createTask(body: unknown): CareerTask {
  const snapshot = z.object({ layout: layoutSchema.optional(), resume: z.unknown(), document: z.unknown(), targets: z.array(targetSchema).min(1).max(200) })
  const input = parse(z.union([
    snapshot.extend({ mode: z.literal('general') }),
    snapshot.extend({ mode: z.undefined(), originalResume: z.unknown().optional(), originalDocument: z.unknown().optional(), guidedAgenda: z.boolean().optional(), jobDescription: text(100000), requirements: z.array(requirementSchema).min(1).max(40), questions: z.array(z.unknown()).max(100).optional(), factGaps: z.array(z.unknown()).max(100).optional(), jobFocused: z.boolean().optional() }),
  ]), body)
  boundedObject(input.resume)
  boundedObject(input.document)
  const resume = input.resume
  if (!resume.basic || !Array.isArray(resume.menuSections) || !['education', 'experience', 'projects'].every(key => Array.isArray(resume[key])) || !resume.customData || typeof resume.customData !== 'object') fail('请提供完整的当前简历', 400, 'invalid_resume')
  const documentSchema = z.object({ schemaVersion: z.literal('resume-document-v1'), identity: z.unknown(), sections: z.array(z.object({ sectionId: text(200), sectionType: text(100), title: z.string(), blocks: z.array(z.object({ blockId: text(200), body: z.string().max(50000), title: z.string().nullable(), subtitle: z.string().nullable(), dateRange: z.string().nullable() }).passthrough()).max(200) }).passthrough()).max(100) }).passthrough()
  const document = parse(documentSchema, input.document)
  const targets = input.targets
  const available = blocks({ document, targets, currentResume: resume })
  const documentBlocks = document.sections.flatMap(section => section.blocks)
  const keys = new Set<string>(), ids = new Set<string>()
  if (available.length !== targets.length || new Set(available.map(block => block.blockId)).size !== available.length) fail('简历区块映射不完整', 400, 'invalid_resume')
  for (const target of targets) {
    const key = JSON.stringify([target.section, target.customSectionId || '', target.itemId || ''])
    if (keys.has(key) || ids.has(target.blockId) || careerBody(resume, target) !== target.text || !documentBlocks.some(block => block.blockId === target.blockId && block.body === target.text)) fail('简历与正文映射不一致', 400, 'invalid_resume')
    keys.add(key); ids.add(target.blockId)
  }
  if (input.mode === 'general') {
    const timestamp = now()
    const score = careerScore([])
    return { id: randomUUID(), revision: 0, resumeVersion: 0, sourceKey: hash(input.layout ? [resume, 'general-resume-wiki-v1', input.layout] : [resume, 'general-resume-wiki-v1']),
      title: (typeof resume.title === 'string' && resume.title.trim().slice(0, 100)) || '通用简历优化',
      createdAt: timestamp, updatedAt: timestamp, status: 'interviewing', originalResume: clone(resume), currentResume: clone(resume),
      document, targets, layout: input.layout, jobDescription: '', requirements: [], originalScore: score, score, reassessment: 'current',
      messages: [], question: null, facts: [], drafts: [], changes: [], learning: [], completedRequirementIds: [], skippedRequirementIds: [],
      factGaps: [], guidedAgenda: true, general: { suggestions: [] } }
  }
  const requirementIds = new Set<string>()
  let originalResume = resume
  let originalBlocks = available
  if (input.originalResume !== undefined || input.originalDocument !== undefined) {
    boundedObject(input.originalResume)
    boundedObject(input.originalDocument)
    if (input.originalResume.id !== resume.id) fail('优化稿与原稿不是同一份简历', 400, 'invalid_resume')
    originalResume = input.originalResume
    originalBlocks = blocks({ document: parse(documentSchema, input.originalDocument), targets, currentResume: originalResume })
  }
  const requirements: CareerRequirement[] = input.requirements.map(item => {
    if (requirementIds.has(item.id) || !input.jobDescription.includes(item.jdEvidence)) fail('岗位要求缺少 JD 原文依据', 400, 'invalid_resume')
    requirementIds.add(item.id)
    validateAssessment(item.before, originalBlocks)
    const after = input.originalDocument === undefined ? clone(item.before) : parse(assessmentSchema, item.after)
    validateAssessment(after, available)
    return { ...item, after }
  })
  const timestamp = now()
  const originalScore = careerScore(requirements.map(item => ({ ...item, after: item.before })))
  const source = input.guidedAgenda ? [resume, originalResume, input.jobDescription, input.jobFocused ? 'guided-wiki-v1' : 'guided-v1']
    : input.jobFocused ? [resume, input.jobDescription, 'role-first-wiki-v1'] : [resume, input.jobDescription]
  const task: CareerTask = { id: randomUUID(), revision: 0, resumeVersion: 0, sourceKey: hash(input.layout ? [...source, input.layout] : source), layout: input.layout, title: input.jobDescription.split('\n')[0].slice(0, 60), createdAt: timestamp, updatedAt: timestamp, status: 'interviewing', originalResume: clone(originalResume), currentResume: clone(resume), document, targets, jobDescription: input.jobDescription, requirements, originalScore, score: careerScore(requirements), reassessment: 'current', messages: [], question: null, facts: [], drafts: [], changes: [], learning: [], completedRequirementIds: [], skippedRequirementIds: [], factGaps: normalizeFactGaps(input, targets), ...(input.jobFocused ? { jobFocused: true } : {}), ...(input.guidedAgenda ? { guidedAgenda: true } : {}) }
  return task
}

export function createCareerRouter(storage: LearningStorage, modelOf: (owner: string) => { provider: string; model?: string; apiKey: string } | undefined, invokeCareer: InvokeCareer = invokeCareerModel, loadRoleRules?: LoadCareerJobWiki, loadGuidance?: LoadCareerGuidance) {
  const router = express.Router()
  router.use((_req, res, next) => { res.locals.career = true; next() })
  const runtime = createCareerRuntime(storage)
  const active = runtime.active
  const ownerOf = (res: Response) => res.locals.owner as string
  const taskOf = (req: Request, res: Response) => storage.careerTask(ownerOf(res), req.params.id) || fail('职业成长任务不存在', 404, 'missing_task')
  router.get('/tasks', (_req, res) => res.json({ data: storage.careerTasks(ownerOf(res)) }))
  router.post('/tasks', async (req, res, next) => {
    try {
      const candidate = createTask(req.body), owner = ownerOf(res)
      const found = storage.careerBySource(owner, candidate.sourceKey)
      if (!found && candidate.jobFocused && loadRoleRules) {
        const quotes = [...new Set([...candidate.requirements.filter(item => item.category !== 'HARD').map(item => item.jdEvidence),
          ...candidate.factGaps.flatMap(gap => gap.jobFocus ? [gap.jobFocus.jdQuote] : [])])]
        const wiki = await loadRoleRules(candidate.jobDescription, quotes)
        if (Array.isArray(wiki)) candidate.roleRules = wiki
        else if (wiki) {
          candidate.roleRules = wiki.ruleCards
          candidate.jobWiki = { revision: wiki.revision, jobScopes: wiki.jobScopes }
        } else fail('岗位知识规则暂时无法读取，请重试', 503, 'provider')
      }
      const existing = found ?? storage.careerBySource(owner, candidate.sourceKey)
      if (existing) {
        const additions = candidate.factGaps.filter(gap => !(existing.factGaps || []).some(previous => previous.id === gap.id ||
          previous.category === gap.category && previous.relatedBlockId === gap.relatedBlockId && previous.description === gap.description && previous.jobFocus?.question === gap.jobFocus?.question))
        if (additions.length) {
          if (active.has(owner + ':' + existing.id)) fail('当前任务正在处理，请稍后重新同步待补充项', 409, 'busy')
          if ((existing.factGaps?.length || 0) + additions.length > 100) fail('待补充项超过本次访谈上限，请先整理已有内容', 400, 'user_action')
          existing.factGaps = [...(existing.factGaps || []), ...additions]
          invalidateFinal(existing)
          if (existing.startedAt && !existing.question && !existing.drafts.some(draft => draft.status === 'pending')) {
            existing.question = nextQuestion(existing)
            if (existing.question) { existing.status = 'interviewing'; addMessage(existing, 'assistant', existing.question.text) }
          }
          const revision = existing.revision++
          existing.updatedAt = now()
          const fingerprint = hash(additions)
          storage.saveCareerTask(owner, revision, existing, 'sync-gaps-' + fingerprint, fingerprint)
        }
        res.status(201).json({ data: existing }); return
      }
      res.status(201).json({ data: storage.createCareerTask(owner, candidate) })
    } catch (error) { next(error) }
  })
  router.get('/tasks/:id', (req, res, next) => { try { res.json({ data: taskOf(req, res) }) } catch (error) { next(error) } })
  async function model(task: CareerTask, owner: string, phase: InvokeCareerParams['phase'], signal: AbortSignal, mode: 0 | 1,
    options: { context?: Record<string, unknown>; verification?: EvidenceCheck[]; correction?: Record<string, unknown>; onContent?: (text: string) => void } = {}) {
    signal.throwIfAborted()
    const config = modelOf(owner)
    const provider = config && resolveProviderConfig(config.provider)
    if (!config || !provider) return fail('请先在学习助手中配置模型密钥', 409, 'configuration')
    const context = options.context ?? (options.verification ? { checks: options.verification } : careerInterviewContext(task, blocks(task)))
    const layout = task.layout && (phase === 'plan_direction' || phase === 'turn' || phase === 'closing')
      ? { layout: { pages: task.layout.pages, maxPages: 2, maxBodyChars: bodyLimits(task) } } : {}
    const jobWiki = phase === 'reassess' && task.jobWiki ? { jobWiki: task.jobWiki, roleRules: task.roleRules } : {}
    try {
      return await invokeCareer({ config: { provider, apiKey: config.apiKey, modelName: mode === 1 ? getModelByMode(provider, mode) : config.model || getModelByMode(provider, mode) }, mode, phase,
        context: { ...context, ...jobWiki, ...layout, ...(options.correction && { correction: options.correction }) }, signal, onContent: options.onContent })
    } catch (error) {
      if (signal.aborted) throw new CareerError(502, '生成已停止', 'stopped')
      if ((phase === 'reassess' || phase === 'rate_direction') && error instanceof SyntaxError) return null
      if (error instanceof SyntaxError) throw new CareerError(502, '模型回复不是有效 JSON', 'invalid_output')
      const status = error && typeof error === 'object' && 'status' in error ? Number(error.status) : undefined
      if (status === 401 || status === 403) throw new CareerError(409, '模型服务拒绝了当前凭据', 'configuration')
      throw new CareerError(502, '模型暂时未能完成，请重试回复', 'provider', error)
    }
  }

  async function verifyEvidence(task: CareerTask, owner: string, signal: AbortSignal, checks: EvidenceCheck[]) {
    if (!checks.length) return new Map<string, string>()
    const unique = [...new Map(checks.map(check => [check.id, check])).values()]
    const verdicts = verdictSchema.safeParse(await model(task, owner, 'validate', signal, 0, { verification: unique }))
    return new Map(unique.flatMap(check => {
      const results = verdicts.success ? verdicts.data.verdicts.filter(item => item.id === check.id) : []
      if (results.length === 1 && results[0].accepted) return []
      return [[check.id, results.length === 1 ? results[0].reason : missingEvidenceReview] as const]
    }))
  }

  async function interview<T>(task: CareerTask, owner: string, phase: 'start' | 'turn' | 'closing', signal: AbortSignal,
    mode: 0 | 1, validate: (raw: unknown) => T | Promise<T>, initialIssue?: string): Promise<T> {
    const onContent = runtime.beforeModel(task, signal)
    let correction: Record<string, unknown> | undefined = initialIssue ? { issue: initialIssue, expectedTopicId: task.question?.requirementId, blockId: task.question?.blockId } : undefined
    let metricQuestion: MetricClarification | undefined
    for (let attempt = 0; ; attempt++) {
      try {
        const raw = await model(task, owner, phase, signal, mode, { correction, onContent: correction ? undefined : onContent })
        signal.throwIfAborted()
        return await validate(raw)
      } catch (error) {
        if (signal.aborted || !(error instanceof CareerError) || !repairableReply(error)) throw error
        if (error instanceof MetricClarification) metricQuestion = error
        if (attempt >= 2) throw (error.code === 'invalid_output' && metricQuestion) || error
        logCareerError(error)
        runtime.checkingReply(signal)
        correction = { code: error.code, expectedTopicId: task.question?.requirementId, blockId: task.question?.blockId,
          issue: error instanceof MetricClarification ? error.question : error.message,
          instruction: '只处理当前主题。按已核对的简历原文和用户原话重新生成完整结果。用真实动作或交付物取代无法证实的数据和职责，其他段落逐字保留。仍需核实时只问一个新的具体事实；用户在求解释时返回 explain。' }
      }
    }
  }
  const mutate = (path: string, operation: CareerMutation) => runtime.register(router, path, operation)
  const continuation = (task: CareerTask) => task.question?.text || endOfReview(task)
  const reviewBlocks = (task: CareerTask) => {
    const eligible = new Set(task.targets.filter(target => ['projects', 'experience', 'custom', 'selfEvaluation'].includes(target.section)).map(target => target.blockId))
    const sections = new Map<string, string>()
    for (const section of task.document.sections) for (const block of section.blocks) sections.set(block.blockId, section.title)
    return blocks(task).filter(block => eligible.has(block.blockId) && block.body.trim()).map(block => ({ ...block, sectionTitle: sections.get(block.blockId) }))
  }
  function advanceTopic(task: CareerTask, completedId?: string) {
    if (completedId) advance(task, completedId)
    else {
      task.question = nextQuestion(task)
      task.status = task.question ? 'interviewing' : 'closing'
    }
    if (!task.general) return ''
    const kept: string[] = []
    while (task.question) {
      const review = task.factGaps.find(gap => gap.id === task.question?.requirementId)?.generalReview
      if (!review?.keepReason || !review.evidence?.length || review.needsReview) break
      kept.push(review.keepReason.startsWith('已按原件核对教育信息') ? review.keepReason : `「${review.label}」沿用原文`)
      advance(task, task.question.requirementId)
    }
    stageGeneralReview(task)
    if (!task.question && task.factGaps.some(gap => gap.generalReview?.needsReview)) task.status = 'interviewing'
    return kept.length ? kept.map(item => item + '。').join('\n\n') + '\n\n' : ''
  }
  mutate('start', async (task, owner, req, signal) => {
    const input = parse(mutationSchema.extend({ mode: modeSchema }), req.body)
    if (task.startedAt) return
    if (task.general) {
      runtime.beforeModel(task, signal)
      const available = reviewBlocks(task).filter(block => block.body.trim())
      let suggestions: ReturnType<typeof readDirectionSuggestions>
      if (available.length) {
        const limit = Math.min(2200, Math.floor(45000 / available.length))
        const context = { blocks: available.map(block => ({ ...block, body: block.body.slice(0, limit) })),
          directions: resumeDirections.map(({ id, label }) => ({ id, label })) }
        const correction = { instruction: '只返回含 suggestions 数组的 JSON 对象，每项必须有 directionId、blockId 和对应区块的逐字 quote。最多两项，无依据则返回空数组。' }
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            const raw = await model(task, owner, 'recommend_direction', signal, input.mode ?? 0,
              { context, correction: attempt ? correction : undefined })
            suggestions = readDirectionSuggestions(raw, context.blocks)
            if (suggestions !== undefined) break
          } catch (error) {
            if (!(error instanceof CareerError) || error.code !== 'invalid_output' || signal.aborted) throw error
          }
          logCareerError(new CareerError(502, '求职方向建议格式或简历引文无效', 'invalid_output'))
          if (attempt === 0) runtime.checkingReply(signal)
        }
      }
      task.general.suggestions = suggestions ?? []
      task.startedAt = now()
      const message = task.general.suggestions.length ? '我根据简历中的经历整理了主投和备选方向。你可以选最想投的方向，我会按你的选择逐段优化。'
        : '暂时没有可确认的方向推荐。你可以先选最想投的方向，我会按你的选择逐段梳理简历。'
      runtime.publishContent(signal, message)
      addMessage(task, 'assistant', message)
      return
    }
    task.question = nextQuestion(task)
    const result = await interview(task, owner, 'start', signal, input.mode ?? 0, raw => readCareerStart(raw, task.question))
    if (task.question && result.question && (!task.jobFocused ||
      !prdDocument.test(task.question.text) || /需求|PRD/iu.test(result.question.text))) task.question = { ...task.question, ...result.question }
    // Only unstarted legacy assistant placeholders can be replaced; answered tasks returned above.
    task.messages = []
    task.startedAt = now()
    task.status = task.question ? 'interviewing' : 'closing'
    const questionText = '\n\n' + (task.question?.text || endOfReview(task))
    runtime.publishContent(signal, questionText)
    addMessage(task, 'assistant', result.reflection + questionText)
  })
  mutate('direction', async (task, owner, req, signal) => {
    const input = parse(mutationSchema.extend({ directionId: text(100), mode: modeSchema }), req.body)
    if (!task.general || !task.startedAt) fail('请在通用简历优化中选择方向', 409, 'user_action')
    const direction = resumeDirections.find(item => item.id === input.directionId) || fail('请选择一个求职方向', 400, 'user_action')
    const previous = task.general.direction
    const upgrade = !!previous && direction.role === 'product' && !!previous.dimensions?.length && !task.general.productReview
    const nextGap = nextGeneralGap(task)
    const nextReview = nextGap?.generalReview
    if (previous && (previous.id !== direction.id || (!upgrade && !nextReview?.needsReview) || nextReview?.savedAnswerId
      || task.question || task.drafts.some(draft => draft.status === 'pending'))) {
      fail('请先完成当前段落的核对', 409, 'user_action')
    }
    runtime.beforeModel(task, signal)
    if (!previous || !task.roleRules?.length || !previous.revision || !previous.dimensions?.length) {
      const knowledge = await loadGuidance?.(direction)
      if (!knowledge?.ruleCards.length || !knowledge.guidance.length) fail('岗位方向规则暂时无法读取，请重试', 503, 'provider')
      task.general.direction = { id: direction.id, label: direction.label, guidance: knowledge.guidance,
        ...(knowledge.revision && { revision: knowledge.revision, dimensions: knowledge.dimensions }) }
      task.roleRules = knowledge.ruleCards
    }
    const selected = task.general.direction!
    if (!task.general.directionRating && selected.dimensions?.length) task.reassessment = 'pending'
    const product = direction.role === 'product' && !!selected.dimensions?.length
    const sections = sectionReviewAgenda(task, product, blocks(task))
    const priorGaps = new Map(task.factGaps.map(gap => [gap.id, gap]))
    task.general.sectionReview = true
    if (product) task.general.productReview = true
    const toPlan = new Set(sections.filter(gap => !gap.generalReview?.keepReason).map(gap => gap.relatedBlockId))
    const headings = new Map<string, string>()
    for (const section of task.document.sections) for (const block of section.blocks) headings.set(block.blockId, section.title)
    const reviewable = blocks(task).filter(block => toPlan.has(block.blockId)).map(block => ({ ...block, sectionTitle: headings.get(block.blockId) }))
    const stages = resumeReviewStages(task)
    const summaryIds = new Set(task.targets.filter(target => stages.get(target.blockId) === 'strengths').map(target => target.blockId))
    const limit = Math.min(4000, Math.floor(55000 / Math.max(1, reviewable.length)))
    const sources = reviewable.map(block => ({ ...block, stage: stages.get(block.blockId), body: block.body.slice(0, limit), ...(summaryIds.has(block.blockId) && { section: '个人优势' }) }))
    const candidates = sources.filter(block => {
      const prior = priorGaps.get('direction-review-' + block.blockId)
      if (prior && (task.completedRequirementIds.includes(prior.id) || prior.generalReview?.savedAnswerId)) return false
      return !previous || upgrade || !!prior?.generalReview?.needsReview
    })
    const firstSection = task.document.sections.find((section: any) => section.blocks.some((entry: any) => entry.blockId === candidates[0]?.blockId))
    const sectionIds = new Set(firstSection?.blocks.map((entry: any) => entry.blockId))
    // Collect facts from the latest confirmed resume when each new section begins.
    let batch = selected.dimensions?.length || previous ? candidates.filter(block => sectionIds.has(block.blockId)).slice(0, 8) : candidates
    const batchIds = new Set(batch.map(block => block.blockId))
    const later = new Set(candidates.filter(block => !batchIds.has(block.blockId)).map(block => block.blockId))
    const planned = new Map<string, CareerFactGap>()
    let issues = new Map<string, string>()
    for (let attempt = 0; batch.length && attempt < 2; attempt++) {
      const rating = task.general.directionRating
      const hasSummary = batch.some(block => summaryIds.has(block.blockId))
      const hasSkills = batch.some(block => block.stage === 'skills')
      const references = sources.filter(block => !batch.includes(block) && (hasSummary || hasSkills && isExperienceStage(block.stage)))
      const context = { direction: selected, roleRules: task.roleRules, blocks: batch,
        ...(rating?.version === 4 && { directionEvidence: rating.assessments.map(({ id, label, after }) => ({ id, label, ...after })) }),
        ...(references.length > 0 && { referenceBlocks: references }) }
      const retryIssues = batch.flatMap(block => {
        const id = 'direction-review-' + block.blockId
        const issue = attempt ? issues.get(id) : priorGaps.get(id)?.generalReview?.lastIssue
        return issue ? [{ blockId: block.blockId, issue }] : []
      })
      const correction = retryIssues.length ? { instruction: '只修复下列区块。按各自维度重新判断，改写与保留均需逐字引文；缺一条关键事实时只问一个问题。',
        issues: retryIssues } : undefined
      let gaps: CareerFactGap[]
      try {
        const raw = await model(task, owner, 'plan_direction', signal, input.mode ?? 0, { context, correction })
        const limits = bodyLimits(task)
        gaps = readDirectionPlan(raw, batch, summaryIds, selected.dimensions, sources, (blockId, rewrite) => {
          const target = task.targets.find(item => item.blockId === blockId)!
          return resumeLayoutIssue(careerBody(task.currentResume, target), rewrite, limits[blockId])
        })
        const checks: EvidenceCheck[] = []
        for (const gap of gaps) {
          const review = gap.generalReview!
          if (review.needsReview) continue
          const block = reviewable.find(block => block.blockId === gap.relatedBlockId)!
          const dimension = selected.dimensions?.find(item => item.id === review.dimensionId)
          checks.push({ id: gap.id, kind: review.question ? 'question' : review.rewrite ? (product ? 'product_draft' : 'direction_draft') : 'keep',
            goal: [direction.label, review.label, dimension?.evidence, gap.description, ...(dimension?.fullEvidence ?? [])].filter(Boolean).join(' · '),
            rules: dimension ? task.roleRules?.filter(rule => dimension.ruleIds.includes(rule.id)) : task.roleRules,
            text: (review.question || review.rewrite || review.keepReason)!, ...(review.question && review.hint && { hint: review.hint }), evidence: review.evidence?.map(item => item.quote) || [block.body,
              ...(stages.get(block.blockId) === 'skills' ? sources.filter(source => isExperienceStage(source.stage)).map(source => source.body) : [])],
            ...((review.keepReason || review.rewrite) && { blockText: block.body }) })
        }
        issues = await verifyEvidence(task, owner, signal, checks)
      } catch (error) {
        if (signal.aborted || !(error instanceof CareerError) || (error.code !== 'invalid_output' &&
          !(error.code === 'provider' && (repairableReply(error) || direction.id === 'agent' || product || batch.every(block => block.stage === 'skills'))))) throw error
        gaps = readDirectionPlan(null, batch, summaryIds, selected.dimensions)
        issues = new Map(gaps.map(gap => [gap.id, error.message]))
      }
      for (const gap of gaps) {
        const review = gap.generalReview!
        if (issues.has(gap.id)) gap.generalReview = { label: review.label, dimensionId: review.dimensionId, needsReview: true }
        if (review.needsReview && !issues.has(gap.id)) issues.set(gap.id, review.lastIssue || '缺少有效的维度、单项决定或对应原文依据')
        planned.set(gap.id, gap)
      }
      batch = batch.filter(block => planned.get('direction-review-' + block.blockId)?.generalReview?.needsReview)
      if (!attempt && batch.length) runtime.checkingReply(signal)
    }
    // Keep the skill section open if neither attempt produced an evidenced decision.
    // This question only asks the candidate for a preference. It writes no fact or score.
    for (const gap of planned.values()) {
      const review = gap.generalReview
      if (!review?.needsReview || stages.get(gap.relatedBlockId!) !== 'skills' || !selected.dimensions?.length) continue
      const dimensionId = review.dimensionId ?? priorGaps.get(gap.id)?.generalReview?.dimensionId
      gap.generalReview = { label: review.label, dimensionId, question: productStages.skills.question, hint: '选一项你确实用过的技能，说一个使用场景就好。' }
      gap.description = productStages.skills.objective
    }
    let recovered = 0
    if (direction.id === 'agent' && selected.dimensions?.length) {
      const previousGaps = new Map(task.factGaps.map(gap => [gap.id, gap]))
      for (const [id, gap] of planned) {
        if (!gap.generalReview?.needsReview || !gap.relatedBlockId || !['experience', 'project', 'other'].includes(stages.get(gap.relatedBlockId) || '')) continue
        const restored = recoverAgentDirectionReview(gap, selected.dimensions, previousGaps.get(id))
        if (restored === gap) continue
        planned.set(id, restored)
        recovered++
      }
    }
    task.factGaps = sections.map(gap => {
      const prior = priorGaps.get(gap.id)
      const plan = planned.get(gap.id)
      if (plan) {
        // A validated decision keeps the role's question and drafting policy for subsequent turns.
        if (product && plan.generalReview?.needsReview) return gap
        if (plan.generalReview) Object.assign(plan.generalReview, { label: gap.generalReview!.label, productStage: gap.generalReview?.productStage })
        return plan
      }
      if (later.has(gap.relatedBlockId!) && (upgrade || !prior?.generalReview?.needsReview || prior.generalReview.autoPlan)) {
        return { ...gap, generalReview: { ...gap.generalReview!, autoPlan: true, needsReview: true } }
      }
      return prior ?? gap
    })
    if (previous && task.finalizedAt) invalidateFinal(task)
    if (!previous || !nextReview?.autoPlan) addMessage(task, 'user', previous ? '重新核对待分析的段落。' : `按「${direction.label}」优化简历。`)
    const kept = advanceTopic(task)
    const message = (recovered ? '我会沿用这几段的原文，先确认招聘方最需要看见的内容。'
      : previous ? '' : `接下来按「${direction.label}」优化。`) + (previous && !recovered ? '' : '\n\n') + kept + (task.question?.text || endOfReview(task))
    runtime.publishContent(signal, message)
    addMessage(task, 'assistant', message)
  })
  mutate('finish', (task, _owner, req) => {
    parse(mutationSchema, req.body)
    if (task.general && !task.general.direction) fail('请先选择求职方向', 409, 'user_action')
    if (task.status === 'completed' && task.finalizedAt && task.finalResumeVersion === task.resumeVersion && !task.drafts.some(draft => draft.status === 'pending')) {
      if (task.finalSelectionVersion !== 3) useConfirmedResumeForFinal(task)
      else updateFinalAssessment(task)
      return
    }
    if (task.guidedAgenda && task.question && !task.drafts.some(draft => draft.status === 'pending')) {
      const remaining = task.factGaps.filter(gap => !gap.generalReview?.needsReview && !task.completedRequirementIds.includes(gap.id)).map(gap => gap.id)
      if (task.question.kind === 'requirement') remaining.push(task.question.requirementId)
      task.skippedRequirementIds = [...new Set([...task.skippedRequirementIds, ...remaining])]
      task.completedRequirementIds = [...new Set([...task.completedRequirementIds, ...remaining])]
      task.question = null
      task.status = 'closing'
    }
    if (task.general && !task.question && task.factGaps.some(gap => gap.generalReview?.needsReview)) task.status = 'closing'
    finalize(task)
    addMessage(task, 'user', '没有补充了，请生成最新简历。', 'finish')
    addMessage(task, 'assistant', '已生成你确认的完整简历，可以预览或下载。')
  })
  mutate('turn', async (task, owner, req, signal) => {
    const input = parse(mutationSchema.extend({ action: z.enum(['answer', 'hint', 'skip', 'no_experience', 'revisit', 'retry_review']), answer: z.string().max(20000).optional(), requirementId: text(200).optional(), mode: modeSchema }), req.body)
    if (task.general && !task.general.direction) fail('请先选择求职方向', 409, 'user_action')
    if (task.general && input.action === 'skip') task.drafts = task.drafts.filter(draft => draft.status !== 'pending')
    if (task.drafts.some(draft => draft.status === 'pending') &&
      (input.action !== 'answer' || /^(?:没有了|没了|结束|生成简历)[。！!\s]*$/u.test(input.answer?.trim() || ''))) {
      fail('请先确认当前草稿，再继续访谈', 409, 'user_action')
    }
    if (!task.startedAt) fail('请先完成简历初步分析，再继续回答', 409, 'user_action')
    task.skippedRequirementIds ||= []
    const nextGap = nextGeneralGap(task)
    if (input.action === 'skip' && !task.question && nextGap?.id === input.requirementId && nextGap?.generalReview?.needsReview) {
      const { label } = nextGap.generalReview
      delete nextGap.generalReview.needsReview
      delete nextGap.generalReview.autoPlan
      task.skippedRequirementIds.push(nextGap.id)
      if (task.finalizedAt) invalidateFinal(task)
      addMessage(task, 'user', `沿用「${label}」的原文，继续。`, 'skip')
      const kept = advanceTopic(task, nextGap.id)
      const message = `「${label}」已沿用原文。\n\n` + kept + continuation(task)
      runtime.publishContent(signal, message)
      addMessage(task, 'assistant', message)
      return
    }
    if (input.action === 'retry_review') {
      const gap = task.factGaps.find(item => item.id === input.requirementId)
      const review = gap?.generalReview
      const saved = task.messages.find(item => item.id === review?.savedAnswerId && item.topicId === gap?.id && item.role === 'user' && item.action === 'answer' && !item.partial)
      if (!gap || gap.id !== nextGap?.id || !review?.needsReview || !saved || task.question) fail('当前没有可恢复的回答', 409, 'user_action')
      if (task.finalizedAt) invalidateFinal(task)
      delete review.needsReview
      delete review.savedAnswerId
      const savedQuestion = review.savedQuestion
      delete review.savedQuestion
      review.retriedAnswer = true
      task.question = savedQuestion?.requirementId === gap.id && savedQuestion.blockId === gap.relatedBlockId
        ? savedQuestion : nextQuestion(task, gap.id)
      if (!task.question) fail('这段经历已处理', 409, 'user_action')
      task.status = 'interviewing'
      await reviewAnswer(task, owner, signal, input.mode ?? 0, saved, false, '核对本题已保存的回答。结合原文整理有依据的修改，仍需确认时只指出一个具体缺口。')
      return
    }
    if (input.action === 'revisit') {
      if (!input.requirementId || !(task.skippedRequirementIds.includes(input.requirementId) || task.learning.some(item => item.requirementId === input.requirementId) ||
        task.guidedAgenda && task.requirements.some(item => item.id === input.requirementId && item.after.status !== 'MATCHED'))) fail('请选择可继续补充的问题', 400, 'user_action')
      const requirement = topicOf(task, input.requirementId)
      if (!requirement || requirement.hardMismatch) fail('硬性条件差距不能通过经历润色消除', 400, 'user_action')
      task.completedRequirementIds = task.completedRequirementIds.filter(id => id !== input.requirementId)
      task.skippedRequirementIds = task.skippedRequirementIds.filter(id => id !== input.requirementId)
      const review = task.general && requirement.gap?.generalReview
      if (review && (review.savedAnswerId || !review.question && !review.rewrite && !review.keepReason)) {
        review.needsReview = true
        if (!review.savedAnswerId) review.autoPlan = true
        invalidateFinal(task)
        addMessage(task, 'user', `重新核对：${review.label}`, 'revisit')
        const kept = advanceTopic(task)
        const message = kept + continuation(task)
        runtime.publishContent(signal, message)
        addMessage(task, 'assistant', message)
        return
      }
      task.question = nextQuestion(task, input.requirementId)
      if (!task.question) fail('该岗位要求当前已匹配，无需重新回答', 400, 'user_action')
      invalidateFinal(task)
      task.status = 'interviewing'
      stageGeneralReview(task)
      addMessage(task, 'user', `重新回答：${requirement.label}`, 'revisit')
      addMessage(task, 'assistant', task.question.text)
      return
    }
    const submitted = input.answer?.trim() || ''
    if (input.action === 'answer' && /^(?:请问)?\s*[“「'"]?\s*(?:统计)?口径\s*[”」'"]?\s*(?:是)?什么(?:意思|含义)[？?。\s]*$/u.test(submitted)) {
      const recentAnswer = task.messages.filter(message => message.role === 'user' && message.action === 'answer').at(-1)?.content || ''
      addMessage(task, 'user', submitted, 'explain')
      const example = /播放量|单条视频|从\s*1\s*[wW万]\s*(?:到|至)\s*3\s*[wW万]/u.test(recentAnswer) || /播放|视频/.test(task.question?.text || '') ? '比如播放量可以是单条视频的，也可以是整个账号加起来的。' : '比如咨询可以按每条记录计数，也可以按去重后的用户计数。'
      addMessage(task, 'assistant', '统计口径就是这个数字具体算什么、怎么算。' + example + '你已确认过的信息我会沿用。')
      return
    }
    if (input.action === 'answer' && /优先[”」"]?\s*(?:是(?:不是|否)|算(?:不算|是))[^？?]*硬(?:性)?(?:要求|条件|门槛)/u.test(submitted)) {
      addMessage(task, 'user', submitted, 'explain')
      addMessage(task, 'assistant', '岗位写“优先”表示加分。只要符合它另列的必需条件，就可以考虑投递。')
      return
    }
    const closing = !task.question && (task.status === 'closing' || task.status === 'completed')
    if (closing) {
      if (input.action !== 'answer') fail('请补充新的经历，或选择没有补充并生成简历', 400, 'user_action')
      const id = 'supplement-' + randomUUID()
      task.supplementTopics = [...(task.supplementTopics || []), { id, label: '用户追加的经历补充' }]
      task.question = nextQuestion(task, id)
    }
    if (!task.question) fail('当前没有待回答的问题')
    const question = task.question!
    if (input.action === 'hint') {
      addMessage(task, 'user', '我想看看回忆提示。', 'hint')
      addMessage(task, 'assistant', question.hints.join('\n') || '回想一个具体的小场景：当时遇到了什么问题，你亲自做了什么？')
      return
    }
    if (input.action === 'skip' || input.action === 'no_experience') {
      addMessage(task, 'user', input.action === 'skip' ? '这题先跳过。' : '我还没有相关经历。', input.action)
      if (input.action === 'no_experience' && offerOtherProject(task)) return
      if (input.action === 'no_experience' && question.kind !== 'supplement' && !task.general) addLearning(task, question.requirementId)
      if (input.action === 'skip' && !task.skippedRequirementIds.includes(question.requirementId)) task.skippedRequirementIds.push(question.requirementId)
      const kept = advanceTopic(task, question.requirementId)
      const response = task.general ? '可以，这段经历先沿用原文。' : input.action === 'skip' ? '可以，先跳过不会改变岗位匹配判断。' : question.kind === 'supplement' ? '没关系，这部分不会写进简历。' : '没关系，已准备一个可以真正动手完成的小练习。练习完成前不会写进简历。'
      addMessage(task, 'assistant', response + '\n\n' + kept + (task.question?.text || endOfReview(task)))
      return
    }
    const answer = input.answer?.trim() || fail('请先写下你的回答', 400, 'user_action')
    const user = addMessage(task, 'user', answer, 'answer')
    const review = topicOf(task, question.requirementId)?.gap?.generalReview
    if (review) delete review.retriedAnswer
    if (/^(?:这个|该|本|这一个)项目(?:里|中)?(?:我)?(?:确实)?(?:没有|没|未)(?:做|参与|负责|接触)/u.test(answer) && offerOtherProject(task)) return
    await reviewAnswer(task, owner, signal, input.mode ?? 0, user, closing)
  })

  function offerOtherProject(task: CareerTask) {
    const question = task.question
    if (!task.jobFocused || !question?.blockId || question.kind !== 'requirement' || question.otherProject) return false
    const label = topicOf(task, question.requirementId)?.label
    const { blockId: _blockId, ...rest } = question
    const text = `刚才这段项目先略过。你在其他项目中有过「${label}」相关的实际经历吗？`
    task.question = { ...rest, text, otherProject: true, hints: ['有的话说一个项目和你做的一件事。'] }
    addMessage(task, 'assistant', text)
    return true
  }

  function canDefer(task: CareerTask, error: unknown) {
    return (task.guidedAgenda || task.jobFocused) && error instanceof CareerError &&
      (['unverified_claim', 'unverified_number', 'topic_mismatch', 'invalid_output', 'draft_block'].includes(error.code) || !!task.general && repairableReply(error))
  }

  async function reviewAnswer(task: CareerTask, owner: string, signal: AbortSignal, mode: 0 | 1, user: CareerMessage, closing: boolean, initialIssue?: string) {
    const question = task.question!
    const productStage = topicOf(task, question.requirementId)?.gap?.generalReview?.productStage
    const followups = directionFollowupCount(question)
    const followupLimit = !!task.general && followups >= maxDirectionFollowups
    const followupProgress = task.general ? { followups: followups + 1 } : {}
    const reviewingDraft = task.drafts.find(draft => draft.status === 'pending')
    const replacePendingDraft = () => {
      if (!reviewingDraft) return
      task.drafts = task.drafts.filter(draft => draft.id !== reviewingDraft.id)
      task.status = 'interviewing'
    }
    const readBody = (blockId: string) => {
      const target = task.targets.find(target => target.blockId === blockId)
      return target && careerBody(task.currentResume, target)
    }
    const context = careerInterviewContext(task, blocks(task))
    const answers = context.messages
    let reply: ReturnType<typeof readCareerTurn>
    const normalizedQuestion = (text: string) => text.normalize('NFKC').replace(/[\s\p{P}]/gu, '').toLowerCase()
    const repeated = (text: string) => (task.jobFocused || task.guidedAgenda) &&
      (normalizedQuestion(text) === normalizedQuestion(question.text) || task.messages.some(message =>
        message.role === 'assistant' && message.topicId === question.requirementId && normalizedQuestion(message.content).endsWith(normalizedQuestion(text))))
    const defer = () => {
      const review = task.general && topicOf(task, question.requirementId)?.gap?.generalReview
      if (review) {
        review.savedAnswerId = user.id
        review.savedQuestion = question
        review.needsReview = true
        delete review.autoPlan
        task.question = null
        task.status = 'interviewing'
        const message = review.retriedAnswer ? endOfReview(task) : '这段回答已保存，我会先重新核对「' + review.label + '」。'
        runtime.publishContent(signal, '\n\n' + message)
        addMessage(task, 'assistant', message)
        return
      }
      if (question.kind !== 'supplement') task.skippedRequirementIds = [...new Set([...task.skippedRequirementIds, question.requirementId])]
      const kept = advanceTopic(task, question.requirementId)
      const message = '你的回答已经保留。暂时无法核对的细节先放在一边，之后可以回来补充。\n\n' + kept + (task.question?.text || endOfReview(task))
      runtime.publishContent(signal, '\n\n' + message)
      addMessage(task, 'assistant', message)
    }
    const clarify = (prompt: string) => {
      replacePendingDraft()
      if (closing) invalidateFinal(task)
      if (repeated(prompt) || followupLimit) { defer(); return }
      task.status = 'interviewing'
      task.question = { ...question, text: prompt, ...followupProgress }
      runtime.publishContent(signal, '\n\n' + prompt)
      addMessage(task, 'assistant', prompt)
    }
    try {
      reply = await interview(task, owner, closing ? 'closing' : 'turn', signal, mode,
        async raw => {
          const candidate = readCareerTurn(raw, task, question, user, closing, answers, readBody)
          if (candidate.clarification) return candidate
          if (candidate.draft) {
            const { blockId, text } = candidate.draft
            const issue = resumeLayoutIssue(readBody(blockId) || '', text, bodyLimits(task)[blockId])
            if (issue) throw new CareerError(502, issue, 'invalid_output')
          }
          const followup = candidate.result.question
          if (task.general && followup && (followupLimit || repeated(followup.text))) {
            throw new CareerError(502, followupLimit
              ? '追问已到上限。请使用已有证据整理草稿。'
              : '这个问题已经问过。请使用原文和历次回答，改问另一个会改变写法的细节；没有缺口就先整理草稿。', 'topic_mismatch')
          }
          const goal = (task.general?.direction ? task.general.direction.label + ' · ' : '') + (topicOf(task, question.requirementId)?.label || question.text)
          const checks: EvidenceCheck[] = candidate.facts.map(fact => ({
            id: fact.id, kind: 'claim', goal, text: fact.text,
            evidence: [...fact.evidence.map(source => answers.find(answer => answer.id === source.turnId)?.content || source.quote),
              ...(fact.resumeEvidence ? [fact.resumeEvidence.quote] : [])],
          }))
          if (candidate.draft) {
            const { draft } = candidate
            const original = readBody(draft.blockId) || ''
            const added = draft.text.split(/\r?\n/u).map(line => line.trim()).filter(line => line && !original.includes(line))
            const cited = [...task.facts, ...candidate.facts].filter(item => draft.factIds.includes(item.id))
            const scoped = task.general?.direction?.dimensions?.find(item => item.id === topicOf(task, question.requirementId)?.gap?.generalReview?.dimensionId)
            if (added.length || productStage || scoped) checks.push({ id: 'draft', kind: productStage ? 'product_draft' : scoped ? 'direction_draft' : 'claim',
              goal, text: productStage || scoped ? draft.text : added.join('\n'),
              ...((productStage || scoped) && { rules: scoped ? task.roleRules?.filter(rule => scoped.ruleIds.includes(rule.id)) : task.roleRules, blockText: original }),
              evidence: [original, ...cited.flatMap(fact => [
                ...fact.evidence.map(source => answers.find(answer => answer.id === source.turnId)?.content || source.quote),
                ...(fact.resumeEvidence ? [fact.resumeEvidence.quote] : []),
              ])],
            })
          }
          if (followup && !repeated(followup.text)) checks.push({ id: 'question', kind: 'question', goal: [goal, context.activeTopic?.completionCriteria].filter(Boolean).join('\n'), text: followup.text,
            ...(context.roleRules && { rules: context.roleRules }),
            ...(followup.hints.length && { hint: followup.hints.join('\n') }),
            asked: [question.text, ...task.messages.filter(message => message.topicId === question.requirementId && message.role === 'assistant' && !message.partial).slice(-4).map(message => message.content)],
            evidence: [...(task.general && question.blockId ? [readBody(question.blockId) || ''] : []),
              ...(context.activeTopic?.skillReview ? context.referenceBlocks?.map(block => block.body) ?? [] : []),
              ...answers.slice(-8).map(answer => answer.content)] })
          const issues = await verifyEvidence(task, owner, signal, checks)
          if (issues.size) {
            const issue = issues.values().next().value!
            throw new CareerError(502, issue, issues.has('question') ? 'topic_mismatch' : 'unverified_claim')
          }
          return candidate
        }, initialIssue)
    } catch (error) {
      if (signal.aborted) throw error
      if (error instanceof MetricClarification) { clarify(error.question); return }
      if (!canDefer(task, error)) throw error
      replacePendingDraft()
      if (closing) invalidateFinal(task)
      defer()
      return
    }
    if (reply.clarification) { clarify(reply.clarification); return }
    const { result, facts, draft } = reply
    if (result.decision === 'explain') {
      if (closing) {
        task.supplementTopics = task.supplementTopics?.filter(topic => topic.id !== question.requirementId)
        task.question = null
      }
      addMessage(task, 'assistant', result.reflection)
      return
    }
    replacePendingDraft()
    if (result.decision === 'finish') {
      task.supplementTopics = task.supplementTopics?.filter(topic => topic.id !== question.requirementId)
      task.question = null
      task.status = 'closing'
      finalize(task)
      addMessage(task, 'assistant', result.reflection + '\n\n最新简历已生成，可以直接下载。')
      return
    }
    if (closing) { invalidateFinal(task); task.status = 'interviewing' }
    let kept = ''
    if (result.decision === 'no_experience') {
      if (offerOtherProject(task)) return
      if (question.kind !== 'supplement' && !task.general) addLearning(task, question.requirementId)
      kept = advanceTopic(task, question.requirementId)
    } else if (draft) {
      task.drafts.push(draft)
      task.status = 'draft_ready'
    } else if (result.question) {
      if (!task.general && repeated(result.question.text)) {
        for (const fact of facts) if (!task.facts.some(existing => existing.id === fact.id)) task.facts.push(fact)
        defer()
        return
      }
      task.question = { ...question, ...result.question, scopeVersion, ...followupProgress }
    }
    for (const fact of facts) if (!task.facts.some(existing => existing.id === fact.id)) task.facts.push(fact)
    let stalled = 0
    for (const message of [...task.messages].reverse()) {
      if (message.role !== 'user' || message.action === 'hint') continue
      if (message.action !== 'answer' || task.facts.some(fact => fact.evidence.some(evidence => evidence.turnId === message.id))) break
      stalled += 1
    }
    const support = stalled === 2 && result.decision === 'followup' ? '\n\n暂时想不起来也没关系。可以点“给我提示”换个回忆角度，或先跳过，之后再回来补充；这不会被判断为没有能力。' : ''
    if (support && task.question) task.question.hints = [...new Set([...task.question.hints, '可以先跳过，想到具体场景后再回来回答。'])].slice(0, 5)
    const questionText = result.decision === 'followup' && result.question ? '\n\n' + result.question.text : result.decision === 'no_experience' ? '\n\n' + kept + (task.question?.text || endOfReview(task)) : ''
    runtime.publishContent(signal, questionText + support)
    addMessage(task, 'assistant', result.reflection + questionText + support)
  }
  mutate('confirm', async (task, owner, req, signal) => {
    const input = parse(mutationSchema.extend({ draftId: text(200), text: z.string().max(50000).refine(value => !!value.trim()), edited: z.boolean().optional() }), req.body)
    const draft = task.drafts.find(item => item.id === input.draftId && item.status === 'pending') || fail('待确认草稿不存在', 400, 'missing_draft')
    const target = task.targets.find(item => item.blockId === draft.blockId) || fail('草稿区块不存在', 400, 'missing_draft')
    const draftFacts = task.facts.filter(fact => draft.factIds.includes(fact.id))
    const sourceEvidence = draftFacts.flatMap(fact => fact.evidence)
    const originalEvidence = task.general && draftFacts.some(fact => fact.resumeEvidence)
    if (!sourceEvidence.length && !originalEvidence) fail('草稿没有可追溯的回答依据', 400, 'unverified_claim')
    // Stored suggestions can predate the experience checks. Reuse their original answers
    // and ask for a fresh confirmation of repaired text before changing the resume.
    const citedTurns = new Set(sourceEvidence.map(item => item.turnId))
    const answers = task.messages.filter(message => message.role === 'user' && message.action === 'answer'
      && !message.partial && (message.topicId === draft.requirementId || citedTurns.has(message.id)))
    const citedAnswers = answers.filter(message => citedTurns.has(message.id))
    const source = careerBody(task.currentResume, target)
    const layoutIssue = resumeLayoutIssue(source, input.text, bodyLimits(task)[draft.blockId])
    if (layoutIssue) fail(layoutIssue, 409, 'user_action')
    const topicAnswers = answers.map(message => message.content)
    const issue = careerExperienceIssue(input.text, source, topicAnswers)
    const hasEdits = input.text !== draft.text && input.edited !== false
    const modelOnlyDenial = !hasEdits && citedAnswers.length > 0 && citedAnswers.every(message => onlyExperienceDenials(message.content))
    if (issue || modelOnlyDenial) {
      if (hasEdits || !citedAnswers.length || task.question?.requirementId !== draft.requirementId) {
        fail('请保留你实际完成的工作，再确认这段表述。', 409, 'user_action')
      }
      task.drafts = task.drafts.filter(item => item.id !== draft.id)
      task.status = 'interviewing'
      task.question = { ...task.question!, blockId: draft.blockId }
      await reviewAnswer(task, owner, signal, 0, citedAnswers[citedAnswers.length - 1], false, issue || '用户只说明了没有相关经历，无可写入的成果。')
      return
    }
    // An edited confirmation is itself an explicit user statement; keep it alongside the interview quotations.
    const confirmed = addMessage(task, 'user', input.text, 'confirm')
    if (input.text !== draft.text) sourceEvidence.push({ turnId: confirmed.id, quote: input.text })
    careerBody(task.currentResume, target, input.text)
    draft.status = 'confirmed'; draft.confirmedText = input.text; draft.confirmedAt = now()
    task.changes.push({ blockId: target.blockId, before: source, after: input.text, draftId: draft.id, evidence: sourceEvidence })
    task.resumeVersion += 1
    invalidateFinal(task)
    task.reassessment = 'pending'
    delete task.scoreFeedback
    const kept = advanceTopic(task, draft.requirementId)
    const receipt = task.general ? '已保存这段表述。' : '这段内容已按你的确认保存。岗位匹配仍以之前的依据为准，重新评估后才更新。'
    addMessage(task, 'assistant', receipt + '\n\n' + kept + (task.question?.text || endOfReview(task))).reviewedDraftId = draft.id
  })
  mutate('reassess', async (task, owner, req, signal) => {
    const input = parse(mutationSchema.extend({ mode: modeSchema }), req.body)
    if (task.general && !task.general.direction) fail('请先选择求职方向', 409, 'user_action')
    let direction = task.general?.direction
    let directionRules = task.roleRules
    const needsFailureCriteria = direction?.id === 'agent' && !direction.dimensions?.some(item => item.fullEvidence?.length)
    const refreshGuidance = direction && loadGuidance && (needsFailureCriteria || !direction.dimensions?.length || direction.dimensions.some(item => item.weight === undefined))
    if (refreshGuidance && direction && loadGuidance) {
      const { id } = direction
      const choice = resumeDirections.find(item => item.id === id)
      const knowledge = choice && await loadGuidance(choice)
      if (!knowledge?.dimensions?.length || !knowledge.ruleCards.length || knowledge.dimensions.some(item => item.weight === undefined)
        || (needsFailureCriteria && !knowledge.dimensions.some(item => item.fullEvidence?.length))) {
        task.reassessment = 'pending'
        return
      }
      direction = { ...direction, revision: knowledge.revision, dimensions: knowledge.dimensions, guidance: knowledge.guidance }
      directionRules = knowledge.ruleCards
    }
    const dimensions = direction?.dimensions ?? []
    if (direction && !dimensions.length) { task.reassessment = 'pending'; return }

    const rating = !refreshGuidance && task.general?.directionRating?.version === 4 ? task.general.directionRating : undefined
    if (direction && rating?.resumeVersion === task.resumeVersion && task.reassessment === 'current' && !needsFailureCriteria) return
    runtime.beforeModel(task, signal)
    const deadline = AbortSignal.timeout(75_000)
    const scoringSignal = AbortSignal.any([signal, deadline])
    const interrupted = aborted(scoringSignal, task).then(() => { throw scoringSignal.reason })

    const evaluatedVersion = rating?.resumeVersion ?? task.scoredResumeVersion
    const changed = new Set(task.changes.slice(evaluatedVersion ?? 0).filter(change => change.before !== change.after).map(change => change.blockId))
    const dimensionsById = new Map(dimensions.map(item => [item.id, item]))
    const scoringBlocks = (resume: CareerResume) => {
      const available = blocks({ ...task, currentResume: resume })
      if (!direction) return available
      const allowed = new Set(task.targets.filter(target => {
        const stage = careerReviewStage(target, task.document.sections.find((section: any) =>
          section.blocks.some((block: any) => block.blockId === target.blockId))?.title || '')
        return stage === 'experience' || stage === 'project' || stage === 'other'
      }).map(target => target.blockId))
      return available.filter(block => allowed.has(block.blockId))
    }
    async function rate(requirements: CareerRequirement[], resume: CareerResume, usePrevious: boolean) {
      const available = scoringBlocks(resume)
      const verified = new Map<string, CareerAssessment>()
      // Already substantiated full matches need review only when a cited block changed.
      if (usePrevious && (direction || evaluatedVersion !== undefined) && changed.size && task.changes.length === task.resumeVersion) {
        for (const item of requirements) {
          if (item.category !== 'HARD' && item.after.status === 'MATCHED' && !evidenceIssue(item.after, available)
            && item.after.evidence.every(citation => !changed.has(citation.blockId))) verified.set(item.id, item.after)
        }
      }
      const roleRulesFor = (item: CareerRequirement) => direction ? dimensionsById.get(item.id)?.ruleIds
        : task.jobWiki?.jobScopes.find(scope => scope.quote === item.jdEvidence)?.ruleIds
      let pending = requirements.filter(item => !verified.has(item.id))
      let correction: ScoreCorrection | undefined
      for (let attempt = 0; pending.length && attempt < 3; attempt++) {
        const excerptSize = Math.min(4500, Math.floor(36000 / Math.max(1, available.length)))
        const raw = direction ? await model(task, owner, 'rate_direction', scoringSignal, input.mode ?? 0, {
          context: { direction: direction.label, requirements: pending.map(item => dimensionsById.get(item.id)!),
            roleRules: directionRules?.filter(rule => pending.some(item => roleRulesFor(item)?.includes(rule.id))),
            ...(usePrevious && { previousAssessments: pending.map(item => ({ requirementId: item.id, ...item.after })) }),
            blocks: available.map(block => ({ ...block, body: block.body.slice(0, excerptSize) })) },
          correction,
        }) : await model(task, owner, 'reassess', scoringSignal, input.mode ?? 0, correction ? { context: { requirements: pending }, correction }
          : { context: { jobDescription: task.jobDescription, requirements: pending, originalScore: task.originalScore, score: task.score, blocks: available,
            changes: task.changes.map(({ blockId, draftId, evidence }) => ({ blockId, draftId, evidence })) } })
        const envelope = reassessmentEnvelope.safeParse(raw)
        const rows = (envelope.success ? envelope.data.assessments : []).flatMap(row => {
          const parsed = reassessmentRow.safeParse(row)
          return parsed.success ? [parsed.data] : []
        })
        const issues: ScoreCorrection['issues'] = []
        const quotedBlockIds = new Set<string>()
        const checks: EvidenceCheck[] = []
        const gated = new Map<string, { requirementId: string; partial: CareerAssessment }>()
        for (const item of pending) {
          const entries = rows.filter(row => row.requirementId === item.id)
          const parsed = directionAssessmentSchema.safeParse(entries.length === 1 ? entries[0].assessment : null)
          if (!parsed.success) {
            issues.push({ requirementId: item.id, reason: '请为此项标准提供唯一且完整的 assessment。' })
            continue
          }
          const { proof, ...candidate } = parsed.data
          let next = candidate
          const issue = direction
            ? evidenceIssue(next, available) || (next.status === 'MISMATCH' ? '方向维度仅评估简历中呈现的依据' : undefined)
              || (next.evidence.some(citation => !available.some(block => block.blockId === citation.blockId && block.body.includes(citation.quote))) ? '请逐字引用简历正文' : undefined)
            : reassessmentIssue(task, item, next, available)
          if (issue) {
            issues.push({ requirementId: item.id, reason: issue })
            next.evidence.forEach(citation => quotedBlockIds.add(citation.blockId))
            continue
          }
          const fullEvidence = dimensionsById.get(item.id)?.fullEvidence
          const rules = directionRules?.filter(rule => roleRulesFor(item)?.includes(rule.id))
          let partial: CareerAssessment | undefined
          let criteria: EvidenceCheck['criteria']
          if (fullEvidence?.length && next.status === 'MATCHED') {
            partial = { ...next, status: 'PARTIAL', reason: '原文已有相关经历。满分还需在同一次案例中写清实际异常、个人处置和验证结果。' }
            const citations = proof?.map(index => next.evidence[index])
            if (citations?.length === fullEvidence.length && citations.every(citation => citation && citation.blockId === citations[0].blockId)) {
              criteria = fullEvidence.map((standard, index) => ({ standard, quote: citations[index].quote }))
              next = { ...next, evidence: [...new Set(proof)].map(index => next.evidence[index]) }
            } else {
              next = partial
              partial = undefined
            }
          }
          const quotes = next.evidence.map(citation => citation.quote)
          if (direction && checkCareerNumbers(next.reason, { userQuotes: quotes }).kind === 'unknown') {
            issues.push({ requirementId: item.id, reason: '判断理由中的数字必须逐字引自对应简历片段，也可以移除数字，只保留可核对的结论。' })
            next.evidence.forEach(citation => quotedBlockIds.add(citation.blockId))
            continue
          }
          const previous = direction && usePrevious ? {
            status: item.after.status, evidence: item.after.evidence.map(citation => citation.quote),
            stillPresent: !evidenceIssue(item.after, available),
          } : undefined
          verified.set(item.id, next)
          if (next.status !== 'NOT_SHOWN' || previous && previous.status !== 'NOT_SHOWN') {
            const support = partial ?? next
            const goal = item.jdEvidence ? item.label + '\n' + item.jdEvidence : item.label
            const revisedEvidence = previous && !previous.stillPresent && assessmentRank[support.status] < assessmentRank[previous.status]
              ? available.filter(block => item.after.evidence.some(citation => citation.blockId === block.blockId))
                .map(block => block.body.slice(0, excerptSize)).join('\n\n') : undefined
            checks.push({ id: item.id, kind: direction ? 'direction_match' : 'match', goal,
              ...(revisedEvidence && { blockText: revisedEvidence }),
              text: support.status + ' ' + support.reason, evidence: support.evidence.map(citation => citation.quote), rules,
              ...(previous && support.status !== previous.status && { previous }) })
            if (partial && criteria) {
              const id = item.id + ':full'
              gated.set(id, { requirementId: item.id, partial })
              checks.push({ id, kind: 'direction_full', goal, text: next.reason, evidence: quotes, rules, criteria,
                ...(previous && previous.status !== next.status && { previous }) })
            }
          }
        }
        const verdicts = await verifyEvidence(task, owner, scoringSignal, checks).catch(error => {
          if (error instanceof CareerError && error.code === 'invalid_output') return new Map(checks.map(check => [check.id, '复核结果格式无效']))
          throw error
        })
        for (const [id, { requirementId, partial }] of gated) {
          const issue = verdicts.get(id)
          if (!issue) {
            verdicts.delete(requirementId)
          } else if (issue === missingEvidenceReview) {
            verdicts.set(requirementId, issue)
          } else if (!verdicts.has(requirementId)) {
            verified.set(requirementId, { ...partial, reason: partial.reason + ' ' + issue })
          }
          verdicts.delete(id)
        }
        for (const [id, reason] of verdicts) {
          verified.get(id)?.evidence.forEach(citation => quotedBlockIds.add(citation.blockId))
          verified.delete(id)
          issues.push({ requirementId: id, reason })
        }
        pending = pending.filter(item => !verified.has(item.id))
        if (pending.length) correction = { issues, snippets: repairSnippets(task, pending, available, quotedBlockIds) }
      }
      return pending.length ? undefined : verified
    }

    const directionRows: CareerRequirement[] = dimensions.map(item => {
      const saved = rating?.assessments.find(row => row.id === item.id)
      const empty: CareerAssessment = { status: 'NOT_SHOWN', evidence: [], reason: '待核对简历依据' }
      return { id: item.id, label: item.evidence, weight: item.weight, category: 'EXPERIENCE', priority: 'REQUIRED', jdEvidence: '',
        before: saved?.before ?? empty, after: saved?.after ?? empty }
    })
    let rows = direction ? directionRows : task.requirements
    const previous = direction ? rating?.current : task.score
    let verified: Map<string, CareerAssessment> | undefined
    try {
      if (direction && !rating) {
        const baseline = await Promise.race([rate(rows, task.originalResume, false), interrupted])
        if (baseline) {
          rows = rows.map(item => ({ ...item, before: baseline.get(item.id)!, after: baseline.get(item.id)! }))
          verified = task.resumeVersion ? await Promise.race([rate(rows, task.currentResume, true), interrupted]) : baseline
        }
      } else {
        verified = await Promise.race([rate(rows, task.currentResume, true), interrupted])
      }
    } catch (error) {
      signal.throwIfAborted()
      if (!deadline.aborted && !(error instanceof CareerError && ['provider', 'invalid_output'].includes(error.code))) throw error
    }
    if (!verified) { task.reassessment = 'pending'; return }

    const assessed = rows.map(item => ({ ...item, after: verified.get(item.id)! }))
    const score = careerScore(assessed)
    if (task.general) {
      if (refreshGuidance) {
        task.general.direction = direction
        task.roleRules = directionRules
      }
      task.general.directionRating = { version: 4, resumeVersion: task.resumeVersion,
        original: careerScore(assessed.map(item => ({ ...item, after: item.before }))), current: score, assessments: assessed }
    } else {
      task.requirements = assessed
      task.score = score
      task.scoredResumeVersion = task.resumeVersion
    }
    if (direction && task.reassessment === 'pending') {
      recordDirectionScore(task, evaluatedVersion ?? 0, previous?.value ?? careerScore(rows).value, rows)
    }
    if (direction && !rating) delete task.scoreFeedback
    if (task.resumeVersion && task.reassessment === 'pending' && (!direction || rating)) {
      const gained = assessed.filter((item, index) => assessmentRank[item.after.status] > assessmentRank[rows[index].after.status])
      task.scoreFeedback = { delta: score.value - (previous?.value ?? careerScore(rows).value),
        gained: gained.map(item => ({ label: item.label, reason: item.after.reason })) }
    }
    task.reassessment = 'current'
    updateFinalAssessment(task)
    // A confirmed fact-gap draft can satisfy a requirement that advance selected using the previous assessment.
    // Independent fact gaps and pending drafts still require their own user response/confirmation.
    const currentRequirement = task.question && (!task.question.kind || task.question.kind === 'requirement')
      ? task.requirements.find(requirement => requirement.id === task.question!.requirementId) : undefined
    if (currentRequirement?.after.status === 'MATCHED' && !task.drafts.some(draft => draft.status === 'pending')) {
      advance(task, currentRequirement.id)
      addMessage(task, 'assistant', `已确认的内容现在能够支持“${currentRequirement.label}”，这一项不用再重复回答。\n\n` + (task.question?.text || endOfReview(task)))
    }
  })
  mutate('learning', (task, _owner, req) => {
    const input = parse(mutationSchema.extend({ learningId: text(200) }), req.body)
    const learning = task.learning.find(item => item.id === input.learningId) || fail('学习练习不存在')
    if (learning.fileId) return
    const fileId = randomUUID()
    learning.fileId = fileId
    return previous => {
      const workspace = previous || { files: [], openTabs: [], activeTabId: null, expandedFolderIds: [], activePlan: null, mentorId: null }
      validateWorkspace(workspace)
      const folderId = 'folder-career-practice'
      const folder = workspace.files.find((file: any) => file.id === folderId)
      if (folder && folder.type !== 'folder') fail('练习目录编号已被文件占用，请先整理工作区')
      if (!folder) workspace.files.push({ id: folderId, type: 'folder', name: '职业成长练习', parentId: null, order: workspace.files.length })
      workspace.files.push({ id: fileId, type: 'file', name: learning.title.slice(0, 60), parentId: folderId, order: workspace.files.length, content: `# ${learning.title}\n\n${learning.exercise}\n\n[返回职业访谈](/agent-learning/chat?careerTask=${encodeURIComponent(task.id)})`, metadata: { sourceType: 'career', sourceId: task.id, createdAt: now(), updatedAt: now() } })
      return workspace
    }
  })
  return { router, handleCall: runtime.handleCall, isActive: (owner: string, taskId: string) => active.has(owner + ':' + taskId) }
}
