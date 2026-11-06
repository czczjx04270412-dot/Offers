import type React from 'react'
import type { GlobalSettings } from '@/types/resume'
import SectionTitle from './SectionTitle'
import MarkdownContent from '../shared/MarkdownContent'

interface Props { content: string; globalSettings?: GlobalSettings; showEmpty?: boolean; sectionTitle?: string }

const SelfEvaluationSection: React.FC<Props> = ({ content = '', globalSettings, sectionTitle = '自我评价', showEmpty = false }) => {
  if (!showEmpty && !content) return null
  const g = globalSettings
  return (
    <div style={{ marginTop: g?.sectionSpacing || 24, overflowWrap: 'anywhere' }}>
      <SectionTitle title={sectionTitle} globalSettings={g} />
      <div style={{ fontSize: g?.baseFontSize || 13, lineHeight: g?.lineHeight || 1.8, color: '#333' }}>
        <MarkdownContent content={content} />
      </div>
    </div>
  )
}

export default SelfEvaluationSection
