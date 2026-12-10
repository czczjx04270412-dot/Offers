import styles from './index.module.less'

export default function ChatWaiting({ text = '正在思考…', label }: { text?: string; label?: string }) {
  return <div className={styles.waiting} role="status" aria-label={label ?? text}>
    <span className={styles.dots} aria-hidden="true"><i /><i /><i /></span>
    {text}
  </div>
}
