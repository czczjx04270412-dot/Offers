import { useEffect, useRef, useState } from 'react'
import { getChatMessageAPI } from '@learning/api/chat'
import { ChatStreamError } from '@learning/api/chat-stream'
import { CareerRequestError, getCareerTask, streamCareerOperation, type CareerOperation, type CareerStreamRequest, type CareerTask } from '@learning/api/career'
import { retryChatRead, waitForChatRead, type ChatSessionRuntime } from '../../runtime'

const historyReads = new Map<string, number>()

function sameQuestion(before: CareerTask, after: CareerTask) {
  const lastAnswer = (task: CareerTask) => task.messages.filter(message => message.role === 'user' && message.action !== 'hint').at(-1)?.id
  return !!before.question && before.question.requirementId === after.question?.requirementId
    && before.question.text === after.question.text && before.status === after.status
    && !after.drafts.some(draft => draft.status === 'pending') && !after.pendingOperation
    && lastAnswer(before) === lastAnswer(after)
}

function transientTransport(error: unknown) {
  if (error instanceof ChatStreamError) return !error.code && [0, 408, 502, 503, 504].includes(error.status)
  return error instanceof Error && /failed to fetch|network\s?error|load failed|network request failed|network connection was lost/i.test(error.message)
}

/** A business scene of the shared chat runtime; controllers/history survive sidebar navigation. */
export function useCareerConversation(id: string, runtime: ChatSessionRuntime, onUpdate: (task: CareerTask) => void) {
  const [loadedTask, setLoadedTask] = useState<CareerTask>()
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const mounted = useRef(true)
  const { streamBySession, setStreamBySession, messagesBySession, setMessagesBySession, abortControllerMapRef, latestCareerTasksRef } = runtime
  const sessionUuid = loadedTask?.sessionUuid || ''
  const stream = streamBySession[sessionUuid]
  const task = stream?.careerTask || loadedTask
  const busy = !!stream?.isStreaming
  const stopKey = `career-stopped:${id}`
  const wasStopped = (requestId: string) => {
    try { return sessionStorage.getItem(stopKey) === requestId } catch { return false }
  }
  const updateTask = (received: CareerTask) => {
    const previous = latestCareerTasksRef.current[received.id]
    const next = previous && (previous.revision > received.revision || (previous.revision === received.revision && previous.updatedAt > received.updatedAt)) ? previous : received
    const uuid = next.sessionUuid
    if (!uuid) throw new Error('这条对话尚未关联项目，请重新加载')
    // A late GET or original receipt must never roll back the shared conversation.
    latestCareerTasksRef.current[next.id] = next
    if (mounted.current) setLoadedTask(next)
    setStreamBySession(previous => ({ ...previous, [uuid]: { ...previous[uuid], isStreaming: previous[uuid]?.isStreaming || false, content: previous[uuid]?.content || '', careerTask: next } }))
    onUpdate(next)
    return next
  }
  const refreshMessages = async (uuid: string) => {
    const read = (historyReads.get(uuid) || 0) + 1
    historyReads.set(uuid, read)
    const { data } = await getChatMessageAPI(uuid)
    if (historyReads.get(uuid) === read) setMessagesBySession(previous => ({ ...previous, [uuid]: data }))
  }
  const execute = async (current: CareerTask, initialRequest: CareerStreamRequest, submission?: string) => {
    const uuid = current.sessionUuid
    if (!uuid || abortControllerMapRef.current[uuid]) return
    try { sessionStorage.removeItem(stopKey) } catch { /* Storage is optional. */ }
    const controller = new AbortController()
    abortControllerMapRef.current[uuid] = controller
    let request = initialRequest
    let nextTask = current
    let code = ''
    let message = ''
    let retryable = true
    let retriedTransport = false
    let complete = false
    let savedMessageId: string | undefined
    const receiveTask = (received: CareerTask) => {
      nextTask = updateTask(received)
      const pending = nextTask.pendingOperation
      const saved = nextTask.messages.find(item => item.role === 'user' && (item.requestId === request.requestId
        || (pending?.requestId === request.requestId && item.id === pending.userMessageId)))
      if (saved) savedMessageId = saved.id
      setStreamBySession(previous => ({ ...previous, [uuid]: { ...previous[uuid], submissionMessageId: savedMessageId } }))
    }
    setStreamBySession(previous => ({ ...previous, [uuid]: { isStreaming: true, content: '', operation: request.operation, careerTask: current, submission, retryRequest: request } }))
    receiveTask(current)
    try {
      while (!controller.signal.aborted) {
        try {
          const result = await streamCareerOperation(uuid, request, {
            onContent: content => setStreamBySession(previous => ({ ...previous, [uuid]: { ...previous[uuid], checkingReply: false, content } })),
            onCheckingReply: () => setStreamBySession(previous => ({ ...previous, [uuid]: { ...previous[uuid], checkingReply: true, content: '' } })),
            onTask: received => {
              receiveTask(received)
              void refreshMessages(uuid).catch(() => undefined)
            },
          }, controller.signal)
          receiveTask(result)
          complete = true
          return nextTask
        } catch (error) {
          const streamError = error instanceof ChatStreamError ? error : undefined
          code = streamError?.code || 'interrupted'
          message = streamError?.message || ''
          if (streamError?.current) receiveTask(streamError.current as CareerTask)
          // A disconnected client might have missed either the acceptance or the commit.
          let synced = !!streamError?.current
          if (!synced && code !== 'missing_task') {
            try { receiveTask(await getCareerTask(current.id)); synced = true } catch (readError) {
              if (readError instanceof CareerRequestError && readError.status === 404) code = 'missing_task'
            }
          }
          if (controller.signal.aborted) break
          if (code === 'superseded_request' || (code === 'stale_task' && savedMessageId)) {
            code = ''; retryable = false
            break
          }
          if (code === 'stale_task') {
            // Only a definite rejection and an unchanged question permit rebasing an unsent answer.
            if (submission && request === initialRequest && request.revision === current.revision && sameQuestion(current, nextTask)) {
              request = { ...request, revision: nextTask.revision }
              continue
            }
            code = submission ? 'review_answer' : ''
            retryable = false
            break
          }
          if (code === 'missing_draft') {
            code = synced ? '' : 'load'; retryable = false
            break
          }
          if (code === 'busy') {
            setStreamBySession(previous => ({ ...previous, [uuid]: { ...previous[uuid], content: '', resyncing: true } }))
            // A busy rejection has not accepted this operation. Observe the other writer without submitting again.
            for (const wait of [400, 800, 1600, 3000, 5000, 7000]) {
              if (nextTask.revision > request.revision) break
              await waitForChatRead(wait, controller.signal)
              if (controller.signal.aborted) break
              try { receiveTask(await getCareerTask(current.id, controller.signal)) } catch (readError) {
                if (readError instanceof CareerRequestError && readError.status === 404) { code = 'missing_task'; break }
              }
            }
            if (nextTask.revision > request.revision) {
              code = submission && !savedMessageId ? 'review_answer' : ''
              retryable = false
            }
            break
          }
          if (!retriedTransport && transientTransport(error) && code !== 'missing_task') {
            retriedTransport = true
            setStreamBySession(previous => ({ ...previous, [uuid]: { ...previous[uuid], content: '' } }))
            await waitForChatRead(350, controller.signal)
            // Same revision can contain another accepted answer even before its turn commits.
            if (nextTask.revision === request.revision && nextTask.pendingOperation && nextTask.pendingOperation.requestId !== request.requestId
              && nextTask.pendingOperation.requestId !== current.pendingOperation?.requestId) {
              code = submission ? 'review_answer' : 'busy'
              retryable = false
              break
            }
            continue
          }
          break
        }
      }
    } finally {
      if (controller.signal.aborted) {
        code = 'stopped'
        // A stop can race a committed response. Keep that result and do not invite a second submission.
        if (nextTask.revision > request.revision && nextTask.pendingOperation?.requestId !== request.requestId) {
          complete = !!savedMessageId || (request.operation === 'confirm' && nextTask.drafts.some(draft => draft.id === request.draftId && draft.status === 'confirmed'))
            || (request.operation === 'start' && !!nextTask.startedAt) || (request.operation === 'direction' && nextTask.general?.direction?.id === request.directionId)
            || (request.operation === 'finish' && nextTask.finalResumeVersion === nextTask.resumeVersion)
        }
      }
      try { await refreshMessages(uuid) } catch { /* The task snapshot also includes durable messages. */ }
      nextTask = latestCareerTasksRef.current[current.id] || nextTask
      if (abortControllerMapRef.current[uuid] === controller) delete abortControllerMapRef.current[uuid]
      setStreamBySession(previous => ({ ...previous, [uuid]: {
        ...previous[uuid], isStreaming: false, checkingReply: false, resyncing: false, content: '', careerTask: nextTask,
        submission: complete || savedMessageId ? '' : submission, submissionMessageId: savedMessageId,
        careerFeedback: complete ? '' : code, error: complete ? '' : message,
        retryRequest: complete || !retryable ? undefined : request,
      } }))
    }
  }
  useEffect(() => {
    mounted.current = true
    const controller = new AbortController()
    setLoading(true); setLoadError('')
    void (async () => {
      const next = await retryChatRead(() => getCareerTask(id, controller.signal), controller.signal)
      controller.signal.throwIfAborted()
      updateTask(next)
      const uuid = next.sessionUuid!
      await retryChatRead(() => refreshMessages(uuid), controller.signal)
      controller.signal.throwIfAborted()
      setLoading(false)
      // A successful explicit refresh resolves read errors and reconciles work from another tab.
      setStreamBySession(previous => {
        const state = previous[uuid]
        if (!state || state.isStreaming || !['load', 'busy'].includes(state.careerFeedback || '')) return previous
        const unsent = state.submission && !next.messages.some(message => message.requestId === state.retryRequest?.requestId)
        return { ...previous, [uuid]: { ...state, careerFeedback: unsent ? 'review_answer' : '', retryRequest: undefined, submission: unsent ? state.submission : '' } }
      })
      const current = latestCareerTasksRef.current[id] || next
      if (!current.startedAt && !current.pendingOperation && !wasStopped(`start-${id}-${current.revision}`) && !streamBySession[next.sessionUuid!]?.retryRequest && !abortControllerMapRef.current[next.sessionUuid!]) {
        void execute(current, { operation: 'start', revision: current.revision, requestId: `start-${id}-${current.revision}`, mode: 0 })
      }
    })().catch(error => {
      if (!controller.signal.aborted) {
        setLoadError(error instanceof CareerRequestError && (error.code === 'missing_task' || error.status === 404) ? 'missing_task' : 'load')
        setLoading(false)
      }
    })
    return () => { mounted.current = false; controller.abort() }
  }, [id, attempt])
  const startRequestId = `start-${id}-${task?.revision}`
  const pending = task?.pendingOperation
  const stoppedRequest = !stream?.isStreaming && (pending ? wasStopped(pending.requestId) : !task?.startedAt && wasStopped(startRequestId))
  const retryRequest = stream?.retryRequest || (stream?.careerFeedback ? undefined : pending) || (
    stoppedRequest && task ? { operation: 'start', revision: task.revision, requestId: startRequestId, mode: 0 } : undefined)
  const run = (operation: CareerOperation, payload: Record<string, unknown> = {}, current = task) => {
    if (!current) return Promise.resolve(undefined)
    const submission = operation === 'turn' && payload.action === 'answer' ? String(payload.answer || '') : undefined
    if (retryRequest?.operation === operation && Object.entries(payload).every(([key, value]) => (retryRequest as CareerStreamRequest)[key] === value)) {
      return execute(current, retryRequest as CareerStreamRequest, submission)
    }
    return execute(current, { operation, revision: current.revision, requestId: crypto.randomUUID(), ...payload }, submission)
  }
  const retry = () => mounted.current && task && retryRequest ? execute(task, retryRequest as CareerStreamRequest,
    retryRequest.operation === 'turn' && retryRequest.action === 'answer' ? String(retryRequest.answer || '') : undefined) : Promise.resolve(undefined)
  return {
    task, loading, busy, kind: stream?.operation || retryRequest?.operation || 'start', feedback: loadError || stream?.careerFeedback || (stoppedRequest ? 'stopped' : ''),
    detail: stream?.error || '', checking: stream?.checkingReply, resyncing: stream?.resyncing, retryRequest,
    streamContent: stream?.content || '', submission: stream?.submission || '', submissionMessageId: stream?.submissionMessageId,
    messages: messagesBySession[sessionUuid], run, retry, reload: () => setAttempt(value => value + 1),
    stop: () => {
      if (retryRequest) {
        try { sessionStorage.setItem(stopKey, String(retryRequest.requestId)) } catch { /* Storage is optional. */ }
      }
      abortControllerMapRef.current[sessionUuid]?.abort()
    },
    takeSubmission: () => setStreamBySession(previous => ({ ...previous, [sessionUuid]: { ...previous[sessionUuid], submission: '', careerFeedback: '' } })),
  }
}
