import type React from "react";
import styles from "./index.module.less"
import { CloseOutlined, DeleteOutlined, EditOutlined, EllipsisOutlined, PlusCircleOutlined, ShareAltOutlined } from "@ant-design/icons";
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { Link, Outlet, useNavigate, useParams, useSearchParams } from "react-router";
import { addChatSessionAPI, delChatSessionAPI, getHistorySessionAPI, renameChatSessionTitleAPI } from "@learning/api/chat";
import { useAppSelector } from "@learning/store/hooks";
import type { IChatMessage, IChatSession, IChatProject } from "@learning/types/chat";
import type { MenuProps } from "antd";
import { isTimeInRange } from "@learning/utils/isTimeInRange";
import { Button, Dropdown, message, Modal } from "antd";
import { useAutoResizeTextarea } from "@learning/hooks/useAutoResizeTextarea";
import ChatComposer from "./components/ChatComposer";
import type { CareerTask } from '@learning/api/career';
import { listChatProjects } from '@learning/api/projects';
import Projects from './components/Projects';
import { retryChatRead, type ChatStreamState, type QueuedChatMessage } from './runtime';
import CareerCoach from './components/CareerCoach';
import { readChatModels, readPreferredChatModel, savePreferredChatModel, selectedChatModel, type ChatModelChoices, type ChatModelSelection } from '@learning/api/model-settings';
import { ChatAttachmentDropArea } from './components/ChatAttachments';
import { discardChatDrafts, useChatDraft } from './components/ChatAttachments/useChatDraft';
import { newDraftScope, sessionDraftScope } from '@learning/store/modules/chatDrafts';
import type { ChatConversationContext } from './components/ChatId';
import { getStore, setStore } from '@learning/utils/store';

const SideConversation = lazy(() => import('./components/ChatId').then(module => ({ default: module.ChatConversation })))

