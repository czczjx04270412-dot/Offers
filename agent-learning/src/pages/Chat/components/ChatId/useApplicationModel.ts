import { useEffect, useRef, useState } from 'react'
import { bindApplicationModel, readApplicationSession } from '@jobs/officialApplicationAgent'
import { readPreferredChatModel, type ChatModelSelection } from '@learning/api/model-settings'
import type { ChatModelPickerProps } from '../ChatComposer/ChatModelPicker'

type Binding = { id: string; selection?: ChatModelSelection; busy?: boolean; error?: string }
function errorText(error: unknown) {
  return error instanceof Error ? error.message : '投递任务的模型暂不可用，请重新选择。'
}

export function useApplicationModel(id: string | undefined, picker: ChatModelPickerProps, ordinarySelection?: ChatModelSelection) {
  const [binding, setBinding] = useState<Binding>()
  const generation = useRef(0)
  const active = binding?.id === id ? binding : undefined
  useEffect(() => {
    const current = ++generation.current
    if (!id) return
    setBinding({ id, busy: true })
    async function load(sessionId: string) {
      const session = await readApplicationSession(sessionId)
      if (generation.current !== current) return
      let selection = session.modelSelection
      if (!selection) {
        const preferred = readPreferredChatModel()
        if (!preferred) throw new Error('请为此投递任务选择主模型，然后继续填写。')
        selection = await bindApplicationModel(sessionId, preferred, null)
      }
      if (generation.current === current) setBinding({ id: sessionId, selection })
    }
    void load(id).catch(error => {
      if (generation.current === current) setBinding({ id, error: errorText(error) })
    })
    return () => { generation.current++ }
  }, [id])
  if (!id) return { picker, selection: ordinarySelection }
  const chosen = active?.selection
  const choices = picker.choices
  const unavailable = !chosen || Boolean(choices && (choices.revision !== chosen.revision ||
    choices.provider !== chosen.provider || !choices.models.includes(chosen.model)))
  async function change(sessionId: string, selection: ChatModelSelection) {
    const current = generation.current
    setBinding({ id: sessionId, selection: chosen, busy: true })
    try {
      const saved = await bindApplicationModel(sessionId, selection, chosen ?? null)
      if (generation.current !== current) return
      picker.onSelect(saved)
      setBinding({ id: sessionId, selection: saved })
    } catch (error) {
      if (generation.current !== current) return
      const latest = await readApplicationSession(sessionId).catch(() => undefined)
      if (generation.current === current) setBinding({ id: sessionId, selection: latest?.modelSelection ?? chosen, error: errorText(error) })
    }
  }
  return { selection: chosen, error: active?.error || (chosen && unavailable ? '此投递任务绑定的模型已不可用，请重新选择。' : undefined),
    picker: { ...picker, model: chosen?.model || '', unavailable, disabled: !active || active.busy,
      onSelect: (selection: ChatModelSelection) => { void change(id, selection) } } }
}
