import type React from 'react'
import type { GlobalSettings } from '@resume/types/resume'
import SectionTitle from '@resume/components/templates/minimalist/SectionTitle'
import MarkdownContent from '@resume/components/templates/shared/MarkdownContent'

interface Props {
  content?: string
  globalSettings?: GlobalSettings
  showEmpty?: boolean
  sectionTitle?: string
}

const SelfEvaluationSection: React.FC<Props> = ({ content = '', globalSettings, sectionTitle = '自我评价', showEmpty = false }) => {
  if (!showEmpty && !content.trim()) return null
  const g = globalSettings
  return (
    <div style={{ marginTop: g?.sectionSpacing || 20, overflowWrap: 'anywhere' }}>
      <SectionTitle title={sectionTitle} globalSettings={g} />
      <div style={{ fontSize: g?.baseFontSize || 13, lineHeight: g?.lineHeight || 1.6, color: '#333', marginTop: g?.paragraphSpacing || 6 }}>
        <MarkdownContent content={content} />
      </div>
    </div>
  )
}

export default SelfEvaluationSection
