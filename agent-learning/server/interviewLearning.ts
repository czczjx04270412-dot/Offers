import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import express from 'express'
import Ajv2020 from 'ajv/dist/2020'
import { z } from 'zod'
import { GrowthRequestError } from './growthWorkspace'
import type { LearningStorage } from './storage'
import { interviewSteps, interviewStepOpening } from './interviewGuide'
import { interviewCoachOpening, nextInterviewIssue } from './interviewCoach'

const importSchema = z.object({
  sessionId: z.string().regex(/^sess_[a-f0-9]{32}$/),
  revision: z.string().min(1).max(160),
  taskId: z.string().min(1).max(160).optional(),
}).strict()
type ImportRequest = z.infer<typeof importSchema>
type LearningCategory = 'knowledge' | 'application' | 'expression' | 'needs_diagnosis'
export interface InterviewTask {
  id: string
  topic: string
  category: LearningCategory
  priority: 'high' | 'medium'
  observations: { evidence_id: string; quote: string | null; reason: string; suggestion: string }[]
  confidence: 'high' | 'medium' | 'low'
  basis: 'question_review' | 'legacy_score'
  evidence_ids: string[]
  learning_goals: string[]
  diagnostic_questions: string[]
  exercises: string[]
  success_criteria: string[]
}
interface InterviewEvidence {
  question_id: string
  competency: string
  id: string
  recorded_question: string | null
  planned_question: string
  answer: string
  turn_indices: number[]
}
export interface InterviewHandoff {
  selected_task_id: string | null
  source: { session_id: string; report_revision: string; created_at?: string | null }
  context: { role: string; company: string; job_description?: string; requirements: string[]; assessment_limits: string[] }
  coverage: { planned: number; answered: number }
  report?: {
    planned_questions: unknown[]
    scorecard: {
      summary: string
      overall_score: number
      competency_scores: { competency: string; score: number }[]
      strengths: string[]
      weaknesses: string[]
      model_answers: { question_id: string; answer: string }[]
      next_steps: string[]
    }
  }
  tasks: InterviewTask[]
  evidence: InterviewEvidence[]
  transcript: { source_index: number; question_id?: string | null; role: 'assistant' | 'user'; text: string }[]
}
export type InterviewSource = (input: ImportRequest, authCookies: string) => Promise<unknown>

const MAX_SNAPSHOT_BYTES = 6 * 1024 * 1024
const handoffContract = resolve(__dirname, '../../../ai-mock-interview/docs/contracts/interview-learning-v1.schema.json')
let validateHandoff: ReturnType<Ajv2020['compile']> | undefined

export const loadInterviewSource: InterviewSource = async (input, authCookies) => {
  const url = new URL(`http://127.0.0.1:3001/mock-interview/api/session/${input.sessionId}/learning`)
  url.searchParams.set('verified', '1')
  url.searchParams.set('revision', input.revision)
  if (input.taskId) url.searchParams.set('task', input.taskId)
  let response: Response
  try {
    response = await fetch(url, {
      cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(20_000),
      headers: authCookies ? { Cookie: authCookies } : undefined,
    })
  } catch {
    throw new GrowthRequestError(503, '暂时无法读取面试复盘，请稍后重试。')
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    const messages: Record<number, string> = {
      401: '请先登录模拟面试，再前往学习。',
      403: '当前环境未开放面试学习接入。',
      404: '找不到可访问的面试记录或学习任务。',
      409: '复盘版本已更新，请刷新复盘后再前往学习。',
      502: '面试复盘资料格式不完整，请刷新复盘后重试。',
    }
    throw new GrowthRequestError(messages[response.status] ? response.status : 503,
      messages[response.status] || '暂时无法读取面试复盘，请稍后重试。')
  }
  const reader = response.body?.getReader()
  if (!reader) throw new GrowthRequestError(502, '面试复盘资料为空，请刷新复盘后重试。')
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) break
      size += chunk.value.byteLength
      if (size > MAX_SNAPSHOT_BYTES) throw new GrowthRequestError(413, '面试复盘资料过大，暂时无法导入。')
      chunks.push(chunk.value)
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch (error) {
    if (error instanceof GrowthRequestError) throw error
    throw new GrowthRequestError(502, '面试复盘资料无法读取，请刷新复盘后重试。')
  } finally {
    await reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}

function selectSnapshot(value: unknown, request: ImportRequest): { snapshot: InterviewHandoff; task?: InterviewTask } {
  validateHandoff ??= new Ajv2020().compile(JSON.parse(readFileSync(handoffContract, 'utf8')))
  if (!validateHandoff(value)) throw new GrowthRequestError(502, '面试复盘资料不符合学习交接格式。')
  const snapshot = value as InterviewHandoff
  if (snapshot.source.session_id !== request.sessionId || snapshot.source.report_revision !== request.revision
    || snapshot.selected_task_id !== (request.taskId ?? null)) throw new GrowthRequestError(409, '复盘版本或学习任务已更新，请刷新后重试。')
  if (!request.taskId && !snapshot.report) throw new GrowthRequestError(502, '整场面试复盘资料不完整。')
  const selected = snapshot.tasks.filter(task => task.id === request.taskId)
  const evidence = new Set(snapshot.evidence.map(item => item.id))
  const tasks = request.taskId ? selected : snapshot.tasks
  if ((request.taskId && selected.length !== 1) || evidence.size !== snapshot.evidence.length
    || tasks.some(task => task.evidence_ids.some(id => !evidence.has(id)))) {
    throw new GrowthRequestError(502, '学习任务的原问答依据不完整。')
  }
  return { snapshot, task: selected[0] }
}

