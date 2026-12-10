import type { ChangeEvent, KeyboardEvent, ReactNode, RefObject } from 'react'
import { ArrowUpOutlined, BulbOutlined, LoadingOutlined, OrderedListOutlined, XFilled } from '@ant-design/icons'
import ChatModelPicker, { type ChatModelPickerProps } from './ChatModelPicker'
import { ChatAttachmentDraftPreview, ChatAttachmentPicker, type ChatAttachmentDraft } from '../ChatAttachments'
import styles from '../ChatId/index.module.less'

interface Props {
  value: string
  textareaRef: RefObject<HTMLTextAreaElement | null>
  onChange: (event: ChangeEvent<HTMLTextAreaElement>) => void
  onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => void
  onSend: () => void
  onStop?: () => void
  busy: boolean
  finishing?: boolean
  disabled?: boolean
  allowFollowups?: boolean
  queueEnabled?: boolean
  onToggleQueue?: () => void
  queuedMessages?: ReactNode
  mode?: number
  onModeChange?: () => void
  label?: string
  placeholder?: string
  maxLength?: number
  toolbar?: ReactNode
  modelPicker?: ChatModelPickerProps
  modelLabel?: string
  attachmentDraft?: ChatAttachmentDraft
}

/** Shared composer for the Agent chat surfaces. */
export default function ChatComposer({ value, textareaRef, onChange, onKeyDown, onSend, onStop, busy, finishing, disabled, allowFollowups, queueEnabled, onToggleQueue, queuedMessages, mode, onModeChange, label, placeholder = '给 ai小助手 发送消息', maxLength, toolbar, modelPicker, modelLabel, attachmentDraft }: Props) {
  const canSend = !disabled && !attachmentDraft?.reading && Boolean(value.trim() || attachmentDraft?.attachments.length)
  const inputLocked = disabled || (busy && !allowFollowups)
  const showSend = !busy || (allowFollowups && canSend)
  const sendLabel = busy ? queueEnabled === false ? '发送并引导' : '加入发送队列' : '发送消息'
  return <div className={styles.bottom} data-testid="chat-composer">
    {queuedMessages}
    <div className={styles.chatBoxId} onClick={() => textareaRef.current?.focus()}>
      {attachmentDraft && <ChatAttachmentDraftPreview draft={attachmentDraft} disabled={inputLocked} />}
      <textarea ref={textareaRef} value={value} onKeyDown={onKeyDown} onChange={onChange}
        className={styles.chatInput} placeholder={placeholder} aria-label={label}
        disabled={inputLocked} maxLength={maxLength}
        onPaste={event => {
          if (!attachmentDraft || attachmentDraft.reading) return
          const images = Array.from(event.clipboardData.files).filter(file => file.type.startsWith('image/'))
          if (!images.length) return
          event.preventDefault()
          void attachmentDraft.add(images)
        }} />
      <div className={styles.chatSubmit}>
        {attachmentDraft && <ChatAttachmentPicker draft={attachmentDraft} disabled={inputLocked} />}
        {onModeChange && <button type="button" onClick={event => { event.stopPropagation(); onModeChange() }}
          className={`${styles.chatThinking} ${mode ? styles.active : ''}`} aria-pressed={Boolean(mode)} disabled={busy && !allowFollowups}>
          <BulbOutlined /> 深度思考
        </button>}
        {modelPicker ? <ChatModelPicker {...modelPicker} disabled={modelPicker.disabled || (busy && !allowFollowups)} /> :
          (modelLabel || onModeChange) && <div className={styles.llmMode}>{modelLabel || '未配置'}</div>}
        {toolbar}
        {allowFollowups && <button type="button" className={styles.queueToggle} aria-pressed={queueEnabled}
          title={queueEnabled ? '关闭排队' : '开启排队'} aria-label={queueEnabled ? '关闭排队' : '开启排队'}
          onClick={event => { event.stopPropagation(); onToggleQueue?.() }}><OrderedListOutlined /></button>}
        <div className={styles.composerActions}>
          {busy && <button type="button" onClick={event => { event.stopPropagation(); onStop?.() }}
            aria-label={finishing ? '正在显示回复' : '停止生成'} disabled={finishing}
            className={`${styles.submitImg} ${finishing ? styles.inputActive : styles.stopActive}`}>
            {finishing ? <LoadingOutlined /> : <XFilled />}
          </button>}
          {showSend && <button type="button" onClick={event => { event.stopPropagation(); onSend() }}
            aria-label={sendLabel} disabled={!canSend}
            className={`${styles.submitImg} ${!canSend ? styles.inputActive : ''}`}>
            <ArrowUpOutlined />
          </button>}
        </div>
      </div>
    </div>
  </div>
}
