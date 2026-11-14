import styles from '../Workspace.module.less'

export const RECORDS_PER_PAGE = 10

interface RecordPaginationProps {
  label: string
  total: number
  page: number
  hasMore?: boolean
  loading?: boolean
  onChange: (page: number) => void
}

export default function RecordPagination({
  label,
  total,
  page,
  hasMore = false,
  loading = false,
  onChange,
}: RecordPaginationProps) {
  const pageCount = Math.max(1, Math.ceil(total / RECORDS_PER_PAGE))
  if (total === 0) return null

  return (
    <footer className={styles.listFooter}>
      <span>
        {hasMore ? '已读取' : '共'} {total} 条，每页 {RECORDS_PER_PAGE} 条
      </span>
      {(total > RECORDS_PER_PAGE || hasMore) && (
        <nav className={styles.pagination} aria-label={label}>
          <button
            type="button"
            className={styles.secondaryButton}
            disabled={loading || page === 1}
            onClick={() => onChange(page - 1)}
          >
            上一页
          </button>
          <span aria-live="polite">
            第 {page}
            {hasMore ? '' : ` / ${pageCount}`} 页
          </span>
          <button
            type="button"
            className={styles.secondaryButton}
            disabled={loading || (!hasMore && page >= pageCount)}
            onClick={() => onChange(page + 1)}
          >
            下一页
          </button>
        </nav>
      )}
    </footer>
  )
}
