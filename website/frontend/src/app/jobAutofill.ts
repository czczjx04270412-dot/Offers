import type { AutofillExperience, AutofillProfile } from '@jobs/autofillTypes'
import type { BasicInfo, Education, Experience, MenuSection, Project } from '@resume/types/resume'

type AutofillResumeSource = {
  basic?: Partial<Pick<BasicInfo, 'name' | 'phone' | 'email' | 'age' | 'birthDate'>>
  education?: ReadonlyArray<Partial<Education>>
  experience?: ReadonlyArray<Partial<Experience>>
  projects?: ReadonlyArray<Partial<Project>>
  menuSections?: ReadonlyArray<Pick<MenuSection, 'id' | 'enabled'> & Partial<Pick<MenuSection, 'title'>>>
}

const trimField = (value: unknown) => typeof value === 'string' ? value.trim() : ''

function dates(range: string | undefined) {
  const match = range?.trim().match(/^(\d{4}(?:[.\/年-]\d{1,2}月?)?)\s*(?:—|–|-|~|～|至|到)\s*(\d{4}(?:[.\/年-]\d{1,2}月?)?|至今|现在|present)$/i)
  return { startDate: match?.[1] ?? '', endDate: match?.[2] ?? '' }
}

export function buildAutofillProfile(resume: AutofillResumeSource): AutofillProfile {
  const sectionEnabled = (id: string) => resume.menuSections?.some(section => section.id === id && section.enabled) ?? true
  const basic = sectionEnabled('basic') ? resume.basic : undefined
  const education = sectionEnabled('education') ? resume.education ?? [] : []
  const experienceTitle = resume.menuSections?.find(section => section.id === 'experience')?.title ?? ''
  const experiences: AutofillExperience[] = []
  if (sectionEnabled('experience')) for (const entry of resume.experience ?? []) {
    if (entry.visible !== false && entry.company?.trim()) experiences.push({
      kind: /实习|intern\b/i.test(experienceTitle + ' ' + (entry.position ?? '')) ? 'internship' : 'work',
      name: entry.company.trim(), role: trimField(entry.position), ...dates(entry.date), description: trimField(entry.details), link: '',
    })
  }
  if (sectionEnabled('projects')) for (const entry of resume.projects ?? []) {
    if (entry.visible !== false && entry.name?.trim()) experiences.push({ kind: 'project', name: entry.name.trim(),
      role: trimField(entry.role), ...dates(entry.date), description: trimField(entry.description), link: trimField(entry.link) })
  }
  return {
    experiences,
    name: trimField(basic?.name),
    phone: trimField(basic?.phone),
    email: trimField(basic?.email),
    age: trimField(basic?.age),
    birthDate: trimField(basic?.birthDate),
    education: education.filter(item => item.visible !== false).map(item => ({
      id: trimField(item.id),
      school: trimField(item.school),
      major: trimField(item.major),
      degree: trimField(item.degree),
      startDate: trimField(item.startDate),
      endDate: trimField(item.endDate),
    })),
  }
}
