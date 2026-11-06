import type React from 'react'
import { useEffect, useRef, useState } from 'react'
import type { ResumeData } from '@/types/resume'
import { getTemplateComponent } from '../templates'
import { useAppDispatch, useAppSelector } from '@/store/hooks'
import { setActiveSection } from '@/store/modules/resumeStore'
import styles from './index.module.less'

interface Props {
  resume: ResumeData
  previewRef?: React.RefObject<HTMLDivElement | null>
  printing?: boolean
}

const PreviewPanel: React.FC<Props> = ({ resume, previewRef, printing }) => {
  const dispatch = useAppDispatch()
  const activeSection = useAppSelector(s => s.resume.activeSection)
  const { globalSettings } = resume
  const pagePadding = globalSettings.pagePadding || 40
  const Template = getTemplateComponent(resume.templateId)
  const wrapper = useRef<HTMLDivElement>(null)
  const paper = useRef<HTMLDivElement | null>(null)
  const [scale, setScale] = useState(1)
  const [height, setHeight] = useState(1123)
  useEffect(() => {
    if (!wrapper.current || !paper.current) return
    const observer = new ResizeObserver(() => {
      if (wrapper.current) setScale(Math.min(1, Math.max(0.2, (wrapper.current.clientWidth - 40) / 794)))
      if (paper.current) setHeight(paper.current.offsetHeight)
    })
    observer.observe(wrapper.current)
    observer.observe(paper.current)
    return () => observer.disconnect()
  }, [])

  return (
    <div className={styles.wrapper} ref={wrapper}>
      <div className={styles.pageFrame} style={{ width: 794 * scale, height: height * scale }}>
      <div
        ref={element => { paper.current = element; if (previewRef) previewRef.current = element }}
        data-testid="resume-preview"
        className={styles.page}
        style={{ padding: pagePadding + 'px', transform: `scale(${scale})`, fontFamily: `${globalSettings.fontFamily || 'Microsoft YaHei'}, "Microsoft YaHei", sans-serif` }}
      >
        <Template
          data={resume}
          onSectionClick={id => dispatch(setActiveSection(id))}
          activeSection={printing ? '' : activeSection}
        />
      </div>
      </div>
    </div>
  )
}

export default PreviewPanel
