import { BookOutlined, ReloadOutlined, SearchOutlined } from "@ant-design/icons"
import styles from './index.module.less'
import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps } from "react"
import { addChatMessageAPI, callChatStreamAPI, deleteChatMessageAPI, getChatMessageAPI } from "@learning/api/chat"
import type { IChatMessage, IChatSession } from "@learning/types/chat"
import { useNavigate, useOutletContext, useParams } from "react-router"
import { message as antdMessage } from "antd"
import { Viewer } from "@bytemd/react"
import { markdownPluginsNoHighlight, normalizeMarkdownText } from "@learning/utils/markdown"
import { useStreamingAutoFollow } from "@learning/hooks/useStreamingAutoFollow"
import { useAutoResizeTextarea } from "@learning/hooks/useAutoResizeTextarea"
import ChatComposer from "../ChatComposer"
import httpInstance from '@learning/utils/http'
import StepProgress from '../StepProgress'
import InterviewStudyContext from "./InterviewStudyContext"
import InterviewScore, { type InterviewPracticeScore } from "./InterviewScore"
import CopyReplyButton from "../CopyReplyButton"
import QuestionOptions from "../QuestionOptions"
import ScrollDownButton from "@learning/components/ScrollDownButton"
import { addCitationAPI } from "@learning/api/highlight"


type ChatStreamState = {
  isStreaming: boolean
  content: string
  isSearching?: boolean
  searchQuery?: string
  sources?: Array<{ title: string, url: string }>
  studyStatus?: 'diagnosing' | 'practicing'
}
type PendingFirstMessage = {
  sessionUuid: string
  content: string
  mode: number
}
type StudyProgress = {
  steps: { id: string; label: string; skipped?: boolean }[]; index: number; feedbackId: number | null; startId: number; hint?: string;
  canDiagnose?: boolean; coached?: boolean; stage?: 'drill' | 'reanswer' | 'ready';
  score?: InterviewPracticeScore; pendingAnswer?: string; pendingAnswerId?: number;
}
type SubmitOptions = {
  sessionUuid?: string
  content?: string
  mode?: number
}

// The tutor can quote private interview evidence. Prevent remote image loads.
const sanitizeInterviewReply: ComponentProps<typeof Viewer>['sanitize'] = schema => ({
  ...schema,
  tagNames: schema.tagNames?.filter(tag => tag !== 'img'),
})

