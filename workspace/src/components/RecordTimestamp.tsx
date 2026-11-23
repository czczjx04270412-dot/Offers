import styles from '../Workspace.module.less'

const dateFormat = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})
const timeFormat = new Intl.DateTimeFormat('zh-CN', {
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})

export default function RecordTimestamp({ value }: { value: string }) {
  if (!value) return <span>平台未提供</span>
  const dateOnly = value.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/)
  if (dateOnly) {
    const [, year, month, day] = dateOnly
    const date = `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`
    return (
      <time className={styles.recordTimestamp} dateTime={date}>
        {date.replaceAll('-', '/')}
      </time>
    )
  }
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return <span>{value}</span>
  return (
    <time className={styles.recordTimestamp} dateTime={date.toISOString()}>
      <span>{dateFormat.format(date)}</span>
      <span>{timeFormat.format(date)}</span>
    </time>
  )
}
