import { Tooltip } from 'antd'
import { useState } from 'react'
import styles from './CareerCoach/index.module.less'

type Mark = { id: string; label: string; state: string; status: string; current: boolean; entries?: { id: string; label: string; status: string }[] }
export default function StepProgress({ label, items }: { label: string; items: Mark[] }) {
  const [openItem, setOpenItem] = useState<string>()
  const doneCount = items.filter(item => item.state === 'confirmed').length
  if (!items.length) return null
  return <aside className={styles.progressRail} aria-label={label}>
    <span className={styles.progressCount} aria-label={`已完成 ${doneCount} 项，共 ${items.length} 项`}>{doneCount}/{items.length}</span>
    <div className={styles.progressMarks}>
      {items.map((item, index) => {
        const { state, current, status } = item
        return <Tooltip key={item.id} placement="right" trigger={item.entries ? ['hover', 'focus', 'click'] : ['hover', 'focus']}
          open={openItem === item.id} onOpenChange={open => setOpenItem(previous => open ? item.id : previous === item.id ? undefined : previous)}
          title={<div className={styles.progressTooltip}><strong>第 {index + 1} 项 · {status}</strong><p>{item.label}</p>{item.entries?.map(entry => <p key={entry.id}>{entry.label} · {entry.status}</p>)}</div>}>
          <button type="button" className={styles.progressButton} data-state={state} onClick={event => event.currentTarget.focus()}
            aria-current={current ? 'step' : undefined} aria-label={`第 ${index + 1} 项，${item.label}，${status}`}>
            <span className={styles.progressMark} aria-hidden="true" />
          </button>
        </Tooltip>
      })}
    </div>
  </aside>
}
