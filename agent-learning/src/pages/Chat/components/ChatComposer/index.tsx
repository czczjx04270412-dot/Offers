import type { ChangeEvent, KeyboardEvent, RefObject } from 'react'
import { ArrowUpOutlined, BulbOutlined, XFilled } from '@ant-design/icons'
import { getStore } from '@learning/utils/store'
import styles from '../ChatId/index.module.less'

interface Props {
  value: string
  textareaRef: RefObject<HTMLTextAreaElement | null>
  onChange: (event: ChangeEvent<HTMLTextAreaElement>) => void
  onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => void
  onSend: () => void
  onStop: () => void
  busy: boolean
  disabled?: boolean
  mode: number
  onModeChange: () => void
  label?: string
  maxLength?: number
}

/** One composer and style owner for both ordinary chat and resume coaching. */
export default function ChatComposer({ value, textareaRef, onChange, onKeyDown, onSend, onStop, busy, disabled, mode, onModeChange, label, maxLength }: Props) {
  return <div className={styles.bottom} data-testid="chat-composer">
    <div className={styles.chatBoxId} onClick={() => textareaRef.current?.focus()}>
      <textarea ref={textareaRef} value={value} onKeyDown={onKeyDown} onChange={onChange}
        className={styles.chatInput} placeholder="给 ai小助手 发送消息" aria-label={label}
        disabled={busy || disabled} maxLength={maxLength} />
      <div className={styles.chatSubmit}>
        <button type="button" onClick={event => { event.stopPropagation(); onModeChange() }}
          className={`${styles.chatThinking} ${mode ? styles.active : ''}`} aria-pressed={Boolean(mode)} disabled={busy}>
          <BulbOutlined /> 深度思考
        </button>
        <div className={styles.llmMode}>{getStore('aiName') || '未配置'}</div>
        <button type="button" onClick={event => { event.stopPropagation(); busy ? onStop() : onSend() }}
          aria-label={busy ? '停止生成' : '发送消息'} disabled={!busy && (disabled || !value.trim())}
          className={`${styles.submitImg} ${!value.trim() || disabled ? styles.inputActive : ''} ${busy ? styles.stopActive : ''}`}>
          {busy ? <XFilled /> : <ArrowUpOutlined />}
        </button>
      </div>
    </div>
  </div>
}
