import { useEffect, useRef, useState } from 'react'
import { Modal } from 'antd'
import { Link } from 'react-router'
import store from '@/shared/store'
import { useAppDispatch, useAppSelector } from '@/shared/store/hooks'
import {
  createResume,
  setActiveResume,
  updateResumeTitle,
  flushResumes,
} from '@resume/store/resumeStore'
import { readResume, type ParsedResume } from '@resume/lib/resume-import'
import { retainOriginalDocument } from '@resume/lib/original-documents'
import { retainResumesAPI } from '@resume/api/resume'
import styles from '../Workspace.module.less'

export default function GreetingResumePicker({
  value,
  onChange,
}: {
  value: string
  onChange: (id: string) => void
}) {
  const dispatch = useAppDispatch()
  const userId = useAppSelector((state) => state.user.userId)
  const resumes = useAppSelector((state) =>
    state.resume.storageUserId === userId ? state.resume.resumes : [],
  )
  const selected = resumes.find((item) => item.id === value)
  const [name, setName] = useState(selected?.title || '')
  const [reading, setReading] = useState(false)
  const [error, setError] = useState('')
  const [imported, setImported] = useState<{
    file: File
    bytes: ArrayBuffer
    parsed: ParsedResume
    name: string
  } | null>(null)
  const controller = useRef<AbortController | null>(null)
  const pendingResumeId = useRef<string | null>(null)
  useEffect(() => () => controller.current?.abort(), [])
  async function upload(file: File) {
    controller.current?.abort()
    const request = new AbortController()
    controller.current = request
    pendingResumeId.current = null
    setReading(true)
    setError('')
    try {
      const result = await readResume(file, request.signal)
      request.signal.throwIfAborted()
      setImported({
        ...result,
        file,
        name: file.name.replace(/\.(pdf|docx)$/i, ''),
      })
    } catch (failure) {
      if (!request.signal.aborted)
        setError(
          failure instanceof Error
            ? failure.message
            : '简历未能读取，请重新上传。',
        )
    } finally {
      if (controller.current === request) setReading(false)
    }
  }
  async function confirmImport() {
    if (!imported || !imported.name.trim()) return
    setReading(true)
    setError('')
    const request = controller.current!
    try {
      const original = await retainOriginalDocument(
        imported.file,
        imported.bytes,
      )
      request.signal.throwIfAborted()
      if (store.getState().user.userId !== userId)
        throw new Error('当前用户已变化，请重新上传。')
      const id = pendingResumeId.current || crypto.randomUUID()
      if (!pendingResumeId.current) {
        dispatch(
          createResume({
            id,
            title: imported.name.trim(),
            templateId: 'minimalist',
            prefill: {
              ...imported.parsed.prefill,
              sourceDocumentId: original.id,
              sourceText: imported.parsed.text,
              importNeedsReview: imported.parsed.needsReview,
            },
          }),
        )
      } else {
        dispatch(setActiveResume(id))
        dispatch(updateResumeTitle(imported.name.trim()))
      }
      pendingResumeId.current = id
      await flushResumes()
      request.signal.throwIfAborted()
      if (store.getState().resume.syncStatus !== 'saved')
        throw new Error('简历尚未保存成功，请保留页面后重试。')
      await retainResumesAPI([id], userId)
      request.signal.throwIfAborted()
      onChange(id)
      setImported(null)
    } catch (failure) {
      if (!request.signal.aborted)
        setError(
          failure instanceof Error ? failure.message : '简历未能保存，请重试。',
        )
    } finally {
      setReading(false)
    }
  }
  async function rename() {
    if (!selected || !name.trim()) return
    setError('')
    dispatch(setActiveResume(selected.id))
    dispatch(updateResumeTitle(name.trim()))
    await flushResumes()
    if (store.getState().resume.syncStatus !== 'saved')
      setError('简历名称尚未保存成功，请保留页面后重试。')
    else {
      try {
        await retainResumesAPI([selected.id], userId)
      } catch (failure) {
        setError(
          failure instanceof Error
            ? failure.message
            : '简历名称未能保存，请重试。',
        )
      }
    }
  }
  return (
    <section className={styles.greetingResume} aria-label="模板绑定简历">
      <label>
        绑定简历
        <select
          value={value}
          onChange={(event) => onChange(event.target.value)}
        >
          <option value="">请选择简历</option>
          {resumes.map((resume) => (
            <option key={resume.id} value={resume.id}>
              {[resume.title, resume.basic.title].filter(Boolean).join(' · ')}
            </option>
          ))}
        </select>
      </label>
      {selected && (
        <div className={styles.greetingInline}>
          <label>
            简历名称
            <input
              value={name}
              maxLength={120}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <div className={styles.greetingResumeActions}>
            <button
              className={styles.secondaryButton}
              type="button"
              disabled={!name.trim()}
              onClick={() => void rename()}
            >
              保存简历名称
            </button>
            <Link
              className={styles.secondaryButton}
              to={`/resume/${encodeURIComponent(selected.id)}`}
            >
              查看简历
            </Link>
          </div>
        </div>
      )}
      <label>
        上传或重新上传简历
        <input
          type="file"
          accept=".pdf,.docx"
          disabled={reading}
          onChange={(event) => {
            const file = event.target.files?.[0]
            event.target.value = ''
            if (file) void upload(file)
          }}
        />
      </label>
      {reading && <p role="status">正在读取简历…</p>}
      {error && <p role="alert">{error}</p>}
      <Modal
        title="核对上传的简历"
        open={!!imported}
        footer={null}
        width={800}
        onCancel={() => {
          controller.current?.abort()
          setImported(null)
        }}
      >
        {imported && (
          <div className={styles.greetingForm}>
            <label>
              上传简历名称
              <input
                value={imported.name}
                maxLength={120}
                onChange={(event) =>
                  setImported({ ...imported, name: event.target.value })
                }
              />
            </label>
            <pre className={styles.greetingSource}>{imported.parsed.text}</pre>
            <button
              type="button"
              disabled={reading || !imported.name.trim()}
              onClick={() => void confirmImport()}
            >
              使用这份简历
            </button>
          </div>
        )}
      </Modal>
    </section>
  )
}
