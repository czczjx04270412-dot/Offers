import { BookOutlined, ReloadOutlined, SearchOutlined } from "@ant-design/icons"
import styles from './index.module.less'
import { Fragment, useEffect, useMemo, useRef, useState, type ComponentProps } from "react"
import { addChatMessageAPI, callChatStreamAPI, deleteChatMessageAPI, getChatMessageAPI, stopChatReplyAPI } from "@learning/api/chat"
import type { ChatApplicationCard, ChatApplicationResult, IChatMessage, IChatSession } from "@learning/types/chat"
import { Link, useNavigate, useOutletContext, useParams } from "react-router"
import { message as antdMessage } from "antd"
import { Viewer } from "@bytemd/react"
import { markdownPluginsNoHighlight, normalizeMarkdownText } from "@learning/utils/markdown"
import { useStreamingAutoFollow } from "@learning/hooks/useStreamingAutoFollow"
import { useAutoResizeTextarea } from "@learning/hooks/useAutoResizeTextarea"
import ChatComposer from "../ChatComposer"
import ChatWaiting from "../ChatWaiting"
import { ChatAttachmentDropArea, ChatSentAttachmentList } from '../ChatAttachments'
import { useChatDraft } from '../ChatAttachments/useChatDraft'
import { sessionDraftScope } from '@learning/store/modules/chatDrafts'
import type { ChatModelPickerProps } from '../ChatComposer/ChatModelPicker'
import { useApplicationModel } from './useApplicationModel'
import type { ChatModelSelection } from '@learning/api/model-settings'
import httpInstance from '@learning/utils/http'
import StepProgress from '../StepProgress'
import InterviewStudyContext from "./InterviewStudyContext"
import InterviewScore, { type InterviewPracticeScore } from "./InterviewScore"
import CopyReplyButton from "../CopyReplyButton"
import QuestionOptions from "../QuestionOptions"
import ScrollDownButton from "@learning/components/ScrollDownButton"
import { addCitationAPI } from "@learning/api/highlight"
import { issueForCode, mergeOrdinaryMessages, recoverOrdinaryReply, repliesByQuestion, type ReplyHistory } from './ordinaryReply'
import DocumentStudyPanel from './DocumentStudyPanel'
import ChatFollowupQueue from './ChatFollowupQueue'
import { retryChatRead } from '../../runtime'
import type { ChatStreamState, QueuedChatMessage } from '../../runtime'
import OfficialApplicationTask, { officialJobAnchor, type OfficialApplicationControls } from '@jobs/OfficialApplicationTask'


type StudyProgress = {
  steps: { id: string; label: string; skipped?: boolean }[]; index: number; feedbackId: number | null; startId: number; hint?: string;
  canDiagnose?: boolean; coached?: boolean; stage?: 'drill' | 'reanswer' | 'ready';
  score?: InterviewPracticeScore; pendingAnswer?: string; pendingAnswerId?: number;
}
type SubmitOptions = {
  retryDraft?: IChatMessage
  queued?: QueuedChatMessage
}

// Keep replies grounded in private uploads or interview evidence from loading remote images.
const sanitizePrivateReply: ComponentProps<typeof Viewer>['sanitize'] = schema => ({
  ...schema,
  tagNames: schema.tagNames?.filter(tag => tag !== 'img'),
})

const userStopped = new DOMException('已停止生成', 'AbortError')

export type ChatConversationContext = {
  historySession: IChatSession[]
  modelSelection?: ChatModelSelection
  modelPicker: ChatModelPickerProps
  queueBySession: Record<string, QueuedChatMessage[]>
  setQueueBySession: React.Dispatch<React.SetStateAction<Record<string, QueuedChatMessage[]>>>
  sendingQueued: React.MutableRefObject<Set<string>>
  movingQueued: React.MutableRefObject<Set<string>>
  getHistoryChatSession: () => void
  streamBySession: Record<string, ChatStreamState>
  setStreamBySession: React.Dispatch<React.SetStateAction<Record<string, ChatStreamState>>>
  messagesBySession: Record<string, IChatMessage[]>
  setMessagesBySession: React.Dispatch<React.SetStateAction<Record<string, IChatMessage[]>>>
  abortControllerMapRef: React.MutableRefObject<Record<string, AbortController | undefined>>
  queueEnabled: boolean
  toggleQueue: () => void
  openSideConversation: (sessionUuid: string, item: QueuedChatMessage) => Promise<void>
}

