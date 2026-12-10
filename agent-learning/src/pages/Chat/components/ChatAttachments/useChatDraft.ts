import store from '@learning/store'
import { useAppSelector } from '@learning/store/hooks'
import { dropDrafts, emptyChatDraft, patchDraft, saveDraftText, type ChatDraft } from '@learning/store/modules/chatDrafts'
import { readAttachment } from './readAttachment'

export function discardChatDrafts(...scopes: string[]) {
  store.dispatch(dropDrafts(scopes))
  saveDraftText(store.getState().chatDrafts)
}

export function useChatDraft(scope: string) {
  const draft = useAppSelector(state => state.chatDrafts[scope] ?? emptyChatDraft)
  const latest = () => store.getState().chatDrafts[scope] ?? emptyChatDraft
  const patch = (changes: Partial<ChatDraft>) => store.dispatch(patchDraft({ scope, patch: changes }))

  async function add(files: File[]) {
    const current = latest()
    if (current.readingId || !files.length) return
    if (current.attachments.length + files.length > 4) {
      patch({ error: '每条消息最多添加 4 个附件。' })
      return
    }
    const readingId = crypto.randomUUID()
    patch({ readingId, error: '' })
    const attachments = [...current.attachments]
    const errors: string[] = []
    for (const file of files) {
      try { attachments.push(await readAttachment(file)) }
      catch (error) { errors.push(`${file.name}：${error instanceof Error ? error.message : '无法读取。'}`) }
    }
    // The original scope may no longer be visible, or may have been deleted.
    if (latest().readingId === readingId) patch({ attachments, readingId: undefined, error: errors.join('\n') })
  }

  return {
    text: draft.text,
    attachments: draft.attachments,
    reading: Boolean(draft.readingId),
    error: draft.error,
    add,
    setText(value: string) {
      if (latest().text === value) return
      patch({ text: value })
      saveDraftText(store.getState().chatDrafts)
    },
    remove(index: number) {
      const current = latest()
      if (!current.readingId) patch({ attachments: current.attachments.filter((_, position) => position !== index), error: '' })
    },
    clear() {
      if (latest() === draft) discardChatDrafts(scope)
    },
  }
}

export type ChatAttachmentDraft = Pick<ReturnType<typeof useChatDraft>, 'attachments' | 'reading' | 'error' | 'add' | 'remove'>
