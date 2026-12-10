import { CloseOutlined, FileOutlined, FilePdfOutlined, FileTextOutlined, FileWordOutlined, FileZipOutlined, PaperClipOutlined, PictureOutlined } from '@ant-design/icons'
import { useRef, useState, type DragEvent, type ReactNode } from 'react'
import type { ChatAttachment, ChatAttachmentSummary } from '@learning/types/chat'
import { attachmentAccept } from './readAttachment'
import type { ChatAttachmentDraft } from './useChatDraft'
import styles from './index.module.less'

export type { ChatAttachmentDraft } from './useChatDraft'

export function ChatAttachmentDropArea({ draft, disabled, className, children }: {
  draft?: ChatAttachmentDraft
  disabled?: boolean
  className: string
  children: ReactNode
}) {
  const dragDepth = useRef(0)
  const [dragging, setDragging] = useState(false)
  const canDrop = Boolean(draft && !draft.reading && !disabled)
  const isFileDrag = (event: DragEvent<HTMLDivElement>) => draft && event.dataTransfer.types.includes('Files')
  function resetDrag() {
    dragDepth.current = 0
    setDragging(false)
  }

  return <div className={`${className} ${draft ? styles.dropArea : ''}`} data-testid={draft ? 'chat-attachment-drop-area' : undefined}
    onDragEnter={event => {
      if (!isFileDrag(event)) return
      event.preventDefault()
      dragDepth.current++
      setDragging(true)
    }}
    onDragOver={event => {
      if (!isFileDrag(event)) return
      event.preventDefault()
      event.dataTransfer.dropEffect = canDrop ? 'copy' : 'none'
    }}
    onDragLeave={() => {
      if (dragDepth.current > 0 && --dragDepth.current === 0) resetDrag()
    }}
    onDragEnd={resetDrag}
    onDrop={event => {
      if (!isFileDrag(event)) return
      event.preventDefault()
      resetDrag()
      if (canDrop) void draft?.add(Array.from(event.dataTransfer.files))
    }}>
    {children}
    {dragging && canDrop && <div className={styles.dropNotice} role="status">
      <span className={styles.dropIcon} aria-hidden="true"><PaperClipOutlined /></span>
      <span>松开添加附件</span>
    </div>}
  </div>
}

function ChatAttachmentList({ attachments, onRemove }: { attachments: ChatAttachment[]; onRemove?: (index: number) => void }) {
  if (!attachments.length) return null
  return <ul className={styles.files} aria-label="附件">
    {attachments.map((item, index) => <li key={`${item.name}-${index}`} className={item.kind === 'image' ? styles.imageTile : styles.file}>
      {item.kind === 'image'
        ? <img className={styles.imagePreview} src={item.dataUrl} alt={item.name} />
        : <><FileOutlined /><span className={styles.filename} title={item.name}>{item.name}</span></>}
      {onRemove && <button type="button" className={styles.remove} aria-label={`移除 ${item.name}`} onClick={event => {
        event.stopPropagation()
        onRemove(index)
      }}><CloseOutlined /></button>}
    </li>)}
  </ul>
}

const documentTypes = new Map([
  ['docx', { label: 'Word 文档', Icon: FileWordOutlined }],
  ['pdf', { label: 'PDF 文档', Icon: FilePdfOutlined }],
  ['zip', { label: 'ZIP 压缩包', Icon: FileZipOutlined }],
])
const imageType = { label: '图片', Icon: PictureOutlined }
const otherDocumentType = { label: '文档', Icon: FileTextOutlined }

export function ChatSentAttachmentList({ attachments }: { attachments: ChatAttachmentSummary[] }) {
  if (!attachments.length) return null
  return <ul className={styles.sentFiles} aria-label="已发送附件">
    {attachments.map((item, index) => {
      const extension = item.name.split('.').at(-1)?.toLowerCase() ?? ''
      const { label, Icon } = item.kind === 'image' ? imageType : documentTypes.get(extension) ?? otherDocumentType
      return <li key={`${item.name}-${index}`} className={styles.sentFile}>
        <span className={styles.sentIcon} aria-hidden="true"><Icon /></span>
        <span className={styles.sentDetails}>
          <span className={styles.filename} title={item.name}>{item.name}</span>
          <span className={styles.sentType}>{label}</span>
        </span>
      </li>
    })}
  </ul>
}

export function ChatAttachmentDraftPreview({ draft, disabled }: { draft: ChatAttachmentDraft; disabled?: boolean }) {
  return <>
    <ChatAttachmentList attachments={draft.attachments} onRemove={disabled || draft.reading ? undefined : draft.remove} />
    {draft.reading && <div className={styles.hint} role="status">正在读取附件…</div>}
    {draft.error && <div className={styles.hint} role="alert">{draft.error}</div>}
  </>
}

export function ChatAttachmentPicker({ draft, disabled }: { draft: ChatAttachmentDraft; disabled?: boolean }) {
  const input = useRef<HTMLInputElement>(null)
  return <>
    <input ref={input} type="file" hidden tabIndex={-1} accept={attachmentAccept} multiple aria-label="选择附件文件"
      onChange={event => {
        const files = Array.from(event.target.files ?? [])
        event.target.value = ''
        void draft.add(files)
      }} />
    <button type="button" className={styles.upload} disabled={disabled || draft.reading}
      aria-label="上传附件" title="上传附件" onClick={event => { event.stopPropagation(); input.current?.click() }}>
      <PaperClipOutlined />
    </button>
  </>
}
