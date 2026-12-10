import { DeleteOutlined, EditOutlined, EllipsisOutlined, EnterOutlined, MessageOutlined, OrderedListOutlined } from '@ant-design/icons'
import { Dropdown } from 'antd'
import { useState } from 'react'
import type { QueuedChatMessage } from '../../runtime'
import styles from './index.module.less'

function EditMessage({ item, save, cancel }: { item: QueuedChatMessage; save: (text: string) => void; cancel: () => void }) {
  const [text, setText] = useState(item.content)
  const content = text.trim() || (item.attachments.length ? '请查看附件。' : '')
  return <form className={styles.editFollowup} onSubmit={event => { event.preventDefault(); if (content) save(content) }}>
    <textarea aria-label="编辑排队消息" autoFocus maxLength={50_000} rows={2} value={text}
      onChange={event => setText(event.target.value)} onKeyDown={event => { if (event.key === 'Escape') cancel() }} />
    <div><button type="button" onClick={cancel}>取消</button><button type="submit" disabled={!content}>保存</button></div>
  </form>
}

export default function ChatFollowupQueue({ items, sendingId, movingId, remove, retry, editingId, onEdit, saveEdit, steer, openSide, canSteer, queueEnabled, toggleQueue }: {
  items: QueuedChatMessage[]
  sendingId?: string
  movingId?: string
  remove: (id: string) => void
  retry: (id: string) => void
  editingId: string
  onEdit: (id: string) => void
  saveEdit: (id: string, content: string) => void
  steer: (item: QueuedChatMessage) => void
  openSide: (item: QueuedChatMessage) => void
  canSteer: boolean
  queueEnabled: boolean
  toggleQueue: () => void
}) {
  if (!items.length) return null
  return <section className={styles.followups} aria-label="发送队列">
    <p role="status">发送队列 · {items.length} 条</p>
    <ol>
      {items.map(item => {
        const sending = item.requestId === sendingId
        const moving = item.requestId === movingId
        const names = item.attachments.map(attachment => attachment.name).join('、')
        const queueLabel = queueEnabled ? '关闭排队' : '开启排队'
        return <li key={item.requestId} className={item.requestId === editingId ? styles.followupEditing : undefined}>
          <span className={styles.followupIcon} aria-hidden="true"><EnterOutlined /></span>
          <span className={styles.followupText}>
            <span title={item.content}>{item.content}</span>
            {names && <small title={names}>{names}</small>}
            {item.failure && <small role="alert">{item.failure}</small>}
          </span>
          {item.requestId === editingId
            ? <EditMessage item={item} cancel={() => onEdit('')} save={text => saveEdit(item.requestId, text)} />
            : <div className={styles.followupActions}>
              {sending || moving ? <small>{moving ? '正在打开侧边聊天…' : '正在发送'}</small> : <>
                {item.failure
                  ? <button type="button" onClick={() => retry(item.requestId)}>重试发送</button>
                  : <button type="button" disabled={!canSteer} aria-label={`引导 ${item.content}`} title="停止当前回复并优先发送"
                    onClick={() => steer(item)}><EnterOutlined /> 引导</button>}
                <button type="button" aria-label={`移除排队消息 ${item.content}`} title="删除" onClick={() => remove(item.requestId)}><DeleteOutlined /></button>
                <Dropdown trigger={['click']} placement="bottomRight" menu={{ items: [
                  { key: 'edit', icon: <EditOutlined />, label: '编辑消息', disabled: Boolean(item.failure), onClick: () => onEdit(item.requestId) },
                  { key: 'side', icon: <MessageOutlined />, label: '在侧边聊天中打开', disabled: Boolean(item.failure), onClick: () => openSide(item) },
                  { type: 'divider' },
                  { key: 'toggle', icon: <OrderedListOutlined />, label: queueLabel, onClick: toggleQueue },
                ] }}>
                  <button type="button" aria-label={`排队消息操作 ${item.content}`}><EllipsisOutlined /></button>
                </Dropdown>
              </>}
            </div>}
        </li>
      })}
    </ol>
  </section>
}
