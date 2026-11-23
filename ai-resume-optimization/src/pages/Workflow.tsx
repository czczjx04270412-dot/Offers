import { useEffect, useRef, useState } from 'react'
import { Alert, Button, Drawer, Empty, Spin, Upload } from 'antd'
import { FileText, UploadCloud } from 'lucide-react'
import { Link, Navigate, useNavigate, useParams } from 'react-router'
import { useAppDispatch, useAppSelector } from '@/shared/store/hooks'
import { changeTemplate, createResume, setActiveResume, setActiveSection } from '@resume/store/resumeStore'
import { getOriginalDocument, listOriginalDocuments, retainOriginalDocument, type OriginalDocumentInfo } from '@resume/lib/original-documents'
import { readResume } from '@resume/lib/resume-import'
import type { ResumeData } from '@resume/types/resume'
import { TEMPLATES, getTemplateComponent, type TemplateConfig } from '@resume/components/templates'
import styles from '@resume/pages/Workflow.module.less'

function TemplateCard({ resume, template, onSelect }: { resume: ResumeData; template: TemplateConfig; onSelect: (template: TemplateConfig) => void }) {
  const container = useRef<HTMLDivElement>(null)
  const [scale, setScale] = useState(0.25)
  const Template = getTemplateComponent(template.id)
  useEffect(() => {
    if (!container.current) return
    const observer = new ResizeObserver(([entry]) => setScale(entry.contentRect.width / 794))
    observer.observe(container.current)
    return () => observer.disconnect()
  }, [])
  const data = { ...resume, templateId: template.id, globalSettings: { ...resume.globalSettings, themeColor: template.defaultThemeColor } }
  return <article className={styles.templateCard}>
    <div className={styles.templatePreview} ref={container} inert aria-hidden="true">
      <div className={styles.templatePaper} style={{ transform: `scale(${scale})`, padding: ['modern', 'creative'].includes(template.id) ? 0 : resume.globalSettings.pagePadding || 40 }}>
        <Template data={data} />
      </div>
    </div>
    <div className={styles.templateDescription}><strong>{template.name}</strong><span>{template.desc}</span></div>
    <Button block onClick={() => onSelect(template)}>使用{template.name}模板</Button>
  </article>
}

export function TemplateGallery({ resume, onSelect }: { resume: ResumeData; onSelect: (template: TemplateConfig) => void }) {
  return <div className={styles.templateGrid}>{TEMPLATES.map(template => <TemplateCard key={template.id} resume={resume} template={template} onSelect={onSelect} />)}</div>
}

