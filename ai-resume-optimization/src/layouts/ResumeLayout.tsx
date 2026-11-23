import { useEffect } from 'react'
import { Link, Outlet, useMatch, useNavigate } from 'react-router'
import { Alert, Button } from 'antd'
import { Sparkles } from 'lucide-react'
import { useAppDispatch, useAppSelector } from '@/shared/store/hooks'
import { replaceResume } from '@resume/store/resumeStore'
import { changedContent } from '@resume/api/resume-optimization'
import { clearAppliedOptimization, resetOptimizationResult } from '@resume/store/optimizationStore'
import styles from '@resume/layouts/ResumeLayout.module.less'

export default function ResumeLayout() {
  const match = useMatch('/resume/:id')
  const optimizationMatch = useMatch('/resume/:id/optimize')
  const navigate = useNavigate()
  const dispatch = useAppDispatch()
  const resumeId = match?.params.id || optimizationMatch?.params.id
  const resume = useAppSelector(state => state.resume.resumes.find(item => item.id === resumeId))
  const session = useAppSelector(state => resumeId ? state.optimization.sessions[resumeId] : undefined)
  const completed = session?.completed
  const applied = session?.applied || []
  useEffect(() => {
    if (!resume) return
    const beforeUnload = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', beforeUnload)
    return () => window.removeEventListener('beforeunload', beforeUnload)
  }, [resume?.id])
  const undo = () => {
    if (!resume) return
    dispatch(replaceResume(changedContent(resume, applied, true)))
    dispatch(clearAppliedOptimization(resume.id))
  }
  return <div className={styles.app}>
    <header className={styles.topbar}>
      <Link className={styles.brand} to="/" aria-label="返回 KNOWVIA 首页"><img src="/imgs/knowvia-logo.png" alt="KNOWVIA" /></Link>
      <nav className={styles.navigation} aria-label="主要功能">
        <Link to="/resume" aria-current="page">AI简历优化</Link>
        <Link to="/interview-assistant">AI辅助面试</Link>
        <Link to="/interview">AI模拟面试</Link>
        <Link to="/applications">AI网申投递</Link>
        <Link to="/agent-learning">Agent学习</Link>
        <Link to="/workspace">我的工作台</Link>
      </nav>
      <div className={styles.actions}>
        <span className={styles.actionHint}>{resume ? '编辑完成后请及时导出' : '上传简历并选择模板后可使用'}</span>
        <Button className={styles.optimizeButton} aria-label="AI 简历优化" type="primary" icon={<Sparkles size={17} />} disabled={!resume || !!optimizationMatch} onClick={() => {
          if (!resume) return
          if (completed?.confirmed) dispatch(resetOptimizationResult(resume.id))
          navigate(`/resume/${resume.id}/optimize`)
        }} title={resume ? '填写岗位要求，优化整份简历' : '上传简历并选择模板后可使用'}><span>AI 简历优化</span></Button>
      </div>
    </header>
    <main className={styles.main}>
      {applied.length > 0 && resume && !optimizationMatch && <div className={styles.resultNotice}><Alert type="success" showIcon title={`已按岗位要求更新 ${applied.length} 个模块，可继续在编辑器调整。`} action={<Button size="small" onClick={undo}>撤回本次优化</Button>} /></div>}
      <div className={styles.content}><Outlet /></div>
    </main>
  </div>
}
