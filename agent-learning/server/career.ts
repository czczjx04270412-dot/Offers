import { createHash, randomUUID } from 'node:crypto'
import { aborted } from 'node:util'
import express, { type Request, type Response } from 'express'
import { z } from 'zod'
import { validateWorkspace } from './growthWorkspace'
import type { LearningStorage } from './storage'
import { invokeCareerModel, type InvokeCareer, type InvokeCareerParams } from './careerModel'
import { createCareerRuntime, type CareerMutation } from './careerRuntime'
import { CareerError, logCareerError, type CareerErrorCode } from './careerErrors'
import { MetricClarification, readCareerStart, readCareerTurn } from './careerReply'
import { careerExperienceIssue, onlyExperienceDenials } from './careerExperience'
import { closingPrompt } from './careerCompatibility'
import { advance, careerInterviewContext, nextQuestion, prdContribution, prdDocument, topicOf } from './careerTopic'
import { readDirectionPlan, readDirectionSuggestions, resumeDirections, stageGeneralReview } from './careerGeneral'
import { resolveProviderConfig, getModelByMode } from './utils/aiProvider'
import type { CareerAssessment, CareerFactGap, CareerMessage, CareerRequirement, CareerResume, CareerRoleRule, CareerScore, CareerTarget, CareerTask, LoadCareerGuidance } from './career-types'

const text = (max = 10000) => z.string().trim().min(1).max(max)
const assessmentSchema = z.object({ status: z.enum(['MATCHED', 'PARTIAL', 'NOT_SHOWN', 'MISMATCH']), reason: text(2000), evidence: z.array(z.object({ blockId: text(200), quote: text(10000) })).max(8) })
const reassessmentEnvelope = z.object({ assessments: z.array(z.unknown()) })
const reassessmentRow = z.object({ requirementId: text(200), assessment: z.unknown() })
const verdictSchema = z.object({ verdicts: z.array(z.object({ id: text(200), accepted: z.boolean(), reason: text(800) })) })
type EvidenceCheck = { id: string; kind: 'question' | 'claim' | 'match'; goal: string; text: string; evidence: string[]; asked?: string[] }
const requirementSchema = z.object({ id: text(200), label: text(1000), category: z.enum(['HARD', 'SKILL', 'EXPERIENCE', 'SOFT']), priority: z.enum(['REQUIRED', 'PREFERRED']), jdEvidence: text(10000), before: assessmentSchema, after: z.unknown().optional() })
const targetSchema = z.object({ blockId: text(200), section: z.enum(['education', 'experience', 'projects', 'skills', 'selfEvaluation', 'custom']), itemId: text(200).optional(), customSectionId: text(200).optional(), text: z.string().max(50000) })
const mutationSchema = z.object({ revision: z.number().int().nonnegative(), requestId: text(100) })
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