const ChatId = () => {
  const { id } = useParams() // 获取动态路由
  const sessionUuid = id ?? '' // 获取当前会话uuid
  const navigate = useNavigate()
  const [mode, setmode] = useState(0) // 是否选中思考模型，默认 0 为不选择
  const [searchValue, setSearchValue] = useState('') // 输入框内容
  const { textareaRef } = useAutoResizeTextarea({ value: searchValue, minHeight: 44, maxHeight: 280 })
  const [messageApi, contextHolder] = antdMessage.useMessage()
  const {
    historySession,
    pendingFirstMessageBySession,
    handleNewChatComplete,
    getHistoryChatSession,
    streamBySession,
    setStreamBySession,
    messagesBySession,
    setMessagesBySession,
    abortControllerMapRef
  } = useOutletContext<{ // 从父组件中拿状态和方法 
    historySession: IChatSession[], // 从父组件那，拿到历史会话记录栏数据，这里用来显示 会话记录 title 在对话记录上面
    pendingFirstMessageBySession: Record<string, PendingFirstMessage>,
    handleNewChatComplete: (sessionUuid?: string) => void,
    getHistoryChatSession: () => void,
    streamBySession: Record<string, ChatStreamState>,
    setStreamBySession: React.Dispatch<React.SetStateAction<Record<string, ChatStreamState>>>,
    messagesBySession: Record<string, IChatMessage[]>,
    setMessagesBySession: React.Dispatch<React.SetStateAction<Record<string, IChatMessage[]>>>,
    abortControllerMapRef: React.MutableRefObject<Record<string, AbortController | undefined>>
  }>()
  const pendingFirstMessage = pendingFirstMessageBySession[sessionUuid]
  const currentMessages = messagesBySession[sessionUuid] ?? []
  const currentStream = streamBySession[sessionUuid] ?? { isStreaming: false, content: '' } // 获取当前会话的流式字典信息
  const currentSession = historySession.find(item => item.uuid === sessionUuid)
  const sanitizeReply = currentSession && currentSession.scene_type !== 'interview-learning' ? undefined : sanitizeInterviewReply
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
  const consumedPendingRef = useRef<Record<string, boolean>>({}) // 防止新会话首条消息重复消费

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
    scrollToBottomAndLock
  } = useStreamingAutoFollow({
    isStreaming: currentStream.isStreaming,
    depKey: `${currentMessages.length}-${currentStream.content.length}`,
    bottomThreshold: 24,
  })

  // 获取当前输入框最新值 并 监听输入框是否为空
  const handleInputChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    setSearchValue(e.target.value)
  }

  // 获取指定会话对应的聊天记录
  const getCurrentChatMessage = async (targetSessionUuid = sessionUuid) => {
    if (!targetSessionUuid) {
      navigate('/agent-learning/chat', { replace: true })
      return
    }

    const guided = targetSessionUuid === sessionUuid && (study || currentSession?.scene_type === 'interview-learning')
    const read = (messageReads.current[targetSessionUuid] || 0) + 1
    messageReads.current[targetSessionUuid] = read
    try {
      const res = await getChatMessageAPI(targetSessionUuid, guided ? AbortSignal.timeout(8000) : undefined)
      if (messageReads.current[targetSessionUuid] !== read) return
      const progress = res.study as StudyProgress | undefined
      if (currentSessionUuidRef.current === targetSessionUuid && progress) {
        setStudyState({ uuid: targetSessionUuid, progress })
        setStudyReadFailures(previous => ({ ...previous, [targetSessionUuid]: false }))
      }
      setMessagesBySession(pre => ({
        ...pre,
        [targetSessionUuid]: mergeMessagesWithLocalPartial(res.data, pre[targetSessionUuid] ?? [])
      }))
      return progress
    } catch (error) {
      if (messageReads.current[targetSessionUuid] !== read || currentSessionUuidRef.current !== targetSessionUuid) return
      const status = (error as { response?: { status?: number } })?.response?.status
      if (guided && status !== 404) {
        setStudyReadFailures(previous => ({ ...previous, [targetSessionUuid]: true }))
      } else {
        navigate('/agent-learning/chat', { replace: true })
      }
      console.error('获取聊天记录失败:', error)

    }
  }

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
    const activeSessionUuid = options.sessionUuid ?? sessionUuid

    if (!activeSessionUuid) {
      navigate('/agent-learning/chat', { replace: true })
      return
    }

    const userMessage = options.content ?? searchValue
    const currentMode = options.mode ?? mode
    if (userMessage.trim() === '' || submitting.current.has(activeSessionUuid) || abortControllerMapRef.current[activeSessionUuid]
      || (activeSessionUuid === sessionUuid && (advancing || needsDiagnosis || study?.pendingAnswer || studyReadFailed))) return
    submitting.current.add(activeSessionUuid)
    let answerId: number | undefined

    // 新问题提交时，优先锁定到底部，确保马上跟随 AI 回复区域
    if (currentSessionUuidRef.current === activeSessionUuid) {
      scrollToBottomAndLock()
    }

    // 1. 创建 user 聊天记录
    try {
      const saved = await addChatMessageAPI({ session_uuid: activeSessionUuid, role: 'user', content: userMessage },
        study?.coached ? AbortSignal.timeout(10_000) : undefined)
      if (study?.coached) {
        answerId = saved.data.id
        const message: IChatMessage = { id: answerId, role: 'user', content: userMessage, thinking_mode: currentMode, created_at: new Date().toISOString() }
        setMessagesBySession(previous => {
          const current = previous[activeSessionUuid] ?? []
          return current.some(item => item.id === answerId) ? previous : { ...previous, [activeSessionUuid]: [...current, message] }
        })
      } else {
        await getCurrentChatMessage(activeSessionUuid)
      }
      if (currentSessionUuidRef.current === activeSessionUuid) {
        scrollToBottomAndLock()
      }
    } catch (error) {
      if (study) {
        const progress = await getCurrentChatMessage(activeSessionUuid)
        if (progress?.pendingAnswer?.trim() === userMessage.trim() && currentSessionUuidRef.current === activeSessionUuid) {
          setSearchValue(previous => previous.trim() === userMessage.trim() ? '' : previous)
        } else if (progress) {
          messageApi.error(error instanceof Error ? error.message : '练习回答还没发送，稍后可以重试。')
        }
        submitting.current.delete(activeSessionUuid)
        return
      }
      console.log(error)
    }

    if (currentSessionUuidRef.current === activeSessionUuid) {
      setSearchValue('') // 提交后，清空输入框
    }

    try { await generateAiReply({ activeSessionUuid, userMessage, currentMode, coached: study?.coached, answerId }) }
    finally { submitting.current.delete(activeSessionUuid) }
  }

  // 流式调用 AI 大模型（从 handleSubmit 中提取，handleRetry 复用）
  // 负责：开启流式状态 → SSE 调用 → 回调更新流内容/搜索状态/来源 → 结束后保存本地临时消息 → 刷新服务端消息列表
  const generateAiReply = async ({ activeSessionUuid, userMessage, currentMode, studyAction, coached, answerId }: {
    activeSessionUuid: string; userMessage: string; currentMode: number; studyAction?: 'diagnose'; coached?: boolean; answerId?: number;
  }) => {
    if (abortControllerMapRef.current[activeSessionUuid]) return
    const guided = coached || studyAction === 'diagnose'
    if (guided) setStudyFailures(previous => ({ ...previous, [activeSessionUuid]: '' }))
    // 1. 开启流式生成状态
    setStreamBySession(pre => ({ ...pre, [activeSessionUuid]: { isStreaming: true, content: '',
      studyStatus: studyAction ? 'diagnosing' : coached ? 'practicing' : undefined } }))

    // 2. 创建 AbortController，用于「暂停回复」按钮取消请求
    const controller = new AbortController()
    abortControllerMapRef.current[activeSessionUuid] = controller

    let streamedContent = ''

    try {
      // 3. SSE 流式调用 AI 大模型
      streamedContent = await callChatStreamAPI(
        currentMode,
        userMessage,
        activeSessionUuid,
        (content) => {
          // 每次收到新内容就更新（保留搜索状态）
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
        (error) => {
          console.error('流式调用错误:', error)
        },
        false,
        coached ? AbortSignal.any([controller.signal, AbortSignal.timeout(75_000)]) : controller.signal,
        studyAction,
        studyStatus => setStreamBySession(pre => ({ ...pre, [activeSessionUuid]: { ...pre[activeSessionUuid], studyStatus } })),
        answerId,
      )
    } catch (error) {
      // 用户主动 abort 不算错误，静默返回
      if (error instanceof DOMException && error.name === 'AbortError') {
        return
      }
      if (guided) {
        setStudyFailures(previous => ({ ...previous, [activeSessionUuid]: error instanceof Error ? error.message : '本轮没有完成，请重试。' }))
      } else {
        await addChatMessageAPI({ session_uuid: activeSessionUuid, role: 'ai', content: `AI调用失败:${error}` })
      }
      console.error('AI 调用失败:', error)
    } finally {
      const hasStreamedContent = streamedContent.trim() !== ''

      handleNewChatComplete(activeSessionUuid) // 通知父组件清理该会话的待发送首条消息

      // 流式结束后，先用本地临时消息占位，避免闪烁
      if (hasStreamedContent && !guided) {
        upsertLocalAiMessage(activeSessionUuid, streamedContent)
      }

      if (guided) await getCurrentChatMessage(activeSessionUuid)
      // 结束流式生成并清空流内容（保留搜索状态供历史消息显示）
      setStreamBySession(pre => ({ ...pre, [activeSessionUuid]: { ...pre[activeSessionUuid], isStreaming: false, content: '' } }))
      if (abortControllerMapRef.current[activeSessionUuid] === controller) {
        delete abortControllerMapRef.current[activeSessionUuid]
      }

      // 等待 300ms 让后端完成消息持久化，再拉取最新消息列表
      if (!guided && (hasStreamedContent || controller.signal.aborted)) {
        await new Promise(resolve => setTimeout(resolve, 300))
      }

      if (!guided) await getCurrentChatMessage(activeSessionUuid)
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
  const keydownQuestion = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return // 防 中文输入法回车误发送

    if (e.key === 'Enter' && !e.shiftKey) { // Enter 且没按 Shift：阻止默认换行，执行发送
      e.preventDefault()
      handleSubmit() // 提交
    }
  }

  // 暂停回复按钮
  const handleStopGeneration = () => {
    abortControllerMapRef.current[sessionUuid]?.abort()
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

  // 重试：删除旧 AI 回复 → 从本地移除 → 用原始用户问题重新生成（不会重复创建用户消息）
  const handleRetry = async (message: IChatMessage, index: number) => {
    if (currentStream.isStreaming || !message.id) return

    // 通过 index 向前查找最近的一条 user 消息，作为重试的原始问题
    const userMessage = currentMessages.slice(0, index).reverse().find(item => item.role === 'user')
    if (!userMessage) return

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
    await generateAiReply({ activeSessionUuid: sessionUuid, userMessage: userMessage.content, currentMode: mode })
  }

  // 进入到界面滚动到底部
  useLayoutEffect(() => {
    // 这里需要考虑的是：在组件挂载完之后，ai聊天框这里还需要加载出聊天记录，所以如果不先让聊天记录加载出来
    // 那么滚动到底部的效果就是在聊天记录都没有出现的情况下就触发了，也就导致了后续聊天记录加载出来时，发现没有滚动到底部的效果。
    if (currentMessages.length === 0) return
    scrollToBottomAndLock()
  }, [currentMessages.length])

  // 当 动态路由 id 发生改变，就调用方法，获取当前 会话id 下的聊天记录
  useEffect(() => {
    getCurrentChatMessage() // 获取到当前 会话id 的数据，显示在界面中
  }, [sessionUuid])

  // 只匹配当前会话的首条待发送消息
  useEffect(() => {
    if (!pendingFirstMessage || pendingFirstMessage.sessionUuid !== sessionUuid) return
    if (consumedPendingRef.current[pendingFirstMessage.sessionUuid]) return

    consumedPendingRef.current[pendingFirstMessage.sessionUuid] = true
    handleNewChatComplete(pendingFirstMessage.sessionUuid)
    handleSubmit({
      sessionUuid: pendingFirstMessage.sessionUuid,
      content: pendingFirstMessage.content,
      mode: pendingFirstMessage.mode
    })
  }, [pendingFirstMessage, sessionUuid])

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


  return (
    <div className={`${styles.container} ${currentSession?.scene_type === 'interview-learning' ? styles.studyPage : ''}`}>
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
        <div className={`${styles.chatConversation} ${study ? styles.guidedConversation : ''}`} ref={chatContainerRef} onScroll={onUserScroll}>
          {/* 历史消息 */}
          {currentMessages.map((message, index) => needsDiagnosis && message.id === study?.startId ? null : (
            <div
              key={message.id}
              className={message.role === 'user' ? styles.userQuestion : styles.aiReply}
            >
              {/* 流式结束后，在最后一条 AI 消息上保留搜索状态栏 */}
              {message.role === 'ai' && index === currentMessages.length - 1 && !currentStream.isStreaming && currentStream.sources && currentStream.sources.length > 0 && (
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
                ? message.content
                : (
                  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: '20px' }}>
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
                    <div className={styles.markdownBtn}>
                      <CopyReplyButton className={styles.iconBtn} content={message.content} onError={() => { messageApi.error('复制失败') }} />
                      <button className={styles.iconBtn} onClick={() => handleQuote(message, index)} title="引用" aria-label="引用" disabled={!message.id || message.id <= 0 || currentStream.isStreaming}><BookOutlined /></button>
                      {(!study || (!study.coached && !needsDiagnosis && (message.id ?? 0) > study.startId && index === currentMessages.length - 1)) && <button className={styles.iconBtn} onClick={() => handleRetry(message, index)} title="重试" aria-label="重试" disabled={!message.id || message.id <= 0 || currentStream.isStreaming}><ReloadOutlined /></button>}
                      {study && study.index < study.steps.length && message.id === study.feedbackId && index === currentMessages.length - 1 &&
                        <button type="button" className={styles.nextStep} disabled={advancing || currentStream.isStreaming} onClick={() => void finishStep()}>
                          {study.index + 1 < study.steps.length ? '这步练好了，继续' : '完成本次学习'}
                        </button>}
                    </div>
                  </div>
                )
              }
            </div>
          ))}
          {/* 正在流式生成的 AI 消息 */}
          {currentStream.isStreaming && (
            <div className={styles.aiReply}>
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
              ) : (
                <div className={styles.cursorBlock}>
                  <span className={styles.cursorInline}>▋</span>
                </div>
              )}
            </div>
          )}
          {studyReadFailed && !currentStream.isStreaming && (
            <div className={styles.aiReply}>
              <p className={styles.studyStatus} role="status">暂时无法同步这段对话，可以重新读取进度。</p>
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
        {showJumpToBottom && currentStream.isStreaming && (
          <div onClick={scrollToBottomAndLock} style={{ position: 'fixed', bottom: '162px' }}>
            <ScrollDownButton />
          </div>
        )}
      </div>
      <ChatComposer value={searchValue} textareaRef={textareaRef} onChange={handleInputChange} onKeyDown={keydownQuestion}
        onSend={() => void handleSubmit()} onStop={handleStopGeneration} busy={currentStream.isStreaming}
        disabled={advancing || Boolean(studyReadFailed || needsDiagnosis || study?.pendingAnswer)}
        mode={mode} onModeChange={() => setmode(value => value === 0 ? 1 : 0)} />
      <div style={{ fontSize: '12px', fontWeight: '300', textAlign: 'center', marginTop: '5px' }}>内容由 AI 生成，请仔细甄别</div>
    </div>

  )
}

export default ChatId

