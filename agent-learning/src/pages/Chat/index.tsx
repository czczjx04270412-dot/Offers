import type React from "react";
import styles from "./index.module.less"
import { ArrowUpOutlined, BulbOutlined, DeleteOutlined, EditOutlined, EllipsisOutlined, KeyOutlined, PlusCircleOutlined, ShareAltOutlined } from "@ant-design/icons";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, Outlet, useNavigate, useParams, useSearchParams } from "react-router";
import { addChatSessionAPI, delChatSessionAPI, getAiModelAPI, getHistorySessionAPI, renameChatSessionTitleAPI, uploadAiModelAPI } from "@learning/api/chat";
import { useAppSelector } from "@learning/store/hooks";
import type { IChatMessage, IChatSession, IChatProject, IProvider } from "@learning/types/chat";
import type { MenuProps } from "antd";
import { isTimeInRange } from "@learning/utils/isTimeInRange";
import { Button, Dropdown, message, Modal, Space } from "antd";
import { useAutoResizeTextarea } from "@learning/hooks/useAutoResizeTextarea";
import Config from "./components/Config";
import { getStore, setStore } from "@learning/utils/store";
import TextType from "@learning/components/TextType/TextType";
import type { CareerTask } from '@learning/api/career';
import { listChatProjects } from '@learning/api/projects';
import Projects from './components/Projects';
import { retryChatRead, type ChatStreamState } from './runtime';
import CareerCoach from './components/CareerCoach';


