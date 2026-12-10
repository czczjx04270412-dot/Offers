import { useEffect, useState, type FormEvent } from 'react'
import { Alert, Button, Input } from 'antd'
import { readModelSettings, removeModelSetting, saveModelSetting, type ModelSettings, type ModelSlot } from '@learning/api/model-settings'
import { useWorkspace } from '../WorkspaceLayout'
import workspaceStyles from '../Workspace.module.less'
import styles from './ModelSettingsPage.module.less'

const labels = {
  main: { title: '主模型', description: '' },
  auxiliary: { title: '辅助模型', description: '若主模型无多模态功能，则辅助模型需要添加多模态模型。' },
  speech: { title: '语音识别', description: '独立配置。千问将模拟面试语音转写成文字。' },
}

function providerLabel(provider: string) {
  if (provider === 'Relay') return '自定义中转'
  if (provider === 'Qwen') return '千问（Qwen）'
  return provider === 'Deepseek' ? 'DeepSeek' : provider
}

const relayFamilyLabels: Record<string, string> = {
  OpenAI: 'OpenAI（GPT）',
  Anthropic: 'Anthropic（Claude）',
  Google: 'Google（Gemini）',
  Moonshot: 'Moonshot（Kimi）',
}

function ModelSettingForm({ slot, snapshot, refreshing, onPendingChange }: {
  slot: ModelSlot
  snapshot: ModelSettings
  refreshing: boolean
  onPendingChange: (delta: number) => void
}) {
  const [saved, setSaved] = useState(snapshot.settings[slot])
  const [provider, setProvider] = useState(saved?.provider ?? '')
  const [relayFamily, setRelayFamily] = useState(saved?.relayFamily ?? '')
  const [apiKey, setApiKey] = useState('')
  const [baseUrl, setBaseUrl] = useState(saved?.baseUrl ?? '')
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null)
  const speech = slot === 'speech'
  const relay = provider === 'Relay'
  const { title, description } = labels[slot]
  const disabled = busy || refreshing

  function changeProvider(nextProvider: string) {
    setProvider(nextProvider)
    setApiKey('')
    setFeedback(null)
  }

  async function apply(update: () => Promise<ModelSettings>, message: string) {
    setBusy(true)
    onPendingChange(1)
    setFeedback(null)
    try {
      const updated = (await update()).settings[slot]
      setSaved(updated)
      setProvider(updated?.provider ?? '')
      setRelayFamily(updated?.relayFamily ?? '')
      setBaseUrl(updated?.baseUrl ?? '')
      setApiKey('')
      setFeedback({ type: 'success', message })
    } catch (error) {
      setFeedback({ type: 'error', message: error instanceof Error ? error.message : '模型设置暂时无法保存，请重试。' })
    } finally {
      setBusy(false)
      onPendingChange(-1)
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (disabled) return
    const input = speech ? { apiKey } : { provider, apiKey, ...(relay && { baseUrl, relayFamily }) }
    void apply(() => saveModelSetting(slot, input), `${title}已保存`)
  }

  return (
    <section className={styles.card} aria-labelledby={`${slot}-model-heading`}>
      <header className={styles.cardHeading}>
        <div>
          <h2 id={`${slot}-model-heading`}>{title}</h2>
          {description && <p>{description}</p>}
        </div>
        <span className={styles.status}>
          {saved ? `${saved.source === 'service' ? '服务配置 · ' : '已保存 · '}${providerLabel(saved.provider)}` : '未配置'}
          {saved?.relayFamily && ` / ${providerLabel(saved.relayFamily)}`}
          {speech && saved && ` / ${saved.model}`}
        </span>
      </header>
      <form className={styles.form} onSubmit={submit} autoComplete="off">
        {speech ? (
          <p className={styles.capability}>{providerLabel(snapshot.speechProvider.provider)} · {snapshot.speechProvider.model}</p>
        ) : (
          <div className={styles.fields}>
            <label>
              供应商
              <select required value={provider} disabled={disabled} onChange={event => changeProvider(event.target.value)}>
                <option value="">选择供应商</option>
                {snapshot.providers.map(item => <option key={item.provider} value={item.provider}>{providerLabel(item.provider)}</option>)}
              </select>
            </label>
            {relay && <label>
              模型厂商
              <select required value={relayFamily} disabled={disabled} onChange={event => setRelayFamily(event.target.value)}>
                <option value="">选择模型厂商</option>
                {snapshot.providers.filter(item => item.provider !== 'Relay').map(item => (
                  <option key={item.provider} value={item.provider}>{relayFamilyLabels[item.provider] ?? providerLabel(item.provider)}</option>
                ))}
              </select>
            </label>}
          </div>
        )}
        {relay && !speech &&
          <label>Base URL
            <Input value={baseUrl} onChange={event => setBaseUrl(event.target.value)} required disabled={disabled}
              placeholder="https://relay.example.com/v1" maxLength={1000} />
          </label>
        }
        <label className={styles.keyField}>
          API 密钥
          <Input.Password value={apiKey} onChange={event => setApiKey(event.target.value)} autoComplete="new-password"
            required minLength={12} maxLength={500} disabled={disabled} placeholder={saved ? '输入密钥以保存更改' : '输入供应商 API 密钥'} />
        </label>
        {feedback && <Alert type={feedback.type} title={feedback.message} showIcon />}
        <div className={styles.actions}>
          <Button type="primary" htmlType="submit" disabled={disabled || (!speech && (!provider || (relay && !relayFamily)))} loading={busy}>
            保存{title}
          </Button>
          {slot !== 'main' && saved && (
            <Button disabled={disabled} onClick={() => void apply(() => removeModelSetting(slot), `${title}已移除`)}>移除{title}</Button>
          )}
        </div>
      </form>
    </section>
  )
}

export default function ModelSettingsPage() {
  const { refreshVersion } = useWorkspace()
  const [load, setLoad] = useState<{ version: number; snapshot: ModelSettings } | { version: number; error: string } | null>(null)
  const [pendingCount, setPendingCount] = useState(0)
  const loadedVersion = load?.version
  const refreshing = loadedVersion !== refreshVersion

  useEffect(() => {
    if (pendingCount || !refreshing) return
    const controller = new AbortController()
    readModelSettings(controller.signal).then(snapshot => {
      if (!controller.signal.aborted) setLoad({ version: refreshVersion, snapshot })
    }).catch(error => {
      if (!controller.signal.aborted) setLoad({ version: refreshVersion, error: error instanceof Error ? error.message : '无法读取模型设置。' })
    })
    return () => controller.abort()
  }, [pendingCount, refreshing, refreshVersion])

  return (
    <>
      <div className={workspaceStyles.pageHeading}>
        <h1>模型设置</h1>
      </div>
      {load && 'error' in load ? (
        <Alert type="error" title={load.error} showIcon action={<Button disabled={refreshing} onClick={() => setLoad(null)}>重试</Button>} />
      ) : load ? (
        <div className={styles.cards} key={loadedVersion} aria-busy={refreshing}>
          {(['main', 'auxiliary', 'speech'] as const).map(slot => (
            <ModelSettingForm key={slot} slot={slot} snapshot={load.snapshot} refreshing={refreshing}
              onPendingChange={delta => setPendingCount(count => count + delta)} />
          ))}
        </div>
      ) : <p role="status">正在读取模型设置…</p>}
    </>
  )
}
