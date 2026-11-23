import express, { type Request, type Response } from 'express'
import { AIMessage, HumanMessage } from '@langchain/core/messages'
import { randomBytes } from 'node:crypto'
import { LearningStorage, WorkspaceConflict } from './storage'
import { appendCitation, GrowthRequestError, preserveCitationSources, validateWorkspace } from './growthWorkspace'
import { invokeChatAgent, type InvokeChatAgentParams } from './langchain/agents/chatSearchAgent'
import { decryptModelApiKey, encryptModelApiKey } from './utils/modelSecret'
import { extractModelIdsFromResponse, getModelByMode, getModelDisplayLabel, getProviderModelsEndpoint, pickBestModelFromList, resolveProviderConfig } from './utils/aiProvider'
import { createCareerRouter } from './career'
import { interviewStepHint, interviewSteps, interviewTutorContext } from './interviewGuide'
import { handleResumePdf } from './resumePdf'
import type { LoadCareerJobWiki, LoadCareerGuidance } from './career-types'
import type { InvokeCareer } from './careerModel'
import { logCareerError, presentCareerError } from './careerErrors'
import { createInterviewLearningRouter, type InterviewSource } from './interviewLearning'
import { escapeInterviewText, interviewAvailabilityHint, interviewCoachOpening, interviewScore, interviewSources, isWholeInterview } from './interviewCoach'
import { InterviewModelConfigurationError, diagnoseInterview, invokeInterviewCoachModel, practiceInterview, type InvokeInterviewCoach } from './interviewCoachModel'
import { endSse, setSseHeaders, writeSseEvent } from './langchain/utils/streamAdapter'

type Options = {
  storage: LearningStorage
  invoke?: typeof invokeChatAgent
  invokeCareer?: InvokeCareer
  loadCareerRoleRules?: LoadCareerJobWiki
  loadCareerGuidance?: LoadCareerGuidance
  interviewSource?: InterviewSource
  invokeInterviewCoach?: InvokeInterviewCoach
  defaultModel?: { provider: string; model?: string; apiKey: string }
}
class ApiError extends Error {
  constructor(public status: number, message: string) { super(message) }
}
class InterviewFeedbackSaveError extends Error {}
const titleOf = (value: unknown) => typeof value === 'string' ? Array.from(value.trim()).slice(0, 100).join('') || '新对话' : '新对话'
const stringOf = (value: unknown) => typeof value === 'string' ? value.trim() : ''
const uuidOf = (request: Request) => stringOf(request.body?.session_uuid ?? request.query.session_uuid)