interface ScoreRepair {
  requirements: CareerRequirement[]
  correction: {
    issues: { requirementId: string; reason: string }[]
    snippets: { blockId: string; quote: string; newlyConfirmed: boolean }[]
  }
}
function isNewConfirmedQuote(task: CareerTask, blockId: string, quote: string) {
  return task.changes.some(change => change.blockId === blockId && change.evidence.length > 0 && change.after.includes(quote) && !change.before.includes(quote))
}
function reassessmentIssue(task: CareerTask, requirement: CareerRequirement, assessment: CareerAssessment, available: ReturnType<typeof blocks>) {
  const issue = evidenceIssue(assessment, available)
  if (issue) return issue
  if (requirement.category === 'HARD' && requirement.priority === 'REQUIRED' && requirement.before.status === 'MISMATCH' && assessment.status !== 'MISMATCH') return '硬性不符不能通过润色消除'
  if (task.jobFocused && assessment.status === 'MATCHED' && /(?:撰写|编写|修改|起草|产出|write|author)/iu.test(requirement.jdEvidence)
    && prdDocument.test(requirement.label) && !assessment.evidence.some(item => prdContribution(item.quote))) return 'PRD 匹配需引用实际撰写或修改的依据'
  const rank = { MATCHED: 2, PARTIAL: 1, NOT_SHOWN: 0, MISMATCH: 0 }
  if (rank[assessment.status] > Math.max(rank[requirement.before.status], rank[requirement.after.status]) && !assessment.evidence.some(item => isNewConfirmedQuote(task, item.blockId, item.quote))) return '新增匹配判断缺少新确认的经历依据'
}
function repairSnippets(task: CareerTask, requirements: CareerRequirement[], available: ReturnType<typeof blocks>, quotedBlockIds: Set<string>) {
  const snippets: ScoreRepair['correction']['snippets'] = []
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
    const weight = item.priority === 'REQUIRED' ? 2 : 1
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
const { compactCareerResume, formatEvidenceText } = require('@knowvia/ai-resume-optimization/selection') as typeof import('../../ai-resume-optimization/src/lib/resume-selection.mjs')
function updateFinalAssessment(task: CareerTask) {
  if (!task.finalResume || task.general) return
  const available = blocks({ ...task, currentResume: task.finalResume })
  const formatted = new Map(available.map(block => [block.blockId, [block.title, block.subtitle, block.dateRange, block.body]
    .filter((field): field is string => !!field).map(formatEvidenceText)]))
  const survives = (item: CareerAssessment['evidence'][number]) => {
    const needle = formatEvidenceText(item.quote)
    return !!needle && formatted.get(item.blockId)?.some(field => field.includes(needle))
  }
  const requirements: CareerRequirement[] = task.requirements.map(row => {
    const evidence = row.after.evidence.filter(survives)
    if (evidence.length === row.after.evidence.length) return row
    if (row.after.status === row.before.status && row.before.evidence.length && row.before.evidence.every(survives)) {
      return { ...row, after: row.before }
    }
    // Title-only citations do not independently demonstrate work or skills.
    const substantive = evidence.filter(item => {
      const block = available.find(row => row.blockId === item.blockId)
      return block?.body && formatEvidenceText(block.body).includes(formatEvidenceText(item.quote))
    })
    return { ...row, after: substantive.length && ['MATCHED', 'PARTIAL'].includes(row.after.status)
      ? { status: 'PARTIAL', evidence: substantive, reason: '下载稿保留了部分相关依据。' }
      : { status: 'NOT_SHOWN', evidence: [], reason: '下载稿未保留足够的岗位依据。' } }
  })
  task.finalAssessment = { requirements, score: careerScore(requirements) }
}
function finalize(task: CareerTask, budget?: number) {
  if (task.drafts.some(draft => draft.status === 'pending')) fail('请先确认当前草稿，再生成最新简历', 409, 'user_action')
  if (task.status !== 'closing' || task.question) fail('请先完成或跳过当前问题，再结束补充', 409, 'user_action')
  task.finalResume = compactCareerResume(task, task.currentResume, budget)
  task.finalSelectionVersion = 2
  task.finalBudget = budget
  task.finalResumeVersion = task.resumeVersion
  task.finalizedAt = now()
  updateFinalAssessment(task)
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
  const snapshot = z.object({ resume: z.unknown(), document: z.unknown(), targets: z.array(targetSchema).min(1).max(200) })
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
    return { id: randomUUID(), revision: 0, resumeVersion: 0, sourceKey: hash([resume, 'general-resume-v1']),
      title: (typeof resume.title === 'string' && resume.title.trim().slice(0, 100)) || '通用简历优化',
      createdAt: timestamp, updatedAt: timestamp, status: 'interviewing', originalResume: clone(resume), currentResume: clone(resume),
      document, targets, jobDescription: '', requirements: [], originalScore: score, score, reassessment: 'current',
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
  const source = input.guidedAgenda ? [resume, originalResume, input.jobDescription, 'guided-v1'] : input.jobFocused ? [resume, input.jobDescription, 'role-first-v1'] : [resume, input.jobDescription]
  const task: CareerTask = { id: randomUUID(), revision: 0, resumeVersion: 0, sourceKey: hash(source), title: input.jobDescription.split('\n')[0].slice(0, 60), createdAt: timestamp, updatedAt: timestamp, status: 'interviewing', originalResume: clone(originalResume), currentResume: clone(resume), document, targets, jobDescription: input.jobDescription, requirements, originalScore, score: careerScore(requirements), reassessment: 'current', messages: [], question: null, facts: [], drafts: [], changes: [], learning: [], completedRequirementIds: [], skippedRequirementIds: [], factGaps: normalizeFactGaps(input, targets), ...(input.jobFocused ? { jobFocused: true } : {}), ...(input.guidedAgenda ? { guidedAgenda: true } : {}) }
  return task
}

export function createCareerRouter(storage: LearningStorage, modelOf: (owner: string) => { provider: string; model?: string; apiKey: string } | undefined, invokeCareer: InvokeCareer = invokeCareerModel, loadRoleRules?: (jd: string) => Promise<CareerRoleRule[]>, loadGuidance?: LoadCareerGuidance) {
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
      if (!found && candidate.jobFocused && loadRoleRules) candidate.roleRules = await loadRoleRules(candidate.jobDescription)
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
    options: { context?: Record<string, unknown>; verification?: EvidenceCheck[]; scoreRepair?: ScoreRepair; correction?: Record<string, unknown>; onContent?: (text: string) => void } = {}) {
    signal.throwIfAborted()
    const config = modelOf(owner)
    const provider = config && resolveProviderConfig(config.provider)
    if (!config || !provider) return fail('请先在学习助手中配置模型密钥', 409, 'configuration')
    const context = options.context ?? (options.verification ? { checks: options.verification } : options.scoreRepair ? { ...options.scoreRepair } : phase === 'reassess'
      ? { jobDescription: task.jobDescription, requirements: task.requirements, originalScore: task.originalScore, score: task.score, blocks: blocks(task),
        changes: task.changes.map(({ blockId, draftId, evidence }) => ({ blockId, draftId, evidence })) }
      : careerInterviewContext(task, blocks(task)))
    try {
      return await invokeCareer({ config: { provider, apiKey: config.apiKey, modelName: mode === 1 ? getModelByMode(provider, mode) : config.model || getModelByMode(provider, mode) }, mode, phase,
        context: options.correction ? { ...context, correction: options.correction } : context, signal, onContent: options.onContent })
    } catch (error) {
      if (signal.aborted) throw new CareerError(502, '生成已停止', 'stopped')
      if (phase === 'reassess' && error instanceof SyntaxError) return null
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
      return [[check.id, results.length === 1 ? results[0].reason : '缺少该项核对结果'] as const]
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
  const reviewBlocks = (task: CareerTask) => {
    const eligible = new Set(task.targets.filter(target => ['projects', 'experience', 'custom', 'selfEvaluation'].includes(target.section)).map(target => target.blockId))
    return blocks(task).filter(block => eligible.has(block.blockId))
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
      if (!review || review.question || review.rewrite) break
      kept.push(review.label)
      advance(task, task.question.requirementId)
    }
    stageGeneralReview(task)
    return kept.length ? `已核对${kept.map(label => `「${label}」`).join('、')}，沿用原文。\n\n` : ''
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
        const raw = await model(task, owner, 'recommend_direction', signal, input.mode ?? 0, { context })
        suggestions = readDirectionSuggestions(raw, available)
        if (!suggestions) fail('求职方向建议暂未生成，请重试', 502, 'invalid_output')
      }
      task.general.suggestions = suggestions ?? []
      task.startedAt = now()
      const message = task.general.suggestions.length ? '我根据简历中的经历整理了主投和备选方向。你可以选最想投的方向，我会按你的选择逐段优化。'
        : '你可以先选最想投的方向，我会按你的选择逐段梳理简历。'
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
    const questionText = '\n\n' + (task.question?.text || closingPrompt)
    runtime.publishContent(signal, questionText)
    addMessage(task, 'assistant', result.reflection + questionText)
  })
  mutate('direction', async (task, owner, req, signal) => {
    const input = parse(mutationSchema.extend({ directionId: text(100), mode: modeSchema }), req.body)
    if (!task.general || !task.startedAt || task.general.direction) fail('请在通用简历优化中选择方向', 409, 'user_action')
    const direction = resumeDirections.find(item => item.id === input.directionId) || fail('请选择一个求职方向', 400, 'user_action')
    runtime.beforeModel(task, signal)
    const knowledge = await loadGuidance?.(direction)
    if (!knowledge?.ruleCards.length || !knowledge.guidance.length) fail('岗位方向规则暂时无法读取，请重试', 503, 'provider')
    task.general.direction = { id: direction.id, label: direction.label, guidance: knowledge.guidance }
    task.roleRules = knowledge.ruleCards
    const available = reviewBlocks(task)
    const summaryIds = new Set(task.targets.filter(target => target.section === 'selfEvaluation').map(target => target.blockId))
    const limit = Math.min(4000, Math.floor(55000 / Math.max(1, available.length)))
    const context = { direction: task.general.direction, roleRules: task.roleRules,
      blocks: available.map(block => ({ ...block, body: block.body.slice(0, limit), ...(summaryIds.has(block.blockId) && { section: '个人优势' }) })) }
    const raw = available.length ? await model(task, owner, 'plan_direction', signal, input.mode ?? 0, { context }) : { reviews: [] }
    const gaps = readDirectionPlan(raw, available, summaryIds)
    if (!gaps) return fail('经历优化顺序暂未生成，请重试', 502, 'invalid_output')
    const checks: EvidenceCheck[] = []
    for (const gap of gaps) {
      const review = gap.generalReview!
      const goal = `按「${direction.label}」优化「${review.label}」：${gap.description}`
      if (review.rewrite && review.evidence) checks.push({ id: gap.id, kind: 'claim', goal, text: review.rewrite,
        evidence: review.evidence.map(item => item.quote) })
      if (review.question) checks.push({ id: gap.id, kind: 'question', goal, text: review.question,
        evidence: [context.blocks.find(block => block.blockId === gap.relatedBlockId)?.body || ''] })
    }
    const issues = await verifyEvidence(task, owner, signal, checks)
    task.factGaps = gaps.map(gap => issues.has(gap.id) ? { ...gap, generalReview: { label: gap.generalReview!.label } } : gap)
    addMessage(task, 'user', `按「${direction.label}」优化简历。`)
    const kept = advanceTopic(task)
    const message = `接下来按「${direction.label}」优化。` + '\n\n' + kept + (task.question?.text || closingPrompt)
    runtime.publishContent(signal, message)
    addMessage(task, 'assistant', message)
  })
  mutate('finish', (task, _owner, req) => {
    const input = parse(mutationSchema.extend({ budget: z.union([z.literal(2400), z.literal(1800), z.literal(1300), z.literal(900)]).optional() }), req.body)
    if (task.general && !task.general.direction) fail('请先选择求职方向', 409, 'user_action')
    if (task.status === 'completed' && task.finalizedAt && task.finalResumeVersion === task.resumeVersion && !task.drafts.some(draft => draft.status === 'pending')) {
      if (task.finalSelectionVersion !== 2 || input.budget !== undefined && task.finalBudget !== input.budget) {
        task.finalResume = compactCareerResume(task, task.currentResume, input.budget)
        task.finalBudget = input.budget
        task.finalSelectionVersion = 2
      }
      updateFinalAssessment(task)
      return
    }
    if (task.guidedAgenda && task.question && !task.drafts.some(draft => draft.status === 'pending')) {
      const remaining = task.factGaps.filter(gap => !task.completedRequirementIds.includes(gap.id)).map(gap => gap.id)
      if (task.question.kind === 'requirement') remaining.push(task.question.requirementId)
      task.skippedRequirementIds = [...new Set([...task.skippedRequirementIds, ...remaining])]
      task.completedRequirementIds = [...new Set([...task.completedRequirementIds, ...remaining])]
      task.question = null
      task.status = 'closing'
    }
    finalize(task)
    addMessage(task, 'user', '没有补充了，请生成最新简历。', 'finish')
    addMessage(task, 'assistant', '已整理你确认的内容，最新简历已生成，可以直接下载。')
  })
  mutate('turn', async (task, owner, req, signal) => {
    const input = parse(mutationSchema.extend({ action: z.enum(['answer', 'hint', 'skip', 'no_experience', 'revisit']), answer: z.string().max(20000).optional(), requirementId: text(200).optional(), mode: modeSchema }), req.body)
    if (task.general && !task.general.direction) fail('请先选择求职方向', 409, 'user_action')
    if (task.general && input.action === 'skip') task.drafts = task.drafts.filter(draft => draft.status !== 'pending')
    if (task.drafts.some(draft => draft.status === 'pending') &&
      (input.action !== 'answer' || /^(?:没有了|没了|结束|生成简历)[。！!\s]*$/u.test(input.answer?.trim() || ''))) {
      fail('请先确认当前草稿，再继续访谈', 409, 'user_action')
    }
    if (!task.startedAt) fail('请先完成简历初步分析，再继续回答', 409, 'user_action')
    task.skippedRequirementIds ||= []
    if (input.action === 'revisit') {
      if (!input.requirementId || !(task.skippedRequirementIds.includes(input.requirementId) || task.learning.some(item => item.requirementId === input.requirementId) ||
        task.guidedAgenda && task.requirements.some(item => item.id === input.requirementId && item.after.status !== 'MATCHED'))) fail('请选择可继续补充的问题', 400, 'user_action')
      const requirement = topicOf(task, input.requirementId)
      if (!requirement || requirement.hardMismatch) fail('硬性条件差距不能通过经历润色消除', 400, 'user_action')
      task.completedRequirementIds = task.completedRequirementIds.filter(id => id !== input.requirementId)
      task.skippedRequirementIds = task.skippedRequirementIds.filter(id => id !== input.requirementId)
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
      addMessage(task, 'assistant', response + '\n\n' + kept + (task.question?.text || closingPrompt))
      return
    }
    const answer = input.answer?.trim() || fail('请先写下你的回答', 400, 'user_action')
    const user = addMessage(task, 'user', answer, 'answer')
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
      ['unverified_claim', 'unverified_number', 'topic_mismatch', 'invalid_output', 'draft_block'].includes(error.code)
  }

  async function reviewAnswer(task: CareerTask, owner: string, signal: AbortSignal, mode: 0 | 1, user: CareerMessage, closing: boolean, initialIssue?: string) {
    const question = task.question!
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
    const answers = careerInterviewContext(task, []).messages
    let reply: ReturnType<typeof readCareerTurn>
    const normalizedQuestion = (text: string) => text.normalize('NFKC').replace(/[\s\p{P}]/gu, '').toLowerCase()
    const repeated = (text: string) => (task.jobFocused || task.guidedAgenda) &&
      (normalizedQuestion(text) === normalizedQuestion(question.text) || task.messages.some(message =>
        message.role === 'assistant' && message.topicId === question.requirementId && normalizedQuestion(message.content).endsWith(normalizedQuestion(text))))
    const defer = () => {
      if (question.kind !== 'supplement') task.skippedRequirementIds = [...new Set([...task.skippedRequirementIds, question.requirementId])]
      const kept = advanceTopic(task, question.requirementId)
      const message = '你的回答已经保留。暂时无法核对的细节先放在一边，之后可以回来补充。\n\n' + kept + (task.question?.text || closingPrompt)
      runtime.publishContent(signal, '\n\n' + message)
      addMessage(task, 'assistant', message)
    }
    const clarify = (prompt: string) => {
      replacePendingDraft()
      if (closing) invalidateFinal(task)
      if (repeated(prompt) || task.general && question.generalFollowup) { defer(); return }
      task.status = 'interviewing'
      task.question = { ...question, text: prompt, ...(task.general && { generalFollowup: true }) }
      runtime.publishContent(signal, '\n\n' + prompt)
      addMessage(task, 'assistant', prompt)
    }
    try {
      reply = await interview(task, owner, closing ? 'closing' : 'turn', signal, mode,
        async raw => {
          const candidate = readCareerTurn(raw, task, question, user, closing, answers, readBody)
          if (candidate.clarification) return candidate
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
            if (added.length) checks.push({ id: 'draft', kind: 'claim', goal, text: added.join('\n'),
              evidence: [original, ...cited.flatMap(fact => fact.evidence.map(source => answers.find(answer => answer.id === source.turnId)?.content || source.quote))],
            })
          }
          const followup = candidate.result.question
          if (followup && !repeated(followup.text)) checks.push({ id: 'question', kind: 'question', goal, text: followup.text,
            asked: [question.text, ...task.messages.filter(message => message.topicId === question.requirementId && message.role === 'assistant' && !message.partial).slice(-4).map(message => message.content)],
            evidence: [...(task.general && question.blockId ? [readBody(question.blockId) || ''] : []), ...answers.slice(-8).map(answer => answer.content)] })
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
      if (repeated(result.question.text) || task.general && question.generalFollowup) {
        for (const fact of facts) if (!task.facts.some(existing => existing.id === fact.id)) task.facts.push(fact)
        defer()
        return
      }
      task.question = { ...question, ...result.question, scopeVersion: 'active-topic-v1', ...(task.general && { generalFollowup: true }) }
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
    const questionText = result.decision === 'followup' && result.question ? '\n\n' + result.question.text : result.decision === 'no_experience' ? '\n\n' + kept + (task.question?.text || closingPrompt) : ''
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
    task.reassessment = task.general ? 'current' : 'pending'
    const kept = advanceTopic(task, draft.requirementId)
    const receipt = task.general ? '已保存这段表述。' : '这段内容已按你的确认保存。岗位匹配仍以之前的依据为准，重新评估后才更新。'
    addMessage(task, 'assistant', receipt + '\n\n' + kept + (task.question?.text || closingPrompt))
  })
  mutate('reassess', async (task, owner, req, signal) => {
    if (task.general) fail('通用简历按已选方向优化', 409, 'user_action')
    const input = parse(mutationSchema.extend({ mode: modeSchema }), req.body)
    runtime.beforeModel(task, signal)
    // Reserve time to commit pending status before the chat operation's 90s limit.
    const deadline = AbortSignal.timeout(75_000)
    const scoringSignal = AbortSignal.any([signal, deadline])
    const interrupted = aborted(scoringSignal, task).then(() => { throw scoringSignal.reason })
    const available = blocks(task)
    const verified = new Map<string, CareerAssessment>()
    let repair: ScoreRepair | undefined
    for (let attempt = 0; attempt < 3; attempt++) {
      let raw: unknown
      try {
        raw = await Promise.race([model(task, owner, 'reassess', scoringSignal, input.mode ?? 0, { scoreRepair: repair }), interrupted])
      } catch (error) {
        signal.throwIfAborted()
        if (!deadline.aborted && !(error instanceof CareerError && error.code === 'provider')) throw error
        task.reassessment = 'pending'
        return
      }
      const parsed = reassessmentEnvelope.safeParse(raw)
      const rows = (parsed.success ? parsed.data.assessments : []).flatMap(row => {
        const entry = reassessmentRow.safeParse(row)
        return entry.success ? [entry.data] : []
      })
      const issues: ScoreRepair['correction']['issues'] = []
      const quotedBlockIds = new Set<string>()
      for (const requirement of repair?.requirements || task.requirements) {
        const entries = rows.filter(item => item.requirementId === requirement.id)
        const rating = assessmentSchema.safeParse(entries.length === 1 ? entries[0].assessment : null)
        if (!rating.success) {
          issues.push({ requirementId: requirement.id, reason: '请为此岗位要求提供唯一且完整的 assessment。' })
          continue
        }
        const next = rating.data
        const issue = reassessmentIssue(task, requirement, next, available)
        if (issue) {
          issues.push({ requirementId: requirement.id, reason: issue })
          for (const evidence of next.evidence) quotedBlockIds.add(evidence.blockId)
        } else verified.set(requirement.id, next)
      }
      const checks: EvidenceCheck[] = (repair?.requirements || task.requirements).flatMap(requirement => {
        const next = verified.get(requirement.id)
        if (!next || next.status === 'NOT_SHOWN') return []
        return [{ id: requirement.id, kind: 'match', goal: requirement.label + '\n' + requirement.jdEvidence,
          text: next.status + ' ' + next.reason, evidence: next.evidence.map(item => item.quote) }]
      })
      let verdicts: Map<string, string>
      try {
        verdicts = await Promise.race([verifyEvidence(task, owner, scoringSignal, checks), interrupted])
      } catch (error) {
        signal.throwIfAborted()
        if (!deadline.aborted && !(error instanceof CareerError && ['provider', 'invalid_output'].includes(error.code))) throw error
        task.reassessment = 'pending'
        return
      }
      for (const [id, reason] of verdicts) {
        verified.get(id)?.evidence.forEach(item => quotedBlockIds.add(item.blockId))
        verified.delete(id)
        issues.push({ requirementId: id, reason })
      }
      if (!issues.length) break
      if (attempt === 2) {
        task.reassessment = 'pending'
        return
      }
      const requirements = task.requirements.filter(item => !verified.has(item.id))
      repair = { requirements, correction: { issues, snippets: repairSnippets(task, requirements, available, quotedBlockIds) } }
    }
    for (const requirement of task.requirements) requirement.after = verified.get(requirement.id)!
    task.score = careerScore(task.requirements)
    task.reassessment = 'current'
    updateFinalAssessment(task)
    // A confirmed fact-gap draft can satisfy a requirement that advance selected using the previous assessment.
    // Independent fact gaps and pending drafts still require their own user response/confirmation.
    const currentRequirement = task.question && (!task.question.kind || task.question.kind === 'requirement')
      ? task.requirements.find(requirement => requirement.id === task.question!.requirementId) : undefined
    if (currentRequirement?.after.status === 'MATCHED' && !task.drafts.some(draft => draft.status === 'pending')) {
      advance(task, currentRequirement.id)
      addMessage(task, 'assistant', `已确认的内容现在能够支持“${currentRequirement.label}”，这一项不用再重复回答。\n\n` + (task.question?.text || closingPrompt))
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
