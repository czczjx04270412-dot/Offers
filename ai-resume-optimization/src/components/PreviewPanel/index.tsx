import type React from 'react'
import { useEffect, useRef, useState } from 'react'
import type { ResumeData } from '@resume/types/resume'
import ResumePaper from './ResumePaper'
import { useAppDispatch, useAppSelector } from '@/shared/store/hooks'
import { setActiveSection } from '@resume/store/resumeStore'
import styles from '@resume/components/PreviewPanel/index.module.less'

interface Props {
  resume: ResumeData
  printing?: boolean
}

export function ResumePreview({ resume, activeSection, onSectionClick }: { resume: ResumeData; activeSection?: string; onSectionClick?: (id: string) => void }) {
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
        <ResumePaper resume={resume} paperRef={paper} scale={scale}
          onSectionClick={onSectionClick}
          activeSection={activeSection}
        />
      </div>
    </div>
  )
}

const PreviewPanel: React.FC<Props> = ({ resume, printing }) => {
  const dispatch = useAppDispatch()
  const activeSection = useAppSelector(s => s.resume.activeSection)
  return <ResumePreview resume={resume} activeSection={printing ? '' : activeSection}
    onSectionClick={id => dispatch(setActiveSection(id))} />
}

export default PreviewPanel
