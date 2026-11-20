import { useId, type ReactNode } from 'react'
import styles from './index.module.less'

export default function QuestionOptions({ hints, expanded, onHint, disabled, children }: {
  hints: string[]
  expanded: boolean
  onHint: () => void
  disabled: boolean
  children?: ReactNode
}) {
  const hintId = useId()
  return <div className={styles.questionOptions}>
    <button type="button" disabled={disabled} onClick={onHint}
      aria-expanded={hints.length ? expanded : undefined} aria-controls={expanded && hints.length ? hintId : undefined}>给我一点提示</button>
    {children}
    {expanded && hints.length > 0 && <div id={hintId} className={styles.hints}>{hints.map((hint, index) => <p key={index}>{hint}</p>)}</div>}
  </div>
}
