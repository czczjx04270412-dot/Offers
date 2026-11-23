import type React from 'react'
import { useEffect, useRef, useState } from 'react'
import { useParams, useNavigate } from 'react-router'
import { Button, Drawer, Modal, message } from 'antd'
import { useAppDispatch, useAppSelector } from '@/shared/store/hooks'
import { changeTemplate, loadUserResumes, setActiveResume } from '@resume/store/resumeStore'
import { getOriginalDocument } from '@resume/lib/original-documents'
import { TemplateGallery } from '@resume/pages/Workflow'
import EditorHeader from '@resume/components/EditorHeader'
import LeftPanel from '@resume/components/LeftPanel'
import EditPanel from '@resume/components/EditPanel'
import PreviewPanel from '@resume/components/PreviewPanel'
import styles from '@resume/components/Workbench/index.module.less'
import ResumeSaveStatus from '@resume/components/PersonalStorage/ResumeSaveStatus'
import ResumePdfPreview from './ResumePdfPreview'
import type { prepareResumePdf } from '@resume/lib/download-resume-pdf'
import { saveResumePdf } from '@resume/lib/resume-export'

const Workbench: React.FC = () => {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const dispatch = useAppDispatch()
  const userId = useAppSelector(s => s.user.userId)
  const resumes = useAppSelector(s => s.resume.resumes)
  const resumeStorageUserId = useAppSelector(s => s.resume.storageUserId)
  const loaded = useAppSelector(s => s.resume.loaded)
  const resume = resumeStorageUserId === userId ? resumes.find(r => r.id === id) : undefined
  const [exporting, setExporting] = useState(false)
  const [pdfPreview, setPdfPreview] = useState<(Awaited<ReturnType<typeof prepareResumePdf>> & { resumeId: string }) | null>(null)
  const exportRequest = useRef<AbortController | null>(null)
  const activePdf = pdfPreview?.resumeId === id ? pdfPreview : null
  useEffect(() => () => exportRequest.current?.abort(), [id])
  const [templatesOpen, setTemplatesOpen] = useState(false)
  const [sourceOpen, setSourceOpen] = useState(false)

  // 直接打开编辑页时，也要先加载当前用户自己的简历列表。
  useEffect(() => {
    if (userId && resumeStorageUserId !== userId) {
      dispatch(loadUserResumes(userId))
    }
  }, [dispatch, userId, resumeStorageUserId])

  // 当前用户没有这份简历时，回到简历列表页。
  useEffect(() => {
    if (!id) return
    if (!userId || resumeStorageUserId !== userId || !loaded) return
    if (!resume) { navigate('/resume'); return }
    dispatch(setActiveResume(id))
  }, [id, userId, resumeStorageUserId, loaded, resume, dispatch, navigate])

  const handleExport = async () => {
    if (!resume || exportRequest.current) return
    const request = new AbortController()
    exportRequest.current = request
    setExporting(true)
    try {
      const { prepareResumePdf } = await import('@resume/lib/download-resume-pdf')
      const pdf = await prepareResumePdf(resume, request.signal)
      if (!request.signal.aborted) setPdfPreview({ ...pdf, resumeId: resume.id })
    } catch (e) {
      if (!request.signal.aborted) message.error(e instanceof Error ? e.message : '导出没有完成，请重试。')
    } finally {
      exportRequest.current = null
      setExporting(false)
    }
  }

  if (!resume) return <ResumeSaveStatus />

  return (
    <div className={styles.workbench}>
      <EditorHeader onExport={handleExport} exporting={exporting} onChooseTemplate={() => setTemplatesOpen(true)} onViewSource={() => setSourceOpen(true)} />
      <div className={styles.body}>
        <div className={styles.side}>
          <LeftPanel />
        </div>
        <div className={styles.edit}>
          <EditPanel />
        </div>
        <div className={styles.preview}>
          <PreviewPanel resume={resume} />
        </div>
      </div>
      <Modal title="导出 PDF 预览" open={!!activePdf} width={880}
        okText="下载 PDF" cancelText="取消" onCancel={() => setPdfPreview(null)}
        onOk={() => {
          if (!activePdf) return
          saveResumePdf(activePdf.file, activePdf.title)
          setPdfPreview(null)
        }}>
        {activePdf && <ResumePdfPreview file={activePdf.file} pages={activePdf.pages} />}
      </Modal>
      <Modal title="更换简历模板" open={templatesOpen} footer={null} width={1100} onCancel={() => setTemplatesOpen(false)}>
        <TemplateGallery resume={resume} onSelect={template => {
          dispatch(changeTemplate({ id: resume.id, templateId: template.id, themeColor: template.defaultThemeColor }))
          setTemplatesOpen(false)
        }} />
      </Modal>
      <Drawer title="原始简历" open={sourceOpen} onClose={() => setSourceOpen(false)} size={560}
        extra={resume.sourceDocumentId && <Button onClick={() => {
          void getOriginalDocument(resume.sourceDocumentId!).then(original => {
            const url = URL.createObjectURL(original.file)
            const link = document.createElement('a')
            link.href = url
            link.download = original.name
            link.click()
            setTimeout(() => URL.revokeObjectURL(url), 1000)
          }).catch(error => message.error(error instanceof Error ? error.message : '原件下载失败，请重试。'))
        }}>下载原件</Button>}>
        <p style={{ color: 'var(--text-secondary)', lineHeight: 1.8 }}>以下为上传原件中识别出的文字，可用于核对姓名、日期和经历。</p>
        <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', font: 'inherit', lineHeight: 1.9 }}>{resume.sourceText || '这份简历没有导入原文，请重新上传。'}</pre>
      </Drawer>
    </div>
  )
}

export default Workbench
