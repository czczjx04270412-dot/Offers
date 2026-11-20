import { Button } from 'antd'
import { resumeDirectionGroups, resumeDirections } from '@learning/lib/resume-directions.mjs'
import type { CareerTask } from '@learning/api/career'
import styles from './index.module.less'

export default function DirectionPicker({ task, busy, onSelect }: { task: CareerTask; busy: boolean; onSelect: (id: string) => void }) {
  const suggestions = task.general?.suggestions ?? []
  const blocks = task.document.sections.flatMap((section: { blocks: { blockId: string; title?: string }[] }) => section.blocks)
  return <section className={styles.directionPicker} aria-label="选择求职方向">
    {suggestions.map((suggestion, index) => {
      const direction = resumeDirections.find(item => item.id === suggestion.directionId)
      const title = blocks.find((block: { blockId: string }) => block.blockId === suggestion.blockId)?.title
      if (!direction) return null
      return <div className={styles.directionOption} key={direction.id}>
        <p><strong>{index === 0 ? '推荐主投' : '备选'} · {direction.label}</strong></p>
        <p>{title && `「${title}」 · `}{suggestion.quote}</p>
        <Button type={index === 0 ? 'primary' : 'default'} disabled={busy} onClick={() => onSelect(direction.id)}>按{direction.label}优化</Button>
      </div>
    })}
    <details open={!suggestions.length || undefined}>
      <summary>{suggestions.length ? '查看其他方向' : '选择求职方向'}</summary>
      {resumeDirectionGroups.map(group => <div className={styles.directionGroup} key={group.role}>
        <p><strong>{group.label}</strong></p>
        <div className={styles.actions}>{group.directions.map(([id, label]) =>
          <Button key={id} disabled={busy} onClick={() => onSelect(id)}>{label}</Button>)}</div>
      </div>)}
    </details>
  </section>
}
