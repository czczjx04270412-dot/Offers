import { Empty } from 'antd'
import { Link, NavLink } from 'react-router'
import styles from './index.module.less'

export default function FeaturePlaceholder({ title }: { title: string }) {
  return <div className={styles.page}>
    <header className={styles.header}>
      <Link to="/" className={styles.brand} aria-label="返回 KNOWVIA 首页">
        <img src="/imgs/knowvia-logo.png" alt="KNOWVIA" />
      </Link>
      <nav className={styles.navigation} aria-label="主要功能">
        <NavLink to="/resume">AI简历优化</NavLink>
        <NavLink to="/interview-assistant">AI辅助面试</NavLink>
        <NavLink to="/interview">AI模拟面试</NavLink>
        <NavLink to="/applications">AI网申投递</NavLink>
        <NavLink to="/agent-learning">Agent学习</NavLink>
        <NavLink to="/workspace">我的工作台</NavLink>
      </nav>
    </header>
    <main className={styles.content}>
      <h1>{title}</h1>
      <Empty description="功能正在准备中" />
    </main>
  </div>
}
