import { useEffect, useState } from 'react'
import httpInstance from '@learning/utils/http'
import styles from './index.module.less'

type StudyTask = { id: string; topic: string; learning_goals: string[]; success_criteria: string[] }
type StudyContext = {
  task?: StudyTask
  tasks?: StudyTask[]
  context?: { role: string; company: string; job_description: string }
  report?: { scorecard: { summary: string; overall_score: number; competency_scores: { competency: string; score: number }[] } }
  reportPath: string
  evidence: { id: string; recorded_question: string | null; planned_question: string; answer: string }[]
  transcript: { source_index: number; role: 'assistant' | 'user'; text: string }[]
}

function StudyGoals({ task }: { task: StudyTask }) {
  return <>
    <ul>{task.learning_goals.map((goal, index) => <li key={index}>{goal}</li>)}</ul>
    {!!task.success_criteria.length && <details>
      <summary>完成标准</summary>
      <ul>{task.success_criteria.map((criterion, index) => <li key={index}>{criterion}</li>)}</ul>
    </details>}
  </>
}

export default function InterviewStudyContext({ sessionUuid }: { sessionUuid: string }) {
  const [context, setContext] = useState<StudyContext>()
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let current = true
    setFailed(false)
    httpInstance<{ data: StudyContext }>({ url: `/interview/${encodeURIComponent(sessionUuid)}`, method: 'get' })
      .then(({ data }) => { if (current) setContext(data) })
      .catch(() => { if (current) setFailed(true) })
    return () => { current = false }
  }, [sessionUuid, attempt])

  if (failed) return <div className={styles.studyContext}>学习资料暂时无法读取。 <button onClick={() => setAttempt(value => value + 1)}>重试</button></div>
  if (!context) return null
  return <details className={styles.studyContext}>
    <summary>{context.report ? '本次模拟面试资料' : '学习目标与面试依据'}</summary>
    <div className={styles.studyDetails}>
      <a href={context.reportPath}>查看原复盘</a>
      {context.report && <details>
        <summary>复盘与能力评分 · {context.report.scorecard.overall_score} / 5</summary>
        <p>{context.report.scorecard.summary}</p>
        <ul>{context.report.scorecard.competency_scores.map(({ competency, score }) => (
          <li key={competency}>{competency} · {score} / 5</li>
        ))}</ul>
      </details>}
      {context.context?.job_description && <details>
        <summary>目标岗位 · {[context.context.role, context.context.company].filter(Boolean).join(' · ')}</summary>
        <p>{context.context.job_description}</p>
      </details>}
      {context.task && <StudyGoals task={context.task} />}
      {context.tasks?.map(task => <details key={task.id}>
        <summary>{task.topic}</summary>
        <StudyGoals task={task} />
      </details>)}
      {context.evidence.map(item => <details key={item.id}>
        <summary>{item.recorded_question || item.planned_question}</summary>
        <p>{item.answer}</p>
      </details>)}
      <details>
        <summary>完整面试对话（{context.transcript.length} 段）</summary>
        {context.transcript.map(turn => <p key={turn.source_index}>
          <strong>{turn.role === 'user' ? '你的回答' : '面试官'} · </strong>{turn.text}
        </p>)}
      </details>
    </div>
  </details>
}
