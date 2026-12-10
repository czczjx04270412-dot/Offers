import { useEffect, useRef, useState, type FormEvent } from 'react'
import {
  applicationMaterialKindLabels, materialFieldLimits, materialFileAccept, saveApplicationMaterial,
  type ApplicationMaterial, type ApplicationMaterialKind,
} from './applicationMaterials'
import styles from './ApplicationMaterialForm.module.less'

interface Props {
  ownerId: string
  initial?: ApplicationMaterial
  initialKind?: ApplicationMaterialKind
  allowedKinds?: readonly ApplicationMaterialKind[]
  onSaved: (record: ApplicationMaterial) => void
  onCancel: () => void
}
const allKinds = Object.keys(applicationMaterialKindLabels) as ApplicationMaterialKind[]

export default function ApplicationMaterialForm(props: Props) {
  return <Editor key={JSON.stringify([props.ownerId, props.initial?.id, props.allowedKinds, props.initialKind])} {...props} />
}

function Editor({ ownerId, initial: initialRecord, initialKind, allowedKinds = allKinds, onSaved, onCancel }: Props) {
  const [initial] = useState(initialRecord)
  const preferredKind = initial?.kind ?? initialKind ?? 'portfolio'
  const [kind, setKind] = useState<ApplicationMaterialKind>(allowedKinds.includes(preferredKind) ? preferredKind : allowedKinds[0])
  const [title, setTitle] = useState(initial?.title ?? '')
  const [url, setUrl] = useState(initial?.url ?? '')
  const [description, setDescription] = useState(initial?.description ?? '')
  const [file, setFile] = useState<File | null>()
  const fileInput = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const attachment = file === undefined ? initial?.attachment : file
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || !allowedKinds.includes(kind)) return
    setError('')
    setBusy(true)
    try {
      const record = await saveApplicationMaterial(ownerId, { id: initial?.id, revision: initial?.revision, kind, title, url, description, file })
      if (mounted.current) onSaved(record)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '资料保存失败，请重试。')
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className={styles.form} aria-label={initial ? '编辑网申资料' : '新增网申资料'} onSubmit={save}>
      <fieldset disabled={busy}>
        <label>资料类型
          <select value={kind} disabled={allowedKinds.length < 2} onChange={event => setKind(event.target.value as ApplicationMaterialKind)}>
            {allowedKinds.map(item => <option key={item} value={item}>{applicationMaterialKindLabels[item]}</option>)}
          </select>
        </label>
        <label>资料名称
          <input required maxLength={materialFieldLimits.title} value={title} onChange={event => setTitle(event.target.value)} />
        </label>
        <label>链接（选填）
          <input type="url" placeholder="https://" maxLength={materialFieldLimits.url} value={url} onChange={event => setUrl(event.target.value)} />
        </label>
        <label>说明（选填）
          <textarea rows={3} maxLength={materialFieldLimits.description} value={description} onChange={event => setDescription(event.target.value)} />
        </label>
        <label>附件（选填）
          <input type="file" ref={fileInput} accept={materialFileAccept} onChange={event => {
            if (event.target.files?.[0]) setFile(event.target.files[0])
          }} />
          <small>支持 PDF、PNG、JPG 和 WebP，单个文件最多 5 MB。</small>
        </label>
        {attachment && <div className={styles.attachment}>
          <span>{attachment.name}</span>
          <button type="button" onClick={() => {
            if (fileInput.current) fileInput.current.value = ''
            setFile(null)
          }}>移除附件</button>
        </div>}
        {error && <p className={styles.error} role="alert">{error}</p>}
        <div className={styles.actions}>
          <button className={styles.save} type="submit" disabled={!allowedKinds.length}>{busy ? '正在保存…' : '保存资料'}</button>
          <button type="button" onClick={onCancel}>取消</button>
        </div>
      </fieldset>
    </form>
  )
}
