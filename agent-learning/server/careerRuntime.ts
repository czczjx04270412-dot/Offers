import express, { type Request, type Response } from 'express'
import { createHash, randomUUID } from 'node:crypto'
import type { CareerPendingOperation, CareerTask } from './career-types'
import type { LearningStorage, Workspace } from './storage'
import { CareerError, logCareerError, presentCareerError, type CareerErrorCode } from './careerErrors'
import { endSse, setSseHeaders, writeSseEvent } from './langchain/utils/streamAdapter'

export type CareerMutation = (task: CareerTask, owner: string, req: Request, signal: AbortSignal) => Promise<((previous: Workspace | null) => Workspace) | void> | ((previous: Workspace | null) => Workspace) | void
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value))
const canonical = (value: any): string => Array.isArray(value) ? '[' + value.map(canonical).join(',') + ']'
  : value && typeof value === 'object' ? '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}' : JSON.stringify(value)
const fingerprintOf = (operation: string, input: unknown) => createHash('sha256').update(canonical([operation, input])).digest('hex')
function fail(message: string, status = 409, code: CareerErrorCode = 'invalid_request'): never { throw new CareerError(status, message, code) }
function payloadOf(pending: CareerPendingOperation) {
  const { operation: _operation, userMessageId: _userMessageId, assistantMessageId: _assistantMessageId, ...payload } = pending
  return payload
}