export function ChatConversation({ sessionUuid, chat, onMissing, compact }: {
  sessionUuid: string
  chat: ChatConversationContext
  onMissing: () => void
  compact?: boolean
}) {
  const attachmentDraft = useChatDraft(sessionDraftScope(sessionUuid))
  const [savingAttachmentMessage, setSavingAttachmentMessage] = useState('')
  const [editingQueueId, setEditingQueueId] = useState('')
  const [movingQueueId, setMovingQueueId] = useState('')
  const [mode, setmode] = useState(0) // 是否选中思考模型，默认 0 为不选择
  const { textareaRef } = useAutoResizeTextarea({ value: attachmentDraft.text, minHeight: 44, maxHeight: 280 })
  const [messageApi, contextHolder] = antdMessage.useMessage()
  const {
    historySession,
    modelSelection: preferredSelection,
    modelPicker: preferredPicker,
    queueBySession,
    setQueueBySession,
    sendingQueued,
    movingQueued,
    queueEnabled,
    toggleQueue,
    openSideConversation,
    getHistoryChatSession,
    streamBySession,
    setStreamBySession,
    messagesBySession,
    setMessagesBySession,
    abortControllerMapRef
  } = chat
  const queue = queueBySession[sessionUuid] ?? []
  const nextQueued = queue[0]
  const currentMessages = messagesBySession[sessionUuid] ?? []
  const currentStream = streamBySession[sessionUuid] ?? { isStreaming: false, content: '' } // 获取当前会话的流式字典信息
  const currentSession = historySession.find(item => item.uuid === sessionUuid)
  const official = currentSession?.scene_type === 'official-application'
  const { selection: modelSelection, picker: modelPicker, error: modelError } =
    useApplicationModel(official ? sessionUuid : undefined, preferredPicker, preferredSelection)
  const applicationControls = useRef<OfficialApplicationControls>(null)
  const ordinary = official || currentSession?.scene_type === 'chat' || Boolean(nextQueued || currentStream.ordinary)
  const turnReplies = useMemo(() => repliesByQuestion(currentMessages), [currentMessages])
  const [serverWork, setServerWork] = useState<{ uuid: string; answerId: number; attemptId?: string }>()
  const [syncedSession, setSyncedSession] = useState('')
  const remoteAnswerId = serverWork?.uuid === sessionUuid ? serverWork.answerId : undefined
  const hasPrivateAttachments = currentStream.hasPrivateAttachments || currentMessages.some(message => message.attachments?.length)
  const sanitizeReply = !currentSession || currentSession.scene_type === 'interview-learning' || hasPrivateAttachments ? sanitizePrivateReply : undefined
  const [studyState, setStudyState] = useState<{ uuid: string; progress: StudyProgress }>()
  const study = studyState?.uuid === sessionUuid ? studyState.progress : undefined
  const [openHintId, setOpenHintId] = useState<number | null>(null)
  const lastMessage = currentMessages.at(-1)
  const hintMessageId = study?.coached
    ? study.stage !== 'ready' && lastMessage?.role === 'ai' ? lastMessage.id : undefined
    : study && (currentMessages.some(message => message.id === study.feedbackId) ? study.feedbackId : study.startId)
  const needsDiagnosis = study?.canDiagnose && !study.coached
  const attemptedDiagnosis = useRef(new Set<string>())
  const submitting = useRef(new Set<string>())
  const [studyFailures, setStudyFailures] = useState<Record<string, string>>({})
  const [studyReadFailures, setStudyReadFailures] = useState<Record<string, boolean>>({})
  const studyReadFailed = studyReadFailures[sessionUuid]
  const [advancing, setAdvancing] = useState(false)
  const messageReads = useRef<Record<string, number>>({})
  const currentSessionTitle = currentSession?.session_title ?? ''

  const currentSessionUuidRef = useRef(sessionUuid)
  currentSessionUuidRef.current = sessionUuid

  const isTempAiMessage = (message?: IChatMessage) =>
    message?.role === 'ai' && typeof message.id === 'number' && message.id < 0

  const createTempAiMessage = (content: string): IChatMessage => ({
    id: -Date.now(),
    role: 'ai',
    content,
    thinking_mode: 0,
    created_at: new Date().toISOString()
  })

  const mergeMessagesWithLocalPartial = (serverMessages: IChatMessage[], localMessages: IChatMessage[]) => {
    const lastLocalMessage = localMessages[localMessages.length - 1]
    const lastServerMessage = serverMessages[serverMessages.length - 1]

    if (isTempAiMessage(lastLocalMessage) && lastServerMessage?.role !== 'ai') {
      return [...serverMessages, lastLocalMessage]
    }

    return serverMessages
  }

  const upsertLocalAiMessage = (targetSessionUuid: string, content: string) => {
    if (!content.trim()) return

    setMessagesBySession(pre => {
      const messages = pre[targetSessionUuid] ?? []
      const lastMessage = messages[messages.length - 1]

      if (isTempAiMessage(lastMessage)) {
        return {
          ...pre,
          [targetSessionUuid]: [...messages.slice(0, -1), { ...lastMessage, content }]
        }
      }

      return {
        ...pre,
        [targetSessionUuid]: [...messages, createTempAiMessage(content)]
      }
    })
  }

  // ai回复时，自动跟随 ai 的 hook
  const {
    containerRef: chatContainerRef,
    endRef,
    showJumpToBottom,
    onUserScroll,
    onUserWheel,
    scrollToBottomAndLock
  } = useStreamingAutoFollow({
    isStreaming: currentStream.isStreaming,
    depKey: `${currentMessages.length}-${currentStream.content.length}-${currentStream.applicationCards?.length ?? 0}`,
    bottomThreshold: 24,
  })

  // 获取指定会话对应的聊天记录
  const getCurrentChatMessage = async (targetSessionUuid = sessionUuid) => {
    if (!targetSessionUuid) {
      onMissing()
      return
    }

    const guided = targetSessionUuid === sessionUuid && (study || currentSession?.scene_type === 'interview-learning')
    const read = (messageReads.current[targetSessionUuid] || 0) + 1
    messageReads.current[targetSessionUuid] = read
    try {
      const readHistory = () => getChatMessageAPI(targetSessionUuid, AbortSignal.timeout(8000))
      const res = guided ? await readHistory() : await retryChatRead(readHistory)
      if (messageReads.current[targetSessionUuid] !== read) return
      const progress = res.study as StudyProgress | undefined
      if (currentSessionUuidRef.current === targetSessionUuid && progress) {
        setStudyState({ uuid: targetSessionUuid, progress })
      }
      if (currentSessionUuidRef.current === targetSessionUuid) {
        setSyncedSession(targetSessionUuid)
        setStudyReadFailures(previous => ({ ...previous, [targetSessionUuid]: false }))
        setServerWork(res.activeAnswerId ? { uuid: targetSessionUuid, answerId: res.activeAnswerId, attemptId: res.activeAttemptId } : undefined)
      }
      setMessagesBySession(pre => ({
        ...pre,
        [targetSessionUuid]: (ordinary ? mergeOrdinaryMessages : mergeMessagesWithLocalPartial)(res.data, pre[targetSessionUuid] ?? [])
      }))
      return progress
    } catch (error) {
      if (messageReads.current[targetSessionUuid] !== read || currentSessionUuidRef.current !== targetSessionUuid) return
      const status = (error as { response?: { status?: number } })?.response?.status
      if (status !== 404) {
        setStudyReadFailures(previous => ({ ...previous, [targetSessionUuid]: true }))
      } else {
        onMissing()
      }
      console.error('获取聊天记录失败:', error)

    }
  }

  // Refresh can reconnect to a still-running server operation without resubmitting it.
  useEffect(() => {
    if (!remoteAnswerId || currentStream.isStreaming || studyReadFailed) return
    const timer = window.setTimeout(() => { void getCurrentChatMessage() }, 1400)
    return () => clearTimeout(timer)
  }, [serverWork, sessionUuid, currentStream.isStreaming, studyReadFailed])

  const finishStep = async () => {
    const step = study?.steps[study.index]
    if (!study || !step || advancing || currentStream.isStreaming) return
    setAdvancing(true)
    try {
      await httpInstance({ url: '/interview/' + encodeURIComponent(sessionUuid) + '/advance', method: 'post',
        data: { stepId: step.id, startId: study.startId, feedbackId: study.feedbackId } })
    } catch (error) {
      messageApi.error(error instanceof Error ? error.message : '进度保存失败，请重试。')
    } finally {
      await getCurrentChatMessage(sessionUuid)
      setAdvancing(false)
    }
  }

  // handleSubmit 统一提交问题逻辑 （子路由里 不需要 创建聊天会话）（这里分 新对话 和 旧对话）
  const handleSubmit = async (options: SubmitOptions = {}) => {
    const activeSessionUuid = sessionUuid

    if (!activeSessionUuid) {
      onMissing()
      return
    }

    const queued = options.queued
    const attachments = queued?.attachments ?? options.retryDraft?.unsentAttachments ?? attachmentDraft.attachments
    const userMessage = (queued?.content ?? options.retryDraft?.content ?? attachmentDraft.text).trim() || (attachments.length ? '请查看附件。' : '')
    const currentMode = queued?.mode ?? options.retryDraft?.thinking_mode ?? mode
    if ((!queued && attachmentDraft.reading) || userMessage === '' || submitting.current.has(activeSessionUuid) || abortControllerMapRef.current[activeSessionUuid]
      || (activeSessionUuid === sessionUuid && (advancing || needsDiagnosis || study?.pendingAnswer || (!ordinary && studyReadFailed) || remoteAnswerId))) return
    submitting.current.add(activeSessionUuid)
    let answerId: number | undefined

    // An automatically dispatched follow-up should respect the reader's position.
    if (!queued && currentSessionUuidRef.current === activeSessionUuid) {
      scrollToBottomAndLock()
    }

    const clientRequestId = ordinary ? queued?.requestId ?? options.retryDraft?.client_request_id ?? crypto.randomUUID() : undefined
    const draftId = options.retryDraft?.id ?? -Date.now()
    const localQuestion: IChatMessage = { role: 'user', content: userMessage, thinking_mode: currentMode,
      attachments: attachments.map(({ kind, name }) => ({ kind, name })), created_at: new Date().toISOString() }
    setSavingAttachmentMessage(activeSessionUuid)
    try {
      const findSaved = async (): Promise<number | undefined> => {
        const history = await getChatMessageAPI(activeSessionUuid, AbortSignal.timeout(8000))
        return history.data.find((item: IChatMessage) => item.role === 'user' && item.client_request_id === clientRequestId)?.id
      }
      // An earlier save may have committed even when the browser lost its acknowledgement.
      if (options.retryDraft && clientRequestId) answerId = await findSaved()
      if (!answerId) {
        try {
          const saved = await addChatMessageAPI({ session_uuid: activeSessionUuid, role: 'user', content: userMessage,
            clientRequestId, ...(attachments.length && { attachments }) }, AbortSignal.timeout(15_000))
          answerId = saved.data.id
        } catch (error) {
          const status = (error as { response?: { status?: number } })?.response?.status
          if (clientRequestId && (!status || status >= 500 || status === 408)) answerId = await findSaved().catch(() => undefined)
          if (!answerId) throw error
        }
      }
      if (!answerId) throw new Error('暂时无法确认问题是否已保存。')
      if (ordinary || study?.coached) {
        const message = { ...localQuestion, id: answerId, client_request_id: clientRequestId }
        messageReads.current[activeSessionUuid] = (messageReads.current[activeSessionUuid] || 0) + 1
        setMessagesBySession(previous => {
          const current = (previous[activeSessionUuid] ?? []).filter(item => item.id !== draftId)
          return { ...previous, [activeSessionUuid]: current.some(item => item.id === answerId) ? current : [...current, message] }
        })
      } else {
        await getCurrentChatMessage(activeSessionUuid)
      }
    } catch (error) {
      if (queued) {
        submitting.current.delete(activeSessionUuid)
        const response = (error as { response?: { data?: { code?: string } } })?.response
        if (response?.data?.code === 'busy') {
          await getCurrentChatMessage(activeSessionUuid)
          return { status: 'busy' } as const
        }
        return { status: 'failed', message: error instanceof Error ? error.message : '消息暂时无法发送。' } as const
      }
      if (ordinary) {
        const status = (error as { response?: { status?: number } })?.response?.status
        const rejected = status && status >= 400 && status < 500 && status !== 408
        const unsent: IChatMessage = { ...localQuestion, id: draftId, client_request_id: clientRequestId, unsentAttachments: attachments,
          localIssue: { text: rejected && error instanceof Error ? '问题未发送。' + error.message : '尚未确认问题已保存。请检查网络后重试发送。' } }
        setMessagesBySession(previous => ({ ...previous, [activeSessionUuid]: [
          ...(previous[activeSessionUuid] ?? []).filter(item => item.id !== draftId), unsent,
        ] }))
        if (!options.retryDraft) attachmentDraft.clear()
      } else if (study) {
        const progress = await getCurrentChatMessage(activeSessionUuid)
        if (progress?.pendingAnswer?.trim() === userMessage.trim() && currentSessionUuidRef.current === activeSessionUuid) {
          attachmentDraft.clear()
        } else if (progress) messageApi.error('练习回答还没发送，稍后可以重试。')
      } else {
        messageApi.error(error instanceof Error ? error.message : '消息暂时无法发送，请重试。')
      }
      submitting.current.delete(activeSessionUuid)
      return
    } finally {
      setSavingAttachmentMessage(current => current === activeSessionUuid ? '' : current)
    }

    if (!queued && !options.retryDraft) attachmentDraft.clear()

    submitting.current.delete(activeSessionUuid)
    await generateAiReply({ activeSessionUuid, userMessage, currentMode, coached: study?.coached, answerId, hasAttachments: Boolean(attachments.length),
      selection: queued ? queued.modelSelection : modelSelection })
    return { status: 'sent' } as const
  }

  // 流式调用 AI 大模型（从 handleSubmit 中提取，handleRetry 复用）
  // 负责：开启流式状态 → SSE 调用 → 回调更新流内容/搜索状态/来源 → 结束后保存本地临时消息 → 刷新服务端消息列表
  const generateAiReply = async ({ activeSessionUuid, userMessage, currentMode, studyAction, coached, answerId, hasAttachments, checkFirst, generationRequestId, selection = modelSelection }: {
    activeSessionUuid: string; userMessage: string; currentMode: number; studyAction?: 'diagnose'; coached?: boolean; answerId?: number;
    selection?: ChatModelSelection; checkFirst?: boolean; generationRequestId?: string;
    hasAttachments?: boolean;
  }) => {
    if (abortControllerMapRef.current[activeSessionUuid]) return
    const guided = coached || studyAction === 'diagnose'
    const plain = ordinary && !guided && Boolean(answerId)
    if (!plain) setStudyFailures(previous => ({ ...previous, [activeSessionUuid]: '' }))
    // 1. 开启流式生成状态
    setStreamBySession(pre => ({ ...pre, [activeSessionUuid]: { isStreaming: true, content: '', answerId, ordinary: plain, generationRequestId,
      hasPrivateAttachments: hasAttachments || pre[activeSessionUuid]?.hasPrivateAttachments,
      studyStatus: studyAction ? 'diagnosing' : coached ? 'practicing' : undefined } }))

    // 2. 创建 AbortController，用于「暂停回复」按钮取消请求
    const controller = new AbortController()
    abortControllerMapRef.current[activeSessionUuid] = controller

    let streamedContent = ''
    let cards: ChatApplicationCard[] | undefined
    let commandReceipt: Promise<unknown> | undefined

    let attemptId: string | undefined
    let stopRequest: Promise<unknown> | undefined
    const stopOwnedAttempt = () => {
      if (controller.signal.reason !== userStopped || !answerId || !attemptId) return
      stopRequest = stopChatReplyAPI(activeSessionUuid, answerId, attemptId).catch(() => {
        messageApi.warning('停止请求尚未确认，可以重新读取对话查看进度。')
      })
    }
    controller.signal.addEventListener('abort', stopOwnedAttempt, { once: true })

    const send = () => {
      attemptId = plain ? crypto.randomUUID() : undefined
      cards = undefined
      return callChatStreamAPI(
        currentMode,
        userMessage,
        activeSessionUuid,
        (content) => {
          streamedContent = content
          setStreamBySession(pre => ({ ...pre, [activeSessionUuid]: { ...pre[activeSessionUuid], isStreaming: true, content } }))
        },
        (query) => {
          // 更新搜索状态
          setStreamBySession(pre => ({
            ...pre, [activeSessionUuid]: { ...pre[activeSessionUuid], isSearching: true, searchQuery: query }
          }))
        },
        (sources) => {
          // 更新搜索来源结果
          setStreamBySession(pre => ({
            ...pre, [activeSessionUuid]: { ...pre[activeSessionUuid], sources }
          }))
        },
        undefined,
        false,
        coached ? AbortSignal.any([controller.signal, AbortSignal.timeout(75_000)]) : controller.signal,
        studyAction,
        studyStatus => setStreamBySession(pre => ({ ...pre, [activeSessionUuid]: { ...pre[activeSessionUuid], studyStatus } })),
        answerId,
        selection,
        () => setStreamBySession(pre => ({ ...pre, [activeSessionUuid]: { ...pre[activeSessionUuid], finishing: true } })),
        attemptId ? { generationRequestId, attemptId } : undefined,
        applicationCards => {
          cards = applicationCards
          setStreamBySession(pre => ({ ...pre, [activeSessionUuid]: { ...pre[activeSessionUuid], applicationCards } }))
        },
        command => {
          if (!official || commandReceipt) return
          const controls = !controller.signal.aborted && currentSessionUuidRef.current === activeSessionUuid && applicationControls.current
          const unavailable = command.jobIds.map((jobId): ChatApplicationResult => ({ jobId, status: 'unavailable' }))
          commandReceipt = Promise.resolve(controls ? controls.execute(command) : unavailable).then(results =>
            retryChatRead(() => httpInstance({ url: '/chat/application-command-result', method: 'post',
              data: { session_uuid: activeSessionUuid, receipt: { id: command.id, results } } }), undefined, 3))
            .catch(() => messageApi.warning('浏览器操作回执未同步，请查看岗位卡。'))
        },
      )
    }

    try {
      if (plain && answerId) {
        const result = await recoverOrdinaryReply({
          answerId, generationRequestId, checkFirst, signal: controller.signal,
          send, received: () => streamedContent,
          read: async () => {
            const history: ReplyHistory = await getChatMessageAPI(activeSessionUuid, AbortSignal.any([controller.signal, AbortSignal.timeout(6000)]))
            if (history.activeAnswerId !== answerId || history.activeAttemptId !== attemptId) attemptId = undefined
            return history
          },
          reconnecting: checkingReply => setStreamBySession(previous => ({ ...previous, [activeSessionUuid]: {
            ...previous[activeSessionUuid], checkingReply, finishing: false, isSearching: false,
          } })),
        })
        setMessagesBySession(previous => {
          const local = previous[activeSessionUuid] ?? []
          const rows = result.history ? mergeOrdinaryMessages(result.history, local) : local
          const existing = repliesByQuestion(rows).get(answerId)
          const updated = rows.map(row => row.id === answerId ? { ...row, localIssue: result.issue } : row)
          if (result.content?.trim() && (!existing || (!result.partial && generationRequestId))) {
            const localReply: IChatMessage = { ...createTempAiMessage(result.content), partial: result.partial,
              reply_to_id: answerId, generation_request_id: generationRequestId, applicationCards: cards }
            if (existing) updated.splice(updated.indexOf(existing), 1)
            updated.push(localReply)
          }
          return { ...previous, [activeSessionUuid]: mergeOrdinaryMessages(updated, []) }
        })
      } else {
        streamedContent = await send()
        if (streamedContent.trim() && !guided) upsertLocalAiMessage(activeSessionUuid, streamedContent)
      }
    } catch (error) {
      if (!controller.signal.aborted) setStudyFailures(previous => ({ ...previous,
        [activeSessionUuid]: error instanceof Error ? error.message : '本轮没有完成，请重试。' }))
    } finally {
      controller.signal.removeEventListener('abort', stopOwnedAttempt)
      attemptId = undefined
      await stopRequest
      await commandReceipt
      await getCurrentChatMessage(activeSessionUuid)
      setStreamBySession(pre => ({ ...pre, [activeSessionUuid]: { ...pre[activeSessionUuid], isStreaming: false, checkingReply: false, finishing: false, content: '' } }))
      if (abortControllerMapRef.current[activeSessionUuid] === controller) {
        delete abortControllerMapRef.current[activeSessionUuid]
      }

      getHistoryChatSession() // 刷新左侧历史会话记录
    }
  }

  const startDiagnosis = () => {
    attemptedDiagnosis.current.add(sessionUuid)
    return generateAiReply({ activeSessionUuid: sessionUuid, userMessage: '', currentMode: mode, studyAction: 'diagnose' })
  }

  useEffect(() => {
    if (needsDiagnosis && !attemptedDiagnosis.current.has(sessionUuid)) void startDiagnosis()
  }, [sessionUuid, needsDiagnosis])

  // 回车 -> 提交问题
  const sendFromComposer = (shortcut?: string) => {
    if (!ordinary) { void handleSubmit(); return }
    const attachments = shortcut ? [] : attachmentDraft.attachments
    const content = shortcut ?? (attachmentDraft.text.trim() || (attachments.length ? '请查看附件。' : ''))
    if (!content || (!shortcut && attachmentDraft.reading)) return
    if (content.length > 50_000) { messageApi.error('这条消息太长，请拆分后发送。'); return }
    if (queue.length >= 8) { messageApi.info('最多可以排队 8 条消息，请等待或移除一条。'); return }
    const item: QueuedChatMessage = { requestId: crypto.randomUUID(), content, mode, modelSelection, attachments }
    setQueueBySession(previous => {
      const items = previous[sessionUuid] ?? []
      if (queueEnabled) return { ...previous, [sessionUuid]: [...items, item] }
      const priority = sendingQueued.current.has(sessionUuid) ? 1 : 0
      return { ...previous, [sessionUuid]: [...items.slice(0, priority), item, ...items.slice(priority)] }
    })
    if (!queueEnabled) stopCurrentTurn()
    if (!shortcut) attachmentDraft.clear()
  }

  const changeQueued = (id: string, retry = false) => {
    if (queueItemLocked(id)) return
    setQueueBySession(previous => ({ ...previous, [sessionUuid]: retry
      ? (previous[sessionUuid] ?? []).map(item => item.requestId === id ? { ...item, failure: undefined, waitedForTurn: false } : item)
      : (previous[sessionUuid] ?? []).filter(item => item.requestId !== id) }))
  }

  function queueItemLocked(id: string) {
    return movingQueued.current.has(id) || (nextQueued?.requestId === id && sendingQueued.current.has(sessionUuid))
  }

  function editQueued(id: string, text: string) {
    if (queueItemLocked(id)) return
    setQueueBySession(previous => ({
      ...previous,
      [sessionUuid]: (previous[sessionUuid] ?? []).map(item => item.requestId === id
        ? { ...item, content: text, requestId: crypto.randomUUID(), failure: undefined, waitedForTurn: false }
        : item),
    }))
    setEditingQueueId('')
  }

  function steerWith(item: QueuedChatMessage) {
    if (queueItemLocked(item.requestId)) return
    setQueueBySession(previous => {
      const items = (previous[sessionUuid] ?? []).filter(entry => entry.requestId !== item.requestId)
      const priority = sendingQueued.current.has(sessionUuid) ? 1 : 0
      return { ...previous, [sessionUuid]: [...items.slice(0, priority), item, ...items.slice(priority)] }
    })
    stopCurrentTurn()
  }

  async function moveToSideChat(item: QueuedChatMessage) {
    if (queueItemLocked(item.requestId) || item.failure || movingQueueId) return
    movingQueued.current.add(item.requestId)
    setMovingQueueId(item.requestId)
    try { await openSideConversation(sessionUuid, item) }
    catch (error) { messageApi.error(error instanceof Error ? error.message : '暂时无法打开侧边聊天。') }
    finally { movingQueued.current.delete(item.requestId); setMovingQueueId('') }
  }

  const keydownQuestion = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return // 防 中文输入法回车误发送

    if (e.key === 'Enter' && !e.shiftKey) { // Enter 且没按 Shift：阻止默认换行，执行发送
      e.preventDefault()
      if (!e.repeat) sendFromComposer()
    }
  }

  // 暂停回复按钮
  const handleStopGeneration = () => {
    abortControllerMapRef.current[sessionUuid]?.abort(userStopped)
  }

  function stopCurrentTurn() {
    if (abortControllerMapRef.current[sessionUuid]) { handleStopGeneration(); return }
    if (serverWork?.uuid !== sessionUuid || !serverWork.attemptId) return
    void stopChatReplyAPI(sessionUuid, serverWork.answerId, serverWork.attemptId)
      .then(() => getCurrentChatMessage())
      .catch(() => messageApi.error('暂时无法停止，请重试。'))
  }

  // 引用
  const handleQuote = async (message: IChatMessage, index: number) => {
    if (!message.id || message.id <= 0 || currentStream.isStreaming) {
      messageApi.info('请等待回复保存完成后再引用')
      return
    }
    const userMessage = currentMessages.slice(0, index).reverse().find(item => item.role === 'user')

    try {
      await addCitationAPI({ text: message.content, question: userMessage?.content, messageId: message.id, sourceId: sessionUuid, sourceTitle: currentSessionTitle, sourceType: 'chat' })
      messageApi.success('引用成功')
    } catch (error) {
      messageApi.error('引用失败')
      console.log('引用失败', error)
    }
  }

  // Regenerate in place for ordinary chat. Older interview guides still use their original delete/reply flow.
  const handleRetry = async (message: IChatMessage, index: number) => {
    if (currentStream.isStreaming || submitting.current.has(sessionUuid) || sendingQueued.current.has(sessionUuid) || !message.id) return

    // 通过 index 向前查找最近的一条 user 消息，作为重试的原始问题
    const userMessage = currentMessages.slice(0, index).reverse().find(item => item.role === 'user')
    if (!userMessage) return

    if (ordinary) {
      if (!userMessage.id) return
      await generateAiReply({ activeSessionUuid: sessionUuid, userMessage: userMessage.content, currentMode: mode,
        answerId: userMessage.id, checkFirst: true, generationRequestId: crypto.randomUUID() })
      return
    }
    // 1. 从数据库删除旧的 AI 回复
    try {
      await deleteChatMessageAPI(message.id)
    } catch (error) {
      messageApi.error('删除失败，无法重试')
      console.error('删除旧回复失败:', error)
      return
    }

    // 2. 从本地消息列表中移除旧 AI 回复
    setMessagesBySession(pre => {
      const messages = pre[sessionUuid] ?? []
      // 去除掉 id 不等于当前选中的这个 message.id 的 AI 回复，其余的保留
      return { ...pre, [sessionUuid]: messages.filter(m => m.id !== message.id) }
    })

    // 3. 复用 generateAiReply 重新生成 AI 回复
    scrollToBottomAndLock()
    await generateAiReply({ activeSessionUuid: sessionUuid, userMessage: userMessage.content, currentMode: mode, answerId: userMessage.id })
  }

  // 当 动态路由 id 发生改变，就调用方法，获取当前 会话id 下的聊天记录
  useEffect(() => {
    getCurrentChatMessage() // 获取到当前 会话id 的数据，显示在界面中
  }, [sessionUuid])

  // The server accepts one turn at a time. Read its state before dispatching the next question.
  useEffect(() => {
    if (!nextQueued || nextQueued.failure || nextQueued.requestId === editingQueueId || movingQueued.current.has(nextQueued.requestId) ||
      syncedSession !== sessionUuid || studyReadFailed || remoteAnswerId ||
      currentStream.isStreaming || savingAttachmentMessage === sessionUuid || sendingQueued.current.has(sessionUuid)) return
    sendingQueued.current.add(sessionUuid)
    void handleSubmit({ queued: nextQueued }).then(result => {
      sendingQueued.current.delete(sessionUuid)
      if (!result) return
      setQueueBySession(previous => {
        const items = previous[sessionUuid]
        if (!items?.some(item => item.requestId === nextQueued.requestId)) return previous
        const retryBusy = result.status === 'busy' && !nextQueued.waitedForTurn
        const failure = result.status === 'failed' ? result.message : '上一条回复仍在处理，请稍后重试发送。'
        return { ...previous, [sessionUuid]: result.status === 'sent' ? items.filter(item => item.requestId !== nextQueued.requestId)
          : items.map(item => item.requestId === nextQueued.requestId
            ? { ...item, waitedForTurn: retryBusy, failure: retryBusy ? undefined : failure } : item) }
      })
    })
  }, [nextQueued, sessionUuid, syncedSession, studyReadFailed, remoteAnswerId, currentStream.isStreaming, savingAttachmentMessage, editingQueueId, movingQueueId])

  // // 流式结束后再统一高亮代码，避免流式阶段高频闪烁与滚动抖动
  // useLayoutEffect(() => {
  //   if (currentStream.isStreaming) return

  //   const container = chatContainerRef.current
  //   if (!container) return

  //   const codeBlocks = container.querySelectorAll<HTMLElement>('.markdown-body pre code')
  //   codeBlocks.forEach((block) => {
  //     if (!block.classList.contains('hljs')) {
  //       hljs.highlightElement(block)
  //     }
  //   })
  // }, [currentMessages, currentStream.isStreaming, sessionUuid])


  const composerDisabled = !ordinary && (advancing || savingAttachmentMessage === sessionUuid || Boolean(remoteAnswerId || studyReadFailed || needsDiagnosis || study?.pendingAnswer))
  const supportedDraft = ordinary ? attachmentDraft : undefined
  const visibleQueue = nextQueued && !nextQueued.failure && currentMessages.some(message => message.client_request_id === nextQueued.requestId)
    ? queue.slice(1) : queue
  const durableStreamReply = currentStream.isStreaming && currentStream.ordinary && currentStream.answerId
    ? turnReplies.get(currentStream.answerId) : undefined
  // History can arrive with the final answer while its first graphemes are still being painted.
  // A replacement can show the previous answer until the new reply starts.
  const waitingForReplacement = currentStream.generationRequestId && !currentStream.content
    && durableStreamReply?.generation_request_id !== currentStream.generationRequestId
  const hiddenReply = waitingForReplacement ? undefined : durableStreamReply
  function applicationResults(cards?: ChatApplicationCard[]) {
    if (!official || !cards?.length) return null
    return <ul className={styles.applicationResults} aria-label="投递进度结果">
      {cards.map(card => <li key={card.jobId}>
        <button type="button" className={styles.nextStep} onClick={() => {
          const element = document.getElementById(officialJobAnchor(sessionUuid, card.jobId))
          element?.scrollIntoView({ block: 'nearest' })
          element?.focus({ preventScroll: true })
          onUserScroll()
        }}>{card.label}</button>
      </li>)}
    </ul>
  }
  const streamBubble = currentStream.isStreaming && (
    <div className={styles.aiReply}>
      {applicationResults(currentStream.applicationCards)}
      {/* 搜索状态栏 */}
      {currentStream.isSearching && (
        <div className={styles.searchStatusBar}>
          <div className={styles.searchStatusLeft}>
            <SearchOutlined className={styles.searchIcon} />
            <span className={styles.searchLabel}>搜索网页</span>
            <span className={styles.searchDivider} />
            <span className={styles.searchQuery}>
              {currentStream.sources && currentStream.sources.length > 0
                ? currentStream.sources.map(s => s.title).join(' ')
                : currentStream.searchQuery
              }
            </span>
          </div>
          {currentStream.sources && currentStream.sources.length > 0 && (
            <div className={styles.searchStatusRight}>
              {currentStream.sources.length} 个结果
            </div>
          )}
        </div>
      )}
      {currentStream.content ? (
        <div className={styles.streamingContent}>
          <div className={styles.markdownContent}>
            <Viewer
              value={normalizeMarkdownText(currentStream.content)}
              plugins={markdownPluginsNoHighlight}
              sanitize={sanitizeReply}
            />
          </div>
        </div>
      ) : currentStream.studyStatus ? (
        <div className={styles.studyStatus} role="status">{currentStream.studyStatus === 'diagnosing' ? '正在核对整场问答，找出优先练习的问题…' : '正在对照原题和你的回答…'}</div>
      ) : !currentStream.isSearching && !currentStream.checkingReply ? <ChatWaiting /> : null}
      {currentStream.checkingReply && <p className={styles.studyStatus} role="status">正在重连，核对已保存的回复…</p>}
    </div>
  )

  const recoveryFor = (question: IChatMessage) => {
    if (!ordinary || !question.id) return null
    if (currentStream.isStreaming && currentStream.answerId === question.id) return streamBubble
    if (remoteAnswerId === question.id) return (
      <div className={styles.aiReply} role="status">正在核对这条回复…
        {serverWork?.attemptId && <button type="button" className={styles.nextStep} onClick={() => {
          stopCurrentTurn()
        }}>停止生成</button>}
      </div>
    )
    const reply = turnReplies.get(question.id)
    if (reply?.content.trim() && !question.localIssue && !question.reply_error_code) return null
    // Saved partial replies carry their own status and a deliberate regenerate action.
    if (reply?.partial && question.localIssue?.previousGeneration === undefined && !question.localIssue?.model) return null
    const issue = question.localIssue ?? issueForCode(question.reply_error_code)
    const unsent = question.id < 0
    return <div className={styles.aiReply}>
      <p role="status" className={styles.studyStatus}>{issue.text}</p>
      {issue.model && <>
        <button type="button" className={styles.nextStep} onClick={modelPicker.onRefresh}>刷新模型列表</button>{' '}
        <Link to="/workspace/models" target="_blank" rel="noopener">前往工作台配置模型</Link>{' '}
      </>}
      {(!reply?.content.trim() || unsent) && <button type="button" className={styles.nextStep}
        disabled={currentStream.isStreaming || Boolean(remoteAnswerId) || savingAttachmentMessage === sessionUuid || sendingQueued.current.has(sessionUuid)}
        onClick={() => {
          if (unsent) void handleSubmit({ retryDraft: question })
          else void generateAiReply({ activeSessionUuid: sessionUuid, userMessage: question.content, currentMode: mode,
            answerId: question.id, checkFirst: true, hasAttachments: Boolean(question.attachments?.length) })
        }}>{unsent ? '重试发送' : '重试回复'}</button>}
    </div>
  }
  return (
    <ChatAttachmentDropArea className={`${styles.container} ${compact ? styles.sideChat : ''} ${currentSession?.scene_type === 'interview-learning' ? styles.studyPage : ''}`}
      draft={supportedDraft} disabled={composerDisabled}>
      {contextHolder}
      {/* 聊天对话框 */}
      <div className={styles.top}>
        <div className={styles.title}>{currentSessionTitle}</div>
        {currentSession?.scene_type === 'interview-learning' && <InterviewStudyContext key={sessionUuid} sessionUuid={sessionUuid} />}
        {study?.score && <InterviewScore score={study.score} />}
        {study && !needsDiagnosis && study.steps.length > 0 && <StepProgress label="面试复盘学习进度" items={study.steps.map((step, index) => {
          const complete = !step.skipped && (index < study.index || (index === study.index && study.stage === 'ready'))
          return { ...step, current: index === study.index, state: complete ? 'confirmed' : 'pending',
            status: step.skipped ? '已跳过' : complete ? '已达标' : index === study.index ? '正在练习' : '待练习' }
        })} />}
        <div className={`${styles.chatConversation} ${study ? styles.guidedConversation : ''}`} role="log" aria-label="对话记录"
          ref={chatContainerRef} onScroll={onUserScroll} onWheel={onUserWheel}>
          {official && <div className={`${styles.aiReply} ${styles.applicationTask}`}>
            <OfficialApplicationTask id={sessionUuid} controls={applicationControls} />
          </div>}
          {/* 历史消息 */}
          {currentMessages.map((message, index) => (needsDiagnosis && message.id === study?.startId) || message === hiddenReply ? null : (
            <Fragment key={message.id}><div
              className={message.role === 'user' ? styles.userMessage : styles.aiReply}
            >
              {/* 流式结束后，在最后一条 AI 消息上保留搜索状态栏 */}
              {message.role === 'ai' && (ordinary && currentStream.answerId ? turnReplies.get(currentStream.answerId)?.id === message.id : index === currentMessages.length - 1) && !currentStream.isStreaming && currentStream.sources && currentStream.sources.length > 0 && (
                <div className={styles.searchStatusBar}>
                  <div className={styles.searchStatusLeft}>
                    <SearchOutlined className={styles.searchIcon} />
                    <span className={styles.searchLabel}>搜索网页</span>
                    <span className={styles.searchDivider} />
                    <span className={styles.searchQuery}>{currentStream.sources.map(s => s.title).join(' ')}</span>
                  </div>
                  <div className={styles.searchStatusRight}>
                    {currentStream.sources.length} 个结果
                  </div>
                </div>
              )}
              {message.role === 'user'
                ? <>
                    {message.attachments && <ChatSentAttachmentList attachments={message.attachments} />}
                    <div className={styles.userQuestion}>{message.content}</div>

                  </>
                : (
                  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: '20px' }}>
                    {applicationResults(message.applicationCards)}
                    <div className={styles.markdownContent}>
                      <Viewer
                        value={normalizeMarkdownText(message.content)}
                        plugins={markdownPluginsNoHighlight}
                        sanitize={sanitizeReply}
                      />
                    </div>
                    {study?.hint && message.id === hintMessageId && message.id != null &&
                      <QuestionOptions hints={[study.hint]} expanded={openHintId === message.id} disabled={advancing || currentStream.isStreaming}
                        onHint={() => setOpenHintId(previous => previous === hintMessageId ? null : hintMessageId ?? null)} />}
                    {Boolean(message.partial) && ordinary && <p role="status" className={styles.studyStatus}>回复已中断，已保留收到的部分。</p>}
                    <div className={styles.markdownBtn}>
                      <CopyReplyButton className={styles.iconBtn} content={message.content} onError={() => { messageApi.error('复制失败') }} />
                      <button className={styles.iconBtn} onClick={() => handleQuote(message, index)} title="引用" aria-label="引用" disabled={!message.id || message.id <= 0 || currentStream.isStreaming}><BookOutlined /></button>
                      {(!study || (!study.coached && !needsDiagnosis && (message.id ?? 0) > study.startId && index === currentMessages.length - 1)) && <button className={styles.iconBtn} onClick={() => handleRetry(message, index)} title={ordinary ? "重新生成" : "重试"} aria-label={ordinary ? "重新生成" : "重试"} disabled={!message.id || (!ordinary && message.id <= 0) || currentStream.isStreaming || sendingQueued.current.has(sessionUuid) || Boolean(remoteAnswerId)}><ReloadOutlined /></button>}
                      {study && study.index < study.steps.length && message.id === study.feedbackId && index === currentMessages.length - 1 &&
                        <button type="button" className={styles.nextStep} disabled={advancing || currentStream.isStreaming} onClick={() => void finishStep()}>
                          {study.index + 1 < study.steps.length ? '这步练好了，继续' : '完成本次学习'}
                        </button>}
                    </div>
                  </div>
                )
              }
            </div>
              {ordinary && message.role === 'user' && <DocumentStudyPanel key={sessionUuid + ':' + message.id} sessionUuid={sessionUuid}
                messageId={message.id} attachments={message.attachments} modelSelection={modelSelection} />}
              {message.role === 'user' && recoveryFor(message)}
            </Fragment>
          ))}
          {currentStream.isStreaming && (!ordinary || !currentStream.answerId || !currentMessages.some(item => item.id === currentStream.answerId)) && streamBubble}
          {!ordinary && !study?.coached && !needsDiagnosis && studyFailures[sessionUuid] && lastMessage?.role === 'user' && !currentStream.isStreaming && (
            <div className={styles.aiReply}>
              <p role="status" className={styles.studyStatus}>{studyFailures[sessionUuid]}</p>
              <button type="button" className={styles.nextStep} onClick={() => void generateAiReply({ activeSessionUuid: sessionUuid,
                userMessage: lastMessage.content, currentMode: mode, answerId: lastMessage.id })}>重试回复</button>
            </div>
          )}
          {studyReadFailed && !currentStream.isStreaming && (
            <div className={styles.aiReply}>
              <p className={styles.studyStatus} role="status">{ordinary ? '暂时无法同步这段对话，可以重新读取。' : '暂时无法同步这段对话，可以重新读取进度。'}</p>
              <button type="button" className={styles.nextStep} onClick={() => void getCurrentChatMessage()}>重新读取对话</button>
            </div>
          )}
          {study && !studyReadFailed && !currentStream.isStreaming && (needsDiagnosis || study.pendingAnswer) && (
            <div className={styles.aiReply}>
              <p className={styles.studyStatus} role="status">{studyFailures[sessionUuid] ||
                (needsDiagnosis ? '可以继续整场诊断。' : '你的回答已保存，可以继续获取反馈。')}</p>
              <button type="button" className={styles.nextStep} onClick={() => {
                if (needsDiagnosis) void startDiagnosis()
                else if (study.pendingAnswer) void generateAiReply({ activeSessionUuid: sessionUuid, userMessage: study.pendingAnswer, currentMode: mode,
                  coached: true, answerId: study.pendingAnswerId })
              }}>{needsDiagnosis ? '重新诊断' : '重试本轮'}</button>
            </div>
          )}
          <div ref={endRef} className={styles.scrollSentinel} aria-hidden="true" />
        </div>
        {showJumpToBottom && <ScrollDownButton className={styles.jumpToBottom} onClick={scrollToBottomAndLock} />}
      </div>
      {modelError && <p role="alert">{modelError}</p>}
      <ChatComposer value={attachmentDraft.text} textareaRef={textareaRef} onChange={event => attachmentDraft.setText(event.target.value)} onKeyDown={keydownQuestion}
        onSend={() => sendFromComposer()} onStop={handleStopGeneration} busy={currentStream.isStreaming} finishing={currentStream.finishing}
        label={official ? '询问投递进度' : undefined}
        toolbar={official && <button type="button" className={styles.nextStep}
          onClick={event => { event.stopPropagation(); sendFromComposer('哪些岗位需要我？') }}>哪些岗位需要我？</button>}
        disabled={composerDisabled} allowFollowups={ordinary} queueEnabled={queueEnabled} onToggleQueue={toggleQueue}
        queuedMessages={<ChatFollowupQueue items={visibleQueue} sendingId={sendingQueued.current.has(sessionUuid) ? nextQueued?.requestId : undefined}
          remove={changeQueued} retry={id => changeQueued(id, true)} editingId={editingQueueId} onEdit={setEditingQueueId}
          saveEdit={editQueued} steer={steerWith} openSide={item => void moveToSideChat(item)}
          canSteer={Boolean(currentStream.isStreaming || remoteAnswerId)} movingId={movingQueueId} queueEnabled={queueEnabled} toggleQueue={toggleQueue} />}
        attachmentDraft={supportedDraft}
        mode={mode} onModeChange={() => setmode(value => value === 0 ? 1 : 0)} modelPicker={modelPicker} />
      <div style={{ fontSize: '12px', fontWeight: '300', textAlign: 'center', marginTop: '5px' }}>内容由 AI 生成，请仔细甄别</div>
    </ChatAttachmentDropArea>

  )
}

export default function ChatId() {
  const { id = '' } = useParams()
  const navigate = useNavigate()
  const chat = useOutletContext<ChatConversationContext>()
  return <ChatConversation key={id} sessionUuid={id} chat={chat} onMissing={() => navigate('/agent-learning/chat', { replace: true })} />
}