export function createLearningApp({ storage, invoke = invokeChatAgent, invokeCareer, loadCareerRoleRules, loadCareerGuidance, interviewSource,
  invokeInterviewCoach = invokeInterviewCoachModel, defaultModel }: Options) {
  const app = express()
  app.disable('x-powered-by')
  app.use((req, res, next) => {
    res.setHeader('Cache-Control', 'no-store')
    const origin = req.get('origin')
    const host = req.get('host') || ''
    if (!/^(127\.0\.0\.1|localhost):\d+$/.test(host) ||
      (origin && !/^http:\/\/(127\.0\.0\.1|localhost):(5186|5197|5191)$/.test(origin))) {
      res.status(403).json({ message: '请求来源不允许' }); return
    }
    if (!['GET', 'HEAD'].includes(req.method) && !req.get('content-type')?.startsWith('application/json')) {
      res.status(415).json({ message: '请使用 JSON 请求' }); return
    }
    next()
  })
  app.use(express.json({ limit: '6mb' }))
  app.get('/api/agent/health', (_req, res) => res.json({ status: 'ok', service: 'knowvia-agent-learning', version: 1 }))
  app.post('/api/agent/resume/pdf', handleResumePdf)
  app.use('/api/agent', (req, res, next) => {
    const value = req.headers.cookie?.split(';').map(part => part.trim()).find(part => part.startsWith('knowvia_learning='))?.slice('knowvia_learning='.length)
    let owner = value && /^[a-f0-9]{64}$/.test(value) && storage.clientExists(value) ? value : ''
    if (!owner) {
      if (req.method === 'POST' && /^\/interview\/import\/?$/i.test(req.path)) {
        res.status(428).json({ message: '请允许学习服务的浏览器 Cookie 后重试。' }); return
      }
      owner = randomBytes(32).toString('hex')
      storage.addClient(owner)
      res.setHeader('Set-Cookie', `knowvia_learning=${owner}; Path=/api/agent; HttpOnly; SameSite=Strict; Max-Age=31536000`)
    }
    res.locals.owner = owner
    next()
  })
  const router = express.Router()
  const active = new Set<string>()
  const ownerOf = (res: Response) => res.locals.owner as string
  const sessionOf = (req: Request, res: Response, uuid = uuidOf(req)) => {
    const session = storage.session(ownerOf(res), uuid)
    if (!session) throw new ApiError(404, '对话不存在')
    return session
  }
  const ensureIdle = (uuid: string) => { if (active.has(uuid)) throw new ApiError(409, '当前对话正在生成，请先暂停') }

  router.get('/session', (_req, res) => res.json({ ready: true }))

  router.get('/growth/workspace', (_req, res) => res.json(storage.workspace(ownerOf(res))))
  router.put('/growth/workspace', (req, res) => {
    validateWorkspace(req.body.data)
    if (!Number.isSafeInteger(req.body.revision) || req.body.revision < 0) throw new ApiError(400, '工作区版本号无效')
    res.json(storage.mutateWorkspace(ownerOf(res), req.body.revision, previous => preserveCitationSources(req.body.data, previous)))
  })
  router.post('/growth/cite', (req, res) => {
    if (req.body.sourceType !== 'chat') throw new ApiError(400, '请选择学习助手的对话消息')
    const session = sessionOf(req, res, stringOf(req.body.sourceId))
    const messages = storage.messages(session.id)
    const index = messages.findIndex(item => item.id === req.body.messageId && item.role === 'ai')
    if (index < 0) throw new ApiError(404, '已保存的 AI 消息不存在')
    const message = messages[index]
    if (typeof req.body.text !== 'string' || message.content.replace(/\r\n/g, '\n').trim() !== req.body.text.replace(/\r\n/g, '\n').trim()) throw new ApiError(400, '引用内容与原消息不一致')
    const question = messages.slice(0, index).reverse().find(item => item.role === 'user')
    const result = { fileId: '', duplicate: false }
    const snapshot = storage.mutateWorkspace(ownerOf(res), null, previous => appendCitation(previous, {
      sourceType: 'chat', sourceId: session.uuid, sourceTitle: session.session_title,
      sourcePath: `/agent-learning/chat/${session.uuid}`, text: message.content,
      question: question?.content, messageId: message.id,
    }, result))
    res.json({ data: result, revision: snapshot.revision })
  })
  router.get('/chat/history', (_req, res) => res.json({ data: storage.sessions(ownerOf(res)) }))
  router.get('/chat/projects', (_req, res) => res.json({ data: storage.projects(ownerOf(res)) }))
  router.post('/chat/projects', (req, res) => {
    const name = stringOf(req.body.name)
    if (!name || name.length > 100) throw new ApiError(400, '项目名称无效或过长')
    res.status(201).json({ data: storage.addProject(ownerOf(res), name) })
  })
  router.delete('/chat/projects/:id', (req, res) => {
    const owner = ownerOf(res)
    if (!storage.project(owner, req.params.id)) throw new ApiError(404, '项目不存在')
    for (const session of storage.sessions(owner).filter(session => session.project_id === req.params.id)) ensureSessionIdle(owner, session.uuid, session.career_task_id)
    storage.deleteProject(owner, req.params.id)
    res.json({ message: 'ok' })
  })
  router.post('/chat/addSession', (req, res) => {
    const projectId = req.body.project_id ?? null
    if (projectId !== null && (typeof projectId !== 'string' || !storage.project(ownerOf(res), projectId))) throw new ApiError(404, '项目不存在')
    const session = storage.addSession(ownerOf(res), titleOf(req.body.session_title), projectId)
    res.status(201).json({ data: { session_uuid: session.uuid } })
  })
  router.get('/chat/getMessage', (req, res) => {
    const session = sessionOf(req, res)
    const guide = session.scene_type === 'interview-learning' && storage.interviewLearning(ownerOf(res), session.uuid)
    const steps = guide ? guide.coach?.issues ?? interviewSteps(guide.snapshot) : []
    const activeIssue = guide && guide.coach?.issues[guide.stepIndex]
    const legacyStep = guide && !guide.coach && interviewSteps(guide.snapshot)[guide.stepIndex]
    const messages = storage.messages(session.id)
    const latest = messages.at(-1)
    const pending = guide && guide.coach && latest?.role === 'user' && latest.id > guide.startId && latest.id !== guide.coach.lastTurnId ? latest : undefined
    res.json({ data: messages, ...(guide ? { study: {
      steps: steps.map(({ id, label }) => ({ id, label, skipped: guide.coach?.skipped?.includes(id) || undefined })),
      hint: activeIssue ? interviewAvailabilityHint(activeIssue, guide.snapshot) : (legacyStep ? interviewStepHint(legacyStep) : undefined),
      canDiagnose: isWholeInterview(guide.snapshot), coached: Boolean(guide.coach),
      ...(guide.coach && { score: interviewScore(guide.coach), stage: guide.coach.stage,
        pendingAnswer: pending?.content, pendingAnswerId: pending?.id }),
      index: guide.stepIndex, startId: guide.startId, feedbackId: guide.feedbackId,
    } } : {}) })
  })
  router.post('/chat/addMessage', (req, res) => {
    const session = sessionOf(req, res)
    ensureIdle(session.uuid)
    if (session.career_task_id) throw new ApiError(409, '请通过职业访谈提交回答')
    if (!['user', 'ai'].includes(req.body.role) || !stringOf(req.body.content) || req.body.content.length > 100_000) throw new ApiError(400, '消息格式无效')
    if (session.scene_type === 'interview-learning') {
      const guide = storage.interviewLearning(ownerOf(res), session.uuid)
      if (guide?.coach && req.body.role === 'ai') throw new ApiError(409, '请通过面试练习提交回答。')
      if (guide?.coach && req.body.content.length > 50_000) throw new ApiError(400, '练习回答过长。')
      const last = guide?.coach && storage.messages(session.id).at(-1)
      if (last && last.role === 'user' && last.id > guide.startId) {
        if (stringOf(last.content) !== stringOf(req.body.content)) throw new ApiError(409, '上一条回答已保存，请先继续获取反馈。')
        res.json({ data: { id: last.id } })
        return
      }
    }
    // Client-side failure messages retain the original chat UI's retry history.
    const id = storage.addMessage(session, req.body.role, req.body.content)
    res.status(201).json({ data: { id } })
  })
  router.post('/chat/renameTitle', (req, res) => {
    const session = sessionOf(req, res)
    storage.rename(ownerOf(res), session.uuid, titleOf(req.body.title))
    res.json({ message: 'ok' })
  })
  router.delete('/chat/delSession/:uuid', (req, res) => {
    const session = sessionOf(req, res, req.params.uuid)
    ensureSessionIdle(ownerOf(res), session.uuid, session.career_task_id)
    storage.deleteSession(ownerOf(res), session.uuid)
    res.json({ message: 'ok' })
  })
  router.delete('/chat/message/:id', (req, res) => {
    const id = Number(req.params.id)
    const session = storage.sessions(ownerOf(res)).find(item => storage.messages(item.id).some(message => message.id === id))
    if (!session) throw new ApiError(404, '消息不存在')
    ensureIdle(session.uuid)
    if (session.career_task_id) throw new ApiError(409, '访谈消息保留用于简历事实追溯，可删除整个对话')
    if (session.scene_type === 'interview-learning') {
      const guide = storage.interviewLearning(ownerOf(res), session.uuid)
      if (!guide || guide.coach || id <= guide.startId || storage.messages(session.id).at(-1)?.id !== id) throw new ApiError(409, '请在当前练习的最新回复下重试。')
    }
    storage.deleteMessage(ownerOf(res), id)
    res.json({ message: 'ok' })
  })
  const modelOf = (owner: string) => {
    const config = storage.model(owner)
    if (config) return { provider: config.provider, model: config.model, apiKey: decryptModelApiKey(config.secret) }
    return defaultModel
  }
  const career = createCareerRouter(storage, modelOf, invokeCareer, loadCareerRoleRules, loadCareerGuidance)
  const ensureSessionIdle = (owner: string, uuid: string, careerTaskId: string | null) => {
    ensureIdle(uuid)
    if (careerTaskId && career.isActive(owner, careerTaskId)) throw new ApiError(409, '当前对话正在生成，请先暂停')
  }
  router.use('/career', career.router)
  router.use('/interview', createInterviewLearningRouter(storage, interviewSource, ensureIdle))
  router.get('/chat/getAiModel', (_req, res) => {
    const config = modelOf(ownerOf(res))
    const provider = config && resolveProviderConfig(config.provider)
    res.json({ data: { ai_name: provider?.canonicalName || '', model_version: provider ? getModelDisplayLabel(provider, config?.model || getModelByMode(provider, 0)) : '' } })
  })
  router.post('/chat/uploadAiModel', async (req, res, next) => {
    try {
      const provider = resolveProviderConfig(stringOf(req.body.name))
      const apiKey = stringOf(req.body.apikey)
      if (!provider || apiKey.length < 12 || apiKey.length > 500) throw new ApiError(400, '提供商或密钥格式无效')
      const endpoint = getProviderModelsEndpoint(provider)
      const headers: Record<string, string> = provider.apiStyle === 'anthropic'
        ? { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' }
        : { Authorization: `Bearer ${apiKey}` }
      // Google uses its compatible models endpoint for key verification.
      const response = await fetch(endpoint || 'https://generativelanguage.googleapis.com/v1beta/openai/models', { headers, signal: AbortSignal.timeout(20_000) })
      if (!response.ok) throw new ApiError(400, '模型提供商未接受该密钥，请检查账号权限')
      const models = extractModelIdsFromResponse(await response.json())
      const model = pickBestModelFromList(provider, 0, models)
      storage.saveModel(ownerOf(res), provider.canonicalName, model, encryptModelApiKey(apiKey))
      res.json({ data: { model_version: getModelDisplayLabel(provider, model) } })
    } catch (error) { next(error) }
  })
  router.post('/chat/call', async (req, res, next) => {
    if (req.body?.career) { await career.handleCall(req, res, next); return }
    let uuid = ''
    let acquired = false
    let coachedPractice = false
    try {
      const session = sessionOf(req, res)
      if (session.career_task_id) throw new ApiError(400, '请通过职业访谈操作继续此对话')
      uuid = session.uuid
      ensureIdle(uuid)
      const userMessage = stringOf(req.body.userMessage)
      const diagnosis = req.body.studyAction === 'diagnose'
      if ((!userMessage && !diagnosis) || userMessage.length > 50_000) throw new ApiError(400, '问题内容无效或过长')
      const interview = session.scene_type === 'interview-learning' ? storage.interviewLearning(ownerOf(res), uuid) : undefined
      if (session.scene_type === 'interview-learning' && !interview) throw new ApiError(404, '面试学习资料不存在')
      const allMessages = storage.messages(session.id)
      const answerId = req.body.answerId
      if (interview?.coach && !diagnosis && answerId !== undefined) {
        if (!Number.isSafeInteger(answerId) || answerId < 1) throw new ApiError(400, '练习回答编号无效')
        if (interview.coach.lastTurnId === answerId) {
          const savedIndex = allMessages.findIndex(message => message.id === answerId && message.role === 'user' && stringOf(message.content) === userMessage)
          if (savedIndex < 0) throw new ApiError(409, '练习回答已更新，请重新读取对话。')
          const following = allMessages.slice(savedIndex + 1)
          const nextUser = following.findIndex(message => message.role === 'user')
          const feedback = (nextUser < 0 ? following : following.slice(0, nextUser)).map(message => message.content).join('\n\n')
          if (feedback) {
            setSseHeaders(res)
            writeSseEvent(res, { content: feedback })
            endSse(res)
            return
          }
        }
      }
      const config = modelOf(ownerOf(res))
      const provider = config && resolveProviderConfig(config.provider)
      if (!config || !provider) throw new ApiError(409, '请先在学习助手中配置模型密钥')
      const messages = allMessages.filter(message => !interview || message.id >= interview.startId)
      const mode = req.body.mode === 1 ? 1 : 0
      const modelName = mode === 1 ? getModelByMode(provider, mode) : config.model || getModelByMode(provider, mode)
      if (diagnosis && (!interview || !isWholeInterview(interview.snapshot) || interview.coach)) throw new ApiError(409, '请刷新后查看当前练习。')
      if (interview && (diagnosis || interview.coach)) {
        coachedPractice = !diagnosis
        const answer = messages.at(-1)
        if (!diagnosis && (!answer || answer.role !== 'user' || stringOf(answer.content) !== userMessage || answer.id === interview.coach?.lastTurnId
          || (answerId !== undefined && answer.id !== answerId))) {
          throw new ApiError(409, '请提交当前练习的最新回答。')
        }
        active.add(uuid)
        acquired = true
        const disconnected = new AbortController()
        const abort = () => disconnected.abort()
        res.once('close', abort)
        const signal = AbortSignal.any([disconnected.signal, AbortSignal.timeout(100_000)])
        const model: Parameters<typeof diagnoseInterview>[1] = (phase, context, onContent, attempt) =>
          invokeInterviewCoach({ config: { provider, apiKey: config.apiKey, modelName }, phase, context, mode, signal: attempt ?? signal, onContent })
        setSseHeaders(res)
        writeSseEvent(res, { status: diagnosis ? 'diagnosing' : 'practicing' })
        const keepAlive = setInterval(() => {
          if (!res.destroyed && !res.writableEnded) res.write(': keepalive\n\n')
        }, 10_000)
        keepAlive.unref()
        try {
          if (diagnosis) {
            const coach = await diagnoseInterview(interview.snapshot, model, signal)
            signal.throwIfAborted()
            const opening = coach.issues.length ? interviewCoachOpening(coach.issues[0], interview.snapshot)
              : interviewSources(interview.snapshot).some(row => row.role === 'user')
                ? '这场面试的现有记录里没有找到值得优先练习的问题。你可以继续问我某道题怎么回答。'
                : '这场面试没有可供评分的回答记录。你可以继续问我某道题怎么回答。'
            if (!storage.startInterviewCoach(session, interview.snapshot.source.report_revision, coach, opening)) throw new Error('Interview diagnosis changed')
            writeSseEvent(res, { content: opening })
          } else if (answer && interview.coach) {
            let reflection = ''
            const result = await practiceInterview(interview.snapshot, interview.coach, interview.stepIndex, userMessage, answer.id,
              messages.slice(0, -1), model, signal, delta => {
                const text = escapeInterviewText(delta).slice(0, Math.max(0, 140 - reflection.length))
                reflection += text
                if (text) writeSseEvent(res, { content: text })
              }, () => {
                reflection = ''
                writeSseEvent(res, { content: '', replace: true, status: 'practicing' })
              })
            signal.throwIfAborted()
            const index = interview.stepIndex + 1
            const advance = result.advance ? { index, opening: interviewCoachOpening(result.state.issues[index],
              interview.snapshot, Boolean(result.state.skipped?.length)) } : undefined
            try {
              storage.addMessage(session, 'ai', result.text, mode, result.ready ? interview.startId : undefined, result.state, advance)
            } catch (error) {
              throw new InterviewFeedbackSaveError('Interview feedback transaction failed', { cause: error })
            }
            const reply = advance ? result.text + '\n\n' + advance.opening : result.text
            const append = reply.startsWith(reflection)
            const content = append ? reply.slice(reflection.length) : reply
            if (content) writeSseEvent(res, { content, ...(append ? {} : { replace: true }) })
          }
          endSse(res)
        } finally { clearInterval(keepAlive); res.off('close', abort) }
        return
      }
      const hasSavedAnswer = messages.at(-1)?.role === 'user' && messages.at(-1)?.content === userMessage
      if (hasSavedAnswer) messages.pop()
      const chatHistory = messages.slice(interview ? -8 : -40).map(message => message.role === 'user' ? new HumanMessage(message.content) : new AIMessage(message.content))
      active.add(uuid)
      acquired = true
      let saved = false
      const persist = (content: string, complete = false) => {
        if (saved || !content.trim()) return
        storage.addMessage(session, 'ai', content, mode, complete && hasSavedAnswer ? interview?.startId : undefined)
        saved = true
      }
      const result = await invoke({ provider, apiKey: config.apiKey, modelName,
        mode, userMessage, chatHistory, res,
        ...(interview ? { tutor: interviewTutorContext(interview.snapshot, interviewSteps(interview.snapshot), interview.stepIndex) } : {}),
        onClientDisconnect: result => persist(result.fullContent),
      } satisfies InvokeChatAgentParams)
      persist(result.fullContent, !result.incomplete)
    } catch (error) {
      if (res.headersSent) {
        if (coachedPractice && !res.destroyed) {
          console.warn('[interview-coach] practice failed:', error instanceof InterviewModelConfigurationError
            ? error.code : error instanceof Error ? error.constructor.name : 'Unknown')
        }
        writeSseEvent(res, { error: error instanceof InterviewModelConfigurationError ? error.message
          : error instanceof InterviewFeedbackSaveError ? '反馈暂时没有保存成功。你的回答已保留，点「重试本轮」继续。'
          : req.body.studyAction === 'diagnose' ? '整场诊断未完成，可以重新诊断。'
          : coachedPractice ? '这轮反馈没有完成。你的回答已保存，点「重试本轮」即可继续。' : '模型回复中断，请重试' })
        endSse(res)
      } else next(error)
    } finally { if (acquired) active.delete(uuid) }
  })
  app.use('/api/agent', router)
  app.use((_req, res) => { res.status(404).json({ message: '接口不存在' }) })
  app.use((error: unknown, _req: Request, res: Response, _next: express.NextFunction) => {
    if (res.locals.career) {
      const failure = presentCareerError(error)
      logCareerError(error)
      res.status(failure.status).json({ message: failure.message, code: failure.code })
      return
    }
    if (error instanceof WorkspaceConflict) { res.status(409).json({ message: error.message, current: error.current }); return }
    if (error instanceof ApiError || error instanceof GrowthRequestError) { res.status(error.status).json({ message: error.message }); return }
    res.status(500).json({ message: '学习服务暂时无法处理请求，请稍后重试' })
  })
  return app
}
