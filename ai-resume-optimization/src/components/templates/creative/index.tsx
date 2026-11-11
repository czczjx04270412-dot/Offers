import type React from 'react'
import type { ResumeData } from '@resume/types/resume'
import { customSectionMarkdown } from '@resume/lib/resume-document-structure'
import BasicSection from '@resume/components/templates/creative/BasicSection'
import ExperienceSection from '@resume/components/templates/creative/ExperienceSection'
import EducationSection from '@resume/components/templates/creative/EducationSection'
import ProjectSection from '@resume/components/templates/creative/ProjectSection'
import SkillSection from '@resume/components/templates/creative/SkillSection'
import SelfEvaluationSection from '@resume/components/templates/creative/SelfEvaluationSection'

interface Props {
  data: ResumeData
  onSectionClick?: (id: string) => void
  activeSection?: string
}

const ACTIVE_BG = 'rgba(22, 119, 255, 0.06)'

const CreativeTemplate: React.FC<Props> = ({ data, onSectionClick, activeSection }) => {
  const { basic, education, experience, projects, skillContent, selfEvaluationContent, menuSections, globalSettings } = data
  const enabled = [...menuSections].filter(s => s.enabled).sort((a, b) => a.order - b.order)
  const title = (id: string) => menuSections.find(s => s.id === id)?.title
  const click = (id: string) => onSectionClick ? { onClick: () => onSectionClick(id), style: { cursor: 'pointer', borderRadius: 6, transition: 'background 0.2s', background: activeSection === id ? ACTIVE_BG : 'transparent' } } : {}

  const renderSection = (id: string) => {
    switch (id) {
      case 'basic': return <div key={id} {...click(id)}><BasicSection basic={basic} globalSettings={globalSettings} /></div>
      case 'experience': return <div key={id} {...click(id)}><ExperienceSection experiences={experience} globalSettings={globalSettings} sectionTitle={title('experience')} /></div>
      case 'education': return <div key={id} {...click(id)}><EducationSection education={education} globalSettings={globalSettings} sectionTitle={title('education')} /></div>
      case 'projects': return <div key={id} {...click(id)}><ProjectSection projects={projects} globalSettings={globalSettings} sectionTitle={title('projects')} /></div>
      case 'skills': return <div key={id} {...click(id)}><SkillSection content={skillContent} globalSettings={globalSettings} sectionTitle={title('skills')} /></div>
      case 'selfEvaluation': return <div key={id} {...click(id)}><SelfEvaluationSection content={selfEvaluationContent} globalSettings={globalSettings} sectionTitle={title('selfEvaluation')} /></div>
      default: return <div key={id} {...click(id)}><SelfEvaluationSection showEmpty={Boolean(data.customData?.[id])} content={customSectionMarkdown(data.customData?.[id])} globalSettings={globalSettings} sectionTitle={title(id) || '自定义模块'} /></div>
    }
  }

  const basicSections = enabled.filter(s => s.id === 'basic')
  const otherSections = enabled.filter(s => s.id !== 'basic')

  return (
    <div>
      {basicSections.map(s => renderSection(s.id))}
      <div style={{ padding: `0 ${globalSettings.pagePadding || 20}px ${globalSettings.pagePadding || 20}px` }}>
        {otherSections.map(s => renderSection(s.id))}
      </div>
    </div>
  )
}

export default CreativeTemplate
