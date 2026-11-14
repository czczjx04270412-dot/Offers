import type { ReactNode } from 'react'
import { ChevronDown, Mail } from 'lucide-react'
import styles from '../Workspace.module.less'

export default function PlatformGroup({
  platform,
  unread = false,
  status,
  children,
  open = false,
  onExpandedChange,
}: {
  platform: { id: string; name: string; logo: string }
  unread?: boolean
  status: string
  children: ReactNode
  open?: boolean
  onExpandedChange?: (expanded: boolean) => void
}) {
  return (
    <details
      className={styles.platformGroup}
      open={open}
      onToggle={(event) => onExpandedChange?.(event.currentTarget.open)}
    >
      <summary>
        {unread && (
          <span
            className={styles.platformReplyDot}
            role="status"
            aria-label={`${platform.name}有新回复`}
          />
        )}
        {platform.logo ? <img src={`/imgs/job-sources/${platform.logo}`} alt="" /> : <Mail size={24} aria-hidden="true" />}
        <span>{platform.name}</span>
        {unread && <span className={styles.newReply}>有新回复</span>}
        <span className={styles.platformConnection}>{status}</span>
        <ChevronDown size={18} aria-hidden="true" />
      </summary>
      <div className={styles.platformBody}>{children}</div>
    </details>
  )
}