function interviewTitle({ source, context }: InterviewHandoff) {
  const role = Array.from(context.role.trim()).slice(0, 48).join('') || '模拟面试'
  const company = Array.from(context.company.trim()).slice(0, 25).join('')
  const date = source.created_at ? new Date(source.created_at) : null
  const time = date && Number.isFinite(date.getTime()) ? new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(date) : ''
  return [role, company, time].filter(Boolean).join(' · ')
}

export function createInterviewLearningRouter(storage: LearningStorage, loadSource: InterviewSource = loadInterviewSource, ensureIdle: (uuid: string) => void) {
  const router = express.Router()
  router.post('/import', async (req, res, next) => {
    try {
      if (!req.get('origin')) throw new GrowthRequestError(403, '请从模拟面试复盘页前往学习。')
      const input = importSchema.safeParse(req.body)
      if (!input.success) throw new GrowthRequestError(400, '面试任务参数无效，请刷新复盘后重试。')
      // The receiving cookie stays in Agent Learning. Only source auth cookies
      // are forwarded to the fixed interview service, never to a model.
      const authCookies = (req.get('cookie') || '').split(';').map(part => part.trim())
        .filter(part => /^sb-[\w-]+-auth-token(?:\.\d+)?=/.test(part)).join('; ')
      const { snapshot, task } = selectSnapshot(await loadSource(input.data, authCookies), input.data)
      if (res.destroyed) return
      const title = task?.topic.trim() || interviewTitle(snapshot)
      const skillId = task ? 'interview-' + (task.category === 'needs_diagnosis' ? 'diagnosis' : task.category) : 'interview-review'
      const opening = interviewStepOpening(interviewSteps(snapshot)[0])
      const { sessionUuid, reused } = storage.saveInterviewLearning(res.locals.owner, snapshot, title, skillId, opening, ensureIdle)
      res.status(reused ? 200 : 201).json({ data: { sessionUuid, reused, path: `/agent-learning/chat/${sessionUuid}` } })
    } catch (error) { next(error) }
  })
  router.post('/:uuid/advance', (req, res) => {
    const session = storage.session(res.locals.owner, req.params.uuid)
    if (!session || session.scene_type !== 'interview-learning') throw new GrowthRequestError(404, '面试学习会话不存在。')
    ensureIdle(session.uuid)
    const guide = storage.interviewLearning(res.locals.owner, session.uuid)
    if (!guide) throw new GrowthRequestError(404, '面试学习资料不存在。')
    const steps = guide.coach?.issues ?? interviewSteps(guide.snapshot)
    const step = steps[guide.stepIndex]
    if (!step || req.body?.stepId !== step.id || req.body?.startId !== guide.startId) {
      throw new GrowthRequestError(409, '学习进度已更新，请查看当前步骤。')
    }
    if (!guide.feedbackId || req.body.feedbackId !== guide.feedbackId || (guide.coach && guide.coach.stage !== 'ready')) {
      throw new GrowthRequestError(409, '先完成本步的小练习，收到反馈后再继续。')
    }
    const nextIndex = guide.stepIndex + 1
    const coach = guide.coach && nextInterviewIssue(guide.coach, nextIndex)
    const opening = coach ? interviewCoachOpening(coach.issues[nextIndex], guide.snapshot, Boolean(coach.skipped?.length))
      : interviewStepOpening(interviewSteps(guide.snapshot)[nextIndex])
    if (!storage.advanceInterview(session, nextIndex, opening, guide.startId, guide.feedbackId, coach)) {
      throw new GrowthRequestError(409, '对话已更新，请查看最新练习反馈。')
    }
    res.json({ data: { ok: true } })
  })
  router.get('/:uuid', (req, res) => {
    const saved = storage.interviewLearning(res.locals.owner, req.params.uuid)
    if (!saved) throw new GrowthRequestError(404, '面试学习会话不存在。')
    const { snapshot, skillId } = saved
    const task = snapshot.tasks.find(candidate => candidate.id === snapshot.selected_task_id)
    const evidence = task ? snapshot.evidence.filter(item => task.evidence_ids.includes(item.id)) : snapshot.evidence
    res.json({ data: {
      ...(task ? { task: { ...task, skill_id: skillId } } : {
        context: snapshot.context, coverage: snapshot.coverage, report: snapshot.report, tasks: snapshot.tasks,
      }),
      skillId, evidence, transcript: snapshot.transcript, reportPath: `/mock-interview/report/${snapshot.source.session_id}`,
    } })
  })
  return router
}
