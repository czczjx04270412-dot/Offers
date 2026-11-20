import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useAppSelector } from '@/shared/store/hooks'
import store from '@/shared/store'
import { flushResumes } from '@resume/store/resumeStore'
import { retainResumesAPI } from '@resume/api/resume'
import {
  readGreetingSettings,
  saveGreetingSettings,
  defaultGreetingSettings,
  prepareGreetingTemplate,
  type GreetingSettings,
  type GreetingTemplate,
} from '@jobs/greetings'
import {
  defaultGreetingText,
  deleteGreetingTemplate,
  greetingTextLength,
  greetingWordCountRange,
} from '@jobs/greetingSettings'
import GreetingResumePicker from '../components/GreetingResumePicker'
import styles from '../Workspace.module.less'

export default function GreetingsPage() {
  const userId = useAppSelector((state) => state.user.userId)
  return <GreetingSettingsForm key={userId} userId={userId} />
}
function GreetingSettingsForm({ userId }: { userId: string }) {
  const resumes = useAppSelector((state) =>
    state.resume.storageUserId === userId ? state.resume.resumes : [],
  )
  const ready = useAppSelector(
    (state) =>
      state.resume.storageUserId === userId &&
      state.resume.loaded &&
      !state.resume.loadRequestId,
  )
  const [settings, setSettings] = useState<GreetingSettings>(() => {
    try {
      return readGreetingSettings(userId)
    } catch {
      return structuredClone(defaultGreetingSettings)
    }
  })
  const latestSettings = useRef(settings)
  latestSettings.current = settings
  const template = settings.templates.find(
    (item) => item.id === settings.activeTemplateId,
  )
  const resumeRevision = resumes.find(
    (resume) => resume.id === template?.resumeId,
  )?.updatedAt
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const generation = useRef<AbortController | null>(null)
  useEffect(() => {
    if (!template || template.method !== 'ai') {
      setBusy(false)
      return
    }
    if (!template.resumeId) {
      setBusy(false)
      setError('请先为当前模板绑定简历，绑定后会自动生成。')
      return
    }
    if (!ready) return
    void generate()
    return () => generation.current?.abort()
  }, [
    template?.id,
    template?.method,
    template?.resumeId,
    template?.wordCount,
    resumeRevision,
    ready,
  ])
  function updateTemplate(patch: Partial<GreetingTemplate>) {
    setError('')
    setMessage('')
    setSettings((current) => ({
      ...current,
      templates: current.templates.map((item) =>
        item.id === current.activeTemplateId ? { ...item, ...patch } : item,
      ),
    }))
  }
  function chooseTemplate(id: string) {
    setError('')
    setMessage('')
    setSettings((current) => ({ ...current, activeTemplateId: id }))
  }
  function addTemplate() {
    const id = crypto.randomUUID()
    setSettings((current) => ({
      ...current,
      activeTemplateId: id,
      templates: [
        ...current.templates,
        {
          id,
          name: '新模板',
          method: 'template',
          template: defaultGreetingText,
          resumeId: '',
          wordCount: greetingWordCountRange.min,
        },
      ],
    }))
    setMessage('')
    setError('')
  }
  async function generate(force = false) {
    if (!template) return
    generation.current?.abort()
    const request = new AbortController()
    generation.current = request
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const result = await prepareGreetingTemplate(
        template,
        request.signal,
        force,
      )
      request.signal.throwIfAborted()
      setSettings((current) => ({
        ...current,
        templates: current.templates.map((item) =>
          item.id === template.id
            ? {
                ...item,
                template: result.text,
                generatedFrom: result.generatedFrom,
              }
            : item,
        ),
      }))
    } catch (failure) {
      if (!request.signal.aborted)
        setError(
          failure instanceof Error ? failure.message : '招呼未能生成，请重试。',
        )
    } finally {
      if (generation.current === request) setBusy(false)
    }
  }
  async function save(event: FormEvent) {
    event.preventDefault()
    if (!template) return
    setError('')
    setMessage('')
    try {
      if (
        template.method === 'ai' &&
        !resumes.some((resume) => resume.id === template.resumeId)
      )
        throw new Error('请为当前模板绑定用于生成招呼的简历。')
      if (
        template.method === 'ai' &&
        (!template.generatedFrom ||
          template.generatedFrom.resumeRevision !== resumeRevision ||
          template.generatedFrom.wordCount !== template.wordCount)
      )
        throw new Error('请先生成并核对当前简历的招呼内容，再保存。')
      const boundResumes = settings.templates
        .map((item) => item.resumeId)
        .filter(Boolean)
      if (boundResumes.length) {
        await flushResumes()
        if (store.getState().resume.syncStatus !== 'saved')
          throw new Error('简历尚未保存成功，请保留当前页面后重试。')
        await retainResumesAPI(boundResumes, userId)
      }
      if (latestSettings.current !== settings) return
      saveGreetingSettings(userId, settings)
      setMessage('招呼设置已保存。')
    } catch (failure) {
      if (latestSettings.current !== settings) return
      setError(
        failure instanceof Error ? failure.message : '设置未能保存，请重试。',
      )
    }
  }
  function removeTemplate() {
    if (!template) return
    try {
      const next = deleteGreetingTemplate(userId, settings)
      generation.current?.abort()
      latestSettings.current = next
      setSettings(next)
      setBusy(false)
      setError('')
      setMessage(`已删除“${template.name}”。`)
    } catch (failure) {
      setError(
        failure instanceof Error ? failure.message : '模板删除失败，请重试。',
      )
    }
  }
  return (
    <>
      <div className={styles.pageHeading}>
        <div>
          <h1>招呼设置</h1>
          <p>按求职方向绑定简历，保存和编辑招呼模板。</p>
        </div>
      </div>
      <section className={styles.panel} aria-label="招呼设置">
        <form className={styles.greetingForm} onSubmit={save}>
          <div className={styles.greetingInline}>
            <label>
              选择招呼模板
              <select
                value={template?.id || ''}
                disabled={!template}
                onChange={(event) => chooseTemplate(event.target.value)}
              >
                {!template && <option value="">暂无模板</option>}
                {settings.templates.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </select>
            </label>
            <button type="button" onClick={addTemplate}>
              新建模板
            </button>
            <button
              type="button"
              className={styles.greetingDeleteButton}
              disabled={!template}
              onClick={removeTemplate}
            >
              删除模板
            </button>
          </div>
          {template ? (
            <>
              <label>
                模板名称
                <input
                  value={template.name}
                  maxLength={80}
                  onChange={(event) =>
                    updateTemplate({ name: event.target.value })
                  }
                />
              </label>
              <GreetingResumePicker
                key={`${template.id}:${template.resumeId}`}
                value={template.resumeId}
                onChange={(resumeId) =>
                  updateTemplate({ resumeId, generatedFrom: undefined })
                }
              />
              <fieldset>
                <legend>生成方式</legend>
                <label>
                  <input
                    type="radio"
                    name="greeting-method"
                    checked={template.method === 'template'}
                    onChange={() => updateTemplate({ method: 'template' })}
                  />
                  固定模板
                </label>
                <label>
                  <input
                    type="radio"
                    name="greeting-method"
                    checked={template.method === 'ai'}
                    onChange={() =>
                      updateTemplate({ method: 'ai', generatedFrom: undefined })
                    }
                  />
                  AI 生成
                </label>
              </fieldset>
              {template.method === 'ai' && (
                <GreetingWordCount
                  key={template.id}
                  value={template.wordCount}
                  onChange={(wordCount) =>
                    updateTemplate({ wordCount, generatedFrom: undefined })
                  }
                />
              )}
              <label>
                招呼模板
                <textarea
                  rows={5}
                  maxLength={500}
                  value={template.template}
                  disabled={busy}
                  onChange={(event) =>
                    updateTemplate({ template: event.target.value })
                  }
                />
              </label>
              <small>
                {greetingTextLength(template.template)} 字 · {'{job_title}'}{' '}
                会替换为勾选岗位的名称。
              </small>
              {template.method === 'ai' && (
                <>
                  {busy && <p role="status">正在根据简历生成招呼内容…</p>}
                  <button
                    type="button"
                    disabled={busy || !template.resumeId || !ready}
                    onClick={() => void generate(true)}
                  >
                    重新生成
                  </button>
                  <p className={styles.greetingHint}>
                    根据简历中的求职方向突出真实项目亮点，生成后可直接修改，发送前可预览确认。
                  </p>
                </>
              )}
              {template.method === 'template' && (
                <>
                  <label className={styles.greetingToggle}>
                    <input
                      type="checkbox"
                      checked={settings.autoSend}
                      onChange={(event) =>
                        setSettings({
                          ...settings,
                          autoSend: event.target.checked,
                        })
                      }
                    />
                    自动发送
                  </label>
                  <p className={styles.greetingHint}>
                    {settings.autoSend
                      ? '点击“一键打招呼”后发送给本次勾选岗位的招聘者。'
                      : '一键打招呼时先预览和编辑内容，再确认发送。'}
                  </p>
                </>
              )}
              <p className={styles.greetingHint}>
                模板与绑定关系按用户保存在当前浏览器。
              </p>
              <button
                type="submit"
                disabled={busy}
                className={styles.primaryButton}
              >
                保存设置
              </button>
            </>
          ) : (
            <p className={styles.greetingHint}>
              暂无招呼模板，点击“新建模板”添加。
            </p>
          )}
          {error && <p role="alert">{error}</p>}
          {message && <p role="status">{message}</p>}
        </form>
      </section>
    </>
  )
}

function GreetingWordCount({
  value,
  onChange,
}: {
  value: number
  onChange: (value: number) => void
}) {
  const [preview, setPreview] = useState(value)
  const commit = (event: FormEvent<HTMLInputElement>) => {
    const next = Number(event.currentTarget.value)
    if (next !== value) onChange(next)
  }
  return (
    <div className={styles.greetingWordCount}>
      <div className={styles.greetingWordCountHeading}>
        <label htmlFor="greeting-word-count">生成字数上限</label>
        <output htmlFor="greeting-word-count">{preview} 字</output>
      </div>
      <input
        id="greeting-word-count"
        type="range"
        min={greetingWordCountRange.min}
        max={greetingWordCountRange.max}
        step={greetingWordCountRange.step}
        value={preview}
        onChange={(event) => setPreview(Number(event.target.value))}
        onPointerUp={commit}
        onKeyUp={commit}
        onBlur={commit}
      />
      <div className={styles.greetingWordCountBounds}>
        <span>最低 {greetingWordCountRange.min} 字</span>
        <span>最高 {greetingWordCountRange.max} 字</span>
      </div>
    </div>
  )
}
