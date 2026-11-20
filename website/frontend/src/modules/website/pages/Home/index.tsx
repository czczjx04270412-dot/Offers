import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { Link } from 'react-router'
import WordGlobe from '@/modules/website/pages/Home/WordGlobe'
import HomeContent from '@/modules/website/pages/Home/HomeContent'
import styles from '@/modules/website/pages/Home/index.module.less'

const rows = [
  ['简历', '成长', '面试', '机会', 'OFFER', '职业', '选择', '探索', '未来'],
  ['AI', '前程', '模拟面试', '目标', '求职', '自信', '可能', 'INTERVIEW'],
  ['实习', '能力', '理想', '发展', '表达', '成长', 'POTENTIAL', '出发'],
  ['职业规划', 'RESUME', '经验', '沟通', '进步', '机遇', '勇气', '方向'],
  ['突破', '学习', '选择', '工作', 'GROWTH', '探索', '热爱', '面试'],
  ['准备', '未来', '潜能', '起点', 'LEARN', '实践', '职场', '梦想'],
  ['梦想', '个人优势', 'OFFER', '创造', '自我', '职业', '机会', '成长'],
  ['面试', '求职', '选择', 'POSSIBILITY', '发现', '经历', '向前', '自信'],
  ['可能', '创造', '提问', 'CAREER', '未来', '勇气', '探索', '专注'],
  ['准备', '见面', '经验', '想象', '成长', 'TOMORROW', '选择', '行动'],
  ['热爱', '规划', '机会', '表达', '从容', 'DREAM', '学习', '向前'],
]
const sizes = [32, 23, 35, 25, 30, 21, 36, 24, 32, 22, 34]

export default function Home() {
  const [notice, setNotice] = useState('')
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  const unavailable = (feature: string) => {
    setNotice(`${feature}暂未开放`)
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setNotice(''), 2400)
  }
  return <><div className={styles.page}>
    <header className={styles.header}>
      <Link to="/" className={styles.brand} aria-label="KNOWVIA 首页"><img src="/imgs/knowvia-logo.png" alt="KNOWVIA" /></Link>
      <nav className={styles.navigation} aria-label="主要功能">
        <Link to="/resume">AI简历优化</Link>
        <button type="button" onClick={() => unavailable('AI辅助面试')}>AI辅助面试</button>
        <Link to="/interview">AI模拟面试</Link>
        <Link to="/applications">AI网申投递</Link>
        <Link to="/agent-learning">Agent学习</Link>
        <Link to="/workspace">我的工作台</Link>
      </nav>
      <button className={styles.login} type="button" onClick={() => unavailable('登录')}>登录</button>
    </header>
    <main className={styles.hero}>
      <section className={styles.wordArea} aria-label="求职关键词向右流动">
        <div className={styles.wordField} aria-hidden="true">{rows.map((words, rowIndex) => <div className={styles.wordRow} key={rowIndex} style={{ '--size': `${sizes[rowIndex]}px`, '--duration': `${62 + rowIndex * 8}s`, '--delay': `${-rowIndex * 9}s` } as CSSProperties}>
          <div className={styles.wordTrack}>{[0, 1].map(copy => <div className={styles.wordGroup} key={copy}>{words.map((word, index) => <span key={index} className={[styles.word, /[A-Z]/.test(word) ? styles.english : '', index % 5 === 2 ? styles.small : '', index % 6 === 0 ? styles.large : ''].filter(Boolean).join(' ')}>{word}</span>)}</div>)}</div>
        </div>)}</div>
      </section>
      <section className={styles.globeArea} aria-label="由求职关键词组成的旋转地球"><WordGlobe className={styles.globe} /></section>
    </main>
    {notice && <div className={styles.notice} role="status" aria-live="polite">{notice}</div>}
  </div><HomeContent /></>
}
