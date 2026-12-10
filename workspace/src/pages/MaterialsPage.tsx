import { useEffect, useState } from 'react'
import { FolderOpen, Paperclip, Plus } from 'lucide-react'
import { useAppSelector } from '@/shared/store/hooks'
import {
  applicationMaterialKindLabels, deleteApplicationMaterial, listApplicationMaterials,
  subscribeApplicationMaterials, type ApplicationMaterial,
} from '@jobs/applicationMaterials'
import ApplicationMaterialForm from '@jobs/ApplicationMaterialForm'
import { useWorkspace } from '../WorkspaceLayout'
import styles from '../Workspace.module.less'

export default function MaterialsPage() {
  const ownerId = useAppSelector(state => state.user.userId)
  return <Library key={ownerId} ownerId={ownerId} />
}

function Library({ ownerId }: { ownerId: string }) {
  const { refreshVersion } = useWorkspace()
  const [records, setRecords] = useState<ApplicationMaterial[]>()
  const [loadError, setLoadError] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [editor, setEditor] = useState<ApplicationMaterial | 'new'>()
  const [deleting, setDeleting] = useState<ApplicationMaterial>()
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let version = 0
    async function reload() {
      const request = ++version
      try {
        const rows = await listApplicationMaterials(ownerId)
        if (request === version) {
          setRecords(rows)
          setLoadError('')
        }
      } catch {
        if (request === version) setLoadError('资料读取失败，请检查浏览器存储权限后刷新数据。')
      }
    }
    const unsubscribe = subscribeApplicationMaterials(ownerId, reload)
    void reload()
    return () => { version++; unsubscribe() }
  }, [ownerId, refreshVersion])

  function edit(record: ApplicationMaterial | 'new') {
    setDeleting(undefined)
    setNotice('')
    setError('')
    setEditor(record)
  }

  async function remove(record: ApplicationMaterial) {
    setBusy(true)
    setError('')
    try {
      await deleteApplicationMaterial(ownerId, record.id, record.revision)
      setNotice('已删除“' + record.title + '”。')
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '删除失败，请重试。')
    } finally {
      setBusy(false)
      setDeleting(undefined)
    }
  }

  return (
    <>
      <div className={styles.pageHeading}>
        <div>
          <h1>网申资料库</h1>
          <p>在当前浏览器保存作品、获奖经历和证书，填写官网网申时可按需选用。</p>
        </div>
        {!editor && <button className={styles.secondaryButton} type="button" disabled={busy} onClick={() => edit('new')}>
          <Plus size={16} aria-hidden="true" /> 新增资料
        </button>}
      </div>
      {editor && <section className={styles.panel} aria-label="资料编辑">
        <header className={styles.panelHeading}><h2>{editor === 'new' ? '新增资料' : '编辑资料'}</h2></header>
        <div className={styles.materialEditor}>
          <ApplicationMaterialForm ownerId={ownerId} initial={editor === 'new' ? undefined : editor}
            onCancel={() => setEditor(undefined)}
            onSaved={record => { setNotice('已保存“' + record.title + '”。'); setEditor(undefined) }} />
        </div>
      </section>}
      {notice && <p className={styles.feedback} role="status">{notice}</p>}
      {error && <p className={styles.error} role="alert">{error}</p>}
      <section className={styles.panel} aria-label="已保存资料">
        <header className={styles.panelHeading}>
          <h2>已保存资料</h2>
          {records && !loadError && <span>{records.length} 条</span>}
        </header>
        {loadError ? <p className={styles.error} role="alert">{loadError}</p>
          : !records ? <p className={styles.feedback} role="status">正在读取资料…</p>
          : records.length === 0 ? <div className={styles.empty}>
            <FolderOpen size={28} aria-hidden="true" /><h3>还没有网申资料</h3>
            <p>点击“新增资料”添加第一条作品、获奖经历或证书。</p>
          </div> : <ul className={styles.recordList}>
            {records.map(record => <li key={record.id}>
              <div className={styles.recordDetails}>
                <h3>{record.title}</h3>
                <p><span className={styles.status}>{applicationMaterialKindLabels[record.kind]}</span>
                  {record.attachment && <span><Paperclip size={12} aria-hidden="true" /> {record.attachment.name}</span>}
                </p>
                {record.description && <p>{record.description}</p>}
                {record.url && <p><a href={record.url} target="_blank" rel="noopener noreferrer">{record.url}</a></p>}
              </div>
              <div className={styles.recordAction}>
                {deleting?.id === record.id ? <>
                  <span>删除这条资料和附件？</span>
                  <button className={styles.textButton} disabled={busy} type="button" onClick={() => void remove(deleting)}>确认删除</button>
                  <button className={styles.textButton} disabled={busy} type="button" onClick={() => setDeleting(undefined)}>取消</button>
                </> : <>
                  <button className={styles.textButton} disabled={!!editor || busy} type="button" onClick={() => edit(record)}>编辑</button>
                  <button className={styles.textButton} disabled={!!editor || busy} type="button" onClick={() => {
                    setDeleting(record); setNotice(''); setError('')
                  }}>删除</button>
                </>}
              </div>
            </li>)}
          </ul>}
      </section>
    </>
  )
}