/** One operation registry serves legacy JSON clients and native chat streams. */
export function createCareerRuntime(storage: LearningStorage) {
  const active = new Set<string>()
  const operations = new Map<string, CareerMutation>()
  const modelStreams = new WeakMap<AbortSignal, { accept: (task: CareerTask) => void; checking: () => void; content: (delta: string) => void }>()
  async function execute(path: string, req: Request, res: Response, stream: boolean) {
    const owner = res.locals.owner as string
    const id = req.params.id
    const key = owner + ':' + id
    const input = req.body
    if (!Number.isSafeInteger(input?.revision) || input.revision < 0 || typeof input?.requestId !== 'string' || !input.requestId.trim() || input.requestId.length > 100) fail('请求内容不完整或格式无效', 400)
    const operation = operations.get(path) || fail('访谈操作不存在', 400)
    const task = storage.careerTask(owner, id) || fail('职业成长任务不存在', 404, 'missing_task')
    const fingerprint = fingerprintOf(path, input)
    const receipt = storage.careerReceipt(owner, id, input.requestId)
    if (receipt) {
      if (receipt.fingerprint !== fingerprint) fail('同一请求编号不能提交不同内容')
      if (stream) { setSseHeaders(res); writeSseEvent(res, { task: receipt.task }); endSse(res) }
      else res.json({ data: receipt.task })
      return
    }
    // Older pending tasks already hold an exact user/request association.
    // Carry it onto the message before another operation replaces pending state.
    const priorPending = task.pendingOperation
    if (priorPending?.operation === 'turn' && priorPending.action === 'answer' && priorPending.userMessageId) {
      const priorUser = task.messages.find(message => message.id === priorPending.userMessageId && message.role === 'user' && message.action === 'answer')
      if (priorUser) priorUser.requestId ||= priorPending.requestId
    }
    const acceptedAnswer = task.messages.find(message => message.role === 'user' && message.action === 'answer' && message.requestId === input.requestId)
    if (acceptedAnswer && task.pendingOperation?.requestId !== input.requestId) {
      if (path !== 'turn' || input.action !== 'answer' || acceptedAnswer.content !== input.answer?.trim()) fail('同一请求编号不能提交不同内容')
      const failure = presentCareerError(new CareerError(409, '回答已接受，但原操作已被后续对话替代', 'superseded_request'))
      if (stream) { setSseHeaders(res); writeSseEvent(res, { error: failure.message, code: failure.code, current: task }); endSse(res) }
      else res.status(failure.status).json({ message: failure.message, code: failure.code, current: task })
      return
    }
    if (active.has(key)) fail('当前任务正在处理，请稍后重试', 409, 'busy')
    if (task.revision !== input.revision) {
      const failure = presentCareerError(new CareerError(409, '任务已在其他页面更新，请保留输入并重新加载', 'stale_task'))
      if (stream) { setSseHeaders(res); writeSseEvent(res, { error: failure.message, code: failure.code, current: task }); endSse(res) }
      else res.status(failure.status).json({ message: failure.message, code: failure.code, current: task })
      return
    }
    if (task.messages.length > 400 || task.facts.length > 300) fail('本次访谈内容较多，请先整理已确认内容', 400, 'user_action')
    const pending = task.pendingOperation
    if (pending && pending.requestId === input.requestId && fingerprintOf(pending.operation, payloadOf(pending)) !== fingerprint) fail('同一请求编号不能提交不同内容')
    if (!stream && pending) fail('请在原对话中重试或补充回答', 409, 'user_action')
    const base = clone(task)
    if (stream) {
      if (pending && pending.requestId === input.requestId) task.messages = task.messages.filter(message => message.id !== pending.assistantMessageId)
      task.pendingOperation = { ...input, operation: path, ...(pending && pending.requestId === input.requestId ? { userMessageId: pending.userMessageId, assistantMessageId: pending.assistantMessageId } : {}) }
      setSseHeaders(res)
    }
    active.add(key)
    const controller = new AbortController()
    let accepted: CareerTask | undefined
    const disconnected = () => { if (!res.writableEnded) controller.abort() }
    res.on('close', disconnected)
    const timeoutError = new CareerError(504, '模型回复超时', 'provider')
    const timer = setTimeout(() => controller.abort(timeoutError), 90000)
    if (stream) modelStreams.set(controller.signal, {
      accept: working => {
        accepted = clone(base)
        const metadata = working.pendingOperation!
        const user = working.messages.find(message => message.role === 'user' && !base.messages.some(previous => previous.id === message.id))
          || working.messages.find(message => message.id === metadata.userMessageId)
        if (user) {
          metadata.userMessageId = user.id
          const savedUser = accepted.messages.find(message => message.id === user.id)
          if (!savedUser) accepted.messages.push(clone(user))
          else if (user.requestId) savedUser.requestId = user.requestId
        }
        if (metadata.operation === 'turn' && metadata.action === 'answer' && accepted.status === 'completed') {
          // The prior download no longer represents all submitted material. Keep
          // the confirmed resume intact, but require an explicit new finish.
          delete accepted.finalResume; delete accepted.finalResumeVersion; delete accepted.finalizedAt; delete accepted.finalSelectionVersion
          delete accepted.finalBudget; delete accepted.finalAssessment
          accepted.status = 'closing'
        }
        metadata.assistantMessageId ||= randomUUID()
        accepted.messages = accepted.messages.filter(message => message.id !== metadata.assistantMessageId)
        accepted.pendingOperation = clone(metadata)
        accepted.updatedAt = new Date().toISOString()
        storage.saveCareerProgress(owner, accepted)
        writeSseEvent(res, { accepted: clone(accepted) })
        writeSseEvent(res, { status: 'generating' })
      },
      content: delta => {
        if (!accepted || !delta || controller.signal.aborted) return
        const messageId = accepted.pendingOperation!.assistantMessageId!
        let message = accepted.messages.find(item => item.id === messageId)
        if (!message) { message = { id: messageId, role: 'assistant', content: '', createdAt: new Date().toISOString(), partial: true }; accepted.messages.push(message) }
        message.content += delta
        storage.saveCareerPartial(owner, accepted, message)
        writeSseEvent(res, { content: delta })
      },
      checking: () => {
        if (!accepted || controller.signal.aborted) return
        const partialId = accepted.pendingOperation?.assistantMessageId
        if (accepted.messages.some(message => message.id === partialId && message.partial)) {
          accepted.messages = accepted.messages.filter(message => message.id !== partialId || !message.partial)
          storage.saveCareerProgress(owner, accepted)
        }
        writeSseEvent(res, { status: 'checking_reply' })
      },
    })
    try {
      const workspaceMutation = await operation(task, owner, req, controller.signal)
      controller.signal.throwIfAborted()
      if (stream) task.pendingOperation = null
      task.revision += 1
      task.updatedAt = new Date().toISOString()
      const saved = storage.saveCareerTask(owner, input.revision, task, input.requestId, fingerprint, workspaceMutation || undefined)
      if (stream) { writeSseEvent(res, { task: saved }); endSse(res) }
      else res.json({ data: saved })
    } catch (error) {
      const timedOut = controller.signal.reason === timeoutError
      const cause = timedOut ? timeoutError : error
      if (!stream) throw cause
      const current = storage.careerTask(owner, id)
      const pending = current?.pendingOperation
      const answerAccepted = !!pending && pending.requestId === input.requestId && pending.operation === 'turn' && pending.action === 'answer'
        && !!current?.messages.some(message => message.id === pending.userMessageId && message.role === 'user' && message.action === 'answer')
      const failure = presentCareerError(cause, { answerAccepted, aborted: controller.signal.aborted && !timedOut })
      logCareerError(cause)
      writeSseEvent(res, { error: failure.message, code: failure.code, current })
      endSse(res)
    } finally { clearTimeout(timer); res.off('close', disconnected); active.delete(key); modelStreams.delete(controller.signal) }
  }
  return {
    active,
    register(router: express.Router, path: string, operation: CareerMutation) {
      operations.set(path, operation)
      router.post('/tasks/:id/' + path, (req, res, next) => { void execute(path, req, res, false).catch(next) })
    },
    beforeModel(task: CareerTask, signal: AbortSignal) { const runtime = modelStreams.get(signal); runtime?.accept(task); return runtime?.content },
    checkingReply(signal: AbortSignal) { modelStreams.get(signal)?.checking() },
    publishContent(signal: AbortSignal, delta: string) { modelStreams.get(signal)?.content(delta) },
    async handleCall(req: Request, res: Response, next: express.NextFunction) {
      res.locals.career = true
      try {
        const session = storage.session(res.locals.owner, req.body?.session_uuid)
        if (!session?.career_task_id) fail('职业访谈对话不存在', 404, 'missing_task')
        const { operation, userMessageId: _userMessageId, assistantMessageId: _assistantMessageId, ...input } = req.body.career || {}
        if (input.mode === undefined && (req.body.mode === 0 || req.body.mode === 1)) input.mode = req.body.mode
        req.params.id = session.career_task_id
        req.body = input
        await execute(operation, req, res, true)
      } catch (error) { next(error) }
    },
  }
}