type TimeRange = '今天' | '昨天' | '7天内' | '30天内' | '30天外';
type PendingFirstMessage = {
  sessionUuid: string
  content: string
  mode: number
}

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
  const [searchValueFa, setSearchValueFa] = useState('') // 输入框内容
  const { textareaRef, resize } = useAutoResizeTextarea({ value: searchValueFa, minHeight: 44, maxHeight: 280 }) // textarea 自适应高度 hook
  const [historyActive, setHistoryActive] = useState(id ?? '') // 是否点击了其中某个历史会话
  const [isInputEmpty, setIsInputEmpty] = useState(true) // 输入框是否为空，默认为空
  const [historySession, setHistorySession] = useState<IChatSession[]>([]) // 历史记录数据
  const userInfo = useAppSelector(state => state.user.userInfo) // 获取用户 id
  const [isModalOpen, setIsModalOpen] = useState(false); // 是否弹出多功能框
  const [isMulSessionUuid, setIsMulSessionUuid] = useState<string | null>(null) // 选中的多功能会话 uuid
  const [renameTitleMap, setRenameTitleMap] = useState<Record<string, { isRename: boolean, title: string }>>({}) // 重命名会话标题
  const renameInputRef = useRef<HTMLInputElement>(null)
  const [pendingFirstMessageBySession, setPendingFirstMessageBySession] = useState<Record<string, PendingFirstMessage>>({}) // 按会话保存新会话首条待发送消息
  const [streamBySession, setStreamBySession] = useState<Record<string, ChatStreamState>>({}) // 流式状态字典，用于区分不同会话之间的流式调用情况
  const [messagesBySession, setMessagesBySession] = useState<Record<string, IChatMessage[]>>({}) // 按会话保存聊天消息，切换会话时不丢正在生成的内容
  const abortControllerMapRef = useRef<Record<string, AbortController | undefined>>({}) // 按会话保存中止控制器
  const latestCareerTasksRef = useRef<Record<string, CareerTask>>({})
  const [isOpenConfig, setIsOpenConfig] = useState(false) // 是否打开 apikey 配置
  const [selectedAI, setSelectedAI] = useState<IProvider>({ name: '', img: '' }) // 选择的 ai 厂商
  const [configuredAI, setConfiguredAI] = useState('') // 当前配置好的 ai 厂商
  const [apiKey, setApiKey] = useState('') // apikey
  const [configLoading, setConfigLoading] = useState(false) // ai 正在配置中
  const activeSession = historySession.find(session => session.uuid === id)
  const careerTaskId = activeSession?.career_task_id || (!id ? searchParams.get('careerTask') || '' : '')
  const newProjectId = !id ? searchParams.get('project') || '' : ''
  const activeHistoryUuid = id ?? historyActive
  const updateCareerTask = useCallback((task: CareerTask) => {
    setHistorySession(previous => previous.map(session => session.career_task_id === task.id ? { ...session, session_title: task.title, updated_at: task.updatedAt } : session))
  }, [])
  const showProjects = searchParams.get('view') === 'projects'
  useEffect(() => { setShowHistory(showProjects) }, [id, careerTaskId, showProjects])


  // 开启新对话 （进入界面 -> 没有调用方法）
  const handleNewChat = (projectId?: string) => {
    setHistoryActive('') // 重置左侧历史栏高亮
    setIsInputEmpty(true) // 输入框为空
    handleNewChatComplete()
    navigate(projectId ? `/agent-learning/chat?project=${encodeURIComponent(projectId)}` : '/agent-learning/chat')
  }

  // 深度思考模式 （进入界面 -> 没有调用方法）
  const handleThinking = (e: React.MouseEvent<HTMLDivElement>) => {
    e.stopPropagation()
    setModeFa(modeFa === 0 ? 1 : 0)
  }

  // 模型提供商
  const aiProviders: IProvider[] = [
    {
      name: 'Anthropic',
      img: '/imgs/agent-learning/anthropic.png',
      docUrl: 'https://platform.claude.com/docs/en/manage-claude/authentication'
    },
    {
      name: 'OpenAI',
      img: '/imgs/agent-learning/openai.png',
      docUrl: 'https://platform.openai.com/docs/quickstart'
    },
    {
      name: 'Google',
      img: '/imgs/agent-learning/gemini-color.png',
      docUrl: 'https://ai.google.dev/gemini-api/docs/api-key'
    },
    {
      name: 'Moonshot',
      img: '/imgs/agent-learning/moonshot.png',
      docUrl: 'https://platform.moonshot.cn/docs/api/chat'
    },
    {
      name: 'Deepseek',
      img: '/imgs/agent-learning/deepseek-color.png',
      docUrl: 'https://api-docs.deepseek.com/'
    },
    {
      name: 'Qwen',
      img: '/imgs/agent-learning/qwen-color.png',
      docUrl: 'https://help.aliyun.com/zh/model-studio/get-api-key'
    },
    {
      name: 'GLM',
      img: '/imgs/agent-learning/zhipu-color.png',
      docUrl: 'https://docs.bigmodel.cn/cn/guide/start/quick-start'
    }
  ]

  // 关闭配置弹框
  const afterConfigSaved = useRef<(() => void) | undefined>(undefined)
  const handleConfigCancel = () => {
    afterConfigSaved.current = undefined
    setIsOpenConfig(false)
    setSelectedAI({ name: '', img: '' })
    setApiKey('')
  }

  // 获取当前配置的 ai
  const getAiModel = async () => {
    const res = await getAiModelAPI()
    setStore('aiName', res.data.model_version)
    setConfiguredAI(res.data.ai_name)
  }

  // 配置 APIKEY
  const handleConfig = () => {
    setIsOpenConfig(true)
  }

  // 上传 apikey 到服务器
  const hanldeSelectedAPIKEY = async () => {
    if (!apiKey) {
      message.error("请输入API密钥")
      return
    }

    try {
      setConfigLoading(true)
      const res = await uploadAiModelAPI(selectedAI.name, apiKey)
      setStore('aiName', res.data.model_version)
      setConfigLoading(false)
      message.success("模型配置成功")
      afterConfigSaved.current?.()
      handleConfigCancel()
      getAiModel()
    } catch {
      setConfigLoading(false)
      setApiKey('')
      message.error("API密钥错误")
    }
  }

  // 获取当前输入框最新值 并 监听输入框是否为空 （进入界面 -> 没有调用方法）
  const handleInputChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    setSearchValueFa(e.target.value)
    if (e.target.value.trim() !== '') {
      setIsInputEmpty(false) // 输入框不为空
    } else {
      setIsInputEmpty(true) // 输入框为空
    }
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
    // 输入框为空，直接返回
    if (searchValueFa.trim() === '') return
    // 输入框不为空时处理
    const userMessage = searchValueFa // user 的提问
    setIsInputEmpty(true) // 输入框为空

    // 1. 创建聊天会话
    let sessionUuid = ''
    try {
      const user_id = parseInt(userInfo.data.id)
      const sessionRes = await addChatSessionAPI({ user_id, session_title: userMessage, ...(newProjectId ? { project_id: newProjectId } : {}) }) // 创建聊天会话
      sessionUuid = sessionRes.data.session_uuid
    } catch (error) {
      console.log(error)
      return // 如果聊天会话创建失败，就终止
    }

    if (!sessionUuid) return

    setHistoryActive(sessionUuid)
    setPendingFirstMessageBySession(pre => ({
      ...pre,
      [sessionUuid]: { sessionUuid, content: userMessage, mode: modeFa }
    }))
    setSearchValueFa('')

    // 2. 跳转到会话页面
    navigate(`/agent-learning/chat/${sessionUuid}`)
  }

  // 处理重置新对话逻辑
  const handleNewChatComplete = (sessionUuid?: string) => {
    setPendingFirstMessageBySession(pre => {
      if (!sessionUuid) return {}
      if (!pre[sessionUuid]) return pre

      const next = { ...pre }
      delete next[sessionUuid]
      return next
    })
    setSearchValueFa('')
  }

  // 点击按钮 -> 提交问题 （进入界面 -> 没有调用方法）
  const clickQuestion = (e: React.MouseEvent<HTMLDivElement>) => {
    e.stopPropagation()
    handleSubmit() // 提交
  }

  // 回车 -> 提交问题 （进入界面 -> 没有调用方法）
  const keydownQuestion = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return

    if (e.key === 'Enter' && !e.shiftKey) { // 回车 且没按 shift，阻止默认换行，执行发送
      e.preventDefault()
      handleSubmit() // 提交
    }
  }


  // 在组件挂载之前，调用 useAutoResizeTextarea hook 中的方法，避免输入框高度变化
  useEffect(() => {
    if (id !== undefined) return

    const raf = requestAnimationFrame(() => { // 这里是在组件渲染之后的下一帧之前执行，符合值是本次任务的 id
      resize()
    })

    return () => cancelAnimationFrame(raf) // 取消还没执行的那一帧任务
  }, [id, resize])

  // 在组件挂载的时候获取一次当前用户配置的 ai 信息
  useEffect(() => {
    void Promise.resolve().then(getAiModel)
  }, [])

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


  return (
    <div className={`${styles.container} ${careerTaskId || showProjects || activeSession?.scene_type === 'interview-learning' ? styles.careerMode : ''}`}>
      <Button className={styles.historyToggle} onClick={() => setShowHistory(value => !value)} aria-expanded={showHistory} aria-controls="learning-chat-history">{showHistory ? '收起会话' : '历史会话'}</Button>
      <div id="learning-chat-history" className={`${styles.left} ${showHistory ? styles.historyOpen : ''}`}>
        {/* 开启新对话 */}
        <div className={styles.newChatWrap}>
          <div onClick={() => handleNewChat()} className={styles.newChat}>
            <div><PlusCircleOutlined /></div>
            <div>开启新对话</div>
          </div>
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
        onConfigure={resume => { afterConfigSaved.current = resume; handleConfig() }}
        runtime={{ streamBySession, setStreamBySession, messagesBySession, setMessagesBySession, abortControllerMapRef, latestCareerTasksRef }} /> : id && historyError && !activeSession ? <div className={styles.right} role="status">暂时无法读取这段对话。<Button onClick={() => void getHistoryChatSession()}>重新加载</Button></div> : id && !historyLoaded ? <div className={styles.right} role="status">正在读取对话…</div>
        : id && !activeSession && !pendingFirstMessageBySession[id] && !streamBySession[id] && !messagesBySession[id] ? <div className={styles.right} role="status">这段对话已不存在。<Link to="/agent-learning/chat?view=projects">返回项目列表</Link></div>
        : id === undefined ?
        <div className={styles.right}>
          {/* ai 先导语 */}
          <div className={styles.introductory} style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <TextType
              text={newProjectId ? [`在「${projects.find(project => project.id === newProjectId)?.name || '项目'}」中开始对话`] : ["今天有什么可以帮到你？", "有什么可以帮忙的？"]}
              typingSpeed={75}
              pauseDuration={1500}
              showCursor
              cursorCharacter="_"
              deletingSpeed={50}
              cursorBlinkDuration={0.5}
            />
            {/* <div>今天有什么可以帮到你？</div> */}
          </div>
          {/* ai 聊天输入框 */}
          <div className={styles.chatBox} onClick={() => textareaRef.current?.focus()}>
            {/* 输入框 */}
            <textarea ref={textareaRef} value={searchValueFa} onKeyDown={keydownQuestion} onChange={handleInputChange} className={styles.chatInput} placeholder="给 ai小助手 发送消息" />
            {/* 按钮 */}
            <div className={styles.chatSubmit}>
              <div onClick={handleThinking} className={`${styles.chatThinking} ${modeFa === 1 ? styles.active : ''}`}><BulbOutlined /> 深度思考</div>
              <div className={styles.llmMode} onClick={(e) => e.stopPropagation()}>
                <Space>
                  {getStore('aiName') || '未配置'}
                </Space>
              </div>
              {/* </Dropdown> */}
              <div onClick={clickQuestion}><div className={`${styles.submitImg} ${isInputEmpty ? styles.inputActive : ''} `}><ArrowUpOutlined /></div></div>
            </div>
          </div>
        </div>
        :
        /* 通过 context 属性传递数据 */
        <Outlet context={{
          historySession,
          pendingFirstMessageBySession,
          handleNewChatComplete,
          getHistoryChatSession,
          streamBySession,
          setStreamBySession,
          messagesBySession,
          setMessagesBySession,
          abortControllerMapRef
        }} />
      }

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

      {/* 悬浮：APIKEY 配置 */}
      <aside>
        <div className={styles.apikeyConfig} onClick={handleConfig}><KeyOutlined /> 创建 API Key</div>
      </aside>

      <Modal
        title="添加 AI 提供商"
        open={isOpenConfig}
        onCancel={handleConfigCancel}
        footer={
          selectedAI.name !== '' ?
            [<Button key="add" type="primary" loading={configLoading} onClick={hanldeSelectedAPIKEY}>添加提供商</Button>]
            :
            null
        }
        centered={true}
      >
        <Config aiProviders={aiProviders} selectedAI={selectedAI} setSelectedAI={setSelectedAI} apiKey={apiKey} setApiKey={setApiKey} configuredAI={configuredAI} />
      </Modal>

    </div >
  )
}

export default Chat