type TimeRange = '今天' | '昨天' | '7天内' | '30天内' | '30天外';
const Chat: React.FC = () => {
  const days: TimeRange[] = ['今天', '昨天', '7天内', '30天内', '30天外']
  const { id } = useParams() // 获取动态路由 id
  const [searchParams] = useSearchParams()
  const [showHistory, setShowHistory] = useState(false)
  const [projects, setProjects] = useState<IChatProject[]>([])
  const [historyLoaded, setHistoryLoaded] = useState(false)
  const [historyError, setHistoryError] = useState('')
  const navigate = useNavigate() // 路由导航
  const [modeFa, setModeFa] = useState(0) // 是否选中思考模型，默认 0 为不选择
  const newProjectId = !id ? searchParams.get('project') || '' : ''
  const draft = useChatDraft(newDraftScope(newProjectId))
  const [creating, setCreating] = useState(false)
  const { textareaRef, resize } = useAutoResizeTextarea({ value: draft.text, minHeight: 44, maxHeight: 280 }) // textarea 自适应高度 hook
  const [historyActive, setHistoryActive] = useState(id ?? '') // 是否点击了其中某个历史会话
  const [historySession, setHistorySession] = useState<IChatSession[]>([]) // 历史记录数据
  const userInfo = useAppSelector(state => state.user.userInfo) // 获取用户 id
  const [isModalOpen, setIsModalOpen] = useState(false); // 是否弹出多功能框
  const [isMulSessionUuid, setIsMulSessionUuid] = useState<string | null>(null) // 选中的多功能会话 uuid
  const [renameTitleMap, setRenameTitleMap] = useState<Record<string, { isRename: boolean, title: string }>>({}) // 重命名会话标题
  const renameInputRef = useRef<HTMLInputElement>(null)
  const [queueBySession, setQueueBySession] = useState<Record<string, QueuedChatMessage[]>>({})
  const sendingQueued = useRef(new Set<string>())
  const movingQueued = useRef(new Set<string>())
  const [sideUuid, setSideUuid] = useState('')
  const [queueEnabled, setQueueEnabled] = useState(() => {
    try { return getStore('chat-queue-enabled') !== 'off' } catch { return true }
  })
  const [streamBySession, setStreamBySession] = useState<Record<string, ChatStreamState>>({}) // 流式状态字典，用于区分不同会话之间的流式调用情况
  const [messagesBySession, setMessagesBySession] = useState<Record<string, IChatMessage[]>>({}) // 按会话保存聊天消息，切换会话时不丢正在生成的内容
  const abortControllerMapRef = useRef<Record<string, AbortController | undefined>>({}) // 按会话保存中止控制器
  const latestCareerTasksRef = useRef<Record<string, CareerTask>>({})
  const [modelChoices, setModelChoices] = useState<ChatModelChoices | null>(null)
  const [preferredChatModel, setPreferredChatModel] = useState(readPreferredChatModel)
  const modelRead = useRef(0)
  const refreshInFlight = useRef(false)
  const loadChatModels = useCallback(async (refresh = false) => {
    if (refresh && refreshInFlight.current) return
    const request = ++modelRead.current
    refreshInFlight.current = true
    try {
      const choices = await readChatModels(refresh)
      if (request === modelRead.current) setModelChoices(choices)
    } catch (error) {
      if (refresh && request === modelRead.current) message.error(error instanceof Error ? error.message : '模型列表暂时无法刷新。')
    } finally { if (request === modelRead.current) refreshInFlight.current = false }
  }, [])
  useEffect(() => { void loadChatModels() }, [loadChatModels])
  useEffect(() => {
    if (modelChoices?.provider !== '') return
    const refresh = () => void loadChatModels()
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [loadChatModels, modelChoices?.provider])
  const modelSelection = selectedChatModel(modelChoices, preferredChatModel)
  const modelPicker = { choices: modelChoices, model: modelSelection?.model || '',
    onSelect: (selection: ChatModelSelection) => {
      setPreferredChatModel(selection)
      savePreferredChatModel(selection)
    }, onRefresh: () => void loadChatModels(true) }
  const activeSession = historySession.find(session => session.uuid === id)
  const careerTaskId = activeSession?.career_task_id || (!id ? searchParams.get('careerTask') || '' : '')
  const activeHistoryUuid = id ?? historyActive
  const updateCareerTask = useCallback((task: CareerTask) => {
    setHistorySession(previous => previous.map(session => session.career_task_id === task.id ? { ...session, session_title: task.title, updated_at: task.updatedAt } : session))
  }, [])
  const showProjects = searchParams.get('view') === 'projects'
  useEffect(() => { setShowHistory(showProjects) }, [id, careerTaskId, showProjects])


  // 开启新对话 （进入界面 -> 没有调用方法）
  const handleNewChat = (projectId?: string) => {
    setHistoryActive('') // 重置左侧历史栏高亮
    navigate(projectId ? `/agent-learning/chat?project=${encodeURIComponent(projectId)}` : '/agent-learning/chat')
  }

  // 点击任意历史会话记录 （进入界面 -> 没有调用方法）
  const handleClickHistory = (uuid: string) => {
    setHistoryActive(uuid) // 设置选中历史记录高亮
    navigate(`/agent-learning/chat/${uuid}`)
  }

  // 多功能弹窗按钮（数组 -> 函数（该函数直接返回数组！！！）新思路）
  const multiDropdown = (selectUuid: string, session_title: string): MenuProps['items'] => [
    {
      key: '0',
      onClick: async (e) => {
        e.domEvent.stopPropagation()
        setRenameTitleMap(pre => ({ ...pre, [selectUuid]: { isRename: true, title: session_title } }))
      },
      label: (
        <div style={{ padding: '3px 2px' }}>
          <span style={{ paddingRight: '7px' }}><EditOutlined /></span>
          <span>重命名</span>
        </div>
      )
    },
    {
      key: '1',
      onClick: (e) => {
        e.domEvent.stopPropagation()
        message.warning('功能还在开发中')
      },
      label: (
        <div style={{ padding: '3px 2px' }}>
          <span style={{ paddingRight: '7px' }}><ShareAltOutlined /></span>
          <span>分享</span>
        </div>
      )
    },
    {
      key: '2',
      onClick: (e) => {
        e.domEvent.stopPropagation()
        setIsModalOpen(true)
        setIsMulSessionUuid(selectUuid)
      },
      label: (
        <div>
          <span style={{ paddingRight: '7px', color: '#ff4d4f' }}><DeleteOutlined /></span>
          <span style={{ color: '#ff4d4f' }}>删除</span>
        </div>
      )
    },
  ]

  // 重命名标题
  const handleRenameTitle = async (e: React.KeyboardEvent<HTMLInputElement>, selectUuid: string) => {
    if (e.key === 'Enter') {
      try {
        await renameChatSessionTitleAPI(selectUuid, renameTitleMap[selectUuid].title) // 调用接口重命名
        setRenameTitleMap(pre => ({ ...pre, [selectUuid]: { isRename: false, title: '' } })) // 重置
        getHistoryChatSession() // 获取最新的历史记录框
      } catch (error) {
        console.log(error)
      }
    }
  }

  // 当重命名标题失焦
  const handleTitleBlur = async (selectUuid: string) => {
    setRenameTitleMap(pre => ({ ...pre, [selectUuid]: { isRename: false, title: '' } }))
  }

  // 删除会话记录 （进入界面 -> 没有调用方法）
  const delChatSession = async () => {
    if (isMulSessionUuid == null) return
    try {
      await delChatSessionAPI(isMulSessionUuid)
      discardChatDrafts(sessionDraftScope(isMulSessionUuid))
      setQueueBySession(previous => {
        const next = { ...previous }
        delete next[isMulSessionUuid]
        return next
      })
      setIsModalOpen(false)
      if (activeHistoryUuid === isMulSessionUuid || historySession.find(session => session.uuid === isMulSessionUuid)?.career_task_id === careerTaskId) navigate('/agent-learning/chat')
      await getHistoryChatSession()
    } catch (error) { message.error(error instanceof Error ? error.message : '删除失败，请重试') }
  }

  //  获取历史对话框中对应 用户 id 的聊天记录 （进入界面 -> 在 dom 渲染完成之后，就会调用一次）
  const getHistoryChatSession = async () => {
    try {
      const [res, nextProjects] = await Promise.all([retryChatRead(() => getHistorySessionAPI()), retryChatRead(listChatProjects)])
      setHistorySession(res.data); setProjects(nextProjects); setHistoryError(''); setHistoryLoaded(true)
    } catch { setHistoryError('历史会话暂时无法读取，请重试'); setHistoryLoaded(true) }
  }

  // handleSubmit 统一提交问题逻辑 （进入界面 -> 没有调用方法）
  const handleSubmit = async () => {
    if (creating || draft.reading || (!draft.text.trim() && !draft.attachments.length)) return
    const attachments = draft.attachments
    const userMessage = draft.text.trim() || '请查看附件。'
    setCreating(true)

    // 1. 创建聊天会话
    let sessionUuid = ''
    try {
      const user_id = parseInt(userInfo.data.id)
      const sessionRes = await addChatSessionAPI({ user_id, session_title: draft.text.trim() || attachments[0]?.name || userMessage,
        ...(newProjectId ? { project_id: newProjectId } : {}) })
      sessionUuid = sessionRes.data.session_uuid
    } catch (error) {
      message.error(error instanceof Error ? error.message : '新对话暂时无法创建，请重试。')
      return
    } finally {
      setCreating(false)
    }

    if (!sessionUuid) return

    setHistoryActive(sessionUuid)
    setQueueBySession(pre => ({
      ...pre,
      [sessionUuid]: [{ requestId: crypto.randomUUID(), content: userMessage, mode: modeFa, modelSelection, attachments }]
    }))
    draft.clear()

    // 2. 跳转到会话页面
    navigate(`/agent-learning/chat/${sessionUuid}`)
  }

  const hasWaitingMessages = Object.entries(queueBySession).some(([uuid, items]) =>
    items.some(item => !messagesBySession[uuid]?.some(message => message.client_request_id === item.requestId)))
  useEffect(() => {
    if (!hasWaitingMessages) return
    const confirmLeave = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', confirmLeave)
    return () => window.removeEventListener('beforeunload', confirmLeave)
  }, [hasWaitingMessages])

  // 回车 -> 提交问题 （进入界面 -> 没有调用方法）
  const keydownQuestion = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return

    if (e.key === 'Enter' && !e.shiftKey) { // 回车 且没按 shift，阻止默认换行，执行发送
      e.preventDefault()
      handleSubmit() // 提交
    }
  }

  const toggleQueue = () => {
    const enabled = !queueEnabled
    setQueueEnabled(enabled)
    try { setStore('chat-queue-enabled', enabled ? 'on' : 'off') } catch { /* The setting still applies on this page. */ }
  }

  async function openSideConversation(sourceUuid: string, item: QueuedChatMessage) {
    const result = await addChatSessionAPI({ user_id: Number(userInfo.data.id), session_title: item.content.slice(0, 80) })
    const uuid = result.data.session_uuid
    setQueueBySession(previous => ({
      ...previous,
      [sourceUuid]: (previous[sourceUuid] ?? []).filter(entry => entry.requestId !== item.requestId),
      [uuid]: [{ ...item, requestId: crypto.randomUUID(), failure: undefined, waitedForTurn: false }],
    }))
    setSideUuid(uuid)
    void getHistoryChatSession()
  }


  // 在组件挂载之前，调用 useAutoResizeTextarea hook 中的方法，避免输入框高度变化
  useEffect(() => {
    if (id !== undefined) return

    const raf = requestAnimationFrame(() => { // 这里是在组件渲染之后的下一帧之前执行，符合值是本次任务的 id
      resize()
    })

    return () => cancelAnimationFrame(raf) // 取消还没执行的那一帧任务
  }, [id, resize])

  // 离开 Chat 页面时，终止还在生成的请求
  useEffect(() => {
    const controllerMap = abortControllerMapRef.current

    return () => {
      Object.values(controllerMap).forEach(controller => controller?.abort())
    }
  }, [])

  // 在组件挂载之后聚焦输入框
  useEffect(() => {
    if (id !== undefined) return

    if (textareaRef.current && userInfo.data.id) {
      textareaRef.current.focus()
    }
  }, [id])

  useEffect(() => {
    if (renameInputRef.current) {
      renameInputRef.current.focus()
    }
  }, [renameTitleMap])

  // 在 dom 渲染完成之后或动态路由 id 发生变化的时候，会调用方法
  useEffect(() => {
    // 这里会有一个思考：为什么要依赖 id 呢，只在组件第一次渲染完之后调用一次 获取到历史记录不就好了吗？
    // 这里需要考虑的点是，当用户是创建一个新会话的情况下，当用户点击提交问题之后，会发现历史记录并不是最新的，这里就需要依赖 id，拿到最新的历史记录。
    if (userInfo.data.id) { // 这里考虑到 从 redux 中获取数据是异步的，所以要等待 userInfo 加载出来之后再调用
      getHistoryChatSession()
    }
  }, [id, careerTaskId, userInfo])

  const renderSession = (item: IChatSession) => {
    const sessionUuid = item.uuid
    return <div key={sessionUuid} className={styles.historyCard}>
      {renameTitleMap[sessionUuid]?.isRename ?
        <input aria-label="对话名称" ref={renameInputRef} className={styles.renameSessionTitle} value={renameTitleMap[sessionUuid].title}
          onChange={event => setRenameTitleMap(previous => ({ ...previous, [sessionUuid]: { isRename: true, title: event.target.value } }))}
          onKeyDown={event => void handleRenameTitle(event, sessionUuid)} onBlur={() => void handleTitleBlur(sessionUuid)} />
        : <div className={`${styles.historyItem} ${activeHistoryUuid === sessionUuid ? styles.historyActive : ''}`}>
          <button onClick={() => handleClickHistory(sessionUuid)} className={`${styles.sessionLink} ${item.project_id ? styles.projectSessionTitle : ''}`}
            aria-current={activeHistoryUuid === sessionUuid ? 'page' : undefined} title={item.session_title}>{item.session_title}</button>
          <Dropdown menu={{ items: multiDropdown(sessionUuid, item.session_title)?.filter(action => !item.career_task_id || action?.key === '2') }} placement="bottom" trigger={['click']}>
            <button className={styles.sessionMenu} aria-label={`${item.session_title}对话操作`}><EllipsisOutlined /></button>
          </Dropdown>
        </div>}
    </div>
  }

  const conversationContext: ChatConversationContext = {
    historySession, modelSelection, modelPicker, queueBySession, setQueueBySession, sendingQueued, movingQueued,
    getHistoryChatSession, streamBySession, setStreamBySession, messagesBySession, setMessagesBySession,
    abortControllerMapRef, queueEnabled, toggleQueue, openSideConversation,
  }
  const showSide = Boolean(sideUuid && sideUuid !== id)

  return (
    <div className={styles.container}>
      <Button className={styles.historyToggle} onClick={() => setShowHistory(value => !value)} aria-expanded={showHistory} aria-controls="learning-chat-history">{showHistory ? '收起会话' : '历史会话'}</Button>
      <div id="learning-chat-history" className={`${styles.left} ${showHistory ? styles.historyOpen : ''}`}>
        {/* 开启新对话 */}
        <div className={styles.newChatWrap}>
          <button type="button" onClick={() => handleNewChat()} className={styles.newChat}>
            <PlusCircleOutlined /> 开启新对话
          </button>
        </div>
        {/* 历史记录 */}
        <div className={styles.historyChat}>
          <Projects projects={projects} sessions={historySession} activeSession={activeHistoryUuid}
            onRefresh={getHistoryChatSession} onNewChat={handleNewChat} renderSession={renderSession} />
          {historyError && (!id || activeSession) && <div className={styles.careerHistoryError}>{historyError}<Button size="small" onClick={() => void getHistoryChatSession()}>重试</Button></div>}
          {historySession.length > 0 ? days.map(day => {
            const sessions = historySession.filter(item =>
              !item.project_id && item.updated_at && isTimeInRange(item.updated_at, day)
            )

            if (sessions.length === 0) return null

            return (
              <div key={day} className={styles.historyList}>
                <div className={styles.historyTitle}>{day}</div>
                <div className={styles.historyCard}>
                  {sessions.map(renderSession)}
                </div>
              </div>
            )
          })
            :
            !projects.length && !historyError && <div style={{ fontSize: '15px', color: '#9ca3af', textAlign: 'center' }}>没有更多内容</div>
          }
        </div>
      </div>
      {careerTaskId ? <CareerCoach key={careerTaskId} id={careerTaskId} onUpdate={updateCareerTask}
        modelLabel={modelChoices?.model}
        runtime={{ streamBySession, setStreamBySession, messagesBySession, setMessagesBySession, abortControllerMapRef, latestCareerTasksRef }} /> : id && historyError && !activeSession ? <div className={styles.right} role="status">暂时无法读取这段对话。<Button onClick={() => void getHistoryChatSession()}>重新加载</Button></div> : id && !historyLoaded ? <div className={styles.right} role="status">正在读取对话…</div>
        : id && !activeSession && !queueBySession[id]?.length && !streamBySession[id] && !messagesBySession[id] ? <div className={styles.right} role="status">这段对话已不存在。<Link to="/agent-learning/chat?view=projects">返回项目列表</Link></div>
        : id === undefined ?
        <ChatAttachmentDropArea className={styles.right} draft={draft} disabled={creating}>
          <h1 className={styles.introductory}>
            {newProjectId ? `在「${projects.find(project => project.id === newProjectId)?.name || '项目'}」中开始对话` : '今天有什么可以帮到你？'}
          </h1>
          <ChatComposer value={draft.text} textareaRef={textareaRef} onChange={event => draft.setText(event.target.value)}
            onKeyDown={keydownQuestion} onSend={() => void handleSubmit()} busy={false} disabled={creating}
            mode={modeFa} onModeChange={() => setModeFa(value => value === 0 ? 1 : 0)}
            modelPicker={modelPicker} attachmentDraft={draft} />
        </ChatAttachmentDropArea>
        :
        /* 通过 context 属性传递数据 */
        <Outlet context={conversationContext} />
      }
      {showSide && <aside className={styles.sideConversation} aria-label="侧边聊天">
        <header>
          <Link to={`/agent-learning/chat/${sideUuid}`}>侧边聊天</Link>
          <button type="button" aria-label="关闭侧边聊天" onClick={() => setSideUuid('')}><CloseOutlined /></button>
        </header>
        <Suspense fallback={<p role="status">正在打开侧边聊天…</p>}>
          <SideConversation key={sideUuid} sessionUuid={sideUuid} chat={conversationContext} onMissing={() => setSideUuid('')} compact />
        </Suspense>
      </aside>}

      <Modal
        title="永久删除对话"
        closable={{ 'aria-label': '关闭对话框' }}
        open={isModalOpen}
        onOk={delChatSession}
        onCancel={() => setIsModalOpen(false)}
        okText={'删除'}
        cancelText={'取消'}
        width={'450px'}
        centered={true}
      >
        <p>删除后，该对话将不可恢复，由该对话生成的分享链接也将失效。确认删除吗？</p>
      </Modal>

    </div >
  )
}

export default Chat
