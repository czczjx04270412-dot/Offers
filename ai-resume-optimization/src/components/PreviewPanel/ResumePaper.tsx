import type { Ref } from 'react'
import { getTemplateComponent } from '@resume/components/templates'
import type { ResumeData } from '@resume/types/resume'
import styles from './index.module.less'

interface Props {
  resume: ResumeData
  paperRef?: Ref<HTMLDivElement>
  scale?: number
  activeSection?: string
  forPrint?: boolean
  onSectionClick?: (id: string) => void
}

export default function ResumePaper({ resume, paperRef, scale, activeSection, onSectionClick, forPrint }: Props) {
  const Template = getTemplateComponent(resume.templateId)
  return <div ref={paperRef} className={styles.page} data-testid={forPrint ? undefined : 'resume-preview'} style={{
    padding: resume.globalSettings.pagePadding || 40,
    fontFamily: `"${resume.globalSettings.fontFamily || 'Microsoft YaHei'}", "Microsoft YaHei", sans-serif`,
    transform: scale === undefined ? undefined : `scale(${scale})`,
  }}>
    <Template data={resume} activeSection={activeSection} onSectionClick={onSectionClick} />
  </div>
}
