import { lazy, Suspense } from 'react'
import { Provider } from 'react-redux'
import { NavLink, Outlet, type RouteObject } from 'react-router'
import store from './store'
import styles from './layout.module.less'

const Path = lazy(() => import('./pages/Path'))
const Chat = lazy(() => import('./pages/Chat'))
const ChatId = lazy(() => import('./pages/Chat/components/ChatId'))

function LearningLayout() {
  return <Provider store={store}>
    <div className={styles.app}>
      <header className={styles.header}>
        <NavLink to="/" aria-label="KNOWVIA 首页"><img src="/imgs/knowvia-logo.png" alt="KNOWVIA" /></NavLink>
        <nav aria-label="主要功能">
          <NavLink to="/resume">AI简历优化</NavLink>
          <NavLink to="/interview-assistant">AI辅助面试</NavLink>
          <NavLink to="/interview">AI模拟面试</NavLink>
          <NavLink to="/applications">AI网申投递</NavLink>
          <NavLink to="/agent-learning">Agent学习</NavLink>
          <NavLink to="/workspace">我的工作台</NavLink>
        </nav>
      </header>
      <nav className={styles.tabs} aria-label="Agent 学习功能">
        <NavLink to="/agent-learning" end>学习规划</NavLink>
        <NavLink to="/agent-learning/chat">学习助手</NavLink>
      </nav>
      <main className={styles.content}><Suspense fallback={<p role="status">正在加载学习模块…</p>}><Outlet /></Suspense></main>
    </div>
  </Provider>
}

export const agentLearningRoutes: RouteObject[] = [{
  element: <LearningLayout />,
  children: [
    { path: '/agent-learning', element: <Path /> },
    { path: '/agent-learning/chat', element: <Chat />, children: [{ path: ':id', element: <ChatId /> }] },
  ],
}]
