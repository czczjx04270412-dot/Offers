import type { ResumeData } from '@resume/types/resume'

export interface ResumeChangeTarget {
  section: 'education' | 'experience' | 'projects' | 'skills' | 'selfEvaluation' | 'custom'
  itemId?: string
  customSectionId?: string
}

interface TextTarget extends ResumeChangeTarget {
  text: string
  apply: (text: string) => void
}

interface AiBlock {
  blockId: string
  blockType: string
  title: string | null
  subtitle: string | null
  dateRange: string | null
  location: null
  body: string
  bullets: []
}

export function targetKey(target: ResumeChangeTarget): string {
  return JSON.stringify([target.section, target.customSectionId || '', target.itemId || ''])
}

export function createResumeSnapshot(resume: ResumeData) {
  const targets = new Map<string, TextTarget>()
  const sections = [...resume.menuSections].sort((left, right) => left.order - right.order).filter(section => section.id !== 'basic')
    .map((section, sectionIndex) => {
      const sectionType = { education: 'EDUCATION', experience: 'EXPERIENCE', projects: 'PROJECT', skills: 'SKILLS', selfEvaluation: 'SUMMARY' }[section.id] || 'OTHER'
      const blocks: AiBlock[] = []
      const add = (title: string, subtitle: string, date: string, target: TextTarget) => {
        const blockId = `section-${sectionIndex}-block-${blocks.length}`
        blocks.push({ blockId, blockType: sectionType, title: title || null, subtitle: subtitle || null,
          dateRange: date || null, location: null, body: target.text, bullets: [] })
        targets.set(blockId, target)
      }
      switch (section.id) {
        case 'education':
          resume.education.forEach(item => add(item.school, [item.major, item.degree].filter(Boolean).join(' · '),
            [item.startDate, item.endDate].filter(Boolean).join(' - '), {
              section: 'education', itemId: item.id, text: item.description || '', apply: text => { item.description = text },
            }))
          break
        case 'experience':
          resume.experience.forEach(item => add(item.company, item.position, item.date, {
            section: 'experience', itemId: item.id, text: item.details || '', apply: text => { item.details = text },
          }))
          break
        case 'projects':
          resume.projects.forEach(item => add(item.name, item.role, item.date, {
            section: 'projects', itemId: item.id, text: item.description || '', apply: text => { item.description = text },
          }))
          break
        case 'skills':
          add('', '', '', { section: 'skills', text: resume.skillContent || '', apply: text => { resume.skillContent = text } })
          break
        case 'selfEvaluation':
          add('', '', '', { section: 'selfEvaluation', text: resume.selfEvaluationContent || '', apply: text => { resume.selfEvaluationContent = text } })
          break
        default:
          resume.customData[section.id]?.forEach(item => add(item.title, item.subtitle, item.dateRange, {
            section: 'custom', customSectionId: section.id, itemId: item.id, text: item.description || '',
            apply: text => { item.description = text },
          }))
      }
      return { sectionId: `section-${sectionIndex}`, sectionType, title: section.title, blocks }
    })
  const contacts = [
    { type: 'EMAIL', value: resume.basic.email }, { type: 'PHONE', value: resume.basic.phone },
    { type: 'LOCATION', value: resume.basic.location },
  ].filter(contact => contact.value).map(contact => ({ ...contact, label: null }))
  return {
    document: { schemaVersion: 'resume-document-v1', identity: { fullName: resume.basic.name || null, headline: resume.basic.title || null, contacts }, sections },
    targets,
  }
}

export async function resumeSnapshotHash(document: ReturnType<typeof createResumeSnapshot>['document']): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(document))
  const hash = await crypto.subtle.digest('SHA-256', bytes)
  return 'sha256:' + Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
}
