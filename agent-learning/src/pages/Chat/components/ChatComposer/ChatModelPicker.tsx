import type { ChatModelChoices, ChatModelSelection } from '@learning/api/model-settings'
import { Link } from 'react-router'
import styles from './ChatModelPicker.module.less'

export type ChatModelPickerProps = {
  choices: ChatModelChoices | null
  model: string
  onSelect: (selection: ChatModelSelection) => void
  onRefresh: () => void
  disabled?: boolean
  unavailable?: boolean
}

function label(model: string) {
  const claude = /^claude-(sonnet|opus|haiku)-(\d+)(?:-(\d{1,2}))?(?:-(\d{8}|latest))?$/i.exec(model)
  if (claude) {
    const [, family, major, minor, release] = claude
    const version = minor ? `${major}.${minor}` : major
    return `Claude ${family[0].toUpperCase()}${family.slice(1).toLowerCase()} ${version}${release ? ' · ' + release : ''}`
  }
  return model.replace(/^gpt-/, 'GPT-').replace(/-(sol|astra|terra|luna)$/i, (_, name: string) => ` ${name[0].toUpperCase()}${name.slice(1)}`)
}

export default function ChatModelPicker({ choices, model, onSelect, onRefresh, disabled, unavailable }: ChatModelPickerProps) {
  if (choices?.provider === '') return <Link className={styles.control} to="/workspace/models" target="_blank" rel="noopener"
    onClick={event => event.stopPropagation()}>前往工作台配置模型</Link>
  if (!choices?.models.length) return <button className={styles.control} disabled={disabled} type="button"
    onClick={event => { event.stopPropagation(); onRefresh() }}>刷新模型列表</button>
  return <select className={styles.control} aria-label="聊天模型" value={unavailable ? '' : model || choices.model} disabled={disabled}
    onClick={event => event.stopPropagation()} onMouseDown={onRefresh} onFocus={onRefresh}
    onChange={event => onSelect({ provider: choices.provider, model: event.target.value, revision: choices.revision })}>
    {unavailable && <option disabled value="">请选择投递模型</option>}
    {choices.models.map(id => <option key={id} value={id}>{label(id)}</option>)}
  </select>
}