export function ResumeImport() {
  const dispatch = useAppDispatch()
  const navigate = useNavigate()
  const [reading, setReading] = useState(false)
  const [error, setError] = useState('')
  const [originals, setOriginals] = useState<OriginalDocumentInfo[]>([])
  const controller = useRef<AbortController | null>(null)
  useEffect(() => {
    void listOriginalDocuments().then(setOriginals).catch(() => undefined)
    return () => controller.current?.abort()
  }, [])

  const importFile = async (file: File) => {
    controller.current?.abort()
    const request = new AbortController()
    controller.current = request
    setReading(true)
    setError('')
    try {
      const { parsed, bytes } = await readResume(file, request.signal)
      const original = await retainOriginalDocument(file, bytes)
      request.signal.throwIfAborted()
      const id = crypto.randomUUID()
      dispatch(createResume({
        id, title: file.name.replace(/\.(pdf|docx)$/i, '') || '我的简历', templateId: 'minimalist',
        prefill: {
          ...parsed.prefill, sourceDocumentId: original.id, sourceText: parsed.text,
          importNeedsReview: parsed.needsReview,
        },
      }))
      navigate(`/resume/${id}/templates`)
    } catch (failure) {
      if (!request.signal.aborted) setError(failure instanceof Error ? failure.message : '这份文件没有读取成功，请换一个文件重试。')
    } finally {
      if (controller.current === request) setReading(false)
    }
  }

  const useOriginal = async (id: string) => {
    try { await importFile((await getOriginalDocument(id)).file) }
    catch (failure) { setError(failure instanceof Error ? failure.message : '原件暂时无法读取，请重新上传。') }
  }

  return <section className={`${styles.workflowPage} ${styles.importPage}`}>
    <header className={styles.pageHeader}><h1>简历优化</h1><p>上传你的简历，选择样式后开始编辑。</p></header>
    <div className={styles.uploadContent}>
      <Upload.Dragger accept=".pdf,.docx" multiple={false} showUploadList={false} disabled={reading}
        beforeUpload={file => { void importFile(file); return Upload.LIST_IGNORE }}>
        <div className={styles.uploadBody}>
          {reading ? <Spin size="large" /> : <UploadCloud size={42} strokeWidth={1.5} />}
          <h2>{reading ? '正在读取你的简历' : '上传你的简历'}</h2>
          <p>{reading ? '读取完成后，可以选择模板。' : '点击选择文件，或把文件拖到这里'}</p>
          <span>支持 PDF、Word（.docx），最大 10 MB</span>
        </div>
      </Upload.Dragger>
      {reading && <Button onClick={() => { controller.current?.abort(); setReading(false) }}>取消读取</Button>}
      {error && <Alert type="error" showIcon message={error} />}
      <p className={styles.storageNote}>原始文件保存在本机浏览器。编辑和优化后的内容请及时导出。</p>
      <Link to="/agent-learning/chat">在学习助手中继续完善简历</Link>
      {originals.length > 0 && <details className={styles.originals}>
        <summary>选择已上传的原件（{originals.length}）</summary>
        {originals.map(original => <div className={styles.originalRow} key={original.id}>
          <FileText size={18} /><span>{original.name}</span>
          <Button size="small" disabled={reading} onClick={() => { void useOriginal(original.id) }}>使用原件</Button>
        </div>)}
      </details>}
    </div>
  </section>
}

export function ResumeTemplates() {
  const { id } = useParams()
  const dispatch = useAppDispatch()
  const navigate = useNavigate()
  const [sourceOpen, setSourceOpen] = useState(false)
  const resume = useAppSelector(state => state.resume.resumes.find(item => item.id === id))
  if (!resume) return <Navigate to="/resume" replace />
  const selectTemplate = (template: TemplateConfig) => {
    dispatch(setActiveResume(resume.id))
    dispatch(setActiveSection('basic'))
    dispatch(changeTemplate({ id: resume.id, templateId: template.id, themeColor: template.defaultThemeColor }))
    navigate(`/resume/${resume.id}`)
  }
  return <section className={styles.workflowPage}>
    <header className={styles.pageHeader}>
      <div className={styles.headingActions}><div><h1>选择简历样式</h1><p>已读取「{resume.title}」。选择喜欢的样式，接着核对内容和调整排版。</p></div>
        <Button onClick={() => navigate('/resume')}>重新上传</Button></div>
      <div className={styles.importNotice}>
        <Alert type={resume.importNeedsReview ? 'warning' : 'info'} showIcon message={resume.importNeedsReview ? '部分栏目需要核对，进入编辑器后请补充和调整。' : '识别出的内容已经放入模板，进入编辑器后请核对姓名、日期与经历。'} />
        <Button type="link" onClick={() => setSourceOpen(true)}>查看识别内容</Button>
      </div>
    </header>
    <TemplateGallery resume={resume} onSelect={selectTemplate} />
    <Drawer title="原始简历识别内容" open={sourceOpen} onClose={() => setSourceOpen(false)} size={560}>
      {resume.sourceText ? <pre className={styles.sourceText}>{resume.sourceText}</pre> : <Empty description="这份简历没有导入原文" />}
    </Drawer>
  </section>
}
