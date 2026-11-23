import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import styles from './InterviewPortal.module.less'

const interviewPath = '/mock-interview'

export default function InterviewPortal() {
  const [attempt, setAttempt] = useState(0)
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')

  useEffect(() => {
    let cancelled = false
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 12_000)
    setStatus('loading')
    async function connect() {
      try {
        const response = await fetch(`${interviewPath}/api/health`, {
          cache: 'no-store',
          signal: controller.signal,
        })
        const body: unknown = await response.json()
        if (
          !response.ok ||
          !body ||
          typeof body !== 'object' ||
          !('ok' in body) ||
          body.ok !== true
        ) {
          throw new Error('Interview service unavailable')
        }
        if (!cancelled) setStatus('ready')
      } catch {
        if (!cancelled) setStatus('error')
      } finally {
        clearTimeout(timeout)
      }
    }
    void connect()
    return () => {
      cancelled = true
      clearTimeout(timeout)
      controller.abort()
    }
  }, [attempt])

  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <Link to="/" aria-label="返回 KNOWVIA 首页" className={styles.brand}>
          <img src="/imgs/knowvia-logo.png" alt="KNOWVIA" />
        </Link>
        <h1 className={styles.mobileTitle}>AI模拟面试</h1>
        <nav className={styles.navigation} aria-label="主要功能">
          <Link to="/resume">AI简历优化</Link>
          <Link to="/interview-assistant">AI辅助面试</Link>
          <Link to="/interview" aria-current="page">AI模拟面试</Link>
          <Link to="/applications">AI网申投递</Link>
          <Link to="/agent-learning">Agent学习</Link>
        <Link to="/workspace">我的工作台</Link>
        </nav>
        <Link to="/" className={styles.back}>
          返回首页
        </Link>
      </header>
      <main className={styles.main}>
        {status === 'ready' ? (
          <iframe
            className={styles.frame}
            src={`${interviewPath}/setup`}
            title="模拟面试练习"
            allow="microphone; autoplay"
          />
        ) : (
          <div
            className={styles.status}
            role={status === 'error' ? 'alert' : 'status'}
          >
            <h2>
              {status === 'error'
                ? '暂时无法连接模拟面试'
                : '正在准备模拟面试…'}
            </h2>
            {status === 'error' && (
              <>
                <p>请稍后重试，或联系管理员。</p>
                <button
                  type="button"
                  onClick={() => setAttempt((value) => value + 1)}
                >
                  重新连接
                </button>
              </>
            )}
          </div>
        )}
      </main>
    </div>
  )
}
