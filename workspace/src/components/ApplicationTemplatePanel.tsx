import { useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { ArrowUpRight, FileText, Upload } from 'lucide-react'
import type { useApplicationTemplates } from '../adapters/applicationTemplates'
import ApplicationTemplateReview from './ApplicationTemplateReview'
import RecordTimestamp from './RecordTimestamp'
import styles from '../Workspace.module.less'

interface Props {
  library: ReturnType<typeof useApplicationTemplates>
  compact?: boolean
}

export default function ApplicationTemplatePanel({ library, compact }: Props) {
  const { ready, error, upload, templates } = library
  const fileInput = useRef<HTMLInputElement>(null)
  const inFlight = useRef(false)
  const [uploading, setUploading] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [notice, setNotice] = useState('')
  const [uploadError, setUploadError] = useState('')
  const [params, setParams] = useSearchParams()
  const reviewId = compact ? null : params.get('template')
  const review = templates.find((item) => item.id === reviewId)
  const visible = compact ? templates.slice(0, 3) : templates

  async function addFile(files: FileList | null) {
    if (!files?.length || !ready || inFlight.current) return
    setUploadError('')
    setNotice('')
    if (files.length > 1) {
      setUploadError('请每次选择一份简历文件。')
      return
    }
    const file = files[0]
    inFlight.current = true
    setUploading(true)
    try {
      await upload(file)
      setNotice(`已保存「${file.name}」`)
    } catch (cause) {
      setUploadError(cause instanceof Error ? cause.message : '简历上传失败，请重新选择文件。')
    } finally {
      inFlight.current = false
      setUploading(false)
    }
  }

  return (
    <section className={styles.panel} aria-labelledby="application-template-heading">
      <header className={styles.panelHeading}>
        <h2 id="application-template-heading">{compact ? '投递简历模板' : '我的模板'}</h2>
        {compact && <Link to="/workspace/resumes">管理模板 <ArrowUpRight size={14} aria-hidden="true" /></Link>}
      </header>
      <div className={styles.templateBody}>
        <div
          onDragOver={(event) => {
            if (!event.dataTransfer.types.includes('Files')) return
            event.preventDefault()
            event.dataTransfer.dropEffect = ready && !uploading ? 'copy' : 'none'
            setDragging(ready && !uploading)
          }}
          onDragLeave={(event) => {
            if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) setDragging(false)
          }}
          onDrop={(event) => {
            event.preventDefault()
            setDragging(false)
            void addFile(event.dataTransfer.files)
          }}
        >
          <button
            type="button"
            className={styles.templateDrop}
            data-dragging={dragging || undefined}
            disabled={!ready || uploading}
            onClick={() => fileInput.current?.click()}
          >
            <Upload size={22} aria-hidden="true" />
            <strong>{uploading ? '正在读取简历…' : '选择简历文件'}</strong>
            <span>{dragging ? '松开鼠标上传' : '或将 PDF、DOCX 文件拖到这里'}</span>
          </button>
          <input
            ref={fileInput}
            hidden
            type="file"
            accept=".pdf,.docx"
            aria-label="上传投递简历模板"
            onChange={(event) => {
              void addFile(event.currentTarget.files)
              event.currentTarget.value = ''
            }}
          />
        </div>
        {(uploadError || error) && <p className={styles.templateError} role="alert">{uploadError || error}</p>}
        {notice && <p className={styles.templateNotice} role="status">{notice}</p>}
      </div>
      {reviewId && ready && !review && <p className={styles.panelNote}>当前账号下找不到这个模板，请从列表中重新选择。</p>}
      {review && (
        <ApplicationTemplateReview
          key={review.id}
          template={review}
          saveProfile={library.saveProfile}
          onClose={(saved) => {
            setParams({}, { replace: true })
            if (saved) setNotice('已保存核对后的投递资料。')
          }}
        />
      )}
      {visible.length > 0 && (
        <ul className={styles.templateList}>
          {visible.map((item) => (
            <li key={item.id}>
              <FileText size={18} aria-hidden="true" />
              <div>
                <strong>{item.filename}</strong>
                <RecordTimestamp value={item.updatedAt} />
              </div>
              <Link to={`/workspace/resumes?template=${encodeURIComponent(item.id)}`}>
                {item.needsReview ? '待核对' : '核对资料'}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
